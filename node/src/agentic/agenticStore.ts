import crypto from "crypto";
import { SOLANA_MAINNET_PROGRAMS, SOLANA_MAINNET_USDC_MINT } from "@ftdp/sdk";
import { FtdpStore } from "../store";
import { FtdpConsentReceipt } from "./receipts";
import { ZeroPiiSignalInput } from "./piiGuard";
import { StoredRisc0Receipt } from "./risc0Verifier";
import {
  StoredLivingHistorySessionEnvelope,
  StoredLivingHistorySyncKey,
} from "./livingHistory";

export type AgentKeyScope =
  | "read:catalog"
  | "query:union"
  | "write:pricing"
  | "write:signals"
  | "manage:union";

export const ALL_AGENT_SCOPES: readonly AgentKeyScope[] = [
  "read:catalog",
  "query:union",
  "write:pricing",
  "write:signals",
  "manage:union",
] as const;

export interface StoredAgentKey {
  id: string;
  name: string;
  keyPrefix: string; // e.g. "ftdp_agt_a1b2c3d4"
  keyHash: string; // SHA-256 hex of full token (plaintext NEVER persisted)
  scopes: AgentKeyScope[];
  tenantId: string;
  ownerAddress: string;
  dailySpendCeilingUsdc: number;
  dailyQueryCeiling: number;
  createdAt: number;
  revokedAt?: number;
  lastUsedAt?: number;
}

export interface X402ChallengeRecord {
  nonce: string;
  unionId: string;
  recipient: string;
  mint: string;
  amountUsdc: number;
  amountBaseUnits: string;
  memo: string;
  expiresAtMs: number;
  createdAtMs: number;
  buyerActorId?: string;
  consumedAtMs?: number;
  txSignature?: string;
}

export interface UnionCatalogProfile {
  id: string;
  name: string;
  category: string;
  description: string;
  pricePerQueryUsdc: number;
  minPriceUsdc: number;
  maxPriceUsdc: number;
  splitBps: { publishers: number; protocol: number };
  zeroPiiGuaranteed: true;
  schema: Record<string, string>;
  stats: {
    queriesCount: number;
    totalUsdc: number;
    publisherShareUsdc: number;
    protocolFeeUsdc: number;
    signalCount: number;
    lastSignalAt: number;
  };
}

export interface StoredAggregateSignal extends ZeroPiiSignalInput {
  signalId: string;
  receivedAt: number;
}

export interface StewardAgentConfig {
  unionId: string;
  enabled: boolean;
  mode: "quant_rules" | "byo_llm";
  minPriceUsdc: number;
  maxPriceUsdc: number;
  targetQueriesPerHour: number;
  sybilShareCapPct: number;
  provider?: string;
  model?: string;
  baseUrl?: string;
  /** AES-256-GCM encrypted envelope; automatically cleared if provider or baseUrl changes */
  encryptedApiKey?: string;
  kmsKeyVersion?: string;
  hasApiKey: boolean;
  updatedAt: number;
  lastRunAt?: number;
  lastEpochReport?: {
    epochId: string;
    timestamp: number;
    previousPriceUsdc: number;
    newPriceUsdc: number;
    reason: string;
    flaggedSybilPublishers: string[];
    totalRevenueUsdc: number;
    publisherShareUsdc: number;
    protocolFeeUsdc: number;
  };
}

export interface TenantCeilingRecord {
  tenantId: string;
  dailySpendCeilingUsdc: number;
  dailyQueryCeiling: number;
  /** YYYY-MM-DD => usage */
  dailyUsage: Record<string, { spendUsdc: number; queries: number }>;
  updatedAt: number;
}

export interface AgentLedgerEntry {
  id: string;
  timestamp: number;
  kind: "x402_query" | "rfd_cleared" | "steward_reprice" | "epoch_distributed" | "kill_switch_toggled";
  unionId?: string;
  actorId?: string;
  amountUsdc?: number;
  publisherShareUsdc?: number;
  protocolFeeUsdc?: number;
  receiptId?: string;
  txSignature?: string;
  summary: string;
}

export interface KyaActorMetrics {
  actorId: string;
  settledQueries: number;
  settledUsdc: number;
  rateLimitHits: number;
  policyViolations: number;
  firstSeenAt: number;
  lastSeenAt: number;
}

export type KyaTier = "blocked" | "unverified" | "standard" | "trusted" | "verified_partner";

export interface KyaReputationProfile {
  actorId: string;
  score: number;
  tier: KyaTier;
  discountPct: number;
  rateLimitPerMinute: number;
  metrics: KyaActorMetrics;
  evaluatedAt: number;
}

export interface RfdQuote {
  quoteId: string;
  rfdId: string;
  unionId: string;
  stewardActorId: string;
  priceUsdc: number;
  contributorCount: number;
  expiresAt: number;
  notes?: string;
  createdAt: number;
}

export interface A2aRfdRecord {
  id: string;
  buyerActorId: string;
  topic: string;
  minContributorSites: number;
  schema: Record<string, string>;
  budgetUsdc: number;
  durationSec: number;
  piiFields: 0;
  status: "open" | "cleared" | "expired" | "cancelled";
  quotes: RfdQuote[];
  cleared?: {
    quoteId: string;
    unionId: string;
    priceUsdc: number;
    publisherShareUsdc: number;
    protocolFeeUsdc: number;
    marketOfferId: string;
    accessPermissionGrantId: string;
    receiptId: string;
    clearedAt: number;
  };
  createdAt: number;
}

export type WebhookEventName = "union.query_settled" | "union.epoch_distributed" | "rfd.cleared";

export interface WebhookSubscription {
  id: string;
  url: string;
  events: WebhookEventName[];
  /** Legacy plaintext secret (migrated/avoided for new registrations) */
  secret?: string;
  /** AES-256-GCM encrypted webhook HMAC secret bound to `webhook:<id>` */
  encryptedSecret?: string;
  kmsKeyVersion?: string;
  secretPrefix?: string;
  active: boolean;
  createdAt: number;
  lastDeliveryAt?: number;
  lastStatusCode?: number;
}

export interface PassportContributorRecord {
  payoutWallet: string;
  payoutRail: "solana-usdc" | "ethereum-usdc";
  contributorIdHash: string;
  signalsContributed: number;
  shareUnits: number;
  witnessAttestations?: number;
  witnessBonusShares?: number;
  lastAttestedAt?: number;
  topics: Record<string, number>;
  unionIds: string[];
  firstSeenAt: number;
  lastSignalAt: number;
}

export interface LightNodeNetworkState {
  totalAttestations: number;
  groth16PairingVerifiedAttestations?: number;
  solanaRpcVerifiedAttestations?: number;
  /** contributorIdHash => lastAttestedAt unix seconds */
  witnessLastSeen: Record<string, number>;
  latestNetworkDigest?: string;
  lastAttestedAt?: number;
}

export interface AgenticState {
  agentKeys: Record<string, StoredAgentKey>;
  x402Challenges: Record<string, X402ChallengeRecord>;
  x402ConsumedTxs: Record<string, number>;
  unionCatalog: Record<string, UnionCatalogProfile>;
  signals: Record<string, StoredAggregateSignal[]>;
  publisherSignalCounts: Record<string, Record<string, number>>;
  receipts: Record<string, FtdpConsentReceipt>;
  stewards: Record<string, StewardAgentConfig>;
  killSwitch: {
    active: boolean;
    reason?: string;
    activatedAt?: number;
    activatedBy?: string;
  };
  tenantCeilings: Record<string, TenantCeilingRecord>;
  ledger: AgentLedgerEntry[];
  kya: Record<string, KyaActorMetrics>;
  rfds: Record<string, A2aRfdRecord>;
  webhooks: Record<string, WebhookSubscription>;
  passportContributors?: Record<string, PassportContributorRecord>;
  lightNodeNetwork?: LightNodeNetworkState;
  zkReceipts?: Record<string, StoredRisc0Receipt>;
  solanaEpochAnchor?: import("./solanaAnchor").SolanaEpochAnchorRecord;
  forcedRevocations?: import("./forceRevoke").StoredForceRevocation[];
  /** ownerKey => AES-256-GCM encrypted Living History session envelopes */
  livingHistorySessions?: Record<string, StoredLivingHistorySessionEnvelope[]>;
  /** keyHash => owner-scoped revocable extension sync keys */
  livingHistorySyncKeys?: Record<string, StoredLivingHistorySyncKey>;
}

const DEFAULT_UNION_PROFILES: UnionCatalogProfile[] = [
  {
    id: "du_topnews_crypto_pulse",
    name: "TopNews Verified Crypto & Web3 Pulse",
    category: "crypto-news",
    description:
      "Real-time zero-PII trending category velocity, active reading time, headline click interest, and outbound curation signals across verified news publishers.",
    pricePerQueryUsdc: 0.01,
    minPriceUsdc: 0.002,
    maxPriceUsdc: 0.5,
    splitBps: { publishers: 9650, protocol: 350 },
    zeroPiiGuaranteed: true,
    schema: {
      topic: "string (normalized editorial category slug)",
      eventCount: "integer (consented aggregate count)",
      avgActiveReadSeconds: "number (tab-visible dwell time)",
      engagementBuckets: "map<string, integer>",
      regionCohorts: "map<iso2, integer> (locale-derived, zero IP)",
      piiFields: "0 (enforced fail-closed)",
    },
    stats: { queriesCount: 0, totalUsdc: 0, publisherShareUsdc: 0, protocolFeeUsdc: 0, signalCount: 0, lastSignalAt: 0 },
  },
  {
    id: "du_web3_ctr_benchmarks",
    name: "Panorama Verified Behavioral & CTR Benchmarks",
    category: "adtech-benchmarks",
    description:
      "Live consented behavioral engagement curves, device cohorts, and traffic channel performance benchmarks interoperable with Panorama Protocol.",
    pricePerQueryUsdc: 0.025,
    minPriceUsdc: 0.005,
    maxPriceUsdc: 1.0,
    splitBps: { publishers: 9650, protocol: 350 },
    zeroPiiGuaranteed: true,
    schema: {
      category: "string",
      trafficChannels: "map<string, integer>",
      deviceClasses: "map<desktop|mobile|tablet, integer>",
      engagementBuckets: "map<string, integer>",
      piiFields: "0 (enforced fail-closed)",
    },
    stats: { queriesCount: 0, totalUsdc: 0, publisherShareUsdc: 0, protocolFeeUsdc: 0, signalCount: 0, lastSignalAt: 0 },
  },
  {
    id: "du_ugc_creator_trends",
    name: "UGC Creator & Community Sentiment Index",
    category: "ugc-creator",
    description:
      "Aggregated discussion velocity, category ratings, and portable non-PII community engagement cohorts.",
    pricePerQueryUsdc: 0.015,
    minPriceUsdc: 0.003,
    maxPriceUsdc: 0.75,
    splitBps: { publishers: 9650, protocol: 350 },
    zeroPiiGuaranteed: true,
    schema: {
      category: "string",
      engagementBuckets: "map<string, integer>",
      contributorCount: "integer",
      piiFields: "0 (enforced fail-closed)",
    },
    stats: { queriesCount: 0, totalUsdc: 0, publisherShareUsdc: 0, protocolFeeUsdc: 0, signalCount: 0, lastSignalAt: 0 },
  },
  {
    id: "split_du_verified_viewers",
    name: "FTDP Verified Viewers Data Union (split_du_verified_viewers)",
    category: "data-union",
    description:
      "Panorama-compatible zero-PII verified audience cohort feed settled 96.5% to contributing websites on Solana Mainnet-Beta.",
    pricePerQueryUsdc: 0.02,
    minPriceUsdc: 0.004,
    maxPriceUsdc: 1.0,
    splitBps: { publishers: 9650, protocol: 350 },
    zeroPiiGuaranteed: true,
    schema: {
      category: "string",
      engagementBuckets: "map<string, integer>",
      regionCohorts: "map<iso2, integer>",
      piiFields: "0 (enforced fail-closed)",
    },
    stats: { queriesCount: 0, totalUsdc: 0, publisherShareUsdc: 0, protocolFeeUsdc: 0, signalCount: 0, lastSignalAt: 0 },
  },
  {
    id: "ftdp-panorama-behavioral-ad-union",
    name: "Panorama Behavioral Ad Data Union (Solana Mainnet-Beta — USDC MultiSplitter)",
    category: "behavioral-ads",
    description:
      "Flagship FTDP B2B behavioral Data Union pooling verified publisher browsing cohorts, news topics, and shopping intent with zero raw PII.",
    pricePerQueryUsdc: 0.02,
    minPriceUsdc: 0.005,
    maxPriceUsdc: 1.0,
    splitBps: { publishers: 9650, protocol: 350 },
    zeroPiiGuaranteed: true,
    schema: {
      topic: "string",
      eventCount: "integer",
      engagementBuckets: "map<string, integer>",
      trafficChannels: "map<string, integer>",
      regionCohorts: "map<iso2, integer>",
      piiFields: "0 (enforced fail-closed)",
    },
    stats: { queriesCount: 0, totalUsdc: 0, publisherShareUsdc: 0, protocolFeeUsdc: 0, signalCount: 0, lastSignalAt: 0 },
  },
  {
    id: "du_ai_training_verified",
    name: "Verified AI Training & RAG Data Union",
    category: "ai-training-rag",
    description:
      "Ethically consented, zero-PII human reading-depth, topic taxonomy, search intent, and curated open-web signals licensed for LLM training, RLHF quality weighting, and real-time RAG grounding — backed by FTDP_CONSENT_V1 cryptographic receipts.",
    pricePerQueryUsdc: 0.05,
    minPriceUsdc: 0.01,
    maxPriceUsdc: 2.5,
    splitBps: { publishers: 9650, protocol: 350 },
    zeroPiiGuaranteed: true,
    schema: {
      topic: "string (verified editorial / open-web taxonomy slug)",
      contentType: "string (article | documentation | discussion)",
      avgActiveReadSeconds: "number (verified human dwell time)",
      completedReadRatePct: "number (human attention quality weight)",
      searchIntentTerms: "array<string> (PII-redacted query cohorts)",
      engagementBuckets: "map<string, integer>",
      consentReceipt: "FTDP_CONSENT_V1 cryptographic provenance proof",
      piiFields: "0 (enforced fail-closed)",
    },
    stats: { queriesCount: 0, totalUsdc: 0, publisherShareUsdc: 0, protocolFeeUsdc: 0, signalCount: 0, lastSignalAt: 0 },
  },
];

export function createEmptyAgenticState(): AgenticState {
  const unionCatalog: Record<string, UnionCatalogProfile> = {};
  for (const p of DEFAULT_UNION_PROFILES) {
    unionCatalog[p.id] = {
      ...p,
      splitBps: { ...p.splitBps },
      schema: { ...p.schema },
      stats: { ...p.stats },
    };
  }
  return {
    agentKeys: {},
    x402Challenges: {},
    x402ConsumedTxs: {},
    unionCatalog,
    signals: {},
    publisherSignalCounts: {},
    receipts: {},
    stewards: {},
    killSwitch: { active: false },
    tenantCeilings: {},
    ledger: [],
    kya: {},
    rfds: {},
    webhooks: {},
  };
}

/**
 * Ensures `store.state.agentic` is initialized and synchronized with any unions in `store.state.unions`.
 */
export function ensureAgenticState(store: FtdpStore): AgenticState {
  const stateAny = store.state as unknown as { agentic?: AgenticState };
  if (!stateAny.agentic) {
    stateAny.agentic = createEmptyAgenticState();
  }
  const ag = stateAny.agentic;
  if (!ag.agentKeys) ag.agentKeys = {};
  if (!ag.x402Challenges) ag.x402Challenges = {};
  if (!ag.x402ConsumedTxs) ag.x402ConsumedTxs = {};
  if (!ag.unionCatalog) ag.unionCatalog = createEmptyAgenticState().unionCatalog;
  if (!ag.signals) ag.signals = {};
  if (!ag.publisherSignalCounts) ag.publisherSignalCounts = {};
  if (!ag.receipts) ag.receipts = {};
  if (!ag.stewards) ag.stewards = {};
  if (!ag.killSwitch) ag.killSwitch = { active: false };
  if (!ag.tenantCeilings) ag.tenantCeilings = {};
  if (!ag.ledger) ag.ledger = [];
  if (!ag.kya) ag.kya = {};
  if (!ag.rfds) ag.rfds = {};
  if (!ag.webhooks) ag.webhooks = {};

  for (const def of DEFAULT_UNION_PROFILES) {
    if (!ag.unionCatalog[def.id]) {
      ag.unionCatalog[def.id] = {
        ...def,
        splitBps: { ...def.splitBps },
        schema: { ...def.schema },
        stats: { ...def.stats },
      };
    }
  }
  for (const union of Object.values(store.state.unions)) {
    if (!ag.unionCatalog[union.id]) {
      ag.unionCatalog[union.id] = {
        id: union.id,
        name: union.name,
        category: "data-union",
        description: `Zero-PII Fair Trade Data Union (${union.id}) settling 96.5% to contributing websites in USDC.`,
        pricePerQueryUsdc: 0.02,
        minPriceUsdc: 0.004,
        maxPriceUsdc: 1.0,
        splitBps: { publishers: 9650, protocol: 350 },
        zeroPiiGuaranteed: true,
        schema: {
          topic: "string",
          eventCount: "integer",
          engagementBuckets: "map<string, integer>",
          piiFields: "0 (enforced fail-closed)",
        },
        stats: {
          queriesCount: 0,
          totalUsdc: 0,
          publisherShareUsdc: 0,
          protocolFeeUsdc: 0,
          signalCount: 0,
          lastSignalAt: 0,
        },
      };
    }
  }
  return ag;
}

export function hashAgentKey(rawKey: string): string {
  return crypto.createHash("sha256").update(rawKey, "utf8").digest("hex");
}

export function issueScopedAgentKey(
  store: FtdpStore,
  params: {
    name: string;
    scopes: AgentKeyScope[];
    tenantId: string;
    ownerAddress: string;
    dailySpendCeilingUsdc?: number;
    dailyQueryCeiling?: number;
    nowSec: number;
  }
): { rawKey: string; record: StoredAgentKey } {
  const ag = ensureAgenticState(store);
  const rawToken = `ftdp_agt_${crypto.randomBytes(24).toString("base64url")}`;
  const id = `agt_${crypto.randomBytes(8).toString("hex")}`;
  const record: StoredAgentKey = {
    id,
    name: params.name.trim().slice(0, 80) || "FTDP Agent Key",
    keyPrefix: rawToken.slice(0, 17),
    keyHash: hashAgentKey(rawToken),
    scopes: Array.from(new Set(params.scopes)),
    tenantId: params.tenantId.trim() || "default",
    ownerAddress: params.ownerAddress.trim() || "operator",
    dailySpendCeilingUsdc:
      typeof params.dailySpendCeilingUsdc === "number" && params.dailySpendCeilingUsdc > 0
        ? params.dailySpendCeilingUsdc
        : 25,
    dailyQueryCeiling:
      typeof params.dailyQueryCeiling === "number" && params.dailyQueryCeiling > 0
        ? Math.floor(params.dailyQueryCeiling)
        : 5000,
    createdAt: params.nowSec,
  };
  ag.agentKeys[id] = record;
  store.persist();
  return { rawKey: rawToken, record };
}

export function authenticateAgentKey(
  store: FtdpStore,
  headers: Record<string, string | string[] | undefined>,
  nowSec: number
): StoredAgentKey | null {
  const ag = ensureAgenticState(store);
  let candidate = "";
  const direct = headers["x-ftdp-agent-key"];
  if (typeof direct === "string" && direct.trim().startsWith("ftdp_agt_")) {
    candidate = direct.trim();
  } else {
    const auth = headers.authorization;
    if (typeof auth === "string" && auth.startsWith("Bearer ")) {
      const tok = auth.slice(7).trim();
      if (tok.startsWith("ftdp_agt_")) candidate = tok;
    }
  }
  if (!candidate) return null;
  const h = hashAgentKey(candidate);
  const hBuf = Buffer.from(h, "hex");
  for (const keyRec of Object.values(ag.agentKeys)) {
    if (keyRec.revokedAt) continue;
    const recBuf = Buffer.from(keyRec.keyHash, "hex");
    if (recBuf.length === hBuf.length && crypto.timingSafeEqual(recBuf, hBuf)) {
      keyRec.lastUsedAt = nowSec;
      return keyRec;
    }
  }
  return null;
}

export function hasAgentScope(key: StoredAgentKey, scope: AgentKeyScope): boolean {
  return key.scopes.includes(scope) || key.scopes.includes("manage:union");
}

export function utcDayKey(nowSec: number): string {
  return new Date(nowSec * 1000).toISOString().slice(0, 10);
}

export function checkAndConsumeTenantCeiling(
  store: FtdpStore,
  params: {
    tenantId: string;
    spendUsdc: number;
    queriesDelta?: number;
    fallbackSpendCeiling?: number;
    fallbackQueryCeiling?: number;
    nowSec: number;
    dryRun?: boolean;
  }
): { allowed: boolean; reason?: string; remainingSpendUsdc: number; remainingQueries: number } {
  const ag = ensureAgenticState(store);
  const tid = params.tenantId || "default";
  if (!ag.tenantCeilings[tid]) {
    ag.tenantCeilings[tid] = {
      tenantId: tid,
      dailySpendCeilingUsdc: params.fallbackSpendCeiling ?? 25,
      dailyQueryCeiling: params.fallbackQueryCeiling ?? 5000,
      dailyUsage: {},
      updatedAt: params.nowSec,
    };
  }
  const rec = ag.tenantCeilings[tid];
  const spendCap =
    params.fallbackSpendCeiling !== undefined
      ? Math.min(rec.dailySpendCeilingUsdc, params.fallbackSpendCeiling)
      : rec.dailySpendCeilingUsdc;
  const queryCap =
    params.fallbackQueryCeiling !== undefined
      ? Math.min(rec.dailyQueryCeiling, params.fallbackQueryCeiling)
      : rec.dailyQueryCeiling;

  const day = utcDayKey(params.nowSec);
  const usage = rec.dailyUsage[day] || { spendUsdc: 0, queries: 0 };
  const qDelta = params.queriesDelta ?? 1;

  if (usage.queries + qDelta > queryCap) {
    return {
      allowed: false,
      reason: `Daily query ceiling exceeded (${usage.queries}/${queryCap} queries today)`,
      remainingSpendUsdc: Math.max(0, Number((spendCap - usage.spendUsdc).toFixed(6))),
      remainingQueries: Math.max(0, queryCap - usage.queries),
    };
  }
  if (usage.spendUsdc + params.spendUsdc > spendCap + 1e-9) {
    return {
      allowed: false,
      reason: `Daily spend ceiling exceeded ($${usage.spendUsdc.toFixed(4)} / $${spendCap.toFixed(2)} USDC today)`,
      remainingSpendUsdc: Math.max(0, Number((spendCap - usage.spendUsdc).toFixed(6))),
      remainingQueries: Math.max(0, queryCap - usage.queries),
    };
  }

  if (!params.dryRun) {
    rec.dailyUsage[day] = {
      spendUsdc: Number((usage.spendUsdc + params.spendUsdc).toFixed(6)),
      queries: usage.queries + qDelta,
    };
    rec.updatedAt = params.nowSec;
  }

  const nextUsage = params.dryRun ? usage : rec.dailyUsage[day];
  return {
    allowed: true,
    remainingSpendUsdc: Math.max(0, Number((spendCap - nextUsage.spendUsdc).toFixed(6))),
    remainingQueries: Math.max(0, queryCap - nextUsage.queries),
  };
}

/**
 * Deterministic 0-100 Know Your Agent (KYA) trust score & tiering.
 */
export function evaluateKyaReputation(
  store: FtdpStore,
  actorId: string,
  nowSec: number
): KyaReputationProfile {
  const ag = ensureAgenticState(store);
  const key = actorId.trim().toLowerCase() || "anonymous-agent";
  const metrics: KyaActorMetrics = ag.kya[key] || {
    actorId: key,
    settledQueries: 0,
    settledUsdc: 0,
    rateLimitHits: 0,
    policyViolations: 0,
    firstSeenAt: nowSec,
    lastSeenAt: nowSec,
  };

  const settlementBonus = Math.min(30, metrics.settledQueries * 4);
  const volumeBonus = Math.min(15, Math.floor(metrics.settledUsdc * 5));
  const cleanBonus = metrics.settledQueries >= 1 && metrics.policyViolations === 0 && metrics.rateLimitHits === 0 ? 5 : 0;
  const ratePenalty = metrics.rateLimitHits * 8;
  const violationPenalty = metrics.policyViolations * 25;

  const score = Math.max(0, Math.min(100, 50 + settlementBonus + volumeBonus + cleanBonus - ratePenalty - violationPenalty));

  let tier: KyaTier;
  let discountPct: number;
  let rateLimitPerMinute: number;
  if (score < 25) {
    tier = "blocked";
    discountPct = 0;
    rateLimitPerMinute = 5;
  } else if (score < 50) {
    tier = "unverified";
    discountPct = 0;
    rateLimitPerMinute = 30;
  } else if (score < 70) {
    tier = "standard";
    discountPct = 0;
    rateLimitPerMinute = 120;
  } else if (score < 85) {
    tier = "trusted";
    discountPct = 5;
    rateLimitPerMinute = 300;
  } else {
    tier = "verified_partner";
    discountPct = 15;
    rateLimitPerMinute = 600;
  }

  return {
    actorId: key,
    score,
    tier,
    discountPct,
    rateLimitPerMinute,
    metrics,
    evaluatedAt: nowSec,
  };
}

export function recordKyaEvent(
  store: FtdpStore,
  actorId: string,
  delta: { settledQueries?: number; settledUsdc?: number; rateLimitHits?: number; policyViolations?: number },
  nowSec: number
): KyaReputationProfile {
  const ag = ensureAgenticState(store);
  const key = actorId.trim().toLowerCase() || "anonymous-agent";
  if (!ag.kya[key]) {
    ag.kya[key] = {
      actorId: key,
      settledQueries: 0,
      settledUsdc: 0,
      rateLimitHits: 0,
      policyViolations: 0,
      firstSeenAt: nowSec,
      lastSeenAt: nowSec,
    };
  }
  const m = ag.kya[key];
  m.settledQueries += delta.settledQueries ?? 0;
  m.settledUsdc = Number((m.settledUsdc + (delta.settledUsdc ?? 0)).toFixed(6));
  m.rateLimitHits += delta.rateLimitHits ?? 0;
  m.policyViolations += delta.policyViolations ?? 0;
  m.lastSeenAt = nowSec;
  return evaluateKyaReputation(store, key, nowSec);
}

export function appendLedger(store: FtdpStore, entry: Omit<AgentLedgerEntry, "id">): AgentLedgerEntry {
  const ag = ensureAgenticState(store);
  const full: AgentLedgerEntry = {
    id: `ldg_${crypto.randomBytes(8).toString("hex")}`,
    ...entry,
  };
  ag.ledger.push(full);
  if (ag.ledger.length > 500) {
    ag.ledger = ag.ledger.slice(-500);
  }
  return full;
}

export function resolvePrimaryTreasuryRecipient(store: FtdpStore, unionId: string): string {
  const u = store.state.unions[unionId];
  if (u?.solana?.splitterPda) return u.solana.splitterPda;
  const canonical = store.state.unions["ftdp-panorama-behavioral-ad-union"];
  if (canonical?.solana?.splitterPda) return canonical.solana.splitterPda;
  return (
    process.env.FTDP_SOLANA_ADMIN_SPLITTER_PDA ||
    "CRQJwDUwACWJLPNTn6aP14RyprA69jiEXUJuGxuUDQdH"
  );
}

export function resolveUsdcMint(): string {
  return process.env.FTDP_SOLANA_USDC_MINT || SOLANA_MAINNET_USDC_MINT;
}

export function getMainnetProgramsMetadata() {
  return {
    adminUnionMainnet: SOLANA_MAINNET_PROGRAMS.adminUnion.programId,
    splUnionMainnet: SOLANA_MAINNET_PROGRAMS.splUnion.programId,
    usdcMintMainnet: SOLANA_MAINNET_USDC_MINT,
    panoramaSplitterPdaMainnet:
      process.env.FTDP_SOLANA_ADMIN_SPLITTER_PDA || "CRQJwDUwACWJLPNTn6aP14RyprA69jiEXUJuGxuUDQdH",
  };
}
