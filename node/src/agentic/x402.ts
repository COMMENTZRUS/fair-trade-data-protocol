import crypto from "crypto";
import { FtdpStore } from "../store";
import { PiiEnvelopeCrypto } from "../piiCrypto";
import {
  appendLedger,
  checkAndConsumeTenantCeiling,
  ensureAgenticState,
  evaluateKyaReputation,
  FrozenUnionEpochSnapshot,
  getOrInitEpochNoiseSecret,
  recordKyaEvent,
  resolveCanonicalUnionId,
  resolvePrimaryTreasuryRecipient,
  resolveUsdcMint,
  StoredAgentKey,
  UnionCatalogProfile,
  X402ChallengeRecord,
} from "./agenticStore";
import { computeSchemaHash, FtdpConsentReceipt, issueConsentReceipt, sha256Prefixed } from "./receipts";
import { emitSignedWebhookEvent } from "./webhooks";
import { SafeFetchOptions } from "./ssrfGuard";
import { isConsentRevoked } from "./forceRevoke";
import {
  base58Decode,
  fetchJsonWithCap,
  redactUrlsInText,
  resolveSolanaRpcUrl,
  SOLANA_MEMO_PROGRAM_ID,
} from "./solanaAnchor";
import {
  authenticateSubscriptionPass,
  buildSubscriptionFeedPayload,
  buildSubscriptionPlansForUnion,
  computeUnionQualitySla,
} from "./marketplace";
import {
  authenticateUnionCapabilityHeader,
  consumeVerifiedCapabilityQuota,
} from "./accessControl";
import {
  createDeterministicByteStream,
  DEFAULT_DP_DELTA,
  epsilonDeltaToRho,
  getRegionParentCountry,
  isAntiReconstructionStrict,
  normalizeExactTopicFilter,
  normalizeRegionCohort,
  regionMatchesFilter,
  rhoToSigmaSquared,
  sampleDiscreteGaussian,
} from "./privacyMath";

export const X402_NONCE_TTL_MS = 15 * 60 * 1000;
const X402_EPOCH_DURATION_SEC = 3600;
export const X402_COARSE_DAILY_EPOCH_SEC = 86_400;
export const X402_K_THRESHOLD = 20;
const MAX_USER_EVENTS_PER_UNION_EPOCH = 3;
const X402_EPOCH_EPSILON = 1.0;
export const X402_CROSS_EPOCH_WINDOW_SEC = 7 * 86_400;
export const X402_CROSS_EPOCH_MAX_EPSILON = 6.0;
const MAX_CROSS_EPOCH_BUDGET_ENTRIES = 50_000;
const MAX_TOPICS_PER_UNION_EPOCH = 20;
let lastUnpaidChallengePersistMs = 0;

function hasEpochTopicHeadroom(
  store: FtdpStore,
  unionId: string,
  topicFilter: string | undefined,
  regionFilter: string | undefined,
  nowSec: number,
  strictOverride?: boolean
): { allowed: boolean; retryAfterSec: number } {
  const strict = isAntiReconstructionStrict(strictOverride);
  if (!strict) return { allowed: true, retryAfterSec: 0 };
  const epochDur = X402_EPOCH_DURATION_SEC;
  const epochId = Math.floor(nowSec / epochDur);
  const ag = ensureAgenticState(store);
  const budgetKey = `${unionId}:${epochId}`;
  const budget =
    ag.unionEpochTopicBudgets && Object.hasOwn(ag.unionEpochTopicBudgets, budgetKey)
      ? ag.unionEpochTopicBudgets[budgetKey]
      : undefined;
  if (!budget || budget.topics.length < MAX_TOPICS_PER_UNION_EPOCH) {
    return { allowed: true, retryAfterSec: 0 };
  }
  const filterNorm = normalizeExactTopicFilter(topicFilter);
  const topicKey = filterNorm || "*";
  const regionNorm = normalizeRegionCohort(regionFilter);
  const resolvedRegion =
    typeof regionNorm === "string"
      ? resolveRegionCohortRollup(store, unionId, filterNorm || undefined, regionNorm, strict).resolvedRegion
      : "GLOBAL";
  const cacheDimensionKey =
    typeof regionNorm === "string" && resolvedRegion !== "GLOBAL" ? `${topicKey}@${resolvedRegion}` : topicKey;
  if (budget.topics.includes(cacheDimensionKey)) {
    return { allowed: true, retryAfterSec: 0 };
  }
  const retryAfterSec = Math.max(60, (epochId + 1) * epochDur - nowSec);
  return { allowed: false, retryAfterSec };
}
const MAX_CACHED_EPOCH_SNAPSHOTS = 500;
const BASE58_SIG_RE = /^[1-9A-HJ-NP-Za-km-z]{64,96}$/;
const MAX_X402_RPC_BYTES = 512_000;

export function deriveX402AttestationKey(signingSecret: string): Buffer {
  return Buffer.from(
    crypto.hkdfSync("sha256", Buffer.from(signingSecret, "utf8"), "ftdp-x402-v1-salt", "ftdp:x402:attest-v1", 32)
  );
}

function isValidBase58SolanaSignature(sig: string): boolean {
  if (!BASE58_SIG_RE.test(sig)) return false;
  try {
    return base58Decode(sig).length === 64;
  } catch {
    return false;
  }
}

export interface X402PaymentRequirements {
  scheme: "exact-solana-spl";
  network: "solana:mainnet-beta";
  mint: string;
  recipient: string;
  amountUsdc: number;
  amountRaw: string;
  amountBaseUnits: string;
  nonce: string;
  memo: string;
  expiresAt: string;
  revenueSplit: {
    publishersPct: number;
    algorithmAuthorPct?: number;
    protocolPct: number;
  };
  kyaDiscountPct?: number;
}

export interface X402PaymentProof {
  nonce: string;
  txSignature: string;
  payer?: string;
  network?: string;
  /** Optional HMAC test/settlement attestation when using trusted settlement gateway */
  attestation?: string;
}

export type X402PaymentVerifier = (params: {
  challenge: X402ChallengeRecord;
  proof: X402PaymentProof;
}) => Promise<{ verified: boolean; reason?: string; payer?: string }>;

export function usdcToBaseUnits(usdc: number): string {
  return String(Math.max(1, Math.round(usdc * 1_000_000)));
}

export function encodePaymentRequirementsHeader(req: X402PaymentRequirements): string {
  return Buffer.from(JSON.stringify(req), "utf8").toString("base64");
}

export function parseX402PaymentHeader(
  headers: Record<string, string | string[] | undefined>,
  bodyProof?: string | null
): X402PaymentProof | null {
  const raw =
    (typeof headers["x-payment"] === "string" && headers["x-payment"].trim()) ||
    (typeof headers["x-payment-proof"] === "string" && headers["x-payment-proof"].trim()) ||
    (typeof headers["x-x402-payment"] === "string" && headers["x-x402-payment"].trim()) ||
    (bodyProof && bodyProof.trim()) ||
    "";
  if (!raw) return null;

  let decodedStr = raw;
  if (!raw.startsWith("{")) {
    try {
      const b64 = Buffer.from(raw, "base64").toString("utf8");
      if (b64.startsWith("{")) decodedStr = b64;
    } catch {
      return null;
    }
  }
  try {
    const parsed = JSON.parse(decodedStr) as Record<string, unknown>;
    const nonce = typeof parsed.nonce === "string" ? parsed.nonce.trim() : "";
    const txSignature =
      typeof parsed.txSignature === "string"
        ? parsed.txSignature.trim()
        : typeof parsed.signature === "string"
        ? parsed.signature.trim()
        : "";
    if (!nonce || !txSignature) return null;
    return {
      nonce,
      txSignature,
      ...(typeof parsed.payer === "string" ? { payer: parsed.payer.trim() } : {}),
      ...(typeof parsed.network === "string" ? { network: parsed.network.trim() } : {}),
      ...(typeof parsed.attestation === "string" ? { attestation: parsed.attestation.trim() } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * Default Solana Mainnet-Beta SPL USDC payment verifier using JSON-RPC `getTransaction`.
 * Verifies:
 * - `proof.network` matches `solana:mainnet-beta` (when provided)
 * - canonical 64-byte base58 `txSignature`
 * - `commitment: "finalized"` and `meta.err === null`
 * - authentic SPL Memo program instruction (`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`) with EXACT memo match
 * - SPL USDC balance increase for `challenge.recipient` >= `challenge.amountBaseUnits`
 */
function hasExactSplMemoInstruction(
  tx: {
    meta?: { innerInstructions?: unknown[] };
    transaction?: { message?: { instructions?: unknown[] } };
  },
  expectedMemo: string
): boolean {
  const matchesIx = (rawIx: unknown): boolean => {
    if (!rawIx || typeof rawIx !== "object") return false;
    const ix = rawIx as { program?: string; programId?: string; parsed?: unknown; data?: unknown };
    const isMemoProg =
      ix.programId === SOLANA_MEMO_PROGRAM_ID || (ix.program === "spl-memo" && !ix.programId);
    if (!isMemoProg) return false;
    if (typeof ix.parsed === "string") {
      return ix.parsed.trim() === expectedMemo;
    }
    if (typeof ix.data === "string" && ix.data.trim()) {
      try {
        const decoded = base58Decode(ix.data.trim()).toString("utf8");
        return decoded.trim() === expectedMemo;
      } catch {
        return false;
      }
    }
    return false;
  };
  if (Array.isArray(tx.transaction?.message?.instructions)) {
    for (const ix of tx.transaction.message.instructions) {
      if (matchesIx(ix)) return true;
    }
  }
  if (Array.isArray(tx.meta?.innerInstructions)) {
    for (const group of tx.meta.innerInstructions) {
      const inner = (group as { instructions?: unknown[] })?.instructions;
      if (Array.isArray(inner)) {
        for (const ix of inner) {
          if (matchesIx(ix)) return true;
        }
      }
    }
  }
  return false;
}

export async function verifySolanaSplX402Payment(params: {
  challenge: X402ChallengeRecord;
  proof: X402PaymentProof;
  signingSecret?: string;
}): Promise<{ verified: boolean; reason?: string; payer?: string }> {
  const { challenge, proof, signingSecret } = params;

  if (proof.network && proof.network.trim() !== "solana:mainnet-beta") {
    return { verified: false, reason: `Unsupported payment network "${proof.network}" (expected solana:mainnet-beta)` };
  }

  // Optional signed HMAC gateway attestation (HKDF-derived domain-separated subkey; never raw jwtSecret)
  if (proof.attestation && signingSecret) {
    const attestKey = deriveX402AttestationKey(signingSecret);
    const expected = crypto
      .createHmac("sha256", attestKey)
      .update(`${challenge.nonce}:${proof.txSignature}:${challenge.amountBaseUnits}`, "utf8")
      .digest("hex");
    const a = Buffer.from(proof.attestation, "utf8");
    const b = Buffer.from(expected, "utf8");
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return { verified: true, payer: proof.payer || "attested-facilitator" };
    }
    return { verified: false, reason: "Invalid x402 payment attestation signature" };
  }

  if (!isValidBase58SolanaSignature(proof.txSignature)) {
    return { verified: false, reason: "Invalid Solana transaction signature (expected 64-byte base58)" };
  }

  const rpcUrl = resolveSolanaRpcUrl(process.env);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const { res, json } = await fetchJsonWithCap<{
      error?: { code?: number; message?: string } | string;
      result?: {
        blockTime?: number | null;
        transaction?: { message?: { instructions?: unknown[] } };
        meta?: {
          err: unknown;
          innerInstructions?: unknown[];
          preTokenBalances?: Array<{ owner?: string; mint?: string; uiTokenAmount?: { amount?: string } }>;
          postTokenBalances?: Array<{ owner?: string; mint?: string; uiTokenAmount?: { amount?: string } }>;
        };
      };
    }>(
      fetch,
      rpcUrl,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getTransaction",
          params: [
            proof.txSignature,
            { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "finalized" },
          ],
        }),
      },
      MAX_X402_RPC_BYTES,
      "Solana x402 RPC"
    );
    if (!res.ok) return { verified: false, reason: `Solana RPC error HTTP ${res.status}` };
    if (json?.error) {
      const rpcMsg = redactUrlsInText(
        typeof json.error === "object" && json.error.message
          ? `${json.error.code !== undefined ? `${json.error.code}: ` : ""}${json.error.message}`
          : String(json.error)
      );
      return { verified: false, reason: `Solana RPC error: ${rpcMsg}` };
    }
    const tx = json?.result;
    if (!tx || !tx.meta) return { verified: false, reason: "Transaction not found or not finalized on Solana" };
    if (tx.meta.err !== null) return { verified: false, reason: "On-chain transaction failed" };

    // Fail-closed timestamp freshness: blockTime MUST be present and not predate challenge creation by > 5 minutes
    if (typeof tx.blockTime !== "number" || !Number.isFinite(tx.blockTime)) {
      return { verified: false, reason: "On-chain transaction missing finalized blockTime" };
    }
    if (tx.blockTime * 1000 < challenge.createdAtMs - 5 * 60_000) {
      return { verified: false, reason: "Stale on-chain transaction predates payment challenge" };
    }

    // Verify authentic SPL Memo program instruction with exact memo match (NEVER spoofable logMessages substring)
    if (!hasExactSplMemoInstruction(tx, challenge.memo)) {
      return { verified: false, reason: `Missing required SPL Memo instruction matching exact memo (${challenge.memo})` };
    }

    // Verify recipient SPL USDC credit >= amountBaseUnits
    const preMap = new Map<string, bigint>();
    for (const b of tx.meta.preTokenBalances || []) {
      if (b.mint === challenge.mint && b.owner) {
        preMap.set(b.owner, (preMap.get(b.owner) || 0n) + BigInt(b.uiTokenAmount?.amount || "0"));
      }
    }
    const postMap = new Map<string, bigint>();
    for (const b of tx.meta.postTokenBalances || []) {
      if (b.mint === challenge.mint && b.owner) {
        postMap.set(b.owner, (postMap.get(b.owner) || 0n) + BigInt(b.uiTokenAmount?.amount || "0"));
      }
    }
    const delta = (postMap.get(challenge.recipient) || 0n) - (preMap.get(challenge.recipient) || 0n);
    if (delta < BigInt(challenge.amountBaseUnits)) {
      return {
        verified: false,
        reason: `Insufficient USDC transfer to recipient: got ${delta.toString()}, expected >= ${challenge.amountBaseUnits}`,
      };
    }
    return { verified: true, payer: proof.payer || "solana-spl-payer" };
  } catch (err) {
    return {
      verified: false,
      reason: `Solana x402 verification failed: ${redactUrlsInText(err instanceof Error ? err.message : String(err))}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

export function getContributorCountForUnion(store: FtdpStore, unionId: string): number {
  const ag = ensureAgenticState(store);
  const pubSet = new Set<string>();
  const union = store.state.unions[unionId];
  if (union) {
    for (const depId of union.deploymentIds) pubSet.add(depId);
  }
  const pubCounts = ag.publisherSignalCounts[unionId] || {};
  for (const pub of Object.keys(pubCounts)) pubSet.add(pub);
  return pubSet.size;
}

export function computeUnionConsentRoot(store: FtdpStore, unionId: string): string {
  const ag = ensureAgenticState(store);
  const union = store.state.unions[unionId];
  const parts: string[] = [];
  if (union) {
    for (const depId of [...union.deploymentIds].sort()) {
      const tree = store.buildConsentTree(depId);
      parts.push(`${depId}:${tree.root}`);
    }
  }
  const sigs = ag.signals[unionId] || [];
  parts.push(`signals:${sigs.length}:${sigs[sigs.length - 1]?.signalId || "none"}`);
  return sha256Prefixed(`ftdp-union-consent:${unionId}:${parts.join("|")}`);
}

function applyKAnonAndNoiseToMap(params: {
  counts: Map<string, number>;
  actors: Map<string, Set<string>>;
  kThreshold: number;
  sigmaSq: number;
  stream: ReturnType<typeof createDeterministicByteStream>;
  includeOtherBucket?: boolean;
}): { out: Record<string, number>; suppressedBuckets: number } {
  const { counts, actors, kThreshold, sigmaSq, stream, includeOtherBucket = true } = params;
  const surviving: Array<[string, number]> = [];
  let suppressedBuckets = 0;
  let suppressedCount = 0;
  const suppressedActors = new Set<string>();

  const entries = Array.from(counts.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  for (const [key, val] of entries) {
    const distinct = actors.get(key)?.size ?? 0;
    if (distinct < kThreshold) {
      suppressedBuckets += 1;
      suppressedCount += val;
      for (const act of actors.get(key) || []) suppressedActors.add(act);
    } else {
      surviving.push([key, val]);
    }
  }

  // Complementary suppression: if exactly 1 bucket was suppressed and >=1 survived,
  // also suppress the smallest surviving bucket so it cannot be recovered by subtraction.
  if (suppressedBuckets === 1 && surviving.length >= 1) {
    surviving.sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]));
    const [secKey, secVal] = surviving.shift()!;
    suppressedBuckets += 1;
    suppressedCount += secVal;
    for (const act of actors.get(secKey) || []) suppressedActors.add(act);
  }

  const out: Record<string, number> = {};
  surviving.sort((a, b) => a[0].localeCompare(b[0]));
  for (const [key, val] of surviving) {
    const noisy = Math.max(0, val + sampleDiscreteGaussian(sigmaSq, stream));
    if (noisy > 0) out[key] = noisy;
  }

  if (includeOtherBucket && suppressedCount > 0 && suppressedActors.size >= kThreshold) {
    const noisyOther = Math.max(0, suppressedCount + sampleDiscreteGaussian(sigmaSq, stream));
    if (noisyOther > 0) out.other_suppressed = noisyOther;
  }

  return { out, suppressedBuckets };
}

/**
 * Builds a strictly aggregated, zero-PII cohort payload for a Data Union.
 * Never returns raw uidHashes, emails, IPs, or individual rows.
 * In strict anti-reconstruction mode (auto-on in production), enforces:
 *   - exact canonical topic matching
 *   - user contribution clamping (<= 3 events/uidHash/epoch)
 *   - hourly frozen epoch snapshot caching
 *   - k >= 20 suppression with complementary suppression
 *   - deterministic HMAC-seeded Discrete Gaussian (zCDP) noise
 */
export interface CrossEpochBudgetResult {
  allowed: boolean;
  windowSec: number;
  distinctEpochsUsed: number;
  maxRho: number;
  rhoSpent: number;
  retryAfterSec: number;
  error?: string;
}

/**
 * Rolling 7-day cross-epoch zCDP budget per (unionId, topic, buyerKey).
 * Repeat queries inside the same frozen hourly epoch cost 0 extra budget;
 * patient hour-over-hour averaging across > 6 distinct epochs in 7 days is blocked (HTTP 429).
 */
function collectDistinctActorsForRegion(
  store: FtdpStore,
  unionId: string,
  filterNorm: string | undefined,
  activeRegion: string | undefined,
  stopAt?: number
): Set<string> {
  const ag = ensureAgenticState(store);
  const distinctActors = new Set<string>();
  const union = store.state.unions[unionId];
  const depIds = union ? union.deploymentIds : Object.keys(store.state.deployments);
  for (const depId of depIds) {
    for (const chunk of store.iterateAnonRecords(depId, { batchSize: 1000 })) {
      for (const rec of chunk) {
        const uidHash = rec.meta.uidHash || "";
        if (!uidHash || rec.anon.syntheticCohort === true) continue;
        if (isConsentRevoked(store, { unionId, uidHash })) continue;
        const cat = typeof rec.anon.topic === "string" && rec.anon.topic.trim() ? rec.anon.topic.trim().toLowerCase() : "general";
        if (filterNorm && cat !== filterNorm) continue;
        const recReg =
          typeof rec.anon.region === "string" && rec.anon.region.trim()
            ? normalizeRegionCohort(rec.anon.region) || undefined
            : undefined;
        if (activeRegion && !regionMatchesFilter(recReg, activeRegion)) continue;
        distinctActors.add(`u:${uidHash}`);
        if (stopAt !== undefined && distinctActors.size >= stopAt) return distinctActors;
      }
    }
  }
  for (const sig of ag.signals[unionId] || []) {
    const cat = String(sig.category || "").trim().toLowerCase();
    if (filterNorm && cat !== filterNorm) continue;
    const sigReg = typeof sig.region === "string" && sig.region.trim() ? sig.region.trim().toUpperCase() : undefined;
    if (activeRegion && !regionMatchesFilter(sigReg, activeRegion)) continue;
    distinctActors.add(sig.publisherId ? `p:${sig.publisherId}` : `s:${sig.signalId}`);
    if (stopAt !== undefined && distinctActors.size >= stopAt) return distinctActors;
  }
  return distinctActors;
}

function countDistinctActorsForRegion(
  store: FtdpStore,
  unionId: string,
  filterNorm: string | undefined,
  activeRegion: string | undefined
): number {
  return collectDistinctActorsForRegion(store, unionId, filterNorm, activeRegion, X402_K_THRESHOLD).size;
}

function resolveRegionCohortRollup(
  store: FtdpStore,
  unionId: string,
  filterNorm: string | undefined,
  regionNorm: string | undefined,
  strict: boolean
): {
  resolvedRegion: string;
  regionRolledUp: boolean;
  regionRollupReason?: "subregion_below_k_threshold" | "country_below_k_threshold";
} {
  if (!regionNorm) return { resolvedRegion: "GLOBAL", regionRolledUp: false };
  if (!strict) return { resolvedRegion: regionNorm, regionRolledUp: false };
  if (countDistinctActorsForRegion(store, unionId, filterNorm, regionNorm) >= X402_K_THRESHOLD) {
    // Residual-k check: suppress subregion release if parent \ child has 1..k-1 distinct actors
    if (regionNorm.includes("-")) {
      const parent = getRegionParentCountry(regionNorm);
      const childActors = collectDistinctActorsForRegion(store, unionId, filterNorm, regionNorm);
      const parentActors = collectDistinctActorsForRegion(store, unionId, filterNorm, parent);
      let residual = 0;
      for (const actor of parentActors) {
        if (!childActors.has(actor)) {
          residual += 1;
          if (residual >= X402_K_THRESHOLD) break;
        }
      }
      if (residual > 0 && residual < X402_K_THRESHOLD) {
        return {
          resolvedRegion: parent,
          regionRolledUp: true,
          regionRollupReason: "subregion_below_k_threshold",
        };
      }
    }
    return { resolvedRegion: regionNorm, regionRolledUp: false };
  }
  if (regionNorm.includes("-")) {
    const parent = getRegionParentCountry(regionNorm);
    if (countDistinctActorsForRegion(store, unionId, filterNorm, parent) >= X402_K_THRESHOLD) {
      return {
        resolvedRegion: parent,
        regionRolledUp: true,
        regionRollupReason: "subregion_below_k_threshold",
      };
    }
  }
  return {
    resolvedRegion: "GLOBAL",
    regionRolledUp: true,
    regionRollupReason: "country_below_k_threshold",
  };
}

export function checkAndConsumeCrossEpochBudget(
  store: FtdpStore,
  params: {
    unionId: string;
    topicFilter?: string;
    regionFilter?: string;
    buyerKey: string;
    nowSec: number;
    strict?: boolean;
    dryRun?: boolean;
    epochDurationSec?: number;
  }
): CrossEpochBudgetResult {
  const strict = isAntiReconstructionStrict(params.strict);
  const maxRho =
    epsilonDeltaToRho(X402_EPOCH_EPSILON, DEFAULT_DP_DELTA) * X402_CROSS_EPOCH_MAX_EPSILON;
  if (!strict) {
    return {
      allowed: true,
      windowSec: X402_CROSS_EPOCH_WINDOW_SEC,
      distinctEpochsUsed: 0,
      maxRho: 0,
      rhoSpent: 0,
      retryAfterSec: 0,
    };
  }
  const ag = ensureAgenticState(store);
  if (!ag.crossEpochTopicBudgets) ag.crossEpochTopicBudgets = {};
  const epochDur = params.epochDurationSec === X402_COARSE_DAILY_EPOCH_SEC
    ? X402_COARSE_DAILY_EPOCH_SEC
    : X402_EPOCH_DURATION_SEC;
  const epochId = Math.floor(params.nowSec / epochDur);
  const filterNorm = normalizeExactTopicFilter(params.topicFilter);
  const topicNorm = filterNorm || "*";
  // Key cross-epoch budget on union+topic+buyer (independent of overlapping region filters)
  // so querying GLOBAL, US, and US-CA cannot multiply the 7-day privacy budget for the same users.
  const secret = getOrInitEpochNoiseSecret(store);
  const ledgerKey = crypto
    .createHmac("sha256", secret)
    .update(`${params.unionId}|${epochDur}|${topicNorm}|${params.buyerKey}`, "utf8")
    .digest("hex")
    .slice(0, 32);

  let entry = Object.hasOwn(ag.crossEpochTopicBudgets, ledgerKey)
    ? ag.crossEpochTopicBudgets[ledgerKey]
    : undefined;
  const expired = !entry || params.nowSec - entry.windowStartSec >= X402_CROSS_EPOCH_WINDOW_SEC;
  if (expired) {
    entry = {
      rhoSpent: 0,
      epochIds: [],
      maxRho,
      windowStartSec: params.nowSec,
      updatedAt: params.nowSec,
    };
  }

  // Same frozen epoch costs zero extra budget (returns identical cached snapshot)
  if (entry!.epochIds.includes(epochId)) {
    return {
      allowed: true,
      windowSec: X402_CROSS_EPOCH_WINDOW_SEC,
      distinctEpochsUsed: entry!.epochIds.length,
      maxRho: entry!.maxRho,
      rhoSpent: entry!.rhoSpent,
      retryAfterSec: 0,
    };
  }

  const perEpochRho = epsilonDeltaToRho(X402_EPOCH_EPSILON, DEFAULT_DP_DELTA);
  const nextRho = entry!.rhoSpent + perEpochRho;
  const retryAfterSec = Math.max(
    60,
    entry!.windowStartSec + X402_CROSS_EPOCH_WINDOW_SEC - params.nowSec
  );
  if (nextRho > entry!.maxRho + 1e-12) {
    return {
      allowed: false,
      windowSec: X402_CROSS_EPOCH_WINDOW_SEC,
      distinctEpochsUsed: entry!.epochIds.length,
      maxRho: entry!.maxRho,
      rhoSpent: entry!.rhoSpent,
      retryAfterSec,
      error: "cross_epoch_privacy_budget_exhausted",
    };
  }

  if (!Object.hasOwn(ag.crossEpochTopicBudgets, ledgerKey) &&
      Object.keys(ag.crossEpochTopicBudgets).length >= MAX_CROSS_EPOCH_BUDGET_ENTRIES) {
    // Prune strictly expired windows only — never evict active cross-epoch budgets
    for (const [k, v] of Object.entries(ag.crossEpochTopicBudgets)) {
      if (params.nowSec - v.windowStartSec >= X402_CROSS_EPOCH_WINDOW_SEC) {
        delete ag.crossEpochTopicBudgets[k];
      }
    }
    if (Object.keys(ag.crossEpochTopicBudgets).length >= MAX_CROSS_EPOCH_BUDGET_ENTRIES) {
      return {
        allowed: false,
        windowSec: X402_CROSS_EPOCH_WINDOW_SEC,
        distinctEpochsUsed: entry!.epochIds.length,
        maxRho: entry!.maxRho,
        rhoSpent: entry!.rhoSpent,
        retryAfterSec: 3600,
        error: "cross_epoch_privacy_ledger_full",
      };
    }
  }

  if (!params.dryRun) {
    entry!.rhoSpent = nextRho;
    entry!.epochIds = [...entry!.epochIds, epochId];
    entry!.updatedAt = params.nowSec;
    ag.crossEpochTopicBudgets[ledgerKey] = entry!;
  }

  return {
    allowed: true,
    windowSec: X402_CROSS_EPOCH_WINDOW_SEC,
    distinctEpochsUsed: params.dryRun ? entry!.epochIds.length : entry!.epochIds.length,
    maxRho: entry!.maxRho,
    rhoSpent: params.dryRun ? entry!.rhoSpent : nextRho,
    retryAfterSec: 0,
  };
}

export function buildZeroPiiCohortPayload(
  store: FtdpStore,
  unionId: string,
  topicFilter?: string,
  opts?: {
    nowSec?: number;
    antiReconstructionStrict?: boolean;
    epochDurationSec?: number;
    regionFilter?: string;
    /** Set false for unauthenticated free endpoints (/sample, /public-goods) so they never exhaust shared epoch budgets. */
    consumeEpochBudget?: boolean;
  }
): FrozenUnionEpochSnapshot["payload"] {
  const ag = ensureAgenticState(store);
  const nowSec = typeof opts?.nowSec === "number" && Number.isFinite(opts.nowSec)
    ? Math.floor(opts.nowSec)
    : Math.floor(Date.now() / 1000);
  const epochDur = opts?.epochDurationSec === X402_COARSE_DAILY_EPOCH_SEC
    ? X402_COARSE_DAILY_EPOCH_SEC
    : X402_EPOCH_DURATION_SEC;
  const epochId = Math.floor(nowSec / epochDur);
  const strict = isAntiReconstructionStrict(opts?.antiReconstructionStrict);
  const consumeEpochBudget = opts?.consumeEpochBudget !== false;
  const filterNorm = normalizeExactTopicFilter(topicFilter);
  const regionNorm = normalizeRegionCohort(opts?.regionFilter);

  const emptyGuarantees: FrozenUnionEpochSnapshot["payload"]["privacyGuarantees"] = {
    antiReconstructionMode: strict ? "strict" : "standard",
    mechanism: strict ? "discrete-gaussian-zcdp" : "none",
    epochId,
    epochDurationSec: epochDur,
    kThreshold: strict ? X402_K_THRESHOLD : 0,
    maxUserEventsPerEpoch: MAX_USER_EVENTS_PER_UNION_EPOCH,
    epsilon: strict ? X402_EPOCH_EPSILON : 0,
    delta: DEFAULT_DP_DELTA,
    rhoSpent: strict ? epsilonDeltaToRho(X402_EPOCH_EPSILON, DEFAULT_DP_DELTA) : 0,
    suppressedBuckets: 0,
  };

  if (filterNorm === null || regionNorm === null) {
    return {
      unionId,
      piiFields: 0,
      contributorCount: getContributorCountForUnion(store, unionId),
      totalConsentedSignals: 0,
      freshnessTimestamp: strict ? epochId * epochDur : 0,
      topCategories: [],
      engagementBuckets: {},
      trafficChannels: {},
      deviceClasses: {},
      regionCohorts: {},
      avgActiveReadSeconds: 0,
      privacyGuarantees: emptyGuarantees,
    };
  }

  const topicKey = filterNorm || "*";
  const makeSnapshotKey = (dimKey: string) =>
    epochDur === X402_EPOCH_DURATION_SEC
      ? `${unionId}:${epochId}:${dimKey}`
      : `${unionId}:${epochDur}:${epochId}:${dimKey}`;
  const globalSnapshotKey = makeSnapshotKey(topicKey);
  const wildcardGlobalSnapshotKey = makeSnapshotKey("*");

  const addActor = (m: Map<string, Set<string>>, key: string, actor: string) => {
    let s = m.get(key);
    if (!s) {
      s = new Set<string>();
      m.set(key, s);
    }
    s.add(actor);
  };

  const collectStats = (activeRegion?: string) => {
    const catCounts = new Map<string, number>();
    const engCounts = new Map<string, number>();
    const chCounts = new Map<string, number>();
    const devCounts = new Map<string, number>();
    const regCounts = new Map<string, number>();

    const catActors = new Map<string, Set<string>>();
    const engActors = new Map<string, Set<string>>();
    const chActors = new Map<string, Set<string>>();
    const devActors = new Map<string, Set<string>>();
    const regActors = new Map<string, Set<string>>();

    const userEventCounts = new Map<string, number>();
    const distinctActors = new Set<string>();
    let totalSignals = 0;
    let freshness = 0;
    let readSecSum = 0;
    let readSecCount = 0;
    const readSecActors = new Set<string>();

    // 1. Include consented anonRecords from enrolled deployments (clamped per uidHash)
    const union = store.state.unions[unionId];
    const depIds = union ? union.deploymentIds : Object.keys(store.state.deployments);
    for (const depId of depIds) {
      for (const chunk of store.iterateAnonRecords(depId, { batchSize: 1000 })) {
        for (const rec of chunk) {
          const uidHash = rec.meta.uidHash || "";
          if (isConsentRevoked(store, { unionId, uidHash })) continue;
          const cat = typeof rec.anon.topic === "string" && rec.anon.topic.trim() ? rec.anon.topic.trim().toLowerCase() : "general";
          if (filterNorm && cat !== filterNorm) continue;
          const recReg =
            typeof rec.anon.region === "string" && rec.anon.region.trim()
              ? normalizeRegionCohort(rec.anon.region) || undefined
              : undefined;
          if (activeRegion && !regionMatchesFilter(recReg, activeRegion)) continue;
          // Never inflate k>=20 distinct actors with missing uidHash or synthetic cohort backfills
          if (!uidHash || rec.anon.syntheticCohort === true) continue;
          const actorKey = `u:${uidHash}`;
          const prior = userEventCounts.get(actorKey) || 0;
          if (prior >= MAX_USER_EVENTS_PER_UNION_EPOCH) continue;
          userEventCounts.set(actorKey, prior + 1);
          distinctActors.add(actorKey);

          totalSignals += 1;
          if (rec.meta.timestamp > freshness) freshness = rec.meta.timestamp;
          catCounts.set(cat, (catCounts.get(cat) || 0) + 1);
          addActor(catActors, cat, actorKey);
          const ev = typeof rec.anon.event === "string" && rec.anon.event.trim() ? rec.anon.event.trim().toLowerCase() : "page_view";
          engCounts.set(ev, (engCounts.get(ev) || 0) + 1);
          addActor(engActors, ev, actorKey);
          if (typeof rec.anon.trafficChannel === "string" && rec.anon.trafficChannel.trim()) {
            const ch = rec.anon.trafficChannel.trim().toLowerCase();
            chCounts.set(ch, (chCounts.get(ch) || 0) + 1);
            addActor(chActors, ch, actorKey);
          }
          if (typeof rec.anon.deviceClass === "string" && rec.anon.deviceClass.trim() && rec.anon.deviceClass !== "unknown") {
            const dev = rec.anon.deviceClass.trim().toLowerCase();
            devCounts.set(dev, (devCounts.get(dev) || 0) + 1);
            addActor(devActors, dev, actorKey);
          }
          if (recReg) {
            regCounts.set(recReg, (regCounts.get(recReg) || 0) + 1);
            addActor(regActors, recReg, actorKey);
          }
          if (typeof rec.anon.activeReadSeconds === "number" && Number.isFinite(rec.anon.activeReadSeconds)) {
            const clampedSec = Math.max(0, Math.min(300, rec.anon.activeReadSeconds));
            readSecSum += clampedSec;
            readSecCount += 1;
            readSecActors.add(actorKey);
          }
        }
      }
    }

    // 2. Include zero-PII aggregate signals from the 1-snippet Panorama bridge / Edge LDP nodes
    // Clamp per actor consistently with MAX_USER_EVENTS_PER_UNION_EPOCH and weight ALL maps uniformly (H8 / L2 sensitivity).
    const requireSigForK = process.env.FTDP_PASSPORT_REQUIRE_SIGNATURE_FOR_K === "true";
    for (const sig of ag.signals[unionId] || []) {
      const cat = String(sig.category || "").trim().toLowerCase();
      if (filterNorm && cat !== filterNorm) continue;
      const sigReg = typeof sig.region === "string" && sig.region.trim() ? sig.region.trim().toUpperCase() : undefined;
      if (activeRegion && !regionMatchesFilter(sigReg, activeRegion)) continue;
      const meta = sig.metadata as Record<string, unknown> | undefined;
      const contribHash = typeof meta?.contributorIdHash === "string" ? meta.contributorIdHash : undefined;
      if (
        (sig.publisherId && isConsentRevoked(store, { unionId, uidHash: sig.publisherId })) ||
        (contribHash && isConsentRevoked(store, { unionId, uidHash: contribHash }))
      ) {
        continue;
      }
      if (requireSigForK && meta?.selfAttested === true) continue;
      const sybilGroup = typeof meta?.sybilGroupHash === "string" && meta.sybilGroupHash ? meta.sybilGroupHash : undefined;
      const actorKey = sybilGroup ? `sg:${sybilGroup}` : sig.publisherId ? `p:${sig.publisherId}` : `s:${sig.signalId}`;
      const prior = userEventCounts.get(actorKey) || 0;
      const remaining = MAX_USER_EVENTS_PER_UNION_EPOCH - prior;
      if (remaining <= 0) continue;
      const rawWeight = Math.max(1, Math.floor(Number.isFinite(sig.weight) ? (sig.weight as number) : 1));
      const weight = Math.min(remaining, rawWeight);
      userEventCounts.set(actorKey, prior + weight);
      distinctActors.add(actorKey);

      totalSignals += weight;
      if (sig.receivedAt > freshness) freshness = sig.receivedAt;
      catCounts.set(cat, (catCounts.get(cat) || 0) + weight);
      addActor(catActors, cat, actorKey);
      engCounts.set(sig.engagementBucket, (engCounts.get(sig.engagementBucket) || 0) + weight);
      addActor(engActors, sig.engagementBucket, actorKey);
      if (sig.trafficChannel) {
        chCounts.set(sig.trafficChannel, (chCounts.get(sig.trafficChannel) || 0) + weight);
        addActor(chActors, sig.trafficChannel, actorKey);
      }
      if (sig.deviceClass) {
        devCounts.set(sig.deviceClass, (devCounts.get(sig.deviceClass) || 0) + weight);
        addActor(devActors, sig.deviceClass, actorKey);
      }
      if (sigReg) {
        regCounts.set(sigReg, (regCounts.get(sigReg) || 0) + weight);
        addActor(regActors, sigReg, actorKey);
      }
    }

    return {
      catCounts,
      engCounts,
      chCounts,
      devCounts,
      regCounts,
      catActors,
      engActors,
      chActors,
      devActors,
      regActors,
      distinctActors,
      totalSignals,
      freshness,
      readSecSum,
      readSecCount,
      readSecActors,
    };
  };

  let regionMeta: FrozenUnionEpochSnapshot["payload"]["regionFilter"];
  let resolvedRegion = "GLOBAL";
  if (typeof regionNorm === "string") {
    const rollup = resolveRegionCohortRollup(
      store,
      unionId,
      filterNorm || undefined,
      regionNorm,
      strict
    );
    resolvedRegion = rollup.resolvedRegion;
    regionMeta = {
      requestedRegion: regionNorm,
      resolvedRegion: rollup.resolvedRegion,
      regionRolledUp: rollup.regionRolledUp,
      ...(rollup.regionRollupReason ? { regionRollupReason: rollup.regionRollupReason } : {}),
    };
  }
  const cacheDimensionKey =
    typeof regionNorm === "string" && resolvedRegion !== "GLOBAL"
      ? `${topicKey}@${resolvedRegion}`
      : topicKey;
  const snapshotKey = makeSnapshotKey(cacheDimensionKey);

  // Check snapshot cache keyed strictly on post-rollup `resolvedRegion` (never `requestedRegion`)
  if (strict && ag.unionEpochSnapshots && Object.hasOwn(ag.unionEpochSnapshots, snapshotKey)) {
    const cachedClone = JSON.parse(
      JSON.stringify(ag.unionEpochSnapshots[snapshotKey].payload)
    ) as FrozenUnionEpochSnapshot["payload"];
    if (regionMeta) {
      cachedClone.regionFilter = regionMeta;
    } else {
      delete cachedClone.regionFilter;
    }
    return cachedClone;
  }

  // Enforce cumulative per-(unionId, epochId) budget keyed on post-rollup `resolvedDimensionKey`.
  // Free read-only endpoints (`consumeEpochBudget: false`) never mutate shared `unionEpochTopicBudgets`.
  if (strict) {
    if (!ag.unionEpochTopicBudgets) ag.unionEpochTopicBudgets = {};
    const budgetKey = `${unionId}:${epochId}`;
    const perTopicRho = epsilonDeltaToRho(X402_EPOCH_EPSILON, DEFAULT_DP_DELTA);
    let budget = Object.hasOwn(ag.unionEpochTopicBudgets, budgetKey)
      ? ag.unionEpochTopicBudgets[budgetKey]
      : undefined;
    if (consumeEpochBudget && !budget) {
      budget = {
        unionId,
        epochId,
        topics: [],
        rhoSpent: 0,
        maxRho: perTopicRho * MAX_TOPICS_PER_UNION_EPOCH,
      };
      ag.unionEpochTopicBudgets[budgetKey] = budget;
    }
    const alreadyBudgeted = Boolean(budget && budget.topics.includes(cacheDimensionKey));
    const returnFallbackSnapshot = (): FrozenUnionEpochSnapshot["payload"] => {
      const fallbackKey =
        ag.unionEpochSnapshots && Object.hasOwn(ag.unionEpochSnapshots, globalSnapshotKey)
          ? globalSnapshotKey
          : ag.unionEpochSnapshots && Object.hasOwn(ag.unionEpochSnapshots, wildcardGlobalSnapshotKey)
          ? wildcardGlobalSnapshotKey
          : "";
      if (fallbackKey && ag.unionEpochSnapshots) {
        const clone = JSON.parse(
          JSON.stringify(ag.unionEpochSnapshots[fallbackKey].payload)
        ) as FrozenUnionEpochSnapshot["payload"];
        if (regionMeta) {
          clone.regionFilter = {
            ...regionMeta,
            resolvedRegion: "GLOBAL",
            regionRolledUp: true,
          };
        }
        return clone;
      }
      return {
        unionId,
        piiFields: 0,
        contributorCount: getContributorCountForUnion(store, unionId),
        totalConsentedSignals: 0,
        freshnessTimestamp: epochId * epochDur,
        topCategories: [],
        engagementBuckets: {},
        trafficChannels: {},
        deviceClasses: {},
        regionCohorts: {},
        ...(regionMeta ? { regionFilter: regionMeta } : {}),
        avgActiveReadSeconds: 0,
        privacyGuarantees: {
          ...emptyGuarantees,
          rhoSpent: budget?.rhoSpent ?? 0,
        },
      };
    };

    if (consumeEpochBudget && budget && !alreadyBudgeted) {
      if (budget.topics.length >= MAX_TOPICS_PER_UNION_EPOCH) {
        return returnFallbackSnapshot();
      }
      budget.topics.push(cacheDimensionKey);
      budget.rhoSpent += perTopicRho;
    } else if (!consumeEpochBudget && !alreadyBudgeted) {
      // Unauthenticated free callers must not spam new uncached topic/region cohorts when cache is pressured
      const snapCount = ag.unionEpochSnapshots ? Object.keys(ag.unionEpochSnapshots).length : 0;
      const targetActors = countDistinctActorsForRegion(
        store,
        unionId,
        filterNorm || undefined,
        typeof regionNorm === "string" && resolvedRegion !== "GLOBAL" ? resolvedRegion : undefined
      );
      if (snapCount >= MAX_CACHED_EPOCH_SNAPSHOTS || (filterNorm && targetActors < X402_K_THRESHOLD)) {
        return returnFallbackSnapshot();
      }
    }
  }

  const stats = collectStats(
    typeof regionNorm === "string" && resolvedRegion !== "GLOBAL" ? resolvedRegion : undefined
  );

  const {
    catCounts,
    engCounts,
    chCounts,
    devCounts,
    regCounts,
    catActors,
    engActors,
    chActors,
    devActors,
    regActors,
    totalSignals,
    freshness,
    readSecSum,
    readSecCount,
    readSecActors,
  } = stats;

  if (!strict) {
    const topCategories = Array.from(catCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([category, count]) => ({
        category,
        count,
        pct: totalSignals > 0 ? Math.round((count / totalSignals) * 100) : 0,
      }));
    return {
      unionId,
      piiFields: 0,
      contributorCount: getContributorCountForUnion(store, unionId),
      totalConsentedSignals: totalSignals,
      freshnessTimestamp: freshness,
      topCategories,
      engagementBuckets: Object.fromEntries(engCounts.entries()),
      trafficChannels: Object.fromEntries(chCounts.entries()),
      deviceClasses: Object.fromEntries(devCounts.entries()),
      regionCohorts: Object.fromEntries(regCounts.entries()),
      ...(regionMeta ? { regionFilter: regionMeta } : {}),
      avgActiveReadSeconds: readSecCount > 0 ? Math.round(readSecSum / readSecCount) : 0,
      privacyGuarantees: emptyGuarantees,
    };
  }

  // Auto-rollup subregions (< k=20 distinct actors) into parent ISO-2 country before applying k>=20 + DP noise
  const rolledRegCounts = new Map<string, number>();
  const rolledRegActors = new Map<string, Set<string>>();
  for (const [regKey, count] of regCounts.entries()) {
    const actors = regActors.get(regKey) || new Set<string>();
    const targetKey = regKey.includes("-") && actors.size < X402_K_THRESHOLD ? getRegionParentCountry(regKey) : regKey;
    rolledRegCounts.set(targetKey, (rolledRegCounts.get(targetKey) || 0) + count);
    let targetActors = rolledRegActors.get(targetKey);
    if (!targetActors) {
      targetActors = new Set<string>();
      rolledRegActors.set(targetKey, targetActors);
    }
    for (const a of actors) targetActors.add(a);
  }

  // Strict anti-reconstruction mode: deterministic HMAC-seeded Discrete Gaussian zCDP noise + k>=20
  // Uses 3 * sqrt(2) L2 sensitivity for replace/swap adjacency across buckets.
  const secret = getOrInitEpochNoiseSecret(store);
  const stream = createDeterministicByteStream(secret, `x402:${snapshotKey}`);
  const totalRho = epsilonDeltaToRho(X402_EPOCH_EPSILON, DEFAULT_DP_DELTA);
  const rhoPerStat = totalRho / 8;
  const sigmaSq = rhoToSigmaSquared(rhoPerStat, MAX_USER_EVENTS_PER_UNION_EPOCH * Math.SQRT2);
  const readSumSigmaSq = rhoToSigmaSquared(rhoPerStat, MAX_USER_EVENTS_PER_UNION_EPOCH * 300 * Math.SQRT2);

  const noisyCat = applyKAnonAndNoiseToMap({ counts: catCounts, actors: catActors, kThreshold: X402_K_THRESHOLD, sigmaSq, stream });
  const noisyEng = applyKAnonAndNoiseToMap({ counts: engCounts, actors: engActors, kThreshold: X402_K_THRESHOLD, sigmaSq, stream });
  const noisyCh = applyKAnonAndNoiseToMap({ counts: chCounts, actors: chActors, kThreshold: X402_K_THRESHOLD, sigmaSq, stream });
  const noisyDev = applyKAnonAndNoiseToMap({ counts: devCounts, actors: devActors, kThreshold: X402_K_THRESHOLD, sigmaSq, stream });
  const noisyReg = applyKAnonAndNoiseToMap({ counts: rolledRegCounts, actors: rolledRegActors, kThreshold: X402_K_THRESHOLD, sigmaSq, stream });

  const suppressedBuckets =
    noisyCat.suppressedBuckets +
    noisyEng.suppressedBuckets +
    noisyCh.suppressedBuckets +
    noisyDev.suppressedBuckets +
    noisyReg.suppressedBuckets;

  const noisyCatEntries = Object.entries(noisyCat.out);
  const noisyTotal = noisyCatEntries.reduce((acc, [, v]) => acc + v, 0);
  const topCategories = noisyCatEntries
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 12)
    .map(([category, count]) => ({
      category,
      count,
      pct: noisyTotal > 0 ? Math.round((count / noisyTotal) * 100) : 0,
    }));

  const noisyReadCount = readSecActors.size >= X402_K_THRESHOLD
    ? Math.max(0, readSecCount + sampleDiscreteGaussian(sigmaSq, stream))
    : 0;
  const noisyReadSum = readSecActors.size >= X402_K_THRESHOLD && noisyReadCount >= X402_K_THRESHOLD
    ? Math.max(0, readSecSum + sampleDiscreteGaussian(readSumSigmaSq, stream))
    : 0;

  // Store canonical snapshot WITHOUT caller-specific `requestedRegion` so rolled-up aliases share one entry cleanly
  const storedPayload: FrozenUnionEpochSnapshot["payload"] = {
    unionId,
    piiFields: 0,
    contributorCount: getContributorCountForUnion(store, unionId),
    totalConsentedSignals: noisyTotal,
    freshnessTimestamp: epochId * epochDur,
    topCategories,
    engagementBuckets: noisyEng.out,
    trafficChannels: noisyCh.out,
    deviceClasses: noisyDev.out,
    regionCohorts: noisyReg.out,
    avgActiveReadSeconds: noisyReadCount >= X402_K_THRESHOLD ? Math.min(300, Math.round(noisyReadSum / noisyReadCount)) : 0,
    privacyGuarantees: {
      ...emptyGuarantees,
      rhoSpent: totalRho,
      suppressedBuckets,
    },
  };

  if (!ag.unionEpochSnapshots) ag.unionEpochSnapshots = {};
  ag.unionEpochSnapshots[snapshotKey] = {
    key: snapshotKey,
    unionId,
    epochId,
    topicFilter: filterNorm,
    ...(typeof regionNorm === "string" && resolvedRegion !== "GLOBAL" ? { regionFilter: resolvedRegion } : {}),
    createdAt: nowSec,
    payload: JSON.parse(JSON.stringify(storedPayload)) as FrozenUnionEpochSnapshot["payload"],
  };
  const payload: FrozenUnionEpochSnapshot["payload"] = regionMeta
    ? { ...storedPayload, regionFilter: regionMeta }
    : storedPayload;
  // NEVER evict active current-epoch snapshots (prevents DP noise cancellation across cache evictions).
  // Prune strictly expired past-epoch snapshots and past-epoch topic budgets.
  const snapKeys = Object.keys(ag.unionEpochSnapshots);
  if (snapKeys.length > MAX_CACHED_EPOCH_SNAPSHOTS) {
    const expiredSnapKeys = snapKeys
      .filter((k) => ag.unionEpochSnapshots![k] && ag.unionEpochSnapshots![k].epochId < epochId)
      .sort((a, b) => (ag.unionEpochSnapshots![a]?.createdAt || 0) - (ag.unionEpochSnapshots![b]?.createdAt || 0));
    let excess = snapKeys.length - MAX_CACHED_EPOCH_SNAPSHOTS;
    for (const k of expiredSnapKeys) {
      if (excess <= 0) break;
      delete ag.unionEpochSnapshots[k];
      excess -= 1;
    }
  }
  if (ag.unionEpochTopicBudgets) {
    for (const bk of Object.keys(ag.unionEpochTopicBudgets)) {
      if (ag.unionEpochTopicBudgets[bk].epochId < epochId - 2) {
        delete ag.unionEpochTopicBudgets[bk];
      }
    }
  }
  store.persist();

  return payload;
}

function computeUnionDeploymentTelemetry(
  store: FtdpStore,
  unionId: string
): { depEventCount: number; latestDepTs: number } {
  const union = store.state.unions[unionId];
  const depIds = union?.deploymentIds || [];
  let depEventCount = 0;
  let latestDepTs = 0;
  for (const depId of depIds) {
    // O(1) SQL counter + O(log N) latest timestamp on SQL-backed stores (zero RAM hydration!)
    if (store.usesSqlBackedRecords()) {
      depEventCount += store.getRecordCount(depId);
      const depLatest = store.getLatestTimestamp(depId);
      const tsSec = depLatest > 1e12 ? Math.floor(depLatest / 1000) : depLatest;
      if (tsSec > latestDepTs) latestDepTs = tsSec;
      continue;
    }
    for (const chunk of store.iterateAnonRecords(depId, { batchSize: 1000 })) {
      for (const rec of chunk) {
        if (isConsentRevoked(store, { unionId, uidHash: rec.meta.uidHash })) continue;
        depEventCount += 1;
        const ts = Number(rec.meta.timestamp || 0);
        const tsSec = ts > 1e12 ? Math.floor(ts / 1000) : ts;
        if (tsSec > latestDepTs) latestDepTs = tsSec;
      }
    }
  }
  return { depEventCount, latestDepTs };
}

export function listX402Catalog(store: FtdpStore, nowSec = Math.floor(Date.now() / 1000)) {
  const ag = ensureAgenticState(store);
  return Object.values(ag.unionCatalog).map((u: UnionCatalogProfile) => {
    const { depEventCount, latestDepTs } = computeUnionDeploymentTelemetry(store, u.id);
    const combinedSignalCount = Math.max(u.stats.signalCount || 0, 0) + depEventCount;
    const combinedLastSignalAt = Math.max(u.stats.lastSignalAt || 0, latestDepTs);
    return {
      id: u.id,
      name: u.name,
      category: u.category,
      pricePerQueryUsdc: u.pricePerQueryUsdc,
      splitBps: u.splitBps,
      description: u.description,
      zeroPiiGuaranteed: true,
      piiFields: 0,
      contributorCount: getContributorCountForUnion(store, u.id),
      freshnessTimestamp: combinedLastSignalAt,
      schema: u.schema,
      schemaHash: computeSchemaHash(u.schema),
      stats: {
        ...u.stats,
        signalCount: combinedSignalCount,
        lastSignalAt: combinedLastSignalAt,
      },
      sampleUrl: `/v1/x402/unions/${encodeURIComponent(u.id)}/sample`,
      qualitySla: computeUnionQualitySla(store, u.id, nowSec),
      subscriptionPlans: buildSubscriptionPlansForUnion(u),
    };
  });
}

export async function handleX402UnionQuery(params: {
  store: FtdpStore;
  unionId: string;
  topicFilter?: string;
  regionFilter?: string;
  headers: Record<string, string | string[] | undefined>;
  queryProof?: string | null;
  agentKey: StoredAgentKey | null;
  actorId: string;
  nowSec: number;
  signingSecret: string;
  piiCrypto?: PiiEnvelopeCrypto;
  paymentVerifier?: X402PaymentVerifier;
  webhookFetchOpts?: Pick<SafeFetchOptions, "lookupAll" | "fetchImpl" | "timeoutMs">;
  antiReconstructionStrict?: boolean;
}): Promise<{
  status: number;
  extraHeaders?: Record<string, string>;
  body: Record<string, unknown>;
}> {
  const { store, unionId: rawUnionId, topicFilter, regionFilter, headers, queryProof, agentKey, actorId, nowSec, signingSecret } = params;
  const unionId = resolveCanonicalUnionId(rawUnionId);
  const ag = ensureAgenticState(store);
  const profile = ag.unionCatalog[unionId];
  if (!profile) {
    return { status: 404, body: { error: "Data Union not found", unionId } };
  }
  if (topicFilter !== undefined && normalizeExactTopicFilter(topicFilter) === null) {
    return {
      status: 400,
      body: {
        error: "invalid_topic_filter",
        message: "Topic filter must be a canonical lowercase slug matching ^[a-z0-9][a-z0-9_-]{0,63}$",
      },
    };
  }
  const regionNorm = normalizeRegionCohort(regionFilter);
  if (regionFilter !== undefined && regionNorm === null) {
    return {
      status: 400,
      body: {
        error: "invalid_region_filter",
        message: "Region filter must be a coarse ISO-2 country or state/timezone cohort (e.g. US, US-CA, US-ET)",
      },
    };
  }

  // Emergency 1-click Kill Switch check
  if (ag.killSwitch.active) {
    return {
      status: 503,
      body: {
        error: "agentic_kill_switch_active",
        message: "Autonomous Data Union licensing is temporarily frozen by operator kill switch",
        reason: ag.killSwitch.reason || "Operator emergency freeze",
      },
    };
  }

  // KYA Trust Score evaluation: block abusive scrapers & apply discounts for trusted / verified_partner
  const kya = evaluateKyaReputation(store, actorId, nowSec);
  if (kya.tier === "blocked") {
    return {
      status: 403,
      body: {
        error: "kya_blocked",
        message: "Agent actor is throttled/blocked due to low KYA trust score",
        kya: { actorId: kya.actorId, score: kya.score, tier: kya.tier },
      },
    };
  }

  const effectivePriceUsdc = Number(
    Math.max(0.0001, profile.pricePerQueryUsdc * (1 - kya.discountPct / 100)).toFixed(6)
  );
  const tenantId = agentKey?.tenantId || actorId;

  if (queryProof && queryProof.trim()) {
    return {
      status: 400,
      body: {
        error: "payment_proof_in_query_forbidden",
        message: "Send x402 payment proof in the X-Payment header, never in the URL query string",
      },
    };
  }

  // Check portable Ed25519 capability token (`x-ftdp-capability`) before minting a new x402 invoice
  const capTokenRaw =
    typeof headers["x-ftdp-capability"] === "string"
      ? headers["x-ftdp-capability"].trim()
      : "";
  if (capTokenRaw) {
    const authCap = authenticateUnionCapabilityHeader({
      store,
      signingSecret,
      token: capTokenRaw,
      unionId,
      topicFilter,
      nowSec,
      increment: false,
    });
    if (!authCap.ok) {
      return {
        status: authCap.status,
        body: { error: "capability_invalid", message: authCap.error },
      };
    }
    const capCeilingPre = checkAndConsumeTenantCeiling(store, {
      tenantId,
      spendUsdc: 0,
      queriesDelta: 1,
      fallbackSpendCeiling: agentKey?.dailySpendCeilingUsdc,
      fallbackQueryCeiling: agentKey?.dailyQueryCeiling,
      nowSec,
      dryRun: true,
    });
    if (!capCeilingPre.allowed) {
      return {
        status: 429,
        body: {
          error: "daily_ceiling_exceeded",
          message: capCeilingPre.reason,
          remainingSpendUsdc: capCeilingPre.remainingSpendUsdc,
          remainingQueries: capCeilingPre.remainingQueries,
        },
      };
    }
    const rootCapId =
      authCap.verification.chainIds && authCap.verification.chainIds.length > 0
        ? authCap.verification.chainIds[authCap.verification.chainIds.length - 1]
        : authCap.verification.payload?.id;
    const rootCapRec =
      rootCapId && ag.capabilityRecords && Object.hasOwn(ag.capabilityRecords, rootCapId)
        ? ag.capabilityRecords[rootCapId]
        : undefined;
    const capBuyerKey = rootCapRec?.ownerActorId || authCap.verification.rootIssuer || actorId;
    const capBudgetPre = checkAndConsumeCrossEpochBudget(store, {
      unionId,
      topicFilter,
      regionFilter: typeof regionNorm === "string" ? regionNorm : undefined,
      buyerKey: capBuyerKey,
      nowSec,
      strict: params.antiReconstructionStrict,
      dryRun: true,
    });
    if (!capBudgetPre.allowed) {
      return {
        status: 429,
        extraHeaders: { "Retry-After": String(capBudgetPre.retryAfterSec) },
        body: {
          error: capBudgetPre.error || "cross_epoch_privacy_budget_exhausted",
          message:
            "Rolling 7-day cross-epoch privacy budget exhausted for this (unionId, topic, buyer). Repeat queries inside the current hour are free; retry after window reset.",
          crossEpochBudget: capBudgetPre,
        },
      };
    }
    // Consume capability quota, tenant ceiling, and DP budget ONLY after all checks pass
    const capConsumed = consumeVerifiedCapabilityQuota({
      store,
      token: capTokenRaw,
      check: authCap.verification,
      nowSec,
    });
    if (!capConsumed.ok) {
      return {
        status: capConsumed.status,
        body: { error: "capability_invalid", message: capConsumed.error },
      };
    }
    checkAndConsumeTenantCeiling(store, {
      tenantId,
      spendUsdc: 0,
      queriesDelta: 1,
      fallbackSpendCeiling: agentKey?.dailySpendCeilingUsdc,
      fallbackQueryCeiling: agentKey?.dailyQueryCeiling,
      nowSec,
      dryRun: false,
    });
    const capBudget = checkAndConsumeCrossEpochBudget(store, {
      unionId,
      topicFilter,
      regionFilter: typeof regionNorm === "string" ? regionNorm : undefined,
      buyerKey: capBuyerKey,
      nowSec,
      strict: params.antiReconstructionStrict,
      dryRun: false,
    });
    const cohortData = buildZeroPiiCohortPayload(store, unionId, topicFilter, {
      nowSec,
      antiReconstructionStrict: params.antiReconstructionStrict,
      regionFilter: typeof regionNorm === "string" ? regionNorm : undefined,
    });
    const receipt = issueConsentReceipt({
      unionId,
      contributorCount: cohortData.contributorCount,
      consentRoot: computeUnionConsentRoot(store, unionId),
      schemaHash: computeSchemaHash(profile.schema),
      timestamp: nowSec,
      licenseType: "x402_query",
      signingSecret,
      buyerActorId: authCap.verification.payload?.aud || actorId,
      amountUsdc: 0,
    });
    ag.receipts[receipt.receiptId] = receipt;
    store.persist();
    return {
      status: 200,
      body: {
        settled: true,
        protocol: "ftdp-capability",
        unionId,
        capability: {
          id: authCap.verification.payload?.id,
          rootIssuer: authCap.verification.rootIssuer,
          depth: authCap.verification.depth,
          chainIds: authCap.verification.chainIds,
        },
        data: cohortData,
        crossEpochBudget: capBudget,
        receipt,
      },
    };
  }

  // Check prepaid 1-click USDC Subscription Pass header before minting a new x402 invoice
  const subTokenRaw =
    typeof headers["x-ftdp-subscription-pass"] === "string"
      ? headers["x-ftdp-subscription-pass"].trim()
      : "";
  if (subTokenRaw) {
    const authPass = authenticateSubscriptionPass(store, subTokenRaw, unionId, nowSec);
    if (!authPass.ok) {
      return {
        status: authPass.status,
        body: { error: "subscription_pass_invalid", message: authPass.error },
      };
    }
    const passCeilingPre = checkAndConsumeTenantCeiling(store, {
      tenantId,
      spendUsdc: 0,
      queriesDelta: 1,
      fallbackSpendCeiling: agentKey?.dailySpendCeilingUsdc,
      fallbackQueryCeiling: agentKey?.dailyQueryCeiling,
      nowSec,
      dryRun: true,
    });
    if (!passCeilingPre.allowed) {
      return {
        status: 429,
        body: {
          error: "daily_ceiling_exceeded",
          message: passCeilingPre.reason,
          remainingSpendUsdc: passCeilingPre.remainingSpendUsdc,
          remainingQueries: passCeilingPre.remainingQueries,
        },
      };
    }
    const passBudgetPre = checkAndConsumeCrossEpochBudget(store, {
      unionId,
      topicFilter,
      regionFilter: typeof regionNorm === "string" ? regionNorm : undefined,
      buyerKey: authPass.pass.buyerActorId || actorId,
      nowSec,
      strict: params.antiReconstructionStrict,
      dryRun: true,
    });
    if (!passBudgetPre.allowed) {
      return {
        status: 429,
        extraHeaders: { "Retry-After": String(passBudgetPre.retryAfterSec) },
        body: {
          error: passBudgetPre.error || "cross_epoch_privacy_budget_exhausted",
          message:
            "Rolling 7-day cross-epoch privacy budget exhausted for this (unionId, topic, buyer). Repeat queries inside the current hour are free; retry after window reset.",
          crossEpochBudget: passBudgetPre,
        },
      };
    }
    checkAndConsumeTenantCeiling(store, {
      tenantId,
      spendUsdc: 0,
      queriesDelta: 1,
      fallbackSpendCeiling: agentKey?.dailySpendCeilingUsdc,
      fallbackQueryCeiling: agentKey?.dailyQueryCeiling,
      nowSec,
      dryRun: false,
    });
    const passBudget = checkAndConsumeCrossEpochBudget(store, {
      unionId,
      topicFilter,
      regionFilter: typeof regionNorm === "string" ? regionNorm : undefined,
      buyerKey: authPass.pass.buyerActorId || actorId,
      nowSec,
      strict: params.antiReconstructionStrict,
      dryRun: false,
    });
    const feed = buildSubscriptionFeedPayload({
      store,
      pass: authPass.pass,
      topicFilter,
      regionFilter: typeof regionNorm === "string" ? regionNorm : undefined,
      nowSec,
      signingSecret,
      antiReconstructionStrict: params.antiReconstructionStrict,
    });
    return {
      status: 200,
      body: {
        settled: true,
        protocol: "subscription-pass",
        unionId,
        subscription: feed.subscription,
        data: feed.data,
        crossEpochBudget: passBudget,
        receipt: feed.receipt,
      },
    };
  }

  // Check payment proof header (URL ?paymentProof= query strings are rejected above)
  const proof = parseX402PaymentHeader(headers);
  const nowMs = nowSec * 1000;

  if (!proof) {
    // Check epoch topic cap BEFORE issuing a 402 invoice so buyers never pay for a capped fallback snapshot
    const preTopicCap = hasEpochTopicHeadroom(store, unionId, topicFilter, typeof regionNorm === "string" ? regionNorm : undefined, nowSec, params.antiReconstructionStrict);
    if (!preTopicCap.allowed) {
      return {
        status: 429,
        extraHeaders: { "Retry-After": String(preTopicCap.retryAfterSec) },
        body: {
          error: "union_epoch_topic_limit_reached",
          message: "Hourly distinct-topic privacy cap reached for this Data Union; retry next epoch or query an already-cached topic.",
        },
      };
    }

    // Check rolling 7-day cross-epoch DP budget BEFORE issuing a 402 invoice so buyers never pay for a blocked query
    const preInvoiceBudget = checkAndConsumeCrossEpochBudget(store, {
      unionId,
      topicFilter,
      regionFilter: typeof regionNorm === "string" ? regionNorm : undefined,
      buyerKey: actorId,
      nowSec,
      strict: params.antiReconstructionStrict,
      dryRun: true,
    });
    if (!preInvoiceBudget.allowed) {
      return {
        status: 429,
        extraHeaders: { "Retry-After": String(preInvoiceBudget.retryAfterSec) },
        body: {
          error: preInvoiceBudget.error || "cross_epoch_privacy_budget_exhausted",
          message:
            "Rolling 7-day cross-epoch privacy budget exhausted for this (unionId, topic, buyer). Repeat queries inside the current hour are free; retry after window reset.",
          crossEpochBudget: preInvoiceBudget,
        },
      };
    }

    // Prune expired challenges only; never evict live pending challenges under unauthenticated flood
    const challengeEntries = Object.entries(ag.x402Challenges);
    if (challengeEntries.length > 200) {
      for (const [k, c] of challengeEntries) {
        if (nowMs > c.expiresAtMs + 60_000) {
          delete ag.x402Challenges[k];
        }
      }
    }
    const activeChallengeCount = Object.keys(ag.x402Challenges).length;
    if (activeChallengeCount >= 2000) {
      return {
        status: 429,
        extraHeaders: { "Retry-After": "60" },
        body: {
          error: "x402_challenge_capacity_reached",
          message: "Too many active pending x402 payment challenges; retry shortly",
        },
      };
    }
    const consumedEntries = Object.entries(ag.x402ConsumedTxs);
    if (consumedEntries.length > 500) {
      for (const [txSig, consumedAtSec] of consumedEntries) {
        if (nowSec - consumedAtSec > X402_CROSS_EPOCH_WINDOW_SEC) {
          delete ag.x402ConsumedTxs[txSig];
        }
      }
    }

    // Issue fresh single-use 15-minute x402 payment challenge
    const nonce = `du_${crypto.randomBytes(8).toString("hex")}`;
    const recipient = resolvePrimaryTreasuryRecipient(store, unionId);
    const mint = resolveUsdcMint();
    const amountBaseUnits = usdcToBaseUnits(effectivePriceUsdc);
    const memo = `ftdp:x402:${nonce}`;
    const expiresAtMs = nowMs + X402_NONCE_TTL_MS;

    ag.x402Challenges[nonce] = {
      nonce,
      unionId,
      recipient,
      mint,
      amountUsdc: effectivePriceUsdc,
      amountBaseUnits,
      memo,
      expiresAtMs,
      createdAtMs: nowMs,
      buyerActorId: actorId,
      resourceKind: "x402_query",
      resourceId: unionId,
    };
    // Avoid synchronous fsync on every unpaid 402 GET under high challenge load
    if (activeChallengeCount < 50 || nowMs - lastUnpaidChallengePersistMs >= 10_000) {
      lastUnpaidChallengePersistMs = nowMs;
      store.persist();
    }

    const requirements: X402PaymentRequirements = {
      scheme: "exact-solana-spl",
      network: "solana:mainnet-beta",
      mint,
      recipient,
      amountUsdc: effectivePriceUsdc,
      amountRaw: amountBaseUnits,
      amountBaseUnits,
      nonce,
      memo,
      expiresAt: new Date(expiresAtMs).toISOString(),
      revenueSplit: {
        publishersPct: profile.splitBps.publishers / 100,
        protocolPct: profile.splitBps.protocol / 100,
      },
      ...(kya.discountPct > 0 ? { kyaDiscountPct: kya.discountPct } : {}),
    };

    return {
      status: 402,
      extraHeaders: {
        "X-Payment-Requirements": encodePaymentRequirementsHeader(requirements),
      },
      body: {
        error: "payment_required",
        protocol: "x402",
        unionId,
        paymentRequirements: requirements,
      },
    };
  }

  // Validate payment proof against issued challenge (atomic single-use nonce + replay protection + Object.hasOwn)
  const challenge = Object.hasOwn(ag.x402Challenges, proof.nonce) ? ag.x402Challenges[proof.nonce] : undefined;
  if (
    !challenge ||
    challenge.unionId !== unionId ||
    (challenge.resourceKind && challenge.resourceKind !== "x402_query")
  ) {
    recordKyaEvent(store, actorId, { policyViolations: 1 }, nowSec);
    store.persist();
    return { status: 402, body: { error: "invalid_payment_nonce", message: "Unknown or mismatched x402 nonce" } };
  }
  if (challenge.buyerActorId && challenge.buyerActorId !== actorId) {
    recordKyaEvent(store, actorId, { policyViolations: 1 }, nowSec);
    store.persist();
    return {
      status: 403,
      body: {
        error: "challenge_actor_mismatch",
        message: "x402 payment challenge is bound to a different buyer actor",
      },
    };
  }
  if (challenge.consumedAtMs) {
    recordKyaEvent(store, actorId, { policyViolations: 1 }, nowSec);
    store.persist();
    return { status: 409, body: { error: "nonce_already_consumed", message: "x402 nonce replay rejected" } };
  }
  if (nowMs > challenge.expiresAtMs) {
    return { status: 402, body: { error: "nonce_expired", message: "x402 payment challenge expired (15-min TTL)" } };
  }
  if (Object.hasOwn(ag.x402ConsumedTxs, proof.txSignature)) {
    recordKyaEvent(store, actorId, { policyViolations: 1 }, nowSec);
    store.persist();
    return { status: 409, body: { error: "tx_already_consumed", message: "Payment transaction signature replay rejected" } };
  }

  // Atomically RESERVE per-tenant daily spend & query ceiling BEFORE await (refund synchronously on failure)
  const ceiling = checkAndConsumeTenantCeiling(store, {
    tenantId,
    spendUsdc: challenge.amountUsdc,
    queriesDelta: 1,
    fallbackSpendCeiling: agentKey?.dailySpendCeilingUsdc,
    fallbackQueryCeiling: agentKey?.dailyQueryCeiling,
    nowSec,
    dryRun: false,
  });
  if (!ceiling.allowed) {
    return {
      status: 429,
      body: {
        error: "daily_ceiling_exceeded",
        message: ceiling.reason,
        remainingSpendUsdc: ceiling.remainingSpendUsdc,
        remainingQueries: ceiling.remainingQueries,
      },
    };
  }
  const refundReservedCeiling = () => {
    const rec = ag.tenantCeilings[tenantId];
    const dayKey = new Date(nowSec * 1000).toISOString().slice(0, 10);
    const usage = rec?.dailyUsage?.[dayKey];
    if (usage) {
      usage.spendUsdc = Math.max(0, Number((usage.spendUsdc - challenge.amountUsdc).toFixed(6)));
      usage.queries = Math.max(0, usage.queries - 1);
    }
  };

  // Verify settlement proof
  const verifyResult = params.paymentVerifier
    ? await params.paymentVerifier({ challenge, proof })
    : await verifySolanaSplX402Payment({ challenge, proof, signingSecret });

  if (!verifyResult.verified) {
    refundReservedCeiling();
    recordKyaEvent(store, actorId, { policyViolations: 1 }, nowSec);
    store.persist();
    return {
      status: 402,
      body: {
        error: "payment_verification_failed",
        message: verifyResult.reason || "Could not verify x402 payment",
      },
    };
  }

  // Check epoch topic cap and rolling 7-day cross-epoch budget BEFORE consuming nonce or txSignature (never burn a paid tx on 429)
  if (challenge.consumedAtMs || Object.hasOwn(ag.x402ConsumedTxs, proof.txSignature)) {
    refundReservedCeiling();
    return { status: 409, body: { error: "replay_detected", message: "Concurrent x402 payment replay blocked" } };
  }
  const topicCapPre = hasEpochTopicHeadroom(store, unionId, topicFilter, typeof regionNorm === "string" ? regionNorm : undefined, nowSec, params.antiReconstructionStrict);
  if (!topicCapPre.allowed) {
    refundReservedCeiling();
    return {
      status: 429,
      extraHeaders: { "Retry-After": String(topicCapPre.retryAfterSec) },
      body: {
        error: "union_epoch_topic_limit_reached",
        message: "Hourly distinct-topic privacy cap reached for this Data Union; refusing to settle payment so you are not served a fallback snapshot.",
      },
    };
  }
  const crossEpochPre = checkAndConsumeCrossEpochBudget(store, {
    unionId,
    topicFilter,
    regionFilter: typeof regionNorm === "string" ? regionNorm : undefined,
    buyerKey: actorId,
    nowSec,
    strict: params.antiReconstructionStrict,
    dryRun: true,
  });
  if (!crossEpochPre.allowed) {
    refundReservedCeiling();
    return {
      status: 429,
      extraHeaders: { "Retry-After": String(crossEpochPre.retryAfterSec) },
      body: {
        error: crossEpochPre.error || "cross_epoch_privacy_budget_exhausted",
        message:
          "Rolling 7-day cross-epoch privacy budget exhausted for this (unionId, topic, buyer). Refusing to settle payment so hour-over-hour averaging cannot degrade DP guarantees.",
        crossEpochBudget: crossEpochPre,
      },
    };
  }
  const crossEpochCharged = checkAndConsumeCrossEpochBudget(store, {
    unionId,
    topicFilter,
    regionFilter: typeof regionNorm === "string" ? regionNorm : undefined,
    buyerKey: actorId,
    nowSec,
    strict: params.antiReconstructionStrict,
    dryRun: false,
  });
  if (!crossEpochCharged.allowed) {
    refundReservedCeiling();
    return {
      status: 429,
      extraHeaders: { "Retry-After": String(crossEpochCharged.retryAfterSec) },
      body: {
        error: crossEpochCharged.error || "cross_epoch_privacy_budget_exhausted",
        message:
          "Rolling 7-day cross-epoch privacy budget exhausted for this (unionId, topic, buyer).",
        crossEpochBudget: crossEpochCharged,
      },
    };
  }

  // ATOMIC single-use consumption only after ALL checks pass (persisted atomically at settlement below)
  challenge.consumedAtMs = nowMs;
  challenge.txSignature = proof.txSignature;
  ag.x402ConsumedTxs[proof.txSignature] = nowSec;

  // Credit 96.5% contributors / 3.5% protocol fair-trade split
  const publisherShareUsdc = Number(((challenge.amountUsdc * profile.splitBps.publishers) / 10_000).toFixed(6));
  const protocolFeeUsdc = Number((challenge.amountUsdc - publisherShareUsdc).toFixed(6));
  profile.stats.queriesCount += 1;
  profile.stats.totalUsdc = Number((profile.stats.totalUsdc + challenge.amountUsdc).toFixed(6));
  profile.stats.publisherShareUsdc = Number((profile.stats.publisherShareUsdc + publisherShareUsdc).toFixed(6));
  profile.stats.protocolFeeUsdc = Number((profile.stats.protocolFeeUsdc + protocolFeeUsdc).toFixed(6));

  // Build zero-PII cohort data & cryptographic FTDP_CONSENT_V1 receipt
  const cohortData = buildZeroPiiCohortPayload(store, unionId, topicFilter, {
    nowSec,
    antiReconstructionStrict: params.antiReconstructionStrict,
    regionFilter: typeof regionNorm === "string" ? regionNorm : undefined,
  });
  const receipt: FtdpConsentReceipt = issueConsentReceipt({
    unionId,
    contributorCount: cohortData.contributorCount,
    consentRoot: computeUnionConsentRoot(store, unionId),
    schemaHash: computeSchemaHash(profile.schema),
    timestamp: nowSec,
    licenseType: "x402_query",
    signingSecret,
    buyerActorId: actorId,
    amountUsdc: challenge.amountUsdc,
  });
  ag.receipts[receipt.receiptId] = receipt;

  // Update KYA score & Live Ledger
  const updatedKya = recordKyaEvent(store, actorId, { settledQueries: 1, settledUsdc: challenge.amountUsdc }, nowSec);
  appendLedger(store, {
    timestamp: nowSec,
    kind: "x402_query",
    unionId,
    actorId,
    amountUsdc: challenge.amountUsdc,
    publisherShareUsdc,
    protocolFeeUsdc,
    receiptId: receipt.receiptId,
    txSignature: proof.txSignature,
    summary: `Settled x402 query on ${unionId} ($${challenge.amountUsdc} USDC -> 96.5% publishers / 3.5% protocol)`,
  });
  store.persist();

  // Emit signed HMAC webhook for Panorama / partner sync (best-effort, SSRF-protected)
  await emitSignedWebhookEvent(
    store,
    "union.query_settled",
    {
      unionId,
      buyerActorId: actorId,
      amountUsdc: challenge.amountUsdc,
      publisherShareUsdc,
      protocolFeeUsdc,
      txSignature: proof.txSignature,
      receiptId: receipt.receiptId,
      piiFields: 0,
    },
    nowSec,
    params.webhookFetchOpts,
    params.piiCrypto
  );

  return {
    status: 200,
    body: {
      settled: true,
      protocol: "x402",
      unionId,
      payment: {
        nonce: challenge.nonce,
        txSignature: proof.txSignature,
        amountUsdc: challenge.amountUsdc,
        publisherShareUsdc,
        protocolFeeUsdc,
        splitBps: profile.splitBps,
      },
      kya: {
        actorId: updatedKya.actorId,
        score: updatedKya.score,
        tier: updatedKya.tier,
        discountPct: updatedKya.discountPct,
      },
      data: cohortData,
      crossEpochBudget: crossEpochCharged,
      receipt,
    },
  };
}
