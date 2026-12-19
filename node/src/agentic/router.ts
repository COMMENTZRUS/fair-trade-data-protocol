import crypto from "crypto";
import { FtdpStore } from "../store";
import { PiiEnvelopeCrypto } from "../piiCrypto";
import { AuthSession } from "../auth";
import {
  AgentKeyScope,
  ALL_AGENT_SCOPES,
  appendLedger,
  authenticateAgentKey,
  ensureAgenticState,
  evaluateKyaReputation,
  hasAgentScope,
  issueScopedAgentKey,
  recordKyaEvent,
  WebhookEventName,
} from "./agenticStore";
import { buildAgentDiscoveryJson, buildLlmsTxt, buildOpenApiJson } from "./discovery";
import { buildMcpGetDescriptor, handleMcpPost } from "./mcp";
import { PublisherSybilLimiter, validateZeroPiiSignalPayload } from "./piiGuard";
import {
  buildLightNodeNetworkHealth,
  buildLightNodeWitnessBundle,
  buildPassportContributorStats,
  ingestPassportBatchSignals,
  ingestPassportSignal,
  recordLightNodeAttestation,
  submitVerifiedRisc0Receipt,
} from "./passport";
import { resolvePinnedImageId, RISC0_CLAIM_SPEC, RISC0_GROTH16_SELECTOR } from "./risc0Verifier";
import { getFtdpGroth16Keypair, proveAllUnionsEpochGroth16 } from "./groth16Prover";
import {
  authenticateLivingHistorySyncKey,
  deleteLivingHistorySession,
  getLivingHistorySyncKeyStatus,
  handleLivingHistoryChat,
  handleLocalLivingHistoryChat,
  issueLivingHistorySyncKey,
  listLivingHistorySessions,
  resolveLivingHistoryOwnerKey,
  saveLivingHistorySession,
} from "./livingHistory";
import { verifyConsentReceipt } from "./receipts";
import { assertSafeExternalUrl, SafeFetchOptions } from "./ssrfGuard";
import {
  clearA2aRfd,
  createA2aRfd,
  runStewardAgentEpoch,
  sanitizeStewardForResponse,
  submitA2aRfdQuote,
  upsertStewardAgentConfig,
} from "./stewardAndA2a";
import {
  buildUnionContextPack,
  handleUnionChat,
  UnionChatRateLimiter,
  UnionChatTurn,
} from "./unionChat";
import { handleX402UnionQuery, listX402Catalog, X402PaymentVerifier } from "./x402";

export interface AgenticRouterContext {
  store: FtdpStore;
  piiCrypto: PiiEnvelopeCrypto;
  signingSecret: string;
  sybilLimiter: PublisherSybilLimiter;
  chatLimiter?: UnionChatRateLimiter;
  chatEnv?: NodeJS.ProcessEnv;
  paymentVerifier?: X402PaymentVerifier;
  outboundFetchOpts?: Pick<SafeFetchOptions, "lookupAll" | "fetchImpl" | "timeoutMs">;
}

export interface AgenticRequestInput {
  method: string;
  pathname: string;
  url: URL;
  headers: Record<string, string | string[] | undefined>;
  parseBody: () => unknown;
  baseHeaders: Record<string, string>;
  session: AuthSession | null;
  hasValidApiKey: boolean;
  apiKeyConfigured: boolean;
  nowSec: number;
  apiBaseUrl: string;
}

export interface AgenticResponseOutput {
  status: number;
  headers: Record<string, string>;
  body: string;
}

const VALID_WEBHOOK_EVENTS = new Set<WebhookEventName>([
  "union.query_settled",
  "union.epoch_distributed",
  "rfd.cleared",
]);

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export async function tryHandleAgenticRoute(
  ctx: AgenticRouterContext,
  req: AgenticRequestInput
): Promise<AgenticResponseOutput | null> {
  const { store, piiCrypto, signingSecret, sybilLimiter } = ctx;
  const { method, pathname, url, headers, parseBody, baseHeaders, session, hasValidApiKey, apiKeyConfigured, nowSec, apiBaseUrl } = req;

  const jsonReply = (status: number, payload: unknown, extraHeaders?: Record<string, string>): AgenticResponseOutput => ({
    status,
    headers: { ...baseHeaders, ...(extraHeaders || {}) },
    body: JSON.stringify(payload),
  });

  const agentKey = authenticateAgentKey(store, headers, nowSec);
  const isOperatorAuthorized = Boolean(
    hasValidApiKey ||
      session ||
      (agentKey && hasAgentScope(agentKey, "manage:union")) ||
      !apiKeyConfigured
  );
  const isOperatorStrict = Boolean(
    hasValidApiKey || session || (agentKey && hasAgentScope(agentKey, "manage:union"))
  );
  const requireOperator = () => (apiKeyConfigured ? isOperatorStrict : true);

  const actorId =
    agentKey?.tenantId ||
    session?.privyUserId ||
    session?.verifiedWallet ||
    (typeof headers["x-ftdp-actor-id"] === "string" && headers["x-ftdp-actor-id"].trim()) ||
    "anonymous-agent";

  // ==================== 1. MACHINE-READABLE AGENT DISCOVERY ====================
  if (method === "GET" && pathname === "/.well-known/agent.json") {
    return jsonReply(200, buildAgentDiscoveryJson(store, apiBaseUrl), {
      "Cache-Control": "public, max-age=120",
    });
  }
  if (method === "GET" && pathname === "/llms.txt") {
    return {
      status: 200,
      headers: {
        ...baseHeaders,
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "public, max-age=120",
      },
      body: buildLlmsTxt(store, apiBaseUrl),
    };
  }
  if (method === "GET" && pathname === "/openapi.json") {
    return jsonReply(200, buildOpenApiJson(apiBaseUrl), {
      "Cache-Control": "public, max-age=300",
    });
  }

  // ==================== 2. HTTP 402 (x402) PAY-PER-QUERY DATA UNIONS ====================
  if (method === "GET" && (pathname === "/v1/x402/unions" || pathname === "/v1/x402/data-unions")) {
    return jsonReply(200, { data: listX402Catalog(store) });
  }

  const x402QueryMatch = pathname.match(/^\/v1\/x402\/(?:unions|data-unions)\/([^/]+)\/query$/);
  if (x402QueryMatch && method === "GET") {
    const unionId = safeDecode(x402QueryMatch[1]);
    if (agentKey && !hasAgentScope(agentKey, "query:union")) {
      return jsonReply(403, { error: "Forbidden: agent key lacks query:union scope" });
    }
    const result = await handleX402UnionQuery({
      store,
      unionId,
      topicFilter: url.searchParams.get("topic") || undefined,
      headers,
      queryProof: url.searchParams.get("paymentProof"),
      agentKey,
      actorId,
      nowSec,
      signingSecret,
      paymentVerifier: ctx.paymentVerifier,
      webhookFetchOpts: ctx.outboundFetchOpts,
    });
    return jsonReply(result.status, result.body, result.extraHeaders);
  }

  // ==================== 3. HOSTED REMOTE MCP SERVER (/mcp) & SCOPED AGENT KEYS ====================
  if (pathname === "/mcp" && method === "GET") {
    return jsonReply(200, buildMcpGetDescriptor(apiBaseUrl));
  }
  if (pathname === "/mcp" && method === "POST") {
    const result = await handleMcpPost({
      store,
      headers,
      body: parseBody(),
      nowSec,
      signingSecret,
      paymentVerifier: ctx.paymentVerifier,
      webhookFetchOpts: ctx.outboundFetchOpts,
    });
    return jsonReply(result.status, result.body);
  }

  if (pathname === "/v1/agents/key/whoami" && method === "GET") {
    if (!agentKey) return jsonReply(401, { error: "Valid scoped agent key (ftdp_agt_...) required" });
    return jsonReply(200, {
      id: agentKey.id,
      name: agentKey.name,
      keyPrefix: agentKey.keyPrefix,
      scopes: agentKey.scopes,
      tenantId: agentKey.tenantId,
      dailySpendCeilingUsdc: agentKey.dailySpendCeilingUsdc,
      dailyQueryCeiling: agentKey.dailyQueryCeiling,
    });
  }

  if (pathname === "/v1/agents/keys" && method === "GET") {
    if (!requireOperator()) return jsonReply(401, { error: "Unauthorized" });
    const ag = ensureAgenticState(store);
    const list = Object.values(ag.agentKeys).map(({ keyHash: _h, ...meta }) => meta);
    return jsonReply(200, { data: list });
  }

  if (pathname === "/v1/agents/keys" && method === "POST") {
    if (!requireOperator()) return jsonReply(401, { error: "Unauthorized" });
    const body = parseBody() as Record<string, unknown>;
    const rawScopes = Array.isArray(body.scopes) ? body.scopes : ["read:catalog", "query:union"];
    const validScopes = rawScopes.filter(
      (s): s is AgentKeyScope => typeof s === "string" && (ALL_AGENT_SCOPES as readonly string[]).includes(s)
    );
    if (validScopes.length === 0) {
      return jsonReply(400, { error: "At least one valid scope is required", allowedScopes: ALL_AGENT_SCOPES });
    }
    const { rawKey, record } = issueScopedAgentKey(store, {
      name: typeof body.name === "string" ? body.name : "Autonomous Agent Key",
      scopes: validScopes,
      tenantId:
        typeof body.tenantId === "string" && body.tenantId.trim()
          ? body.tenantId.trim()
          : session?.privyUserId || session?.verifiedWallet || "default",
      ownerAddress: session?.verifiedWallet || session?.privyUserId || "operator",
      dailySpendCeilingUsdc: typeof body.dailySpendCeilingUsdc === "number" ? body.dailySpendCeilingUsdc : undefined,
      dailyQueryCeiling: typeof body.dailyQueryCeiling === "number" ? body.dailyQueryCeiling : undefined,
      nowSec,
    });
    const { keyHash: _h, ...meta } = record;
    return jsonReply(201, {
      key: rawKey,
      warning: "Store this key securely now — only its SHA-256 hash is persisted at rest.",
      data: meta,
    });
  }

  const revokeKeyMatch = pathname.match(/^\/v1\/agents\/keys\/([^/]+)$/);
  if (revokeKeyMatch && method === "DELETE") {
    if (!requireOperator()) return jsonReply(401, { error: "Unauthorized" });
    const keyId = safeDecode(revokeKeyMatch[1]);
    const ag = ensureAgenticState(store);
    const rec = ag.agentKeys[keyId];
    if (!rec) return jsonReply(404, { error: "Agent key not found" });
    rec.revokedAt = nowSec;
    store.persist();
    return jsonReply(200, { revoked: true, id: keyId, revokedAt: nowSec });
  }

  // ==================== 4. ZERO-PII SIGNAL INGESTION BRIDGE ====================
  const signalMatch = pathname.match(/^\/v1\/unions\/([^/]+)\/signals$/);
  if (signalMatch && method === "POST") {
    const unionId = safeDecode(signalMatch[1]);
    const ag = ensureAgenticState(store);
    const profile = ag.unionCatalog[unionId];
    if (!profile) return jsonReply(404, { error: "Data Union not found", unionId });
    if (agentKey && !hasAgentScope(agentKey, "write:signals")) {
      return jsonReply(403, { error: "Forbidden: agent key lacks write:signals scope" });
    }

    const validation = validateZeroPiiSignalPayload(parseBody(), unionId);
    if (!validation.ok) {
      if (validation.code === "pii_forbidden") {
        recordKyaEvent(store, actorId, { policyViolations: 1 }, nowSec);
        store.persist();
      }
      return jsonReply(400, {
        error: validation.code,
        message: validation.error,
        ...(validation.field ? { field: validation.field } : {}),
      });
    }

    const sig = validation.signal;
    const cap = sybilLimiter.consume(unionId, sig.publisherId, nowSec * 1000);
    if (!cap.allowed) {
      recordKyaEvent(store, sig.publisherId, { rateLimitHits: 1 }, nowSec);
      store.persist();
      return jsonReply(429, {
        error: "sybil_rate_cap_exceeded",
        message: `Publisher "${sig.publisherId}" exceeded Sybil signal rate cap for union "${unionId}"`,
        resetAt: new Date(cap.resetAtMs).toISOString(),
      });
    }

    const signalId = `sig_${crypto.randomBytes(8).toString("hex")}`;
    if (!ag.signals[unionId]) ag.signals[unionId] = [];
    ag.signals[unionId].push({ ...sig, signalId, receivedAt: nowSec });
    if (ag.signals[unionId].length > 5000) {
      ag.signals[unionId] = ag.signals[unionId].slice(-5000);
    }

    if (!ag.publisherSignalCounts[unionId]) ag.publisherSignalCounts[unionId] = {};
    ag.publisherSignalCounts[unionId][sig.publisherId] =
      (ag.publisherSignalCounts[unionId][sig.publisherId] || 0) + (sig.weight || 1);

    profile.stats.signalCount += sig.weight || 1;
    profile.stats.lastSignalAt = nowSec;
    store.persist();

    return jsonReply(201, {
      accepted: true,
      signalId,
      unionId,
      publisherId: sig.publisherId,
      piiFields: 0,
      remainingInWindow: cap.remaining,
    });
  }

  // ==================== 4A. OPT-IN FAIR TRADE PASSPORT EXTENSION ====================
  if (method === "POST" && pathname === "/v1/passport/signals") {
    const result = ingestPassportSignal({
      store,
      sybilLimiter,
      rawBody: parseBody(),
      nowSec,
    });
    return jsonReply(result.status, result.payload);
  }

  if (method === "POST" && pathname === "/v1/passport/batch-signals") {
    const result = ingestPassportBatchSignals({
      store,
      sybilLimiter,
      rawBody: parseBody(),
      nowSec,
    });
    return jsonReply(result.status, result.payload);
  }

  if (method === "GET" && pathname === "/v1/passport/stats") {
    const wallet = (url.searchParams.get("wallet") || "").trim();
    if (!wallet || wallet.length < 20 || wallet.length > 64) {
      return jsonReply(400, { error: "Valid ?wallet=<solanaOrEvmWallet> query parameter is required" });
    }
    return jsonReply(200, buildPassportContributorStats(store, wallet), {
      "Cache-Control": "no-store",
    });
  }

  if (method === "GET" && pathname === "/v1/passport/witness-bundle") {
    return jsonReply(200, buildLightNodeWitnessBundle(store, nowSec), {
      "Cache-Control": "public, max-age=30, s-maxage=30, stale-while-revalidate=60",
    });
  }

  if (method === "POST" && pathname === "/v1/passport/attest") {
    const result = recordLightNodeAttestation({
      store,
      rawBody: parseBody(),
      nowSec,
    });
    return jsonReply(result.status, result.payload);
  }

  if (method === "GET" && pathname === "/v1/passport/network") {
    return jsonReply(200, buildLightNodeNetworkHealth(store, nowSec), {
      "Cache-Control": "public, max-age=30",
    });
  }

  // ==================== 4A-ZK. HYBRID RAILWAY RISC ZERO + BLS12-381 GROTH16 ====================
  if (method === "GET" && pathname === "/v1/zk/config") {
    const kp = getFtdpGroth16Keypair();
    return jsonReply(
      200,
      {
        zkEngine: "RISC Zero zkVM + Railway BLS12-381 Groth16 (Hybrid)",
        proverMode: "railway-hybrid-self-hosted",
        boundlessRequired: false,
        claimSpec: RISC0_CLAIM_SPEC,
        groth16Selector: RISC0_GROTH16_SELECTOR,
        pairingCurve: "BLS12-381",
        groth16CircuitId: kp.circuitId,
        groth16ProofBytes: 196,
        groth16VerifyingKey: kp.vk,
        pinnedImageId: resolvePinnedImageId(),
        bonsaiConfigured: Boolean(process.env.BONSAI_API_KEY && process.env.BONSAI_API_URL),
        guestCrate: "zk/risc0-union-prover/methods/guest",
      },
      { "Cache-Control": "public, max-age=120" }
    );
  }

  if (method === "POST" && pathname === "/v1/zk/prove-now") {
    if (!requireOperator()) return jsonReply(401, { error: "Unauthorized: operator auth required to trigger ZK epoch proving" });
    const body = (parseBody() || {}) as { force?: boolean };
    const summary = proveAllUnionsEpochGroth16({ store, nowSec, force: Boolean(body.force) });
    return jsonReply(200, {
      ok: true,
      proverMode: "railway-hybrid-self-hosted",
      boundlessRequired: false,
      ...summary,
    });
  }

  if (method === "POST" && pathname === "/v1/zk/receipts") {
    if (!requireOperator()) return jsonReply(401, { error: "Unauthorized: operator auth required to publish ZK receipts" });
    const res = submitVerifiedRisc0Receipt({ store, rawBody: parseBody(), nowSec });
    if (!res.ok) return jsonReply(res.status, { error: res.error, ...(res.code ? { code: res.code } : {}) });
    return jsonReply(201, { accepted: true, receipt: res.receipt });
  }

  const zkReceiptMatch = pathname.match(/^\/v1\/zk\/receipts\/([^/]+)$/);
  if (zkReceiptMatch && method === "GET") {
    const unionId = safeDecode(zkReceiptMatch[1]);
    const bundle = buildLightNodeWitnessBundle(store, nowSec);
    const match = bundle.unions.find((u) => u.unionId === unionId);
    if (!match) return jsonReply(404, { error: "Data Union not found", unionId });
    const ag = ensureAgenticState(store);
    const stored = ag.zkReceipts?.[unionId];
    const kp = getFtdpGroth16Keypair();
    return jsonReply(200, {
      unionId: match.unionId,
      name: match.name,
      consentRoot: match.consentRoot,
      schemaHash: match.schemaHash,
      piiFields: 0,
      proverMode: "railway-hybrid-self-hosted",
      boundlessRequired: false,
      zkClaim: match.zkClaim,
      ...(stored?.groth16Proof
        ? {
            groth16Proof: stored.groth16Proof,
            groth16PublicInputs: stored.groth16PublicInputs,
            verifyingKey: kp.vk,
          }
        : {}),
    });
  }

  // ==================== 4A-LH. LIVING HISTORY APP (ENCRYPTED PERSONAL SESSION VAULT & AI CHAT) ====================
  if (pathname.startsWith("/v1/living-history/")) {
    const syncKeyHeader =
      typeof headers["x-living-history-key"] === "string" ? headers["x-living-history-key"].trim() : undefined;
    const jwtOwner = resolveLivingHistoryOwnerKey(session);
    const syncOwner = !jwtOwner && syncKeyHeader ? authenticateLivingHistorySyncKey(store, syncKeyHeader, nowSec) : null;
    const ownerKey = jwtOwner || syncOwner;

    if (pathname === "/v1/living-history/sync-key" && method === "GET") {
      if (!jwtOwner) return jsonReply(401, { error: "Sign in to your FTDP account to manage your Living History Sync Key" });
      return jsonReply(200, getLivingHistorySyncKeyStatus(store, jwtOwner), { "Cache-Control": "no-store" });
    }

    if (pathname === "/v1/living-history/sync-key" && method === "POST") {
      if (!jwtOwner) return jsonReply(401, { error: "Sign in to your FTDP account to generate a Living History Sync Key" });
      const minted = issueLivingHistorySyncKey(store, jwtOwner, nowSec);
      return jsonReply(201, minted, { "Cache-Control": "no-store" });
    }

    if (pathname === "/v1/living-history/sessions" && method === "POST") {
      if (!ownerKey) {
        return jsonReply(401, {
          error: "Unauthorized: sign in or provide a valid x-living-history-key header to save sessions",
        });
      }
      const res = saveLivingHistorySession({
        store,
        piiCrypto,
        ownerKey,
        rawBody: parseBody(),
        nowSec,
      });
      if (!res.ok) return jsonReply(res.status, { error: res.error });
      return jsonReply(res.status, {
        saved: true,
        session: res.session,
        skippedSensitiveEntries: res.skippedSensitiveEntries,
      });
    }

    if (pathname === "/v1/living-history/sessions" && method === "GET") {
      if (!ownerKey) {
        return jsonReply(401, { error: "Sign in to search your private Living History Vault" });
      }
      const parseTs = (raw: string | null): number | undefined => {
        if (!raw) return undefined;
        const trimmed = raw.trim();
        if (/^\d+$/.test(trimmed)) {
          const n = Number(trimmed);
          return n > 1e12 ? Math.floor(n / 1000) : n;
        }
        const parsed = Date.parse(trimmed);
        return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : undefined;
      };
      const monthsAgoRaw = url.searchParams.get("monthsAgo");
      const monthsAgo = monthsAgoRaw && Number.isFinite(Number(monthsAgoRaw)) ? Number(monthsAgoRaw) : undefined;
      const limitRaw = url.searchParams.get("limit");
      const limit = limitRaw && Number.isFinite(Number(limitRaw)) ? Number(limitRaw) : undefined;

      const data = listLivingHistorySessions({
        store,
        piiCrypto,
        ownerKey,
        q: url.searchParams.get("q") || undefined,
        topic: url.searchParams.get("topic") || undefined,
        fromSec: parseTs(url.searchParams.get("from")),
        toSec: parseTs(url.searchParams.get("to")),
        monthsAgo,
        limit,
        nowSec,
      });
      return jsonReply(200, data, { "Cache-Control": "no-store" });
    }

    if (pathname === "/v1/living-history/sessions" && method === "DELETE") {
      if (!jwtOwner) return jsonReply(401, { error: "Sign in to clear your Living History Vault" });
      const res = deleteLivingHistorySession(store, jwtOwner);
      return jsonReply(200, { deleted: true, deletedCount: res.deletedCount });
    }

    const delSessionMatch = pathname.match(/^\/v1\/living-history\/sessions\/([^/]+)$/);
    if (delSessionMatch && method === "DELETE") {
      if (!jwtOwner) return jsonReply(401, { error: "Sign in to delete a Living History session" });
      const targetId = safeDecode(delSessionMatch[1]);
      const res = deleteLivingHistorySession(store, jwtOwner, targetId);
      if (res.deletedCount === 0) return jsonReply(404, { error: "Session not found" });
      return jsonReply(200, { deleted: true, sessionId: targetId });
    }

    if (pathname === "/v1/living-history/local-chat" && method === "POST") {
      const body = (parseBody() || {}) as Record<string, unknown>;
      const nodeId = typeof body.nodeId === "string" ? body.nodeId.trim().toLowerCase() : "";
      if (ctx.chatLimiter) {
        const cap = ctx.chatLimiter.consume(`lh-local:${nodeId || "anon"}`, nowSec * 1000);
        if (!cap.allowed) {
          return jsonReply(429, {
            error: "chat_rate_limit_exceeded",
            message: "Too many Living History chat requests. Please wait a moment.",
          });
        }
      }
      const chatRes = await handleLocalLivingHistoryChat({
        rawBody: body,
        nowSec,
        env: ctx.chatEnv,
        outboundFetchOpts: ctx.outboundFetchOpts,
      });
      if (!chatRes.ok) return jsonReply(chatRes.status, { error: chatRes.error });
      return jsonReply(200, chatRes.data, { "Cache-Control": "no-store" });
    }

    if (pathname === "/v1/living-history/chat" && method === "POST") {
      if (!ownerKey) return jsonReply(401, { error: "Sign in to chat with your Living History Vault" });
      if (ctx.chatLimiter) {
        const cap = ctx.chatLimiter.consume(`lh:${ownerKey}`, nowSec * 1000);
        if (!cap.allowed) {
          return jsonReply(429, {
            error: "chat_rate_limit_exceeded",
            message: "Too many Living History chat requests. Please wait a moment.",
          });
        }
      }
      const body = (parseBody() || {}) as {
        message?: string;
        sessionId?: string;
        history?: UnionChatTurn[];
        fromSec?: number;
        toSec?: number;
      };
      const chatRes = await handleLivingHistoryChat({
        store,
        piiCrypto,
        ownerKey,
        message: body.message || "",
        sessionId: typeof body.sessionId === "string" ? body.sessionId : undefined,
        history: body.history,
        fromSec: typeof body.fromSec === "number" ? body.fromSec : undefined,
        toSec: typeof body.toSec === "number" ? body.toSec : undefined,
        nowSec,
        env: ctx.chatEnv,
        outboundFetchOpts: ctx.outboundFetchOpts,
      });
      if (!chatRes.ok) return jsonReply(chatRes.status, { error: chatRes.error });
      return jsonReply(200, chatRes.data, { "Cache-Control": "no-store" });
    }
  }

  // ==================== 4B. DATA UNION CONTEXT PACK & DIRECT UNION CHAT ====================
  const contextPackMatch = pathname.match(/^\/v1\/unions\/([^/]+)\/context-pack$/);
  if (contextPackMatch && method === "GET") {
    const unionId = safeDecode(contextPackMatch[1]);
    const pack = buildUnionContextPack(store, unionId, apiBaseUrl, nowSec);
    if (!pack) {
      return jsonReply(404, { error: "Data Union not found", unionId });
    }
    const format = (url.searchParams.get("format") || "all").trim().toLowerCase();
    if (format === "markdown" || format === "md") {
      return {
        status: 200,
        headers: {
          ...baseHeaders,
          "Content-Type": "text/markdown; charset=utf-8",
          "Cache-Control": "public, max-age=60",
        },
        body: pack.formats.markdown,
      };
    }
    return jsonReply(200, pack, {
      "Cache-Control": "public, max-age=60",
    });
  }

  const unionChatMatch = pathname.match(/^\/v1\/unions\/([^/]+)\/chat$/);
  if (unionChatMatch && method === "POST") {
    const unionId = safeDecode(unionChatMatch[1]);
    const xff = typeof headers["x-forwarded-for"] === "string" ? headers["x-forwarded-for"].split(",")[0].trim() : "";
    const rateKey = xff || actorId || "anonymous";
    if (ctx.chatLimiter) {
      const cap = ctx.chatLimiter.consume(rateKey, nowSec * 1000);
      if (!cap.allowed) {
        return jsonReply(429, {
          error: "chat_rate_limit_exceeded",
          message: "Too many Data Union chat requests. Please wait a moment and try again.",
          resetAt: new Date(cap.resetAtMs).toISOString(),
        });
      }
    }
    const body = parseBody() as { message?: string; history?: UnionChatTurn[] };
    const result = await handleUnionChat({
      store,
      unionId,
      message: body?.message || "",
      history: body?.history,
      apiBaseUrl,
      nowSec,
      env: ctx.chatEnv,
      outboundFetchOpts: ctx.outboundFetchOpts,
    });
    if (!result.ok) {
      return jsonReply(result.status, { error: result.error });
    }
    return jsonReply(200, result.data);
  }

  // ==================== 5. CRYPTOGRAPHIC CONSENT & PROVENANCE RECEIPTS ====================
  const receiptMatch = pathname.match(/^\/v1\/receipts\/([^/]+)$/);
  if (receiptMatch && method === "GET") {
    const receiptId = safeDecode(receiptMatch[1]);
    const ag = ensureAgenticState(store);
    const rec = ag.receipts[receiptId];
    if (!rec) return jsonReply(404, { verified: false, error: "Receipt not found", receiptId });
    const check = verifyConsentReceipt(rec, signingSecret);
    return jsonReply(200, {
      verified: check.valid,
      ...(check.reason ? { reason: check.reason } : {}),
      receipt: rec,
    });
  }

  // ==================== 6. STEWARD AGENTS, CEILINGS, LIVE LEDGER & KILL SWITCH ====================
  const stewardRunMatch = pathname.match(/^\/v1\/agents\/stewards\/([^/]+)\/run$/);
  if (stewardRunMatch && method === "POST") {
    const hasPricingRight = Boolean(
      isOperatorAuthorized || (agentKey && hasAgentScope(agentKey, "write:pricing"))
    );
    if (!hasPricingRight) return jsonReply(403, { error: "Forbidden: write:pricing or operator auth required" });
    const unionId = safeDecode(stewardRunMatch[1]);
    const res = await runStewardAgentEpoch({
      store,
      piiCrypto,
      unionId,
      nowSec,
      fetchOpts: ctx.outboundFetchOpts,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, { ok: true, unionId, report: res.report });
  }

  const stewardMatch = pathname.match(/^\/v1\/agents\/stewards\/([^/]+)$/);
  if (stewardMatch && method === "GET") {
    const unionId = safeDecode(stewardMatch[1]);
    const ag = ensureAgenticState(store);
    const profile = ag.unionCatalog[unionId];
    if (!profile) return jsonReply(404, { error: "Data Union not found" });
    const existing = ag.stewards[unionId];
    return jsonReply(200, {
      data: existing
        ? sanitizeStewardForResponse(existing)
        : {
            unionId,
            enabled: false,
            mode: "quant_rules",
            minPriceUsdc: profile.minPriceUsdc,
            maxPriceUsdc: profile.maxPriceUsdc,
            targetQueriesPerHour: 50,
            sybilShareCapPct: 50,
            hasApiKey: false,
          },
    });
  }

  if (stewardMatch && method === "PUT") {
    const hasPricingRight = Boolean(
      isOperatorAuthorized || (agentKey && hasAgentScope(agentKey, "write:pricing"))
    );
    if (!hasPricingRight) return jsonReply(403, { error: "Forbidden: write:pricing or operator auth required" });
    const unionId = safeDecode(stewardMatch[1]);
    const res = await upsertStewardAgentConfig({
      store,
      piiCrypto,
      unionId,
      input: (parseBody() || {}) as Record<string, unknown>,
      nowSec,
      lookupAll: ctx.outboundFetchOpts?.lookupAll,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, { data: res.steward, keyCleared: res.keyCleared });
  }

  if (pathname === "/v1/agents/ceilings" && method === "GET") {
    if (!requireOperator()) return jsonReply(401, { error: "Unauthorized" });
    const ag = ensureAgenticState(store);
    return jsonReply(200, { data: Object.values(ag.tenantCeilings) });
  }

  if (pathname === "/v1/agents/ceilings" && method === "PUT") {
    if (!requireOperator()) return jsonReply(401, { error: "Unauthorized" });
    const body = parseBody() as Record<string, unknown>;
    const tenantId = typeof body.tenantId === "string" && body.tenantId.trim() ? body.tenantId.trim() : "default";
    const dailySpendCeilingUsdc =
      typeof body.dailySpendCeilingUsdc === "number" && body.dailySpendCeilingUsdc >= 0
        ? body.dailySpendCeilingUsdc
        : 25;
    const dailyQueryCeiling =
      typeof body.dailyQueryCeiling === "number" && body.dailyQueryCeiling >= 0
        ? Math.floor(body.dailyQueryCeiling)
        : 5000;
    const ag = ensureAgenticState(store);
    const existing = ag.tenantCeilings[tenantId];
    ag.tenantCeilings[tenantId] = {
      tenantId,
      dailySpendCeilingUsdc,
      dailyQueryCeiling,
      dailyUsage: existing?.dailyUsage || {},
      updatedAt: nowSec,
    };
    store.persist();
    return jsonReply(200, { data: ag.tenantCeilings[tenantId] });
  }

  if (pathname === "/v1/agents/ledger" && method === "GET") {
    const ag = ensureAgenticState(store);
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") || "50")));
    const entries = ag.ledger.slice(-limit).reverse();
    const totals = Object.values(ag.unionCatalog).reduce(
      (acc, u) => {
        acc.queriesCount += u.stats.queriesCount;
        acc.totalUsdc = Number((acc.totalUsdc + u.stats.totalUsdc).toFixed(6));
        acc.publisherShareUsdc = Number((acc.publisherShareUsdc + u.stats.publisherShareUsdc).toFixed(6));
        acc.protocolFeeUsdc = Number((acc.protocolFeeUsdc + u.stats.protocolFeeUsdc).toFixed(6));
        return acc;
      },
      { queriesCount: 0, totalUsdc: 0, publisherShareUsdc: 0, protocolFeeUsdc: 0 }
    );
    return jsonReply(200, {
      killSwitch: ag.killSwitch,
      totals,
      entries,
    });
  }

  if (pathname === "/v1/agents/kill-switch" && method === "GET") {
    const ag = ensureAgenticState(store);
    return jsonReply(200, { data: ag.killSwitch });
  }

  if (pathname === "/v1/agents/kill-switch" && method === "POST") {
    if (!requireOperator()) return jsonReply(401, { error: "Unauthorized" });
    const body = parseBody() as Record<string, unknown>;
    const ag = ensureAgenticState(store);
    const active = typeof body.active === "boolean" ? body.active : !ag.killSwitch.active;
    const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 200) : undefined;
    ag.killSwitch = {
      active,
      ...(reason ? { reason } : {}),
      activatedAt: nowSec,
      activatedBy: actorId,
    };
    appendLedger(store, {
      timestamp: nowSec,
      kind: "kill_switch_toggled",
      actorId,
      summary: active
        ? `EMERGENCY KILL SWITCH ACTIVATED by ${actorId}${reason ? `: ${reason}` : ""}`
        : `Emergency Kill Switch cleared by ${actorId} — autonomous operations resumed`,
    });
    store.persist();
    return jsonReply(200, { data: ag.killSwitch });
  }

  // ==================== 7. KNOW YOUR AGENT (KYA) TRUST SCORES ====================
  const kyaMatch = pathname.match(/^\/v1\/kya\/([^/]+)$/);
  if (kyaMatch && method === "GET") {
    const targetActor = safeDecode(kyaMatch[1]);
    return jsonReply(200, { data: evaluateKyaReputation(store, targetActor, nowSec) });
  }

  // ==================== 8. A2A REQUEST FOR DATA (RFD) DEAL ROOM ====================
  if (pathname === "/v1/a2a/rfds" && method === "GET") {
    const ag = ensureAgenticState(store);
    const statusFilter = url.searchParams.get("status");
    const all = Object.values(ag.rfds).sort((a, b) => b.createdAt - a.createdAt);
    const filtered = statusFilter ? all.filter((r) => r.status === statusFilter) : all;
    return jsonReply(200, { data: filtered });
  }

  if (pathname === "/v1/a2a/rfds" && method === "POST") {
    const body = (parseBody() || {}) as Record<string, unknown>;
    const buyer =
      typeof body.buyerActorId === "string" && body.buyerActorId.trim()
        ? body.buyerActorId.trim()
        : actorId;
    const res = createA2aRfd({ store, buyerActorId: buyer, input: body, nowSec });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(201, { data: res.rfd });
  }

  const rfdQuoteMatch = pathname.match(/^\/v1\/a2a\/rfds\/([^/]+)\/quotes$/);
  if (rfdQuoteMatch && method === "POST") {
    const rfdId = safeDecode(rfdQuoteMatch[1]);
    const body = (parseBody() || {}) as Record<string, unknown>;
    const res = submitA2aRfdQuote({
      store,
      rfdId,
      stewardActorId: typeof body.stewardActorId === "string" ? body.stewardActorId : actorId,
      input: body,
      nowSec,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(201, { data: res.quote });
  }

  const rfdClearMatch = pathname.match(/^\/v1\/a2a\/rfds\/([^/]+)\/clear$/);
  if (rfdClearMatch && method === "POST") {
    const rfdId = safeDecode(rfdClearMatch[1]);
    const body = (parseBody() || {}) as Record<string, unknown>;
    const quoteId = typeof body.quoteId === "string" ? body.quoteId.trim() : "";
    if (!quoteId) return jsonReply(400, { error: "quoteId is required" });
    const res = await clearA2aRfd({
      store,
      rfdId,
      quoteId,
      actorId,
      tenantId: agentKey?.tenantId || actorId,
      nowSec,
      signingSecret,
      webhookFetchOpts: ctx.outboundFetchOpts,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, { cleared: true, data: res.rfd, receipt: res.receipt });
  }

  // ==================== 9. SIGNED HMAC WEBHOOKS ====================
  if (pathname === "/v1/webhooks" && method === "GET") {
    if (!requireOperator()) return jsonReply(401, { error: "Unauthorized" });
    const ag = ensureAgenticState(store);
    const list = Object.values(ag.webhooks).map(({ secret: _s, ...pub }) => ({
      ...pub,
      secretPrefix: `${_s.slice(0, 8)}...`,
    }));
    return jsonReply(200, { data: list });
  }

  if (pathname === "/v1/webhooks" && method === "POST") {
    if (!requireOperator()) return jsonReply(401, { error: "Unauthorized" });
    const body = (parseBody() || {}) as Record<string, unknown>;
    const targetUrl = typeof body.url === "string" ? body.url.trim() : "";
    if (!targetUrl) return jsonReply(400, { error: "url is required" });
    try {
      await assertSafeExternalUrl(targetUrl, ctx.outboundFetchOpts?.lookupAll);
    } catch (err) {
      return jsonReply(400, { error: err instanceof Error ? err.message : "Unsafe webhook URL" });
    }
    const rawEvents = Array.isArray(body.events)
      ? body.events
      : ["union.query_settled", "union.epoch_distributed", "rfd.cleared"];
    const events = rawEvents.filter(
      (e): e is WebhookEventName => typeof e === "string" && VALID_WEBHOOK_EVENTS.has(e as WebhookEventName)
    );
    if (events.length === 0) {
      return jsonReply(400, { error: "At least one valid webhook event is required" });
    }
    const id = `wh_${crypto.randomBytes(8).toString("hex")}`;
    const secret =
      typeof body.secret === "string" && body.secret.trim().length >= 16
        ? body.secret.trim()
        : `whsec_${crypto.randomBytes(24).toString("hex")}`;
    const ag = ensureAgenticState(store);
    ag.webhooks[id] = {
      id,
      url: targetUrl,
      events: Array.from(new Set(events)),
      secret,
      active: true,
      createdAt: nowSec,
    };
    store.persist();
    return jsonReply(201, {
      data: {
        id,
        url: targetUrl,
        events: ag.webhooks[id].events,
        secret,
        active: true,
        createdAt: nowSec,
      },
    });
  }

  const webhookDelMatch = pathname.match(/^\/v1\/webhooks\/([^/]+)$/);
  if (webhookDelMatch && method === "DELETE") {
    if (!requireOperator()) return jsonReply(401, { error: "Unauthorized" });
    const id = safeDecode(webhookDelMatch[1]);
    const ag = ensureAgenticState(store);
    if (!ag.webhooks[id]) return jsonReply(404, { error: "Webhook not found" });
    delete ag.webhooks[id];
    store.persist();
    return jsonReply(200, { deleted: true, id });
  }

  return null;
}
