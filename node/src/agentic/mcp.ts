import crypto from "crypto";
import { FtdpStore } from "../store";
import { PiiEnvelopeCrypto } from "../piiCrypto";
import {
  AgentKeyScope,
  authenticateAgentKey,
  ensureAgenticState,
  evaluateKyaReputation,
  hasAgentScope,
  resolveCanonicalUnionId,
  StoredAgentKey,
} from "./agenticStore";
import { MCP_TOOL_NAMES } from "./discovery";
import { computeSchemaHash, issueConsentReceipt, verifyConsentReceipt } from "./receipts";
import { readContextWithGrant } from "./contextVault";
import { verifyComplianceEpochPublic, verifyConsentProofPublicAsync } from "./complianceProofs";
import { buildFreeUnionSample, verifyModelLineageManifestPublic } from "./marketplace";
import { verifyCapabilityFromApi } from "./accessControl";
import { CapabilityAction } from "@ftdp/sdk";
import {
  buildZeroPiiCohortPayload,
  computeUnionConsentRoot,
  getContributorCountForUnion,
  handleX402UnionQuery,
  listX402Catalog,
  X402PaymentVerifier,
} from "./x402";
import { SafeFetchOptions } from "./ssrfGuard";

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface McpToolDefinition {
  name: (typeof MCP_TOOL_NAMES)[number];
  description: string;
  requiredScope?: AgentKeyScope;
  inputSchema: Record<string, unknown>;
}

export const MCP_TOOL_DEFINITIONS: McpToolDefinition[] = [
  {
    name: "ftdp_whoami",
    description: "Inspect the authenticated FTDP agent key, granted scopes, tenant ID, and daily safety ceilings.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "ftdp_list_unions",
    description: "List all active zero-PII FTDP Data Unions with per-query USDC pricing, contributor counts, and revenue split.",
    requiredScope: "read:catalog",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "ftdp_inspect_union_schema",
    description: "Inspect a Data Union's zero-PII schema, schemaHash, consent root, pricing bounds, and Steward Agent status.",
    requiredScope: "read:catalog",
    inputSchema: {
      type: "object",
      properties: { unionId: { type: "string" } },
      required: ["unionId"],
    },
  },
  {
    name: "ftdp_query_union",
    description:
      "Query a zero-PII Data Union cohort feed via x402 USDC payment proof (or request a fresh HTTP 402 payment challenge if unpaid).",
    requiredScope: "query:union",
    inputSchema: {
      type: "object",
      properties: {
        unionId: { type: "string" },
        topic: { type: "string" },
        region: { type: "string", description: "Optional coarse ISO-2 country or subregion/timezone cohort (e.g. US, US-ET); auto-rolls up below k=20." },
        paymentProof: {
          type: "object",
          properties: {
            nonce: { type: "string" },
            txSignature: { type: "string" },
            attestation: { type: "string" },
          },
        },
      },
      required: ["unionId"],
    },
  },
  {
    name: "ftdp_get_contributor_stats",
    description: "Get contributor publisher counts, signal velocity, Sybil anomaly flags, and USDC earnings split for a Data Union.",
    requiredScope: "read:catalog",
    inputSchema: {
      type: "object",
      properties: { unionId: { type: "string" } },
      required: ["unionId"],
    },
  },
  {
    name: "ftdp_get_kya_reputation",
    description: "Fetch the deterministic 0-100 Know Your Agent (KYA) trust score, tier, discount, and rate limit for an actor.",
    requiredScope: "read:catalog",
    inputSchema: {
      type: "object",
      properties: { actorId: { type: "string" } },
      required: ["actorId"],
    },
  },
  {
    name: "ftdp_list_rfds",
    description: "List Agent-to-Agent (A2A) Request-for-Data (RFD) deals and Steward Agent quotes in the FTDP Deal Room.",
    requiredScope: "read:catalog",
    inputSchema: {
      type: "object",
      properties: { status: { type: "string", enum: ["open", "cleared", "expired", "cancelled"] } },
    },
  },
  {
    name: "ftdp_verify_consent_receipt",
    description: "Cryptographically verify an FTDP_CONSENT_V1 provenance & zero-PII consent receipt by receiptId.",
    requiredScope: "read:catalog",
    inputSchema: {
      type: "object",
      properties: { receiptId: { type: "string" } },
      required: ["receiptId"],
    },
  },
  {
    name: "ftdp_read_user_context",
    description: "Read a user's portable, revocable Living History BYOC context grant (requires valid ftdp_ctx_ token).",
    requiredScope: "read:catalog",
    inputSchema: {
      type: "object",
      properties: {
        contextToken: { type: "string", description: "User-issued ftdp_ctx_... grant token" },
        format: { type: "string", enum: ["json", "markdown"] },
      },
      required: [],
    },
  },
  {
    name: "ftdp_verify_compliance_epoch",
    description: "Verify a GDPR/CCPA/EU AI Act compliance exclusion audit epoch (by epochId) or single timestamped opt-in proof (by consentProofHash).",
    requiredScope: "read:catalog",
    inputSchema: {
      type: "object",
      properties: {
        epochId: { type: "string", description: "Compliance epoch ID (cmp_...)" },
        consentProofHash: { type: "string", description: "0x-prefixed SHA-256 consent proof hash" },
      },
      required: [],
    },
  },
  {
    name: "ftdp_get_union_sample",
    description: "Fetch a free ($0.00) k>=20 zero-PII sample preview, Data Quality/Freshness SLA score (0-100), and USDC subscription plans for a Data Union.",
    requiredScope: "read:catalog",
    inputSchema: {
      type: "object",
      properties: {
        unionId: { type: "string" },
        topic: { type: "string" },
        region: { type: "string", description: "Optional coarse ISO-2 country or subregion/timezone cohort (e.g. US, US-ET); auto-rolls up below k=20." },
      },
      required: ["unionId"],
    },
  },
  {
    name: "ftdp_verify_model_lineage",
    description: "Verify an EU AI Act Article 53 Model Training Lineage Manifest and its BLS12-381 Groth16 zero-PII proof by manifestId.",
    requiredScope: "read:catalog",
    inputSchema: {
      type: "object",
      properties: { manifestId: { type: "string" } },
      required: ["manifestId"],
    },
  },
  {
    name: "ftdp_verify_capability",
    description: "Verify a portable Ed25519 capability / UCAN delegation chain locally against trusted issuers, read quota, and Solana Force-Revoke.",
    requiredScope: "read:catalog",
    inputSchema: {
      type: "object",
      properties: {
        token: { type: "string" },
        expectedResource: { type: "string" },
        requiredAction: { type: "string" },
        requestedTopic: { type: "string" },
      },
      required: ["token"],
    },
  },
];

function jsonRpcOk(id: string | number | null, result: unknown) {
  return { status: 200, body: { jsonrpc: "2.0", id, result } };
}

function jsonRpcErr(id: string | number | null, code: number, message: string, httpStatus = 200, data?: unknown) {
  return {
    status: httpStatus,
    body: {
      jsonrpc: "2.0",
      id,
      error: { code, message, ...(data !== undefined ? { data } : {}) },
    },
  };
}

export function buildMcpGetDescriptor(apiBaseUrl: string) {
  const cleanApi = apiBaseUrl.replace(/\/+$/, "");
  return {
    protocol: "mcp",
    protocolVersion: "2025-03-26",
    transport: "streamable-http",
    endpoint: `${cleanApi}/mcp`,
    serverInfo: {
      name: "ftdp-remote-mcp",
      version: "2.0.0",
    },
    authentication: {
      required: true,
      scheme: "scoped-agent-key",
      prefix: "ftdp_agt_",
      headers: ["Authorization: Bearer ftdp_agt_...", "x-ftdp-agent-key: ftdp_agt_..."],
    },
    tools: MCP_TOOL_DEFINITIONS.map((t) => ({
      name: t.name,
      description: t.description,
      requiredScope: t.requiredScope || null,
    })),
  };
}

export async function handleMcpPost(params: {
  store: FtdpStore;
  piiCrypto?: PiiEnvelopeCrypto;
  headers: Record<string, string | string[] | undefined>;
  body: unknown;
  nowSec: number;
  signingSecret: string;
  paymentVerifier?: X402PaymentVerifier;
  webhookFetchOpts?: Pick<SafeFetchOptions, "lookupAll" | "fetchImpl" | "timeoutMs">;
  antiReconstructionStrict?: boolean;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const { store, piiCrypto, headers, body, nowSec, signingSecret } = params;
  const req = (body && typeof body === "object" ? body : {}) as JsonRpcRequest;
  const rpcId = req.id !== undefined ? req.id : null;

  if (req.jsonrpc !== "2.0" || typeof req.method !== "string") {
    return jsonRpcErr(rpcId, -32600, "Invalid JSON-RPC 2.0 request", 400);
  }

  // Require valid scoped `ftdp_agt_...` key on all MCP tool executions & authenticated RPCs
  const agentKey: StoredAgentKey | null = authenticateAgentKey(store, headers, nowSec);
  if (!agentKey) {
    return jsonRpcErr(
      rpcId,
      -32001,
      "Unauthorized: provide a valid scoped FTDP agent key (ftdp_agt_...) via Authorization Bearer or x-ftdp-agent-key",
      401
    );
  }

  if (req.method === "initialize") {
    return jsonRpcOk(rpcId, {
      protocolVersion: "2025-03-26",
      capabilities: {
        tools: { listChanged: false },
      },
      serverInfo: {
        name: "ftdp-remote-mcp",
        version: "2.0.0",
      },
    });
  }

  if (req.method === "notifications/initialized" || req.method === "ping") {
    return jsonRpcOk(rpcId, { ok: true, timestamp: nowSec });
  }

  if (req.method === "tools/list") {
    return jsonRpcOk(rpcId, {
      tools: MCP_TOOL_DEFINITIONS.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
      })),
    });
  }

  if (req.method === "tools/call") {
    const toolName = typeof req.params?.name === "string" ? req.params.name : "";
    const args = (req.params?.arguments && typeof req.params.arguments === "object"
      ? req.params.arguments
      : {}) as Record<string, unknown>;

    const toolDef = MCP_TOOL_DEFINITIONS.find((t) => t.name === toolName);
    if (!toolDef) {
      return jsonRpcErr(rpcId, -32601, `Unknown MCP tool "${toolName}"`, 404);
    }
    if (toolDef.requiredScope && !hasAgentScope(agentKey, toolDef.requiredScope)) {
      return jsonRpcErr(
        rpcId,
        -32003,
        `Forbidden: agent key lacks required scope "${toolDef.requiredScope}"`,
        403,
        { grantedScopes: agentKey.scopes, requiredScope: toolDef.requiredScope }
      );
    }

    const ag = ensureAgenticState(store);
    const wrapToolResult = (payload: unknown, isError = false) =>
      jsonRpcOk(rpcId, {
        content: [{ type: "text", text: JSON.stringify(payload) }],
        structuredContent: payload,
        isError,
      });

    switch (toolDef.name) {
      case "ftdp_whoami": {
        return wrapToolResult({
          keyId: agentKey.id,
          name: agentKey.name,
          keyPrefix: agentKey.keyPrefix,
          scopes: agentKey.scopes,
          tenantId: agentKey.tenantId,
          dailySpendCeilingUsdc: agentKey.dailySpendCeilingUsdc,
          dailyQueryCeiling: agentKey.dailyQueryCeiling,
          killSwitchActive: ag.killSwitch.active,
        });
      }

      case "ftdp_list_unions": {
        return wrapToolResult({ unions: listX402Catalog(store) });
      }

      case "ftdp_inspect_union_schema": {
        const rawUnionId = typeof args.unionId === "string" ? args.unionId.trim() : "";
        const unionId = resolveCanonicalUnionId(rawUnionId);
        const u = Object.hasOwn(ag.unionCatalog, unionId) ? ag.unionCatalog[unionId] : undefined;
        if (!u) return wrapToolResult({ error: "Data Union not found", unionId: rawUnionId }, true);
        return wrapToolResult({
          unionId: u.id,
          name: u.name,
          category: u.category,
          pricePerQueryUsdc: u.pricePerQueryUsdc,
          minPriceUsdc: u.minPriceUsdc,
          maxPriceUsdc: u.maxPriceUsdc,
          zeroPiiGuaranteed: true,
          piiFields: 0,
          schema: u.schema,
          schemaHash: computeSchemaHash(u.schema),
          consentRoot: computeUnionConsentRoot(store, unionId),
          contributorCount: getContributorCountForUnion(store, unionId),
          stewardEnabled: Boolean(Object.hasOwn(ag.stewards, unionId) && ag.stewards[unionId]?.enabled),
        });
      }

      case "ftdp_query_union": {
        const unionId = typeof args.unionId === "string" ? args.unionId.trim() : "";
        const topic = typeof args.topic === "string" ? args.topic.trim() : undefined;
        const region = typeof args.region === "string" ? args.region.trim() : undefined;
        const paymentProofObj =
          args.paymentProof && typeof args.paymentProof === "object"
            ? JSON.stringify(args.paymentProof)
            : undefined;
        const res = await handleX402UnionQuery({
          store,
          unionId,
          topicFilter: topic,
          regionFilter: region,
          headers: paymentProofObj ? { "x-payment": paymentProofObj } : {},
          agentKey,
          actorId: agentKey.tenantId || agentKey.id,
          nowSec,
          signingSecret,
          piiCrypto,
          paymentVerifier: params.paymentVerifier,
          webhookFetchOpts: params.webhookFetchOpts,
          antiReconstructionStrict: params.antiReconstructionStrict,
        });
        return wrapToolResult(
          {
            httpStatus: res.status,
            ...(res.extraHeaders ? { headers: res.extraHeaders } : {}),
            ...res.body,
          },
          res.status >= 400 && res.status !== 402
        );
      }

      case "ftdp_get_contributor_stats": {
        const rawUnionId = typeof args.unionId === "string" ? args.unionId.trim() : "";
        const unionId = resolveCanonicalUnionId(rawUnionId);
        const u = Object.hasOwn(ag.unionCatalog, unionId) ? ag.unionCatalog[unionId] : undefined;
        if (!u) return wrapToolResult({ error: "Data Union not found", unionId: rawUnionId }, true);
        const pubMap = Object.hasOwn(ag.publisherSignalCounts, unionId) ? ag.publisherSignalCounts[unionId] || {} : {};
        const totalPubSignals = Object.values(pubMap).reduce((a, b) => a + b, 0);
        const canViewBreakdown = hasAgentScope(agentKey, "manage:union");
        const cohort = buildZeroPiiCohortPayload(store, unionId, undefined, {
          nowSec,
          antiReconstructionStrict: params.antiReconstructionStrict,
        });
        if (!canViewBreakdown) {
          const shareValues = Object.values(pubMap).map((c) => (totalPubSignals > 0 ? (c / totalPubSignals) * 100 : 0));
          const maxSharePct = shareValues.length > 0 ? Number(Math.max(...shareValues).toFixed(1)) : 0;
          const bucketCounts = { under1Pct: 0, pct1To10: 0, pct10To50: 0, over50Pct: 0 };
          for (const pct of shareValues) {
            if (pct < 1) bucketCounts.under1Pct += 1;
            else if (pct < 10) bucketCounts.pct1To10 += 1;
            else if (pct <= 50) bucketCounts.pct10To50 += 1;
            else bucketCounts.over50Pct += 1;
          }
          return wrapToolResult({
            unionId,
            contributorCount: cohort.contributorCount,
            totalConsentedSignals: cohort.totalConsentedSignals,
            splitBps: u.splitBps,
            revenueStats: u.stats,
            contributorBreakdownRestricted: true,
            distributionBuckets: bucketCounts,
            maxSharePct,
          });
        }
        const contributors = Object.entries(pubMap)
          .sort((a, b) => b[1] - a[1])
          .map(([publisherId, signalCount]) => ({
            publisherId,
            signalCount,
            sharePct: totalPubSignals > 0 ? Number(((signalCount / totalPubSignals) * 100).toFixed(2)) : 0,
          }));
        const stewardEntry = Object.hasOwn(ag.stewards, unionId) ? ag.stewards[unionId] : undefined;
        return wrapToolResult({
          unionId,
          contributorCount: cohort.contributorCount,
          totalConsentedSignals: cohort.totalConsentedSignals,
          splitBps: u.splitBps,
          revenueStats: u.stats,
          contributors,
          flaggedSybilPublishers: stewardEntry?.lastEpochReport?.flaggedSybilPublishers || [],
        });
      }

      case "ftdp_get_kya_reputation": {
        const actorId = typeof args.actorId === "string" ? args.actorId.trim() : agentKey.tenantId;
        const kya = evaluateKyaReputation(store, actorId, nowSec);
        const isSelf = actorId === agentKey.tenantId || actorId === agentKey.id;
        if (isSelf || hasAgentScope(agentKey, "manage:union")) {
          return wrapToolResult(kya);
        }
        return wrapToolResult({
          actorId: `actor_${crypto.createHash("sha256").update(String(actorId || "")).digest("hex").slice(0, 8)}`,
          score: kya.score,
          tier: kya.tier,
          discountPct: kya.discountPct,
          rateLimitPerMinute: kya.rateLimitPerMinute,
          metricsRedacted: true,
        });
      }

      case "ftdp_list_rfds": {
        const statusFilter = typeof args.status === "string" ? args.status : "";
        const pseudoActor = (id: string) =>
          `actor_${crypto.createHash("sha256").update(String(id || "")).digest("hex").slice(0, 8)}`;
        const all = Object.values(ag.rfds);
        const filtered = (statusFilter ? all.filter((r) => r.status === statusFilter) : all).map((r) => ({
          ...r,
          buyerActorId: pseudoActor(r.buyerActorId),
          quotes: r.quotes.map((q) => ({
            ...q,
            stewardActorId: pseudoActor(q.stewardActorId),
          })),
        }));
        return wrapToolResult({ rfds: filtered });
      }

      case "ftdp_verify_consent_receipt": {
        const receiptId = typeof args.receiptId === "string" ? args.receiptId.trim() : "";
        const rec = Object.hasOwn(ag.receipts, receiptId) ? ag.receipts[receiptId] : undefined;
        if (!rec) return wrapToolResult({ verified: false, error: "Receipt not found", receiptId }, true);
        const check = verifyConsentReceipt(rec, signingSecret);
        return wrapToolResult({ verified: check.valid, ...(check.reason ? { reason: check.reason } : {}), receipt: rec });
      }

      case "ftdp_read_user_context": {
        if (!piiCrypto) {
          return wrapToolResult({ error: "Vault decryption unavailable on this node" }, true);
        }
        const headerToken =
          typeof headers["x-ftdp-context-token"] === "string" ? headers["x-ftdp-context-token"].trim() : "";
        const rawToken =
          (typeof args.contextToken === "string" && args.contextToken.trim()) || headerToken;
        const fmt = args.format === "markdown" ? "markdown" : "json";
        const ctxRes = readContextWithGrant({
          store,
          piiCrypto,
          rawToken,
          format: fmt,
          nowSec,
        });
        if (!ctxRes.ok) {
          return wrapToolResult({ error: ctxRes.error, status: ctxRes.status }, true);
        }
        return wrapToolResult(ctxRes.payload);
      }

      case "ftdp_verify_compliance_epoch": {
        const epochId = typeof args.epochId === "string" ? args.epochId.trim() : "";
        const consentProofHash = typeof args.consentProofHash === "string" ? args.consentProofHash.trim() : "";
        if (epochId) {
          const check = verifyComplianceEpochPublic(store, epochId);
          if (!check.ok) return wrapToolResult({ error: check.error, status: check.status }, true);
          return wrapToolResult(check.result);
        }
        if (consentProofHash) {
          const check = await verifyConsentProofPublicAsync(store, consentProofHash);
          if (!check.ok) return wrapToolResult({ error: check.error, status: check.status }, true);
          return wrapToolResult(check.result);
        }
        return wrapToolResult({ error: "Provide either epochId or consentProofHash" }, true);
      }

      case "ftdp_get_union_sample": {
        const unionId = typeof args.unionId === "string" ? args.unionId.trim() : "";
        const topic = typeof args.topic === "string" ? args.topic.trim() : undefined;
        const region = typeof args.region === "string" ? args.region.trim() : undefined;
        const sampleRes = buildFreeUnionSample({
          store,
          unionId,
          topicFilter: topic,
          regionFilter: region,
          buyerKey: agentKey.tenantId || agentKey.id,
          nowSec,
        });
        if (!sampleRes.ok) return wrapToolResult({ error: sampleRes.error, status: sampleRes.status }, true);
        return wrapToolResult(sampleRes.sample);
      }

      case "ftdp_verify_model_lineage": {
        const manifestId = typeof args.manifestId === "string" ? args.manifestId.trim() : "";
        const res = verifyModelLineageManifestPublic(store, manifestId);
        if (!res.ok) return wrapToolResult({ error: res.error, status: res.status }, true);
        return wrapToolResult(res.result);
      }

      case "ftdp_verify_capability": {
        const token = typeof args.token === "string" ? args.token.trim() : "";
        const expectedResource = typeof args.expectedResource === "string" ? args.expectedResource.trim() : undefined;
        const requiredAction =
          typeof args.requiredAction === "string" ? (args.requiredAction.trim() as CapabilityAction) : undefined;
        const requestedTopic = typeof args.requestedTopic === "string" ? args.requestedTopic.trim() : undefined;
        const res = verifyCapabilityFromApi({
          store,
          signingSecret,
          token,
          expectedResource,
          requiredAction,
          requestedTopic,
          nowSec,
        });
        return wrapToolResult(res, !res.valid);
      }
    }
  }

  return jsonRpcErr(rpcId, -32601, `Unsupported MCP method "${req.method}"`, 400);
}

// Re-export helper so callers can issue MCP receipts consistently if needed
export { issueConsentReceipt };
