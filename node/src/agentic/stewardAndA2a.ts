import crypto from "crypto";
import { ethers } from "ethers";
import { ETH_MAINNET_USDC_ADDRESS } from "@ftdp/sdk";
import { FtdpStore } from "../store";
import { PiiEnvelopeCrypto } from "../piiCrypto";
import {
  A2aRfdRecord,
  appendLedger,
  checkAndConsumeTenantCeiling,
  ensureAgenticState,
  evaluateKyaReputation,
  pruneAgenticMap,
  recordKyaEvent,
  resolveCanonicalUnionId,
  resolvePrimaryTreasuryRecipient,
  RfdQuote,
  StewardAgentConfig,
} from "./agenticStore";
import { scanForRawPii } from "./piiGuard";
import { computeSchemaHash, issueConsentReceipt } from "./receipts";
import { assertSafeExternalUrl, safeOutboundFetch, SafeFetchOptions } from "./ssrfGuard";
import { emitSignedWebhookEvent } from "./webhooks";
import { computeUnionConsentRoot, getContributorCountForUnion } from "./x402";

const BYO_LLM_PROVIDER_BASE_URLS: Record<string, string> = {
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com/v1",
  google: "https://generativelanguage.googleapis.com/v1beta",
  openrouter: "https://openrouter.ai/api/v1",
  groq: "https://api.groq.com/openai/v1",
};

export function sanitizeStewardForResponse(cfg: StewardAgentConfig) {
  const { encryptedApiKey: _enc, kmsKeyVersion: _kv, ...publicCfg } = cfg;
  return {
    ...publicCfg,
    hasApiKey: Boolean(cfg.encryptedApiKey),
  };
}

/**
 * Configures a Data Union Steward Agent.
 * Security invariants:
 * - Encrypts BYO LLM API keys with AES-256-GCM bound to `steward:<unionId>` AAD (never plaintext at rest).
 * - Validates custom `baseUrl` with strict SSRF + DNS checks (`assertSafeExternalUrl`).
 * - AUTOMATICALLY CLEARS stored `encryptedApiKey` whenever `provider` or `baseUrl` changes
 *   so a modified endpoint can never exfiltrate a previously saved secret key.
 */
export async function upsertStewardAgentConfig(params: {
  store: FtdpStore;
  piiCrypto: PiiEnvelopeCrypto;
  unionId: string;
  input: Record<string, unknown>;
  nowSec: number;
  lookupAll?: SafeFetchOptions["lookupAll"];
}): Promise<{ ok: true; steward: ReturnType<typeof sanitizeStewardForResponse>; keyCleared: boolean } | { ok: false; status: number; error: string }> {
  const { store, piiCrypto, unionId, input, nowSec, lookupAll } = params;
  const ag = ensureAgenticState(store);
  const profile = ag.unionCatalog[unionId];
  if (!profile) return { ok: false, status: 404, error: `Data Union "${unionId}" not found` };

  const existing = ag.stewards[unionId];
  const mode =
    input.mode === "byo_llm"
      ? "byo_llm"
      : input.mode === "quant_rules"
      ? "quant_rules"
      : existing?.mode || "quant_rules";
  const enabled = typeof input.enabled === "boolean" ? input.enabled : existing?.enabled ?? true;

  if (typeof input.apiKey === "string" && input.apiKey.trim().length > 0 && mode !== "byo_llm") {
    return { ok: false, status: 400, error: "apiKey can only be configured when mode is 'byo_llm'" };
  }

  if (input.minPriceUsdc !== undefined) {
    if (typeof input.minPriceUsdc !== "number" || !Number.isFinite(input.minPriceUsdc) || input.minPriceUsdc < 0.05 || input.minPriceUsdc > 10_000) {
      return { ok: false, status: 400, error: "minPriceUsdc must be a finite number between 0.05 and 10,000 USDC" };
    }
  }
  const minPriceUsdc =
    typeof input.minPriceUsdc === "number" ? Number(input.minPriceUsdc.toFixed(6)) : existing?.minPriceUsdc ?? profile.minPriceUsdc;

  if (input.maxPriceUsdc !== undefined) {
    if (typeof input.maxPriceUsdc !== "number" || !Number.isFinite(input.maxPriceUsdc) || input.maxPriceUsdc < minPriceUsdc || input.maxPriceUsdc > 10_000) {
      return { ok: false, status: 400, error: "maxPriceUsdc must be a finite number between minPriceUsdc and 10,000 USDC" };
    }
  }
  const maxPriceUsdc =
    typeof input.maxPriceUsdc === "number" ? Number(input.maxPriceUsdc.toFixed(6)) : Math.max(minPriceUsdc, existing?.maxPriceUsdc ?? profile.maxPriceUsdc);

  if (input.targetQueriesPerHour !== undefined) {
    if (
      typeof input.targetQueriesPerHour !== "number" ||
      !Number.isFinite(input.targetQueriesPerHour) ||
      input.targetQueriesPerHour < 1 ||
      input.targetQueriesPerHour > 100_000
    ) {
      return { ok: false, status: 400, error: "targetQueriesPerHour must be a finite number between 1 and 100,000" };
    }
  }
  const targetQueriesPerHour =
    typeof input.targetQueriesPerHour === "number"
      ? Math.floor(input.targetQueriesPerHour)
      : existing?.targetQueriesPerHour ?? 50;

  if (input.sybilShareCapPct !== undefined) {
    if (
      typeof input.sybilShareCapPct !== "number" ||
      !Number.isFinite(input.sybilShareCapPct) ||
      input.sybilShareCapPct < 10 ||
      input.sybilShareCapPct > 100
    ) {
      return { ok: false, status: 400, error: "sybilShareCapPct must be a finite number between 10 and 100" };
    }
  }
  const sybilShareCapPct =
    typeof input.sybilShareCapPct === "number" ? input.sybilShareCapPct : existing?.sybilShareCapPct ?? 50;

  let provider = typeof input.provider === "string" ? input.provider.trim().toLowerCase() : existing?.provider;
  let model = typeof input.model === "string" ? input.model.trim() : existing?.model;
  let baseUrl = typeof input.baseUrl === "string" ? input.baseUrl.trim() : existing?.baseUrl;

  if (mode === "byo_llm") {
    if (!provider) provider = "openai";
    if (!baseUrl && BYO_LLM_PROVIDER_BASE_URLS[provider]) {
      baseUrl = BYO_LLM_PROVIDER_BASE_URLS[provider];
    }
    if (!baseUrl) {
      return { ok: false, status: 400, error: "BYO LLM mode requires a valid HTTPS baseUrl" };
    }
    try {
      await assertSafeExternalUrl(baseUrl, lookupAll);
    } catch (err) {
      return { ok: false, status: 400, error: err instanceof Error ? err.message : "Unsafe baseUrl rejected" };
    }
  }

  let encryptedApiKey = existing?.encryptedApiKey;
  let kmsKeyVersion = existing?.kmsKeyVersion;
  let keyCleared = false;

  // SECURITY INVARIANT: clear stored key if provider, baseUrl, or mode changed (prevents key exfiltration)
  const providerChanged = (existing?.provider ?? "") !== (provider ?? "");
  const baseUrlChanged = (existing?.baseUrl ?? "") !== (baseUrl ?? "");
  const modeChanged = Boolean(existing && existing.mode !== mode);
  if (
    existing?.encryptedApiKey &&
    (providerChanged || baseUrlChanged || modeChanged || mode !== "byo_llm" || input.clearApiKey === true)
  ) {
    encryptedApiKey = undefined;
    kmsKeyVersion = undefined;
    keyCleared = true;
  }

  // Encrypt newly supplied BYO LLM key (only if explicitly supplied in THIS request in byo_llm mode)
  if (mode === "byo_llm" && typeof input.apiKey === "string" && input.apiKey.trim().length > 0) {
    const enc = piiCrypto.encrypt(`steward:${unionId}`, { apiKey: input.apiKey.trim() });
    encryptedApiKey = enc.piiCiphertext;
    kmsKeyVersion = enc.kmsKeyVersion;
    keyCleared = false;
  }

  const next: StewardAgentConfig = {
    unionId,
    enabled,
    mode,
    minPriceUsdc,
    maxPriceUsdc,
    targetQueriesPerHour,
    sybilShareCapPct,
    ...(provider ? { provider } : {}),
    ...(model ? { model } : {}),
    ...(baseUrl ? { baseUrl } : {}),
    ...(encryptedApiKey ? { encryptedApiKey, kmsKeyVersion } : {}),
    hasApiKey: Boolean(encryptedApiKey),
    updatedAt: nowSec,
    ...(existing?.lastRunAt ? { lastRunAt: existing.lastRunAt } : {}),
    ...(existing?.lastEpochReport ? { lastEpochReport: existing.lastEpochReport } : {}),
  };

  profile.minPriceUsdc = minPriceUsdc;
  profile.maxPriceUsdc = maxPriceUsdc;
  ag.stewards[unionId] = next;
  store.persist();

  return { ok: true, steward: sanitizeStewardForResponse(next), keyCleared };
}

/**
 * Runs a Steward Agent epoch:
 * 1. Respects the 1-click Emergency Kill Switch.
 * 2. Detects Sybil / anomalous contributors exceeding `sybilShareCapPct`.
 * 3. Dynamically adjusts per-query USDC pricing within `[minPriceUsdc, maxPriceUsdc]`
 *    via built-in quant rules or SSRF-guarded BYO LLM recommendation.
 * 4. Publishes epoch payout report, appends to Live Ledger, and emits `union.epoch_distributed` HMAC webhook.
 */
export async function runStewardAgentEpoch(params: {
  store: FtdpStore;
  piiCrypto: PiiEnvelopeCrypto;
  unionId: string;
  nowSec: number;
  fetchOpts?: Pick<SafeFetchOptions, "lookupAll" | "fetchImpl" | "timeoutMs">;
}): Promise<{ ok: true; report: NonNullable<StewardAgentConfig["lastEpochReport"]> } | { ok: false; status: number; error: string }> {
  const { store, piiCrypto, unionId, nowSec, fetchOpts } = params;
  const ag = ensureAgenticState(store);
  if (ag.killSwitch.active) {
    return {
      ok: false,
      status: 503,
      error: "agentic_kill_switch_active: Steward Agent autonomous actions are frozen by kill switch",
    };
  }
  const profile = ag.unionCatalog[unionId];
  if (!profile) return { ok: false, status: 404, error: `Data Union "${unionId}" not found` };

  const cfg: StewardAgentConfig = ag.stewards[unionId] || {
    unionId,
    enabled: true,
    mode: "quant_rules",
    minPriceUsdc: profile.minPriceUsdc,
    maxPriceUsdc: profile.maxPriceUsdc,
    targetQueriesPerHour: 50,
    sybilShareCapPct: 50,
    hasApiKey: false,
    updatedAt: nowSec,
  };
  if (!cfg.enabled) {
    return { ok: false, status: 409, error: "Steward Agent is disabled for this Data Union" };
  }

  // 1. Sybil anomaly detection across publisher signal contributions
  const pubCounts = ag.publisherSignalCounts[unionId] || {};
  const pubEntries = Object.entries(pubCounts);
  const totalPubSignals = pubEntries.reduce((acc, [, c]) => acc + c, 0);
  const flaggedSybilPublishers: string[] = [];
  if (pubEntries.length >= 2 && totalPubSignals >= 5) {
    for (const [pubId, cnt] of pubEntries) {
      const sharePct = (cnt / totalPubSignals) * 100;
      if (sharePct > cfg.sybilShareCapPct) {
        flaggedSybilPublishers.push(pubId);
      }
    }
  }

  // 2. Dynamic pricing recommendation (quant rules baseline, optional BYO LLM clamped strictly to bounds)
  const previousPriceUsdc = profile.pricePerQueryUsdc;
  const demandRatio = profile.stats.queriesCount / Math.max(1, cfg.targetQueriesPerHour);
  let proposedPrice = previousPriceUsdc;
  let reason = "Quant rules: steady demand within target band";

  if (demandRatio > 1.2) {
    proposedPrice = previousPriceUsdc * 1.15;
    reason = `Quant rules: high query demand (${profile.stats.queriesCount} vs target ${cfg.targetQueriesPerHour}) -> +15%`;
  } else if (demandRatio < 0.25 && profile.stats.signalCount > 0) {
    proposedPrice = previousPriceUsdc * 0.92;
    reason = `Quant rules: stimulating buyer discovery (${profile.stats.queriesCount} queries) -> -8%`;
  }

  if (cfg.mode === "byo_llm" && cfg.baseUrl && cfg.encryptedApiKey) {
    try {
      const dec = piiCrypto.decrypt(`steward:${unionId}`, cfg.encryptedApiKey, cfg.kmsKeyVersion);
      const apiKey = typeof dec.apiKey === "string" ? dec.apiKey : "";
      if (apiKey) {
        const targetUrl = `${cfg.baseUrl.replace(/\/+$/, "")}/chat/completions`;
        const llmRes = await safeOutboundFetch(targetUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model: cfg.model || "gpt-4o-mini",
            temperature: 0,
            messages: [
              {
                role: "system",
                content: `You are an FTDP Data Union pricing steward. Reply with JSON {"priceUsdc": number, "reason": string} strictly within [${cfg.minPriceUsdc}, ${cfg.maxPriceUsdc}].`,
              },
              {
                role: "user",
                content: JSON.stringify({
                  unionId,
                  currentPriceUsdc: previousPriceUsdc,
                  queriesCount: profile.stats.queriesCount,
                  signalCount: profile.stats.signalCount,
                  flaggedSybilCount: flaggedSybilPublishers.length,
                }),
              },
            ],
          }),
          timeoutMs: fetchOpts?.timeoutMs ?? 6000,
          lookupAll: fetchOpts?.lookupAll,
          fetchImpl: fetchOpts?.fetchImpl,
        });
        if (llmRes.ok) {
          const llmJson = (await llmRes.json()) as {
            choices?: Array<{ message?: { content?: string } }>;
            priceUsdc?: number;
            reason?: string;
          };
          let suggestion: { priceUsdc?: number; reason?: string } = llmJson;
          const content = llmJson?.choices?.[0]?.message?.content;
          if (typeof content === "string") {
            try {
              suggestion = JSON.parse(content) as { priceUsdc?: number; reason?: string };
            } catch {
              // Fall back cleanly to quant rules if model returned non-JSON
            }
          }
          if (typeof suggestion.priceUsdc === "number" && Number.isFinite(suggestion.priceUsdc)) {
            proposedPrice = suggestion.priceUsdc;
            reason = `BYO LLM (${cfg.provider || "custom"}): ${suggestion.reason || "dynamic pricing adjustment"}`;
          }
        }
      }
    } catch {
      // Fail-safe fallback to deterministic quant rules on external LLM failure
      reason = `${reason} (BYO LLM unreachable; quant fallback applied)`;
    }
  }

  // Strictly clamp within operator safety ceiling & floor
  const newPriceUsdc = Number(
    Math.min(cfg.maxPriceUsdc, Math.max(cfg.minPriceUsdc, proposedPrice)).toFixed(6)
  );
  profile.pricePerQueryUsdc = newPriceUsdc;

  const epochId = `ep_${crypto.randomBytes(6).toString("hex")}`;
  const report = {
    epochId,
    timestamp: nowSec,
    previousPriceUsdc,
    newPriceUsdc,
    reason,
    flaggedSybilPublishers,
    totalRevenueUsdc: profile.stats.totalUsdc,
    publisherShareUsdc: profile.stats.publisherShareUsdc,
    protocolFeeUsdc: profile.stats.protocolFeeUsdc,
  };

  cfg.lastRunAt = nowSec;
  cfg.lastEpochReport = report;
  ag.stewards[unionId] = cfg;

  appendLedger(store, {
    timestamp: nowSec,
    kind: newPriceUsdc !== previousPriceUsdc ? "steward_reprice" : "epoch_distributed",
    unionId,
    actorId: `steward:${unionId}`,
    amountUsdc: profile.stats.totalUsdc,
    publisherShareUsdc: profile.stats.publisherShareUsdc,
    protocolFeeUsdc: profile.stats.protocolFeeUsdc,
    summary: `Steward epoch ${epochId}: price $${previousPriceUsdc} -> $${newPriceUsdc} USDC (${flaggedSybilPublishers.length} Sybil flags)`,
  });
  store.persist();

  await emitSignedWebhookEvent(
    store,
    "union.epoch_distributed",
    {
      unionId,
      epochId,
      previousPriceUsdc,
      newPriceUsdc,
      flaggedSybilPublishers,
      totalRevenueUsdc: profile.stats.totalUsdc,
      publisherShareUsdc: profile.stats.publisherShareUsdc,
      protocolFeeUsdc: profile.stats.protocolFeeUsdc,
    },
    nowSec,
    fetchOpts,
    piiCrypto
  );

  return { ok: true, report };
}

const MAX_RFDS = 500;
const MAX_QUOTES_PER_RFD = 50;
const MAX_RECEIPTS = 5_000;
const MAX_MARKET_OFFERS = 500;

/**
 * Validates A2A RFD fields strictly without mutating escrow/payment state.
 */
export function validateA2aRfdInput(
  input: Record<string, unknown>
):
  | {
      ok: true;
      topic: string;
      minContributorSites: number;
      budgetUsdc: number;
      durationSec: number;
      schema: Record<string, string>;
    }
  | { ok: false; status: number; error: string; policyViolation?: boolean } {
  const topic = typeof input.topic === "string" ? input.topic.trim() : "";
  if (!topic || topic.length > 96) {
    return { ok: false, status: 400, error: "topic (1-96 chars) is required" };
  }
  const topicPii = scanForRawPii({ label: topic }, "rfd.topic");
  if (topicPii) {
    return { ok: false, status: 400, error: `pii_forbidden: topic rejected (${topicPii.reason})` };
  }
  if (typeof input.vertical === "string" && input.vertical.trim()) {
    const verticalPii = scanForRawPii({ label: input.vertical.trim() }, "rfd.vertical");
    if (verticalPii) {
      return { ok: false, status: 400, error: `pii_forbidden: vertical rejected (${verticalPii.reason})` };
    }
  }
  const minContributorSites =
    typeof input.minContributorSites === "number" && Number.isFinite(input.minContributorSites) && input.minContributorSites >= 1
      ? Math.min(10_000, Math.floor(input.minContributorSites))
      : 1;
  const budgetUsdc =
    typeof input.budgetUsdc === "number" && Number.isFinite(input.budgetUsdc) && input.budgetUsdc > 0
      ? Number(input.budgetUsdc.toFixed(6))
      : 0;
  if (budgetUsdc <= 0 || budgetUsdc > 1_000_000) {
    return { ok: false, status: 400, error: "budgetUsdc must be a finite number > 0 and <= 1,000,000 USDC" };
  }
  const durationSec =
    typeof input.durationSec === "number" && Number.isFinite(input.durationSec) && input.durationSec >= 3600
      ? Math.min(31_536_000, Math.floor(input.durationSec))
      : 86_400 * 7;

  if (input.piiFields !== undefined && input.piiFields !== 0) {
    return {
      ok: false,
      status: 400,
      policyViolation: true,
      error: "pii_forbidden: A2A RFDs must strictly enforce piiFields: 0",
    };
  }

  const schema: Record<string, string> =
    input.schema && typeof input.schema === "object" && !Array.isArray(input.schema)
      ? (input.schema as Record<string, string>)
      : { topic: "string", engagementBuckets: "map<string, integer>", piiFields: "0" };
  const schemaEntries = Object.entries(schema);
  if (schemaEntries.length > 32) {
    return { ok: false, status: 400, error: "schema must have at most 32 fields" };
  }
  const schemaPii = scanForRawPii(schema, "rfd.schema");
  if (schemaPii) {
    return { ok: false, status: 400, error: `pii_forbidden: schema rejected (${schemaPii.reason})` };
  }
  return { ok: true, topic, minContributorSites, budgetUsdc, durationSec, schema };
}

/**
 * A2A Deal Room: Buyer AI agent posts a custom zero-PII Request for Data (RFD).
 */
export function createA2aRfd(params: {
  store: FtdpStore;
  buyerActorId: string;
  input: Record<string, unknown>;
  nowSec: number;
}): { ok: true; rfd: A2aRfdRecord } | { ok: false; status: number; error: string } {
  const { store, buyerActorId, input, nowSec } = params;
  const ag = ensureAgenticState(store);

  const validated = validateA2aRfdInput(input);
  if (!validated.ok) {
    if (validated.policyViolation) {
      recordKyaEvent(store, buyerActorId, { policyViolations: 1 }, nowSec);
      store.persist();
    }
    return { ok: false, status: validated.status, error: validated.error };
  }

  const rfdEntries = Object.entries(ag.rfds);
  if (rfdEntries.length >= MAX_RFDS) {
    // Prune closed/cleared/expired RFDs first before refusing
    const closed = rfdEntries
      .filter(([, r]) => r.status !== "open")
      .sort((a, b) => a[1].createdAt - b[1].createdAt);
    for (const [k] of closed) {
      delete ag.rfds[k];
      if (Object.keys(ag.rfds).length < MAX_RFDS) break;
    }
    if (Object.keys(ag.rfds).length >= MAX_RFDS) {
      return { ok: false, status: 429, error: "A2A RFD capacity reached; try again later" };
    }
  }

  const id = `rfd_${crypto.randomBytes(8).toString("hex")}`;
  const rfd: A2aRfdRecord = {
    id,
    buyerActorId,
    topic: validated.topic,
    minContributorSites: validated.minContributorSites,
    schema: validated.schema,
    budgetUsdc: validated.budgetUsdc,
    durationSec: validated.durationSec,
    piiFields: 0,
    status: "open",
    quotes: [],
    createdAt: nowSec,
  };
  ag.rfds[id] = rfd;
  store.persist();
  return { ok: true, rfd };
}

/**
 * A2A Deal Room: Data Union Steward Agent submits a quote on an open RFD.
 */
export function submitA2aRfdQuote(params: {
  store: FtdpStore;
  rfdId: string;
  stewardActorId: string;
  input: Record<string, unknown>;
  nowSec: number;
}): { ok: true; quote: RfdQuote } | { ok: false; status: number; error: string } {
  const { store, rfdId, stewardActorId, input, nowSec } = params;
  const ag = ensureAgenticState(store);
  const rfd = Object.hasOwn(ag.rfds, rfdId) ? ag.rfds[rfdId] : undefined;
  if (!rfd) return { ok: false, status: 404, error: "RFD not found" };
  if (rfd.status !== "open") return { ok: false, status: 409, error: `RFD is already ${rfd.status}` };
  if (rfd.quotes.length >= MAX_QUOTES_PER_RFD) {
    return { ok: false, status: 429, error: `Maximum ${MAX_QUOTES_PER_RFD} quotes per RFD reached` };
  }

  const unionId = resolveCanonicalUnionId(typeof input.unionId === "string" ? input.unionId.trim() : "");
  if (!unionId || !Object.hasOwn(ag.unionCatalog, unionId)) {
    return { ok: false, status: 400, error: "Valid unionId is required" };
  }
  const priceUsdc =
    typeof input.priceUsdc === "number" && Number.isFinite(input.priceUsdc) && input.priceUsdc > 0
      ? Number(input.priceUsdc.toFixed(6))
      : 0;
  if (priceUsdc <= 0 || priceUsdc > rfd.budgetUsdc) {
    return {
      ok: false,
      status: 400,
      error: `priceUsdc must be > 0 and <= RFD budgetUsdc ($${rfd.budgetUsdc})`,
    };
  }
  // Compute contributorCount strictly server-side (never trust caller-inflated count) and enforce minContributorSites
  const liveContributors = getContributorCountForUnion(store, unionId);
  if (liveContributors < rfd.minContributorSites) {
    return {
      ok: false,
      status: 400,
      error: `Union "${unionId}" has ${liveContributors} contributor(s), below RFD minContributorSites (${rfd.minContributorSites})`,
    };
  }
  const rawNotes = typeof input.notes === "string" ? input.notes.trim().slice(0, 240) : "";
  if (rawNotes) {
    const notesPii = scanForRawPii({ label: rawNotes }, "rfd.quote.notes");
    if (notesPii) {
      return { ok: false, status: 400, error: `pii_forbidden: quote notes rejected (${notesPii.reason})` };
    }
  }
  const expiresAt =
    typeof input.expiresAt === "number" && Number.isFinite(input.expiresAt) && input.expiresAt > nowSec
      ? Math.min(nowSec + 30 * 86_400, Math.floor(input.expiresAt))
      : nowSec + 3600;

  const quote: RfdQuote = {
    quoteId: `qt_${crypto.randomBytes(6).toString("hex")}`,
    rfdId,
    unionId,
    stewardActorId,
    priceUsdc,
    contributorCount: liveContributors,
    expiresAt,
    ...(rawNotes ? { notes: rawNotes } : {}),
    createdAt: nowSec,
  };
  rfd.quotes.push(quote);
  store.persist();
  return { ok: true, quote };
}

/**
 * A2A Deal Room: Atomically clears an accepted quote into:
 * - an FTDP SLS v2 `Market` offer & `AccessPermissions` grant reference
 * - a 96.5% / 3.5% contributor revenue split credit
 * - a signed `FTDP_CONSENT_V1` provenance receipt
 * - a Live Ledger entry + signed `rfd.cleared` HMAC webhook
 */
export async function clearA2aRfd(params: {
  store: FtdpStore;
  piiCrypto?: PiiEnvelopeCrypto;
  rfdId: string;
  quoteId: string;
  actorId: string;
  tenantId: string;
  nowSec: number;
  signingSecret: string;
  webhookFetchOpts?: Pick<SafeFetchOptions, "lookupAll" | "fetchImpl" | "timeoutMs">;
}): Promise<{ ok: true; rfd: A2aRfdRecord; receipt: ReturnType<typeof issueConsentReceipt> } | { ok: false; status: number; error: string }> {
  const { store, piiCrypto, rfdId, quoteId, actorId, tenantId, nowSec, signingSecret, webhookFetchOpts } = params;
  const ag = ensureAgenticState(store);

  if (ag.killSwitch.active) {
    return {
      ok: false,
      status: 503,
      error: "agentic_kill_switch_active: A2A RFD clearing is frozen by operator kill switch",
    };
  }

  const rfd = Object.hasOwn(ag.rfds, rfdId) ? ag.rfds[rfdId] : undefined;
  if (!rfd) return { ok: false, status: 404, error: "RFD not found" };
  if (rfd.status !== "open") return { ok: false, status: 409, error: `RFD is already ${rfd.status}` };

  const quote = rfd.quotes.find((q) => q.quoteId === quoteId);
  if (!quote) return { ok: false, status: 404, error: "Quote not found on RFD" };
  if (nowSec > quote.expiresAt) return { ok: false, status: 409, error: "Quote has expired" };

  // Fail closed: NEVER credit stats, receipts, ledger, market offers, or KYA without verified USDC escrow covering quote.priceUsdc!
  if (
    rfd.escrowStatus !== "escrowed_usdc" ||
    typeof rfd.escrowAmountUsdc !== "number" ||
    !Number.isFinite(rfd.escrowAmountUsdc) ||
    rfd.escrowAmountUsdc + 1e-9 < quote.priceUsdc
  ) {
    return {
      ok: false,
      status: 402,
      error: "payment_required: RFD/bounty must have verified USDC escrow covering quote.priceUsdc before clearing",
    };
  }

  const kya = evaluateKyaReputation(store, rfd.buyerActorId, nowSec);
  if (kya.tier === "blocked") {
    return { ok: false, status: 403, error: "kya_blocked: buyer agent is blocked due to low KYA score" };
  }

  const ceiling = checkAndConsumeTenantCeiling(store, {
    tenantId,
    spendUsdc: quote.priceUsdc,
    queriesDelta: 1,
    nowSec,
    dryRun: false,
  });
  if (!ceiling.allowed) {
    return { ok: false, status: 429, error: ceiling.reason || "Daily spend ceiling exceeded" };
  }

  const profile = ag.unionCatalog[quote.unionId];
  const pubBps = profile ? profile.splitBps.publishers : 9650;
  const publisherShareUsdc = Number(((quote.priceUsdc * pubBps) / 10_000).toFixed(6));
  const protocolFeeUsdc = Number((quote.priceUsdc - publisherShareUsdc).toFixed(6));

  if (profile) {
    profile.stats.queriesCount += 1;
    profile.stats.totalUsdc = Number((profile.stats.totalUsdc + quote.priceUsdc).toFixed(6));
    profile.stats.publisherShareUsdc = Number((profile.stats.publisherShareUsdc + publisherShareUsdc).toFixed(6));
    profile.stats.protocolFeeUsdc = Number((profile.stats.protocolFeeUsdc + protocolFeeUsdc).toFixed(6));
  }

  // Atomically register FTDP SLS v2 Market license offer + AccessPermissions grant ID
  const existingMarkets = Object.keys(store.state.marketOffers);
  const marketAddr = (
    process.env.FTDP_MARKET_ADDRESS ||
    existingMarkets[0] ||
    "0x381cfafe120c0c2ffb35fdbb06791c4bfd61eeab"
  ).trim().toLowerCase();
  const marketOfferId = `a2a-${rfd.id}`;
  const dataId = ethers.keccak256(ethers.toUtf8Bytes(`ftdp:rfd:${rfd.id}:${rfd.topic}`));
  const accessPermissionGrantId = ethers.keccak256(
    ethers.toUtf8Bytes(`ftdp:sls-v2-grant:${rfd.id}:${quote.quoteId}:${rfd.buyerActorId}`)
  );
  const firstDep = Object.keys(store.state.deployments)[0] || ethers.ZeroHash;
  if (!store.state.marketOffers[marketAddr]) store.state.marketOffers[marketAddr] = [];
  store.state.marketOffers[marketAddr].push({
    id: marketOfferId,
    deploymentId: firstDep,
    dataId,
    title: `A2A RFD License: ${rfd.topic} (${quote.unionId})`,
    description: `Atomically cleared zero-PII A2A data license for buyer ${rfd.buyerActorId} (96.5% publishers / 3.5% FTDF).`,
    paymentToken: ETH_MAINNET_USDC_ADDRESS,
    pricePerSecond: String(Math.max(1, Math.round((quote.priceUsdc * 1_000_000) / Math.max(1, rfd.durationSec)))),
    minDuration: rfd.durationSec,
    maxDuration: rfd.durationSec,
    beneficiary: resolvePrimaryTreasuryRecipient(store, quote.unionId),
    requiredFlags: "11",
    active: true,
  });
  if (store.state.marketOffers[marketAddr].length > MAX_MARKET_OFFERS) {
    store.state.marketOffers[marketAddr] = store.state.marketOffers[marketAddr].slice(-MAX_MARKET_OFFERS);
  }

  // Issue FTDP_CONSENT_V1 provenance receipt
  const receipt = issueConsentReceipt({
    unionId: quote.unionId,
    contributorCount: quote.contributorCount,
    consentRoot: computeUnionConsentRoot(store, quote.unionId),
    schemaHash: computeSchemaHash(rfd.schema),
    timestamp: nowSec,
    licenseType: "a2a_rfd",
    signingSecret,
    buyerActorId: rfd.buyerActorId,
    amountUsdc: quote.priceUsdc,
  });
  ag.receipts[receipt.receiptId] = receipt;
  pruneAgenticMap(ag.receipts, MAX_RECEIPTS, (r) => r.timestamp);

  rfd.status = "cleared";
  rfd.cleared = {
    quoteId: quote.quoteId,
    unionId: quote.unionId,
    priceUsdc: quote.priceUsdc,
    publisherShareUsdc,
    protocolFeeUsdc,
    marketOfferId,
    accessPermissionGrantId,
    receiptId: receipt.receiptId,
    clearedAt: nowSec,
  };

  recordKyaEvent(store, rfd.buyerActorId, { settledQueries: 1, settledUsdc: quote.priceUsdc }, nowSec);
  appendLedger(store, {
    timestamp: nowSec,
    kind: "rfd_cleared",
    unionId: quote.unionId,
    actorId: actorId || rfd.buyerActorId,
    amountUsdc: quote.priceUsdc,
    publisherShareUsdc,
    protocolFeeUsdc,
    receiptId: receipt.receiptId,
    summary: `Cleared A2A RFD ${rfd.id} (${rfd.topic}) on ${quote.unionId} for $${quote.priceUsdc} USDC`,
  });
  store.persist();

  await emitSignedWebhookEvent(
    store,
    "rfd.cleared",
    {
      rfdId: rfd.id,
      quoteId: quote.quoteId,
      unionId: quote.unionId,
      buyerActorId: rfd.buyerActorId,
      priceUsdc: quote.priceUsdc,
      publisherShareUsdc,
      protocolFeeUsdc,
      marketOfferId,
      accessPermissionGrantId,
      receiptId: receipt.receiptId,
      piiFields: 0,
    },
    nowSec,
    webhookFetchOpts,
    piiCrypto
  );

  return { ok: true, rfd, receipt };
}
