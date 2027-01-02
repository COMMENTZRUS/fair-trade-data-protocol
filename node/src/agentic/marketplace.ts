import crypto from "crypto";
import { ethers } from "ethers";
import { isClaimableSolanaWallet } from "@ftdp/sdk";
import { FtdpStore } from "../store";
import { PiiEnvelopeCrypto } from "../piiCrypto";
import {
  A2aRfdRecord,
  appendLedger,
  checkAndConsumeTenantCeiling,
  ensureAgenticState,
  evaluateKyaReputation,
  getOrInitEpochNoiseSecret,
  pruneAgenticMap,
  recordKyaEvent,
  resolveCanonicalUnionId,
  resolvePrimaryTreasuryRecipient,
  resolveUsdcMint,
  StoredAgentKey,
  UnionCatalogProfile,
  X402ChallengeRecord,
} from "./agenticStore";
import { getFtdpGroth16Keypair, proveFtdpEpochGroth16 } from "./groth16Prover";
import { scanForRawPii } from "./piiGuard";
import { createDeterministicByteStream, epsilonDeltaToRho, normalizeRegionCohort, regionMatchesFilter } from "./privacyMath";
import { isConsentRevoked } from "./forceRevoke";
import { getBuiltinWasmModule } from "./builtinWasmModules";
import { executeWasmInSandbox, validateWasmBinary } from "./wasmSandbox";
import {
  dpBoundedMean,
  dpNoisyHistogram,
  dpQuantiles,
  HllSketch,
  lockEpochEpsilon,
  type MarginalSourceRow,
  runZeroPiiMmm,
  synthesizeDpMstRows,
  ThetaSketch,
} from "./openPrivacyAlgos";
import {
  computeDpSentimentRollup,
  extractSentimentObservationFromAnon,
  type SentimentObservation,
} from "./sentiment";
import {
  computeSchemaHash,
  FtdpConsentReceipt,
  issueConsentReceipt,
  sha256Prefixed,
  stableJson,
  verifyConsentReceipt,
} from "./receipts";
import {
  computeRisc0ReceiptClaim,
  Groth16Proof,
  resolvePinnedImageId,
  verifyGroth16PairingProof,
} from "./risc0Verifier";
import { computeVerifyingKeyDigest } from "./solanaAnchor";
import { assertSafeExternalUrl, SafeFetchOptions } from "./ssrfGuard";
import { mintNodeCapabilityForGrant, revokeCapabilityById } from "./accessControl";
import { bls12_381 } from "@noble/curves/bls12-381";
import { verifyComplianceEpochPublic } from "./complianceProofs";
import { clearA2aRfd, createA2aRfd, submitA2aRfdQuote, validateA2aRfdInput } from "./stewardAndA2a";
import {
  buildZeroPiiCohortPayload,
  checkAndConsumeCrossEpochBudget,
  computeUnionConsentRoot,
  encodePaymentRequirementsHeader,
  getContributorCountForUnion,
  parseX402PaymentHeader,
  usdcToBaseUnits,
  X402_COARSE_DAILY_EPOCH_SEC,
  verifySolanaSplX402Payment,
  X402_K_THRESHOLD,
  X402PaymentRequirements,
  X402PaymentVerifier,
} from "./x402";

export const MAX_SUBSCRIPTION_PASSES = 2000;
export const MAX_COMPUTE_ALGORITHMS = 500;
export const MAX_PUBLIC_GOOD_DATASETS = 200;
export const MAX_LINEAGE_MANIFESTS = 1000;
const MAX_X402_CHALLENGES = 2000;
const MAX_X402_CHALLENGES_PER_ACTOR = 50;
const MAX_RECEIPTS = 5000;

export type SubscriptionTier = "24h" | "30d" | "annual";
export type ComputeRuntime = "wasm" | "docker";
export type BaseComputeKind =
  | "audience_overlap"
  | "conversion_attribution"
  | "topic_affinity_lift"
  | "ai_rag_feature_summary"
  | "engagement_benchmark"
  | "cohort_trend_scorer"
  | "dp_synthetic_export"
  | "psi_conversion_match"
  | "sentiment_analysis";
export type PublicGoodLicense = "CC-BY-4.0" | "CC0-1.0" | "Apache-2.0" | "MIT";
export type TrainingPurpose = "pretraining" | "fine_tuning" | "rag_grounding" | "rlhf_evaluation";

const VALID_TIERS = new Set<SubscriptionTier>(["24h", "30d", "annual"]);
const VALID_RUNTIMES = new Set<ComputeRuntime>(["wasm", "docker"]);
const VALID_COMPUTE_KINDS = new Set<BaseComputeKind>([
  "audience_overlap",
  "conversion_attribution",
  "topic_affinity_lift",
  "ai_rag_feature_summary",
  "engagement_benchmark",
  "cohort_trend_scorer",
  "dp_synthetic_export",
  "psi_conversion_match",
  "sentiment_analysis",
]);
const VALID_LICENSES = new Set<PublicGoodLicense>(["CC-BY-4.0", "CC0-1.0", "Apache-2.0", "MIT"]);
const VALID_TRAINING_PURPOSES = new Set<TrainingPurpose>([
  "pretraining",
  "fine_tuning",
  "rag_grounding",
  "rlhf_evaluation",
]);
const SHA256_PIN_RE = /^(?:sha256:|0x)?([0-9a-f]{64})$/i;
const SOLANA_PUBKEY_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{2,63}$/;
const OCI_REF_RE = /^[a-z0-9]+(?:[._-][a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)+(?::[a-zA-Z0-9_.-]{1,64})?(?:@sha256:[0-9a-f]{64})?$/;

export interface UnionQualitySla {
  unionId: string;
  score: number;
  maxScore: 100;
  grade: "A+" | "A" | "B" | "C" | "Emerging";
  evaluatedAt: number;
  freshnessSecondsAgo: number | null;
  breakdown: {
    zeroPiiIntegrity: number;
    zkProofHealth: number;
    freshnessSla: number;
    contributorDiversity: number;
    sybilConsentHygiene: number;
  };
  flags: {
    groth16Verified: boolean;
    onChainAnchored: boolean;
    piiFields: 0;
    flaggedSybilCount: number;
  };
}

export interface SubscriptionPlanOption {
  tier: SubscriptionTier;
  label: string;
  durationSec: number;
  priceUsdc: number;
  queryQuota: number;
  currency: "USDC";
  zeroTokensRequired: true;
  splitBps: { publishers: number; protocol: number };
}

export interface SubscriptionPassRecord {
  passId: string;
  tokenHash: string;
  tokenPrefix: string;
  unionId: string;
  tier: SubscriptionTier;
  buyerActorId: string;
  tenantId: string;
  priceUsdc: number;
  publisherShareUsdc: number;
  protocolFeeUsdc: number;
  txSignature: string;
  receiptId: string;
  accessPermissionGrantId: string;
  capabilityId?: string;
  capabilityRevHash?: string;
  queryQuota: number;
  queriesUsed: number;
  webhookUrl?: string;
  status: "active" | "revoked";
  createdAt: number;
  expiresAt: number;
  lastUsedAt?: number;
}

export interface ComputeAlgorithmRecord {
  id: string;
  slug: string;
  name: string;
  description: string;
  authorActorId: string;
  authorPayoutWallet: string;
  payoutRail: "solana-usdc" | "ethereum-usdc";
  runtime: ComputeRuntime;
  artifactUri: string;
  artifactSha256: string;
  baseComputeKind: BaseComputeKind;
  pricePerRunUsdc: number;
  revenueSplitBps: { dataOwners: number; algorithmAuthor: number; protocol: number };
  minKFloor: number;
  maxEpsilonPerRun: number;
  runCount: number;
  totalUsdcEarned: number;
  status: "active" | "paused";
  createdAt: number;
  curated?: boolean;
  artifactVerified?: boolean;
}

export interface PublicGoodDatasetRecord {
  id: string;
  name: string;
  category: string;
  description: string;
  licenseSpdx: PublicGoodLicense;
  publisherActorId: string;
  linkedUnionId: string;
  priceUsdc: 0;
  piiFields: 0;
  schema: Record<string, string>;
  queryCount: number;
  createdAt: number;
  curated?: boolean;
}

export interface ModelLineageManifestRecord {
  manifestId: string;
  schema: "ftdp-eu-ai-act-lineage.v1";
  modelName: string;
  modelVersion: string;
  modelArtifactSha256: string;
  organizationName: string;
  trainingPurpose: TrainingPurpose;
  ownerActorId: string;
  unionIds: string[];
  publicGoodIds: string[];
  receiptIds: string[];
  complianceEpochIds: string[];
  verifiedReceiptsCount: number;
  verifiedComplianceEpochsCount: number;
  linkedUnionRoots: Array<{
    unionId: string;
    consentRoot: string;
    schemaHash: string;
    zkClaimDigest: string | null;
    groth16Verified: boolean;
  }>;
  arweaveUrl?: string | null;
  solanaExplorerUrl?: string | null;
  euAiActArticle53Ready: boolean;
  piiFields: 0;
  manifestHash: string;
  journalDigest: string;
  imageId: string;
  claimDigest: string;
  splitClaim: [string, string];
  groth16Proof: Groth16Proof;
  groth16PublicInputs: string[];
  proofBytesHex: string;
  proofByteLength: number;
  vkDigest: string;
  groth16Verified: true;
  createdAt: number;
}

function normalizeSha256Pin(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const m = raw.trim().match(SHA256_PIN_RE);
  return m ? `0x${m[1].toLowerCase()}` : null;
}

function validateSafeStringField(raw: unknown, label: string, maxLen: number): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof raw !== "string") return { ok: false, error: `${label} is required` };
  const cleaned = raw.trim();
  if (!cleaned || cleaned.length > maxLen) {
    return { ok: false, error: `${label} must be 1-${maxLen} characters` };
  }
  const pii = scanForRawPii({ label: cleaned });
  if (pii) {
    return { ok: false, error: `pii_forbidden: ${label} must not contain raw PII (${pii.reason})` };
  }
  return { ok: true, value: cleaned };
}

function hashToken(raw: string): string {
  return crypto.createHash("sha256").update(raw, "utf8").digest("hex");
}

function issueX402Challenge(params: {
  store: FtdpStore;
  prefix: "sub" | "alg" | "bnty";
  memoPrefix: string;
  unionId: string;
  amountUsdc: number;
  actorId: string;
  resourceKind: "subscription_pass" | "compute_algorithm" | "bounty";
  resourceId: string;
  nowSec: number;
  publishersPct?: number;
  algorithmAuthorPct?: number;
  protocolPct?: number;
}): { challenge: X402ChallengeRecord; requirements: X402PaymentRequirements } {
  const { store, prefix, memoPrefix, unionId, amountUsdc, actorId, resourceKind, resourceId, nowSec } = params;
  const ag = ensureAgenticState(store);
  const nowMs = nowSec * 1000;
  const entries = Object.entries(ag.x402Challenges);
  if (entries.length > 200) {
    for (const [k, c] of entries) {
      if (nowMs > c.expiresAtMs + 60_000 || c.consumedAtMs) delete ag.x402Challenges[k];
    }
  }
  const actorPending = Object.entries(ag.x402Challenges)
    .filter(([, c]) => c.buyerActorId === actorId && !c.consumedAtMs)
    .sort((a, b) => a[1].createdAtMs - b[1].createdAtMs);
  while (actorPending.length >= MAX_X402_CHALLENGES_PER_ACTOR) {
    const oldest = actorPending.shift();
    if (!oldest) break;
    delete ag.x402Challenges[oldest[0]];
  }
  if (Object.keys(ag.x402Challenges).length >= MAX_X402_CHALLENGES) {
    const remaining = Object.entries(ag.x402Challenges).sort((a, b) => a[1].createdAtMs - b[1].createdAtMs);
    for (const [k] of remaining) {
      delete ag.x402Challenges[k];
      if (Object.keys(ag.x402Challenges).length < MAX_X402_CHALLENGES) break;
    }
  }
  const nonce = `${prefix}_${crypto.randomBytes(8).toString("hex")}`;
  const recipient = resolvePrimaryTreasuryRecipient(store, unionId);
  const mint = resolveUsdcMint();
  const amountBaseUnits = usdcToBaseUnits(amountUsdc);
  const memo = `${memoPrefix}:${nonce}`;
  const expiresAtMs = nowMs + 15 * 60 * 1000;
  const challenge: X402ChallengeRecord = {
    nonce,
    unionId,
    recipient,
    mint,
    amountUsdc,
    amountBaseUnits,
    memo,
    expiresAtMs,
    createdAtMs: nowMs,
    buyerActorId: actorId,
    resourceKind,
    resourceId,
  };
  ag.x402Challenges[nonce] = challenge;
  store.persist();

  const requirements: X402PaymentRequirements = {
    scheme: "exact-solana-spl",
    network: "solana:mainnet-beta",
    mint,
    recipient,
    amountUsdc,
    amountRaw: amountBaseUnits,
    amountBaseUnits,
    nonce,
    memo,
    expiresAt: new Date(expiresAtMs).toISOString(),
    revenueSplit: {
      publishersPct: params.publishersPct ?? 95,
      ...(params.algorithmAuthorPct !== undefined ? { algorithmAuthorPct: params.algorithmAuthorPct } : {}),
      protocolPct: params.protocolPct ?? 3.5,
    },
  };
  return { challenge, requirements };
}

// =========================================================================
// (5) DATA QUALITY / FRESHNESS SLA SCORE (0-100) & FREE k>=20 SAMPLE
// =========================================================================

export function computeUnionQualitySla(store: FtdpStore, rawUnionId: string, nowSec = Math.floor(Date.now() / 1000)): UnionQualitySla {
  const unionId = resolveCanonicalUnionId(rawUnionId);
  const ag = ensureAgenticState(store);
  const profile = ag.unionCatalog[unionId];
  const zeroPiiIntegrity = 25;

  const zkRec = ag.zkReceipts?.[unionId];
  const groth16Verified = Boolean(zkRec?.groth16Verified);
  const onChainAnchored = Boolean(ag.solanaEpochAnchor?.txSignature || ag.solanaEpochAnchor?.arweaveUrl);
  const zkProofHealth = (groth16Verified ? 15 : 0) + (onChainAnchored ? 10 : 0);

  let latestTs = profile?.stats?.lastSignalAt || 0;
  const sigs = ag.signals[unionId] || [];
  if (sigs.length > 0) {
    latestTs = Math.max(latestTs, sigs[sigs.length - 1]?.receivedAt || 0);
  }
  const union = store.state.unions[unionId];
  const depIds = union?.deploymentIds || [];
  let verifiedDomains = 0;
  for (const depId of depIds) {
    const depLatestTs = store.getLatestTimestamp(depId);
    if (depLatestTs > 0) {
      latestTs = Math.max(latestTs, depLatestTs);
    }
    for (const d of store.state.domains?.[depId] || []) {
      if (d.verified) verifiedDomains += 1;
    }
  }
  const freshnessSecondsAgo = latestTs > 0 ? Math.max(0, nowSec - latestTs) : null;
  let freshnessSla = 0;
  if (freshnessSecondsAgo !== null) {
    if (freshnessSecondsAgo <= 3600) freshnessSla = 20;
    else if (freshnessSecondsAgo <= 86_400) freshnessSla = 15;
    else if (freshnessSecondsAgo <= 604_800) freshnessSla = 8;
  }

  const contributorCount = getContributorCountForUnion(store, unionId);
  const contributorDiversity = Math.min(15, contributorCount * 3 + verifiedDomains * 3);

  const flaggedSybilCount = ag.stewards[unionId]?.lastEpochReport?.flaggedSybilPublishers?.length || 0;
  const sybilConsentHygiene = Math.max(0, 15 - flaggedSybilCount * 5);

  const score = Math.min(
    100,
    zeroPiiIntegrity + zkProofHealth + freshnessSla + contributorDiversity + sybilConsentHygiene
  );
  const grade: UnionQualitySla["grade"] =
    score >= 90 ? "A+" : score >= 80 ? "A" : score >= 65 ? "B" : score >= 45 ? "C" : "Emerging";

  return {
    unionId,
    score,
    maxScore: 100,
    grade,
    evaluatedAt: nowSec,
    freshnessSecondsAgo,
    breakdown: {
      zeroPiiIntegrity,
      zkProofHealth,
      freshnessSla,
      contributorDiversity,
      sybilConsentHygiene,
    },
    flags: {
      groth16Verified,
      onChainAnchored,
      piiFields: 0,
      flaggedSybilCount,
    },
  };
}

export function buildSchemaExactSyntheticRows(unionId: string): Array<Record<string, unknown>> {
  const baseTag = { isSynthetic: true, syntheticCohort: true, dataOrigin: "sandbox_synthetic", piiFields: 0 };
  switch (unionId) {
    case "du_ecommerce_shopping_intent":
      return [
        { ...baseTag, topic: "apparel-streetwear", intentStage: "discovery", eventCount: 42, engagementBuckets: { browse: 26, click: 16 }, trafficChannels: { search: 22, direct: 12, social: 8 }, deviceClasses: { mobile: 25, desktop: 15, tablet: 2 }, regionCohorts: { "US-CA": 24, "US-NY": 18 } },
        { ...baseTag, topic: "developer-ebooks", intentStage: "comparison", eventCount: 31, engagementBuckets: { scroll_deep: 19, spec_compare: 12 }, trafficChannels: { organic: 18, referral: 9, direct: 4 }, deviceClasses: { desktop: 22, mobile: 8, tablet: 1 }, regionCohorts: { US: 20, GB: 11 } },
        { ...baseTag, topic: "streaming-hardware", intentStage: "cart", eventCount: 24, engagementBuckets: { add_to_cart: 16, begin_checkout: 8 }, trafficChannels: { direct: 12, search: 8, social: 4 }, deviceClasses: { desktop: 14, mobile: 9, tablet: 1 }, regionCohorts: { US: 24 } },
        { ...baseTag, topic: "apparel-accessories", intentStage: "research", eventCount: 29, engagementBuckets: { review_read: 18, browse: 11 }, trafficChannels: { social: 15, search: 10, direct: 4 }, deviceClasses: { mobile: 19, desktop: 9, tablet: 1 }, regionCohorts: { US: 18, CA: 11 } },
        { ...baseTag, topic: "digital-guides", intentStage: "purchase", eventCount: 21, engagementBuckets: { begin_checkout: 21, purchase: 14 }, trafficChannels: { direct: 11, search: 7, email: 3 }, deviceClasses: { desktop: 13, mobile: 8 }, regionCohorts: { US: 21 } },
      ];
    case "ftdp-panorama-behavioral-ad-union":
      return [
        { ...baseTag, topic: "consumer-tech", eventCount: 48, engagementBuckets: { high: 20, medium: 18, low: 10 }, trafficChannels: { search: 22, direct: 16, social: 10 }, deviceClasses: { desktop: 28, mobile: 18, tablet: 2 }, regionCohorts: { US: 30, GB: 18 } },
        { ...baseTag, topic: "ecommerce-deals", eventCount: 36, engagementBuckets: { high: 16, medium: 14, low: 6 }, trafficChannels: { social: 16, search: 12, direct: 8 }, deviceClasses: { mobile: 22, desktop: 13, tablet: 1 }, regionCohorts: { US: 24, CA: 12 } },
        { ...baseTag, topic: "crypto-finance", eventCount: 33, engagementBuckets: { high: 18, medium: 11, low: 4 }, trafficChannels: { direct: 15, referral: 10, search: 8 }, deviceClasses: { desktop: 23, mobile: 10 }, regionCohorts: { US: 21, DE: 12 } },
      ];
    case "du_ai_training_verified":
      return [
        { ...baseTag, topic: "ai-engineering", contentType: "documentation", avgActiveReadSeconds: 94, completedReadRatePct: 68, searchIntentTerms: ["rag grounding", "consent proofs"], engagementBuckets: { deep_read: 24, bookmark: 9 }, consentReceipt: "FTDP_CONSENT_V1 (sample)" },
        { ...baseTag, topic: "web-privacy", contentType: "article", avgActiveReadSeconds: 78, completedReadRatePct: 61, searchIntentTerms: ["zero pii analytics", "gdpr opt out"], engagementBuckets: { deep_read: 19, share: 6 }, consentReceipt: "FTDP_CONSENT_V1 (sample)" },
        { ...baseTag, topic: "developer-tools", contentType: "discussion", avgActiveReadSeconds: 62, completedReadRatePct: 54, searchIntentTerms: ["mcp server", "x402 settlement"], engagementBuckets: { active_read: 22, comment: 8 }, consentReceipt: "FTDP_CONSENT_V1 (sample)" },
      ];
    case "du_topnews_crypto_pulse":
      return [
        { ...baseTag, topic: "solana-ecosystem", eventCount: 52, avgActiveReadSeconds: 64, engagementBuckets: { read_complete: 22, click: 30 }, regionCohorts: { US: 30, GB: 22 } },
        { ...baseTag, topic: "ai-policy", eventCount: 39, avgActiveReadSeconds: 81, engagementBuckets: { read_complete: 19, click: 20 }, regionCohorts: { US: 25, EU: 14 } },
        { ...baseTag, topic: "defi-markets", eventCount: 34, avgActiveReadSeconds: 57, engagementBuckets: { read_complete: 15, click: 19 }, regionCohorts: { US: 20, SG: 14 } },
      ];
    case "du_ugc_creator_trends":
      return [
        { ...baseTag, category: "short-form-video", engagementBuckets: { watch_complete: 31, rate: 14, comment: 9 }, contributorCount: 24 },
        { ...baseTag, category: "indie-music", engagementBuckets: { play_complete: 28, rate: 16, comment: 7 }, contributorCount: 22 },
        { ...baseTag, category: "creator-discussion", engagementBuckets: { read_complete: 26, comment: 19, vote: 21 }, contributorCount: 27 },
      ];
    default:
      return [
        { ...baseTag, topic: "general-web", eventCount: 25, engagementBuckets: { high: 12, medium: 13 }, contributorCount: 20 },
      ];
  }
}

export function buildFreeUnionSample(params: {
  store: FtdpStore;
  unionId: string;
  topicFilter?: string;
  regionFilter?: string;
  buyerKey?: string;
  nowSec?: number;
}): { ok: true; sample: Record<string, unknown> } | { ok: false; status: number; error: string } {
  const { store, topicFilter, regionFilter } = params;
  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  const unionId = resolveCanonicalUnionId(params.unionId);
  const ag = ensureAgenticState(store);
  const profile = Object.hasOwn(ag.unionCatalog, unionId) ? ag.unionCatalog[unionId] : undefined;
  if (!profile) {
    return { ok: false, status: 404, error: "Data Union not found" };
  }
  const regionNorm = normalizeRegionCohort(regionFilter);
  if (regionFilter !== undefined && regionNorm === null) {
    return { ok: false, status: 400, error: "invalid_region_filter" };
  }
  // Serve free k>=20 samples from a single globally frozen daily (24h UTC) snapshot so
  // every caller receives identical noise per day (zero cross-hour averaging, zero collision
  // with paid hourly x402/query cross-epoch budgets, and zero 4-day lockout on public demos).
  const cohort = buildZeroPiiCohortPayload(store, unionId, topicFilter, {
    nowSec,
    antiReconstructionStrict: true,
    epochDurationSec: X402_COARSE_DAILY_EPOCH_SEC,
    regionFilter: typeof regionNorm === "string" ? regionNorm : undefined,
    consumeEpochBudget: false,
  });
  const syntheticRows = buildSchemaExactSyntheticRows(profile.id);
  return {
    ok: true,
    sample: {
      sampleMode: "k_anon_preview",
      priceUsdc: 0,
      piiFields: 0,
      unionId: profile.id,
      name: profile.name,
      category: profile.category,
      schema: profile.schema,
      schemaHash: computeSchemaHash(profile.schema),
      consentRoot: computeUnionConsentRoot(store, unionId),
      preview: {
        ...cohort,
        topCategories: cohort.topCategories.slice(0, 5),
      },
      syntheticPreview: {
        isSynthetic: true,
        syntheticCohort: true,
        dataOrigin: "sandbox_synthetic",
        notice:
          "Schema-exact synthetic sample rows for integration and AI-agent onboarding only. Zero real user rows included; never counted in live union totals or payouts.",
        rowCount: syntheticRows.length,
        rows: syntheticRows,
      },
      privacyGuarantees: cohort.privacyGuarantees,
      qualitySla: computeUnionQualitySla(store, unionId, nowSec),
      subscriptionPlans: buildSubscriptionPlansForUnion(profile),
    },
  };
}

// =========================================================================
// (1) FIXED SUBSCRIPTION PASSES RETIRED — PAY-PER-QUERY (x402) + ENTERPRISE
// =========================================================================

export const FIXED_PASSES_RETIRED = true;
export const UNION_ENTERPRISE_CONTACT_EMAIL = "unstoppablecodeventurestudio@gmail.com";

/**
 * Legacy schedule retained internally only for fulfilling in-flight Stripe checkout
 * sessions and validating existing already-minted passes. Not offered for new sales.
 */
export function buildLegacySubscriptionPlansForUnion(profile: UnionCatalogProfile): SubscriptionPlanOption[] {
  const base = Number(profile.pricePerQueryUsdc || 0.25);
  return [
    {
      tier: "24h",
      label: "24-Hour Day Pass",
      durationSec: 86_400,
      priceUsdc: Math.max(5, Math.round(base * 80)),
      queryQuota: 100,
      currency: "USDC",
      zeroTokensRequired: true,
      splitBps: { ...profile.splitBps },
    },
    {
      tier: "30d",
      label: "30-Day Pro Pass",
      durationSec: 86_400 * 30,
      priceUsdc: Math.max(49, Math.round(base * 900)),
      queryQuota: 1_500,
      currency: "USDC",
      zeroTokensRequired: true,
      splitBps: { ...profile.splitBps },
    },
    {
      tier: "annual",
      label: "Annual Enterprise Pass",
      durationSec: 86_400 * 365,
      priceUsdc: Math.max(490, Math.round(base * 9_000)),
      queryQuota: 25_000,
      currency: "USDC",
      zeroTokensRequired: true,
      splitBps: { ...profile.splitBps },
    },
  ];
}

export function buildSubscriptionPlansForUnion(_profile: UnionCatalogProfile): SubscriptionPlanOption[] {
  return [];
}

export function sanitizeSubscriptionPass(pass: SubscriptionPassRecord) {
  const { tokenHash: _th, ...pub } = pass;
  return {
    ...pub,
    remainingQueries: Math.max(0, pass.queryQuota - pass.queriesUsed),
  };
}

export async function mintOrChallengeSubscriptionPass(params: {
  store: FtdpStore;
  input: Record<string, unknown>;
  headers: Record<string, string | string[] | undefined>;
  actorId: string;
  tenantId: string;
  nowSec: number;
  signingSecret: string;
  paymentVerifier?: X402PaymentVerifier;
  lookupAll?: SafeFetchOptions["lookupAll"];
}): Promise<{ status: number; extraHeaders?: Record<string, string>; body: Record<string, unknown> }> {
  const { store, input, headers, actorId, tenantId, nowSec, signingSecret, paymentVerifier, lookupAll } = params;
  const ag = ensureAgenticState(store);

  if (ag.killSwitch.active) {
    return {
      status: 503,
      body: { error: "agentic_kill_switch_active", message: "Subscription pass minting paused by operator kill switch" },
    };
  }

  const unionId = resolveCanonicalUnionId(typeof input.unionId === "string" ? input.unionId : "");
  const profile = ag.unionCatalog[unionId];
  if (!profile) return { status: 404, body: { error: "Data Union not found", unionId } };

  if (FIXED_PASSES_RETIRED) {
    return {
      status: 410,
      body: {
        error: "fixed_passes_retired",
        message: `Fixed-duration passes (24h, 30d, annual) have been retired. Use Pay-Per-Query (HTTP x402, $${profile.pricePerQueryUsdc} USDC/query) or contact ${UNION_ENTERPRISE_CONTACT_EMAIL} for an Enterprise Invoice.`,
        unionId,
        pricePerQueryUsdc: profile.pricePerQueryUsdc,
        enterpriseContactEmail: UNION_ENTERPRISE_CONTACT_EMAIL,
      },
    };
  }

  const tier = typeof input.tier === "string" ? (input.tier.trim().toLowerCase() as SubscriptionTier) : "30d";
  if (!VALID_TIERS.has(tier)) {
    return { status: 400, body: { error: "tier must be one of: 24h, 30d, annual" } };
  }

  let webhookUrl: string | undefined;
  if (typeof input.webhookUrl === "string" && input.webhookUrl.trim()) {
    try {
      const checked = await assertSafeExternalUrl(input.webhookUrl.trim(), lookupAll);
      webhookUrl = checked.toString();
    } catch (err) {
      return {
        status: 400,
        body: { error: `Invalid webhookUrl: ${err instanceof Error ? err.message : String(err)}` },
      };
    }
  }

  const kya = evaluateKyaReputation(store, actorId, nowSec);
  if (kya.tier === "blocked") {
    return { status: 403, body: { error: "kya_blocked", message: "Actor blocked due to low KYA trust score" } };
  }

  const plans = buildLegacySubscriptionPlansForUnion(profile);
  const plan = plans.find((p) => p.tier === tier)!;
  const proof = parseX402PaymentHeader(
    headers,
    typeof input.paymentProof === "string"
      ? input.paymentProof
      : input.paymentProof && typeof input.paymentProof === "object"
      ? JSON.stringify(input.paymentProof)
      : null
  );

  if (!proof) {
    const { requirements } = issueX402Challenge({
      store,
      prefix: "sub",
      memoPrefix: "ftdp:sub",
      unionId,
      amountUsdc: plan.priceUsdc,
      actorId,
      resourceKind: "subscription_pass",
      resourceId: tier,
      nowSec,
      publishersPct: plan.splitBps.publishers / 100,
      protocolPct: plan.splitBps.protocol / 100,
    });
    return {
      status: 402,
      extraHeaders: { "X-Payment-Requirements": encodePaymentRequirementsHeader(requirements) },
      body: {
        error: "payment_required",
        protocol: "x402",
        currency: "USDC",
        zeroTokensRequired: true,
        unionId,
        plan,
        paymentRequirements: requirements,
      },
    };
  }

  const nowMs = nowSec * 1000;
  const challenge = Object.hasOwn(ag.x402Challenges, proof.nonce) ? ag.x402Challenges[proof.nonce] : undefined;
  const expectedBaseUnits = BigInt(usdcToBaseUnits(plan.priceUsdc));
  if (
    !challenge ||
    challenge.unionId !== unionId ||
    !challenge.memo.startsWith("ftdp:sub:") ||
    challenge.resourceKind !== "subscription_pass" ||
    challenge.resourceId !== tier ||
    BigInt(challenge.amountBaseUnits) < expectedBaseUnits
  ) {
    recordKyaEvent(store, actorId, { policyViolations: 1 }, nowSec);
    store.persist();
    return { status: 402, body: { error: "invalid_payment_nonce", message: "Unknown, underpaid, or mismatched subscription tier nonce" } };
  }
  if (challenge.buyerActorId && challenge.buyerActorId !== actorId) {
    return { status: 403, body: { error: "challenge_actor_mismatch" } };
  }
  if (challenge.consumedAtMs || Object.hasOwn(ag.x402ConsumedTxs, proof.txSignature)) {
    return { status: 409, body: { error: "tx_already_consumed", message: "Payment replay rejected" } };
  }
  if (nowMs > challenge.expiresAtMs) {
    return { status: 402, body: { error: "nonce_expired" } };
  }

  // Atomically reserve daily tenant ceiling before await; refund on failure
  const subCeiling = checkAndConsumeTenantCeiling(store, {
    tenantId,
    spendUsdc: challenge.amountUsdc,
    queriesDelta: 1,
    nowSec,
    dryRun: false,
  });
  if (!subCeiling.allowed) {
    return {
      status: 429,
      body: {
        error: "daily_ceiling_exceeded",
        message: subCeiling.reason,
        remainingSpendUsdc: subCeiling.remainingSpendUsdc,
        remainingQueries: subCeiling.remainingQueries,
      },
    };
  }
  const refundSubCeiling = () => {
    const rec = ag.tenantCeilings[tenantId];
    const dayKey = new Date(nowSec * 1000).toISOString().slice(0, 10);
    const usage = rec?.dailyUsage?.[dayKey];
    if (usage) {
      usage.spendUsdc = Math.max(0, Number((usage.spendUsdc - challenge.amountUsdc).toFixed(6)));
      usage.queries = Math.max(0, usage.queries - 1);
    }
  };

  const verified = paymentVerifier
    ? await paymentVerifier({ challenge, proof })
    : await verifySolanaSplX402Payment({ challenge, proof, signingSecret });
  if (!verified.verified) {
    refundSubCeiling();
    return {
      status: 402,
      body: { error: "payment_verification_failed", message: verified.reason || "USDC payment verification failed" },
    };
  }
  if (challenge.consumedAtMs || Object.hasOwn(ag.x402ConsumedTxs, proof.txSignature)) {
    refundSubCeiling();
    return { status: 409, body: { error: "replay_detected" } };
  }
  challenge.consumedAtMs = nowMs;
  challenge.txSignature = proof.txSignature;
  ag.x402ConsumedTxs[proof.txSignature] = nowSec;

  const publisherShareUsdc = Number(((challenge.amountUsdc * plan.splitBps.publishers) / 10_000).toFixed(6));
  const protocolFeeUsdc = Number((challenge.amountUsdc - publisherShareUsdc).toFixed(6));
  profile.stats.queriesCount += 1;
  profile.stats.totalUsdc = Number((profile.stats.totalUsdc + challenge.amountUsdc).toFixed(6));
  profile.stats.publisherShareUsdc = Number((profile.stats.publisherShareUsdc + publisherShareUsdc).toFixed(6));
  profile.stats.protocolFeeUsdc = Number((profile.stats.protocolFeeUsdc + protocolFeeUsdc).toFixed(6));

  const passId = `sub_${crypto.randomBytes(8).toString("hex")}`;
  const rawToken = `ftdp_sub_${crypto.randomBytes(24).toString("hex")}`;
  const tokenHash = hashToken(rawToken);
  const accessPermissionGrantId = ethers.keccak256(
    ethers.toUtf8Bytes(`ftdp:sub-pass:${passId}:${unionId}:${actorId}`)
  );
  const receipt = issueConsentReceipt({
    unionId,
    contributorCount: getContributorCountForUnion(store, unionId),
    consentRoot: computeUnionConsentRoot(store, unionId),
    schemaHash: computeSchemaHash(profile.schema),
    timestamp: nowSec,
    licenseType: "x402_query",
    signingSecret,
    buyerActorId: actorId,
    amountUsdc: challenge.amountUsdc,
  });
  ag.receipts[receipt.receiptId] = receipt;
  pruneAgenticMap(ag.receipts, MAX_RECEIPTS, (r) => r.timestamp);

  const record: SubscriptionPassRecord = {
    passId,
    tokenHash,
    tokenPrefix: rawToken.slice(0, 16),
    unionId,
    tier,
    buyerActorId: actorId,
    tenantId,
    priceUsdc: challenge.amountUsdc,
    publisherShareUsdc,
    protocolFeeUsdc,
    txSignature: proof.txSignature,
    receiptId: receipt.receiptId,
    accessPermissionGrantId,
    queryQuota: plan.queryQuota,
    queriesUsed: 0,
    ...(webhookUrl ? { webhookUrl } : {}),
    status: "active",
    createdAt: nowSec,
    expiresAt: nowSec + plan.durationSec,
  };

  if (!ag.subscriptionPasses) ag.subscriptionPasses = {};
  ag.subscriptionPasses[passId] = record;
  pruneAgenticMap(ag.subscriptionPasses, MAX_SUBSCRIPTION_PASSES, (p) => p.createdAt);

  // Issue companion portable Ed25519 capability keycard (UCAN-compatible, bound to passId)
  const holderPublicKey =
    typeof input.holderPublicKey === "string" && input.holderPublicKey.trim()
      ? input.holderPublicKey.trim()
      : undefined;
  const cap = mintNodeCapabilityForGrant({
    store,
    signingSecret,
    ownerActorId: actorId,
    ...(holderPublicKey ? { aud: holderPublicKey } : {}),
    res: `union:${unionId}`,
    act: holderPublicKey ? ["read", "query", "stream", "delegate"] : ["read", "query", "stream"],
    maxReads: plan.queryQuota,
    expiresAt: record.expiresAt,
    nowSec,
    passId,
  });
  record.capabilityId = cap.payload.id;
  record.capabilityRevHash = cap.payload.revHash.toLowerCase();

  recordKyaEvent(store, actorId, { settledQueries: 1, settledUsdc: challenge.amountUsdc }, nowSec);
  appendLedger(store, {
    timestamp: nowSec,
    kind: "subscription_pass_minted",
    unionId,
    actorId,
    amountUsdc: challenge.amountUsdc,
    publisherShareUsdc,
    protocolFeeUsdc,
    receiptId: receipt.receiptId,
    txSignature: proof.txSignature,
    summary: `Minted ${tier} USDC Subscription Pass ${passId} on ${unionId} ($${challenge.amountUsdc} USDC -> 95% sites / 5% FTDF)`,
  });
  store.persist();

  return {
    status: 201,
    body: {
      pass: sanitizeSubscriptionPass(record),
      passToken: rawToken,
      capabilityToken: cap.token,
      capability: {
        id: cap.payload.id,
        iss: cap.payload.iss,
        aud: cap.payload.aud,
        res: cap.payload.res,
        act: cap.payload.act,
        revHash: cap.payload.revHash,
        exp: cap.payload.exp,
      },
      receipt,
      warning: "Store passToken and capabilityToken securely — tokens are hashed at rest and shown only once.",
    },
  };
}

export function authenticateSubscriptionPass(
  store: FtdpStore,
  rawToken: string,
  unionId: string,
  nowSec: number
): { ok: true; pass: SubscriptionPassRecord } | { ok: false; status: number; error: string } {
  const token = rawToken.trim();
  if (!token.startsWith("ftdp_sub_")) {
    return { ok: false, status: 401, error: "Invalid subscription pass token format" };
  }
  const ag = ensureAgenticState(store);
  const hash = hashToken(token);
  const pass = Object.values(ag.subscriptionPasses || {}).find((p) => {
    if (p.tokenHash.length !== hash.length) return false;
    return crypto.timingSafeEqual(Buffer.from(p.tokenHash, "utf8"), Buffer.from(hash, "utf8"));
  });
  if (!pass) return { ok: false, status: 401, error: "Subscription pass not found" };
  if (pass.status !== "active") return { ok: false, status: 403, error: "Subscription pass has been revoked" };
  if (nowSec > pass.expiresAt) return { ok: false, status: 403, error: "Subscription pass has expired" };
  if (unionId && pass.unionId !== resolveCanonicalUnionId(unionId)) {
    return { ok: false, status: 403, error: "Subscription pass is scoped to a different Data Union" };
  }
  if (pass.queriesUsed >= pass.queryQuota) {
    return { ok: false, status: 429, error: "Subscription pass query quota exhausted" };
  }
  return { ok: true, pass };
}

export function listSubscriptionPassesForCaller(store: FtdpStore, actorId: string, isOperator: boolean) {
  const ag = ensureAgenticState(store);
  return Object.values(ag.subscriptionPasses || {})
    .filter((p) => isOperator || p.buyerActorId === actorId)
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(sanitizeSubscriptionPass);
}

export function revokeSubscriptionPass(params: {
  store: FtdpStore;
  passId: string;
  actorId: string;
  isOperator: boolean;
  nowSec?: number;
}): { ok: true; pass: ReturnType<typeof sanitizeSubscriptionPass> } | { ok: false; status: number; error: string } {
  const { store, passId, actorId, isOperator } = params;
  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  const ag = ensureAgenticState(store);
  const pass = ag.subscriptionPasses && Object.hasOwn(ag.subscriptionPasses, passId) ? ag.subscriptionPasses[passId] : undefined;
  if (!pass) return { ok: false, status: 404, error: "Subscription pass not found" };
  if (!isOperator && pass.buyerActorId !== actorId) {
    return { ok: false, status: 403, error: "Forbidden: only the pass owner or operator can revoke" };
  }
  pass.status = "revoked";
  // Cascade revocation to the companion capability and any re-issued capabilities linked to this passId
  if (pass.capabilityId || pass.capabilityRevHash) {
    revokeCapabilityById(store, {
      capId: pass.capabilityId,
      revHash: pass.capabilityRevHash,
      exp: pass.expiresAt,
      nowSec,
    });
  }
  for (const capRec of Object.values(ag.capabilityRecords || {})) {
    if (capRec.passId === pass.passId) {
      revokeCapabilityById(store, {
        capId: capRec.id,
        revHash: capRec.revHash,
        exp: capRec.exp,
        nowSec,
      });
    }
  }
  store.persist();
  return { ok: true, pass: sanitizeSubscriptionPass(pass) };
}

export function buildSubscriptionFeedPayload(params: {
  store: FtdpStore;
  pass: SubscriptionPassRecord;
  topicFilter?: string;
  regionFilter?: string;
  nowSec: number;
  signingSecret: string;
  antiReconstructionStrict?: boolean;
}) {
  const { store, pass, topicFilter, regionFilter, nowSec, signingSecret } = params;
  const ag = ensureAgenticState(store);
  const profile = ag.unionCatalog[pass.unionId];
  pass.queriesUsed += 1;
  pass.lastUsedAt = nowSec;
  const data = buildZeroPiiCohortPayload(store, pass.unionId, topicFilter, {
    nowSec,
    antiReconstructionStrict: params.antiReconstructionStrict,
    regionFilter,
  });
  const receipt = issueConsentReceipt({
    unionId: pass.unionId,
    contributorCount: data.contributorCount,
    consentRoot: computeUnionConsentRoot(store, pass.unionId),
    schemaHash: computeSchemaHash(profile?.schema || {}),
    timestamp: nowSec,
    licenseType: "x402_query",
    signingSecret,
    buyerActorId: pass.buyerActorId,
    amountUsdc: 0,
  });
  ag.receipts[receipt.receiptId] = receipt;
  pruneAgenticMap(ag.receipts, MAX_RECEIPTS, (r) => r.timestamp);
  store.persist();
  return {
    subscription: sanitizeSubscriptionPass(pass),
    data,
    receipt,
  };
}

export function formatSseFeedResponse(payload: Record<string, unknown>): string {
  return `event: cohort_snapshot\ndata: ${JSON.stringify(payload)}\n\nevent: complete\ndata: {"done":true}\n\n`;
}

// =========================================================================
// (2) COMPUTE-TO-DATA ALGORITHM MARKETPLACE (PINNED SHA-256 WASM / DOCKER)
// =========================================================================

const LEGACY_PROGRAM_ID_AUTHOR_WALLET = "5wHkEuLUCebJJ99fTbCqDJsHd6sY2ydfabcUTSb1y8uK";

function resolveFoundationAlgorithmPayoutWallet(env: NodeJS.ProcessEnv = process.env): string {
  for (const candidate of [env.FTDP_FOUNDATION_WALLET, env.FTDP_PRIVY_ANCHOR_WALLET_ADDRESS]) {
    const trimmed = (candidate || "").trim();
    if (trimmed && isClaimableSolanaWallet(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

function wasmPin(id: string, fallback: string): { sha256: string; verified: boolean } {
  const mod = getBuiltinWasmModule(id);
  return mod ? { sha256: mod.sha256, verified: true } : { sha256: fallback, verified: false };
}

const DEFAULT_COMPUTE_ALGORITHMS: Omit<ComputeAlgorithmRecord, "runCount" | "totalUsdcEarned" | "createdAt">[] = [
  {
    id: "alg_ftdp_roas_lift_v1",
    slug: "roas-attribution-lift-v1",
    name: "Zero-PII MMM & ROAS Lift Estimator (WASM · Meridian/Robyn)",
    description:
      "Geometric adstock + Hill saturation + ridge NNLS Marketing Mix Model (Google Meridian / Meta Robyn pattern) with pinned zero-import WASM kernel. Runs strictly over k>=20 aggregate channel time-series with zero user rows.",
    authorActorId: "ftdp-foundation",
    authorPayoutWallet: "",
    payoutRail: "solana-usdc",
    runtime: "wasm",
    artifactUri: "ftdp-wasm://builtin/alg_ftdp_roas_lift_v1",
    artifactSha256: wasmPin("alg_ftdp_roas_lift_v1", "0x8a9c4d12e5f07b63a1d4c9e2f8b0a37c51d9e4f2a6b8c0d1e2f3a4b5c6d7e801").sha256,
    baseComputeKind: "conversion_attribution",
    pricePerRunUsdc: 5.0,
    revenueSplitBps: { dataOwners: 8500, algorithmAuthor: 1000, protocol: 500 },
    minKFloor: X402_K_THRESHOLD,
    maxEpsilonPerRun: 1.0,
    status: "active",
    curated: true,
    artifactVerified: true,
  },
  {
    id: "alg_ftdp_rag_quality_v1",
    slug: "rag-source-quality-v1",
    name: "RAG Source Quality & DP Dwell Scorer (WASM · OpenDP)",
    description:
      "Ranks ethically consented publisher topic streams using OpenDP-style bounded mean human reading depth and scroll completion for AI/RAG retrieval weighting. Verified zero-import WASM kernel.",
    authorActorId: "ftdp-foundation",
    authorPayoutWallet: "",
    payoutRail: "solana-usdc",
    runtime: "wasm",
    artifactUri: "ftdp-wasm://builtin/alg_ftdp_rag_quality_v1",
    artifactSha256: wasmPin("alg_ftdp_rag_quality_v1", "0x3f2e1d0c9b8a76543210fedcba9876543210abcdef0123456789abcdef012302").sha256,
    baseComputeKind: "ai_rag_feature_summary",
    pricePerRunUsdc: 2.5,
    revenueSplitBps: { dataOwners: 8500, algorithmAuthor: 1000, protocol: 500 },
    minKFloor: X402_K_THRESHOLD,
    maxEpsilonPerRun: 1.0,
    status: "active",
    curated: true,
    artifactVerified: true,
  },
  {
    id: "alg_ftdp_cohort_scorer_v1",
    slug: "open-cohort-trend-scorer-v1",
    name: "Open Cohort Trend Velocity Scorer (MIT WASM)",
    description:
      "Free reference MIT kernel computing normalized category momentum, engagement distribution, and zero-PII benchmark ratios across any Data Union inside the isolated V8 WASM sandbox.",
    authorActorId: "ftdp-foundation",
    authorPayoutWallet: "",
    payoutRail: "solana-usdc",
    runtime: "wasm",
    artifactUri: "ftdp-wasm://builtin/alg_ftdp_cohort_scorer_v1",
    artifactSha256: wasmPin("alg_ftdp_cohort_scorer_v1", "0x11223344556677889900aabbccddeeff00112233445566778899aabbccddee03").sha256,
    baseComputeKind: "cohort_trend_scorer",
    pricePerRunUsdc: 0,
    revenueSplitBps: { dataOwners: 8500, algorithmAuthor: 1000, protocol: 500 },
    minKFloor: X402_K_THRESHOLD,
    maxEpsilonPerRun: 1.0,
    status: "active",
    curated: true,
    artifactVerified: true,
  },
  {
    id: "alg_ftdp_dp_synthetic_v1",
    slug: "dp-synthetic-export-v1",
    name: "DP-Synthetic Twin Dataset Exporter (WASM · SmartNoise MST)",
    description:
      "Generates a schema-exact, differentially private synthetic twin dataset using an MST-inspired 2-way joint-marginal DP synthesizer strictly from real consented cohorts (requires k>=20 real contributors; fails closed with HTTP 409 below threshold). Tagged dataOrigin='dp_synthetic'.",
    authorActorId: "ftdp-foundation",
    authorPayoutWallet: "",
    payoutRail: "solana-usdc",
    runtime: "wasm",
    artifactUri: "ftdp-wasm://builtin/alg_ftdp_dp_synthetic_v1",
    artifactSha256: wasmPin("alg_ftdp_dp_synthetic_v1", "0x99887766554433221100ffeeddccbbaa99887766554433221100ffeeddccbb04").sha256,
    baseComputeKind: "dp_synthetic_export",
    pricePerRunUsdc: 10.0,
    revenueSplitBps: { dataOwners: 8500, algorithmAuthor: 1000, protocol: 500 },
    minKFloor: X402_K_THRESHOLD,
    maxEpsilonPerRun: 1.0,
    status: "active",
    curated: true,
    artifactVerified: true,
  },
  {
    id: "alg_ftdp_audience_overlap_v1",
    slug: "audience-overlap-sketches-v1",
    name: "Cross-Union Audience Overlap & Reach (WASM · DataSketches)",
    description:
      "Apache DataSketches-style HyperLogLog + Theta Sketch (KMV) cardinality and Jaccard overlap estimator across two Data Unions with zero raw user ID exposure. Verified zero-import WASM kernel.",
    authorActorId: "ftdp-foundation",
    authorPayoutWallet: "",
    payoutRail: "solana-usdc",
    runtime: "wasm",
    artifactUri: "ftdp-wasm://builtin/alg_ftdp_audience_overlap_v1",
    artifactSha256: wasmPin("alg_ftdp_audience_overlap_v1", "0x0000").sha256,
    baseComputeKind: "audience_overlap",
    pricePerRunUsdc: 3.5,
    revenueSplitBps: { dataOwners: 8500, algorithmAuthor: 1000, protocol: 500 },
    minKFloor: X402_K_THRESHOLD,
    maxEpsilonPerRun: 1.0,
    status: "active",
    curated: true,
    artifactVerified: true,
  },
  {
    id: "alg_ftdp_topic_affinity_v1",
    slug: "topic-affinity-lift-v1",
    name: "DP Topic Affinity & Lift Matrix (WASM · OpenDP)",
    description:
      "Computes differentially private topic lift ratios and cross-category affinity scores over k>=20 cohorts with configurable epsilon budgets (0.1–2.0). Verified zero-import WASM kernel.",
    authorActorId: "ftdp-foundation",
    authorPayoutWallet: "",
    payoutRail: "solana-usdc",
    runtime: "wasm",
    artifactUri: "ftdp-wasm://builtin/alg_ftdp_topic_affinity_v1",
    artifactSha256: wasmPin("alg_ftdp_topic_affinity_v1", "0x0000").sha256,
    baseComputeKind: "topic_affinity_lift",
    pricePerRunUsdc: 2.0,
    revenueSplitBps: { dataOwners: 8500, algorithmAuthor: 1000, protocol: 500 },
    minKFloor: X402_K_THRESHOLD,
    maxEpsilonPerRun: 1.5,
    status: "active",
    curated: true,
    artifactVerified: true,
  },
  {
    id: "alg_ftdp_engagement_bench_v1",
    slug: "engagement-benchmarks-quantiles-v1",
    name: "DP Engagement Quantiles & Benchmarks (WASM · Google DP)",
    description:
      "OpenDP / Google DP exponential-mechanism p25/p50/p75/p90 active dwell & scroll depth benchmarks with flexible epsilon budgets (0.1–1.5). Verified zero-import WASM kernel.",
    authorActorId: "ftdp-foundation",
    authorPayoutWallet: "",
    payoutRail: "solana-usdc",
    runtime: "wasm",
    artifactUri: "ftdp-wasm://builtin/alg_ftdp_engagement_bench_v1",
    artifactSha256: wasmPin("alg_ftdp_engagement_bench_v1", "0x0000").sha256,
    baseComputeKind: "engagement_benchmark",
    pricePerRunUsdc: 1.5,
    revenueSplitBps: { dataOwners: 8500, algorithmAuthor: 1000, protocol: 500 },
    minKFloor: X402_K_THRESHOLD,
    maxEpsilonPerRun: 1.5,
    status: "active",
    curated: true,
    artifactVerified: true,
  },
  {
    id: "alg_ftdp_psi_match_v1",
    slug: "psi-conversion-match-v1",
    name: "DH-OPRF Private Conversion Match (WASM · OpenMined PSI)",
    description:
      "RFC 9496 ristretto255 commutative DH-OPRF Private Set Intersection metadata & match scoring (OpenMined PSI / Meta Private-ID pattern). Pairs with POST /v1/psi/evaluate so zero plaintext emails or user IDs ever leave your client.",
    authorActorId: "ftdp-foundation",
    authorPayoutWallet: "",
    payoutRail: "solana-usdc",
    runtime: "wasm",
    artifactUri: "ftdp-wasm://builtin/alg_ftdp_psi_match_v1",
    artifactSha256: wasmPin("alg_ftdp_psi_match_v1", "0x0000").sha256,
    baseComputeKind: "psi_conversion_match",
    pricePerRunUsdc: 4.0,
    revenueSplitBps: { dataOwners: 8500, algorithmAuthor: 1000, protocol: 500 },
    minKFloor: X402_K_THRESHOLD,
    maxEpsilonPerRun: 1.0,
    status: "active",
    curated: true,
    artifactVerified: true,
  },
  {
    id: "alg_ftdp_sentiment_pulse_v1",
    slug: "dp-sentiment-pulse-v1",
    name: "DP Sentiment & Aspect Pulse (WASM · OpenDP)",
    description:
      "User-level differentially private polarity (positive/neutral/negative), Net Sentiment Score (-100 to +100), aspect tags, and emotion histograms over k>=20 cohorts. Scores ephemerally with zero raw text or PII ever stored or returned.",
    authorActorId: "ftdp-foundation",
    authorPayoutWallet: "",
    payoutRail: "solana-usdc",
    runtime: "wasm",
    artifactUri: "ftdp-wasm://builtin/alg_ftdp_sentiment_pulse_v1",
    artifactSha256: wasmPin("alg_ftdp_sentiment_pulse_v1", "0x0000").sha256,
    baseComputeKind: "sentiment_analysis",
    pricePerRunUsdc: 2.5,
    revenueSplitBps: { dataOwners: 8500, algorithmAuthor: 1000, protocol: 500 },
    minKFloor: X402_K_THRESHOLD,
    maxEpsilonPerRun: 1.5,
    status: "active",
    curated: true,
    artifactVerified: true,
  },
];

function sampleWeightedKey(
  weights: Record<string, number>,
  fallbackKey: string,
  unitRoll: number
): string {
  const entries = Object.entries(weights).filter(([, w]) => typeof w === "number" && Number.isFinite(w) && w > 0);
  if (entries.length === 0) return fallbackKey;
  const total = entries.reduce((acc, [, w]) => acc + w, 0);
  if (total <= 0) return fallbackKey;
  let cursor = unitRoll * total;
  for (const [k, w] of entries) {
    cursor -= w;
    if (cursor <= 0) return k;
  }
  return entries[entries.length - 1][0];
}

function generateDpSyntheticTwinRows(params: {
  store: FtdpStore;
  unionId: string;
  epochId: number;
  rowCount: number;
  cohort: ReturnType<typeof buildZeroPiiCohortPayload>;
}): Array<Record<string, unknown>> {
  const { store, unionId, epochId, rowCount, cohort } = params;
  const secret = getOrInitEpochNoiseSecret(store);
  const stream = createDeterministicByteStream(secret, `dp-synthetic:${unionId}:${epochId}:${rowCount}`);
  const roll = () => stream.nextUInt32() / 0x1_0000_0000;

  const topicWeights: Record<string, number> = {};
  for (const item of cohort.topCategories) {
    if (item.count > 0) topicWeights[item.category] = item.count;
  }
  const rows: Array<Record<string, unknown>> = [];
  const baseRead = Math.max(0, Math.round(cohort.avgActiveReadSeconds || 0));
  const ecomStages = ["discovery", "comparison", "cart", "research", "purchase"];

  for (let i = 0; i < rowCount; i += 1) {
    const topic = sampleWeightedKey(topicWeights, "general", roll());
    const engagementBucket = sampleWeightedKey(cohort.engagementBuckets, "browse", roll());
    const trafficChannel = sampleWeightedKey(cohort.trafficChannels, "direct", roll());
    const deviceClass = sampleWeightedKey(cohort.deviceClasses, "desktop", roll());
    const regionCohort = sampleWeightedKey(cohort.regionCohorts, "GLOBAL", roll());
    const readJitter = Math.round((roll() - 0.5) * Math.max(10, baseRead * 0.4));
    const estActiveReadSeconds = baseRead > 0 ? Math.max(1, Math.min(300, baseRead + readJitter)) : 0;

    rows.push({
      rowIndex: i,
      isSynthetic: true,
      syntheticCohort: true,
      dataOrigin: "dp_synthetic",
      piiFields: 0,
      topic,
      ...(unionId === "du_ecommerce_shopping_intent"
        ? { intentStage: ecomStages[Math.floor(roll() * ecomStages.length)] }
        : {}),
      engagementBucket,
      trafficChannel,
      deviceClass,
      regionCohort,
      ...(estActiveReadSeconds > 0 ? { activeReadSeconds: estActiveReadSeconds } : {}),
    });
  }
  return rows;
}

const LEGACY_DEFAULT_ALGORITHM_PRICES: Record<string, number> = {
  alg_ftdp_roas_lift_v1: 0.05,
  alg_ftdp_rag_quality_v1: 0.03,
};

export function ensureDefaultComputeAlgorithms(store: FtdpStore): Record<string, ComputeAlgorithmRecord> {
  const ag = ensureAgenticState(store);
  if (!ag.computeAlgorithms) ag.computeAlgorithms = {};
  const foundationWallet = resolveFoundationAlgorithmPayoutWallet();
  for (const def of DEFAULT_COMPUTE_ALGORITHMS) {
    const existing = ag.computeAlgorithms[def.id];
    if (!existing) {
      ag.computeAlgorithms[def.id] = {
        ...def,
        minKFloor: Math.max(X402_K_THRESHOLD, def.minKFloor ?? X402_K_THRESHOLD),
        authorPayoutWallet: foundationWallet,
        revenueSplitBps: { ...def.revenueSplitBps },
        runCount: 0,
        totalUsdcEarned: 0,
        createdAt: 1_765_000_000,
      };
    } else if (existing.curated) {
      if (
        LEGACY_DEFAULT_ALGORITHM_PRICES[def.id] !== undefined &&
        existing.pricePerRunUsdc === LEGACY_DEFAULT_ALGORITHM_PRICES[def.id]
      ) {
        existing.pricePerRunUsdc = def.pricePerRunUsdc;
      }
      if (
        !existing.authorPayoutWallet ||
        existing.authorPayoutWallet === LEGACY_PROGRAM_ID_AUTHOR_WALLET ||
        (existing.payoutRail === "solana-usdc" && !isClaimableSolanaWallet(existing.authorPayoutWallet))
      ) {
        existing.authorPayoutWallet = foundationWallet;
      }
      if (typeof existing.minKFloor !== "number" || existing.minKFloor < X402_K_THRESHOLD) {
        existing.minKFloor = X402_K_THRESHOLD;
      }
      if (
        existing.revenueSplitBps?.dataOwners === 8500 &&
        existing.revenueSplitBps?.algorithmAuthor === 1150 &&
        existing.revenueSplitBps?.protocol === 350
      ) {
        existing.revenueSplitBps = { dataOwners: 8500, algorithmAuthor: 1000, protocol: 500 };
      }
      if (typeof existing.description === "string" && existing.description.includes("k>=10")) {
        existing.description = existing.description.replace(/k>=10/g, `k>=${X402_K_THRESHOLD}`);
      }
      const builtinMod = getBuiltinWasmModule(def.id);
      if (builtinMod) {
        existing.artifactUri = def.artifactUri;
        existing.artifactSha256 = builtinMod.sha256;
        existing.runtime = "wasm";
        existing.artifactVerified = true;
      } else if (existing.artifactSha256 === def.artifactSha256) {
        existing.artifactVerified = false;
      }
    }
  }
  return ag.computeAlgorithms;
}

export function listComputeAlgorithms(store: FtdpStore): ComputeAlgorithmRecord[] {
  const map = ensureDefaultComputeAlgorithms(store);
  return Object.values(map).sort((a, b) => (b.curated ? 1 : 0) - (a.curated ? 1 : 0) || b.createdAt - a.createdAt);
}

export async function publishComputeAlgorithm(params: {
  store: FtdpStore;
  authorActorId: string;
  input: Record<string, unknown>;
  nowSec: number;
  lookupAll?: SafeFetchOptions["lookupAll"];
}): Promise<{ ok: true; algorithm: ComputeAlgorithmRecord } | { ok: false; status: number; error: string }> {
  const { store, authorActorId, input, nowSec, lookupAll } = params;
  const map = ensureDefaultComputeAlgorithms(store);

  const nameRes = validateSafeStringField(input.name, "name", 96);
  if (!nameRes.ok) return { ok: false, status: 400, error: nameRes.error };
  const descRes = validateSafeStringField(input.description, "description", 500);
  if (!descRes.ok) return { ok: false, status: 400, error: descRes.error };

  const rawSlug = typeof input.slug === "string" && input.slug.trim()
    ? input.slug.trim().toLowerCase()
    : nameRes.value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48);
  if (!SLUG_RE.test(rawSlug)) {
    return { ok: false, status: 400, error: "slug must match ^[a-z0-9][a-z0-9_-]{2,63}$" };
  }

  const runtime = typeof input.runtime === "string" ? (input.runtime.trim().toLowerCase() as ComputeRuntime) : "wasm";
  if (!VALID_RUNTIMES.has(runtime)) {
    return { ok: false, status: 400, error: "runtime must be 'wasm' or 'docker'" };
  }

  const baseComputeKind = (
    typeof input.baseComputeKind === "string" ? input.baseComputeKind.trim() : "cohort_trend_scorer"
  ) as BaseComputeKind;
  if (!VALID_COMPUTE_KINDS.has(baseComputeKind)) {
    return { ok: false, status: 400, error: "Unsupported baseComputeKind" };
  }

  const artifactSha256 = normalizeSha256Pin(input.artifactSha256);
  if (!artifactSha256) {
    return { ok: false, status: 400, error: "artifactSha256 must be a valid 64-hex SHA-256 digest" };
  }

  // Optional inline WASM artifact verification against pinned SHA-256 + zero-import sandbox rules
  let artifactVerified = false;
  if (typeof input.artifactBase64 === "string" && input.artifactBase64.trim()) {
    if (runtime !== "wasm") {
      return { ok: false, status: 400, error: "artifactBase64 inline verification is supported only for runtime='wasm'" };
    }
    let wasmBytes: Buffer;
    try {
      wasmBytes = Buffer.from(input.artifactBase64.trim(), "base64");
    } catch {
      return { ok: false, status: 400, error: "artifactBase64 must be valid base64" };
    }
    const v = validateWasmBinary(new Uint8Array(wasmBytes), { expectedSha256: artifactSha256 });
    if (!v.ok) {
      return { ok: false, status: 400, error: `WASM verification failed (${v.code}): ${v.error}` };
    }
    artifactVerified = true;
  }

  const artifactUri = typeof input.artifactUri === "string" ? input.artifactUri.trim() : "";
  if (!artifactUri || artifactUri.length > 260) {
    return { ok: false, status: 400, error: "artifactUri is required (oci://, https://, ipfs://, or ar://)" };
  }
  if (artifactUri.startsWith("https://")) {
    try {
      await assertSafeExternalUrl(artifactUri, lookupAll);
    } catch (err) {
      return { ok: false, status: 400, error: `Unsafe artifactUri: ${err instanceof Error ? err.message : String(err)}` };
    }
  } else if (artifactUri.startsWith("oci://")) {
    const ref = artifactUri.slice("oci://".length);
    if (!OCI_REF_RE.test(ref)) {
      return { ok: false, status: 400, error: "Invalid OCI container image reference" };
    }
  } else if (!artifactUri.startsWith("ipfs://") && !artifactUri.startsWith("ar://")) {
    return { ok: false, status: 400, error: "artifactUri must start with oci://, https://, ipfs://, or ar://" };
  }

  const payoutRail: "solana-usdc" | "ethereum-usdc" =
    input.payoutRail === "ethereum-usdc" ? "ethereum-usdc" : "solana-usdc";
  const wallet = typeof input.authorPayoutWallet === "string" ? input.authorPayoutWallet.trim() : "";
  if (payoutRail === "solana-usdc" && (!SOLANA_PUBKEY_RE.test(wallet) || !isClaimableSolanaWallet(wallet))) {
    return { ok: false, status: 400, error: "authorPayoutWallet must be a valid claimable Solana base58 wallet (not a program ID or system account)" };
  }
  if (payoutRail === "ethereum-usdc" && !ethers.isAddress(wallet)) {
    return { ok: false, status: 400, error: "authorPayoutWallet must be a valid Ethereum address" };
  }

  const pricePerRunUsdc =
    typeof input.pricePerRunUsdc === "number" && Number.isFinite(input.pricePerRunUsdc)
      ? Number(input.pricePerRunUsdc.toFixed(6))
      : 0;
  if (pricePerRunUsdc < 0 || pricePerRunUsdc > 100) {
    return { ok: false, status: 400, error: "pricePerRunUsdc must be between 0 and 100 USDC" };
  }

  const minKFloor =
    typeof input.minKFloor === "number" && Number.isFinite(input.minKFloor)
      ? Math.max(X402_K_THRESHOLD, Math.floor(input.minKFloor))
      : X402_K_THRESHOLD;
  const maxEpsilonPerRun =
    typeof input.maxEpsilonPerRun === "number" && Number.isFinite(input.maxEpsilonPerRun)
      ? Math.min(4.0, Math.max(0.1, Number(input.maxEpsilonPerRun.toFixed(2))))
      : 1.0;

  const MAX_COMPUTE_ALGORITHMS_PER_AUTHOR = 25;
  const authorCount = Object.values(map).filter((a) => !a.curated && a.authorActorId === authorActorId).length;
  if (authorCount >= MAX_COMPUTE_ALGORITHMS_PER_AUTHOR) {
    return { ok: false, status: 429, error: `Maximum ${MAX_COMPUTE_ALGORITHMS_PER_AUTHOR} algorithms per author reached` };
  }
  const id = `alg_${crypto.randomBytes(6).toString("hex")}`;
  const alg: ComputeAlgorithmRecord = {
    id,
    slug: rawSlug,
    name: nameRes.value,
    description: descRes.value,
    authorActorId,
    authorPayoutWallet: wallet,
    payoutRail,
    runtime,
    artifactUri,
    artifactSha256,
    baseComputeKind,
    pricePerRunUsdc,
    revenueSplitBps: { dataOwners: 8500, algorithmAuthor: 1000, protocol: 500 },
    minKFloor,
    maxEpsilonPerRun,
    runCount: 0,
    totalUsdcEarned: 0,
    status: "active",
    artifactVerified,
    createdAt: nowSec,
  };
  map[id] = alg;
  pruneAgenticMap(map, MAX_COMPUTE_ALGORITHMS, (a) => (a.curated ? Number.MAX_SAFE_INTEGER : a.createdAt));
  store.persist();
  return { ok: true, algorithm: alg };
}

export function removeComputeAlgorithm(params: {
  store: FtdpStore;
  algorithmId: string;
  actorId: string;
  isOperator: boolean;
}): { ok: true; algorithm: ComputeAlgorithmRecord } | { ok: false; status: number; error: string } {
  const { store, algorithmId, actorId, isOperator } = params;
  const map = ensureDefaultComputeAlgorithms(store);
  const alg = map[algorithmId];
  if (!alg) return { ok: false, status: 404, error: "Algorithm not found" };
  if (!isOperator && alg.authorActorId !== actorId) {
    return { ok: false, status: 403, error: "Forbidden: only the algorithm author or operator can pause/remove" };
  }
  alg.status = "paused";
  store.persist();
  return { ok: true, algorithm: alg };
}

export async function executeComputeAlgorithm(params: {
  store: FtdpStore;
  algorithmId: string;
  input: Record<string, unknown>;
  headers: Record<string, string | string[] | undefined>;
  actorId: string;
  tenantId?: string;
  nowSec: number;
  signingSecret: string;
  paymentVerifier?: X402PaymentVerifier;
}): Promise<{ status: number; extraHeaders?: Record<string, string>; body: Record<string, unknown> }> {
  const { store, algorithmId, input, headers, actorId, nowSec, signingSecret, paymentVerifier } = params;
  const tenantId = params.tenantId || actorId;
  const ag = ensureAgenticState(store);
  const map = ensureDefaultComputeAlgorithms(store);
  const alg = Object.hasOwn(map, algorithmId) ? map[algorithmId] : undefined;
  if (!alg) return { status: 404, body: { error: "Algorithm not found" } };
  if (alg.status !== "active") return { status: 409, body: { error: "Algorithm is currently paused" } };

  // Enforce KYA block check on C2D runs (H6)
  const kya = evaluateKyaReputation(store, actorId, nowSec);
  if (kya.tier === "blocked") {
    return { status: 403, body: { error: "kya_blocked", message: "Actor blocked due to low KYA trust score" } };
  }

  // Flexible epsilon DP budget (OpenDP / Google DP / Tumult pattern): allow [0.1, min(2.0, alg.maxEpsilonPerRun)]
  const maxAllowedEps = Math.min(2.0, Math.max(0.1, Number(alg.maxEpsilonPerRun || 1.0)));
  const requestedEpsRaw = input.epsilon;
  let effectiveEpsilon = Math.min(1.0, maxAllowedEps);
  if (requestedEpsRaw !== undefined) {
    if (typeof requestedEpsRaw !== "number" || !Number.isFinite(requestedEpsRaw) || requestedEpsRaw < 0.1) {
      return { status: 400, body: { error: "invalid_epsilon", message: "epsilon must be a number >= 0.1" } };
    }
    if (requestedEpsRaw > maxAllowedEps) {
      return {
        status: 400,
        body: {
          error: "epsilon_exceeds_algorithm_limit",
          message: `Requested epsilon (${requestedEpsRaw}) exceeds algorithm maxEpsilonPerRun (${maxAllowedEps})`,
        },
      };
    }
    effectiveEpsilon = Number(requestedEpsRaw.toFixed(2));
  }
  const effectiveKFloor = Math.max(X402_K_THRESHOLD, Math.floor(alg.minKFloor || X402_K_THRESHOLD));

  const unionId = resolveCanonicalUnionId(
    typeof input.unionId === "string" && input.unionId.trim()
      ? input.unionId
      : "ftdp-panorama-behavioral-ad-union"
  );
  const profile = Object.hasOwn(ag.unionCatalog, unionId) ? ag.unionCatalog[unionId] : undefined;
  if (!profile) return { status: 404, body: { error: "Data Union not found", unionId } };

  const dryRun = Boolean(input.dryRun);
  if (ag.killSwitch.active) {
    return { status: 503, body: { error: "agentic_kill_switch_active" } };
  }
  const topicFilterRaw = typeof input.topic === "string" && input.topic.trim() ? input.topic.trim().toLowerCase() : undefined;
  if (topicFilterRaw && !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(topicFilterRaw)) {
    return { status: 400, body: { error: "invalid_topic_filter" } };
  }
  const topicFilter = topicFilterRaw;
  const regionNorm = normalizeRegionCohort(input.region);
  if (input.region !== undefined && regionNorm === null) {
    return { status: 400, body: { error: "invalid_region_filter" } };
  }
  const regionFilter = typeof regionNorm === "string" ? regionNorm : undefined;

  const isDpSynthetic = alg.baseComputeKind === "dp_synthetic_export";
  const requestedRowCount =
    typeof input.rowCount === "number" && Number.isFinite(input.rowCount)
      ? Math.max(10, Math.min(200, Math.floor(input.rowCount)))
      : 25;

  // Fail closed BEFORE payment verification/charging when fewer than k=20 real consented contributors exist
  if (isDpSynthetic) {
    const preCohort = buildZeroPiiCohortPayload(store, unionId, topicFilter, {
      nowSec,
      antiReconstructionStrict: true,
      regionFilter,
      consumeEpochBudget: false,
    });
    let realDistinctActors = 0;
    if (preCohort.topCategories.length === 0 && Object.keys(preCohort.engagementBuckets).length === 0 && preCohort.totalConsentedSignals < X402_K_THRESHOLD) {
      const seenReal = new Set<string>();
      for (const did of store.state.unions[unionId]?.deploymentIds || []) {
        const recent = await store.getRecentAnonRecordsAsync(did, { limit: 1_000 });
        for (const r of recent) {
          const uidH = r.meta.uidHash || "";
          if (!uidH || r.anon.syntheticCohort === true) continue;
          if (isConsentRevoked(store, { unionId, uidHash: uidH })) continue;
          if (topicFilter) {
            const cat = typeof r.anon.topic === "string" ? r.anon.topic.trim().toLowerCase() : "general";
            if (cat !== topicFilter) continue;
          }
          if (regionFilter) {
            const recReg = typeof r.anon.region === "string" ? normalizeRegionCohort(r.anon.region) || undefined : undefined;
            if (!regionMatchesFilter(recReg, regionFilter)) continue;
          }
          seenReal.add(uidH.toLowerCase());
          if (seenReal.size >= effectiveKFloor) break;
        }
        if (seenReal.size >= effectiveKFloor) break;
      }
      realDistinctActors = seenReal.size;
    }
    const hasRealKCohort =
      preCohort.topCategories.length > 0 ||
      Object.keys(preCohort.engagementBuckets).length > 0 ||
      preCohort.totalConsentedSignals >= X402_K_THRESHOLD ||
      realDistinctActors >= effectiveKFloor;
    if (!hasRealKCohort) {
      return {
        status: 409,
        body: {
          error: "insufficient_real_contributors",
          kThreshold: X402_K_THRESHOLD,
          unionId,
          message: `dp_synthetic_export requires >= ${X402_K_THRESHOLD} real consented contributors before DP-synthetic twin generation is unlocked (fails closed so early volume is never fabricated).`,
        },
      };
    }
  }

  // Check rolling 7-day cross-epoch DP budget BEFORE payment invoice/consumption (and on dryRun!)
  const crossEpochPre = checkAndConsumeCrossEpochBudget(store, {
    unionId,
    topicFilter,
    regionFilter,
    buyerKey: actorId,
    nowSec,
    strict: true,
    dryRun: true,
  });
  if (!crossEpochPre.allowed) {
    return {
      status: 429,
      body: {
        error: crossEpochPre.error || "cross_epoch_privacy_budget_exhausted",
        retryAfterSec: crossEpochPre.retryAfterSec,
      },
    };
  }
  let txSignature = "dry-run-free";
  let settledAmountUsdc = 0;
  let dataOwnerShareUsdc = 0;
  let authorShareUsdc = 0;
  let protocolFeeUsdc = 0;
  let refundAlgCeiling: (() => void) | undefined;
  let pendingPaidCommit: {
    challenge: X402ChallengeRecord;
    txSig: string;
    nowMs: number;
  } | null = null;

  if (!dryRun && alg.pricePerRunUsdc > 0) {
    if (alg.payoutRail === "solana-usdc" && (!alg.authorPayoutWallet || !isClaimableSolanaWallet(alg.authorPayoutWallet))) {
      return {
        status: 503,
        body: {
          error: "algorithm_payout_wallet_unconfigured",
          message: "Configure FTDP_FOUNDATION_WALLET (or FTDP_PRIVY_ANCHOR_WALLET_ADDRESS) with a claimable Solana wallet before paid execution of this algorithm",
        },
      };
    }
    const proof = parseX402PaymentHeader(
      headers,
      typeof input.paymentProof === "string"
        ? input.paymentProof
        : input.paymentProof && typeof input.paymentProof === "object"
        ? JSON.stringify(input.paymentProof)
        : null
    );
    if (!proof) {
      const { requirements } = issueX402Challenge({
        store,
        prefix: "alg",
        memoPrefix: "ftdp:alg",
        unionId,
        amountUsdc: alg.pricePerRunUsdc,
        actorId,
        resourceKind: "compute_algorithm",
        resourceId: alg.id,
        nowSec,
        publishersPct: alg.revenueSplitBps.dataOwners / 100,
        algorithmAuthorPct: alg.revenueSplitBps.algorithmAuthor / 100,
        protocolPct: alg.revenueSplitBps.protocol / 100,
      });
      return {
        status: 402,
        extraHeaders: { "X-Payment-Requirements": encodePaymentRequirementsHeader(requirements) },
        body: {
          error: "payment_required",
          protocol: "x402",
          algorithmId: alg.id,
          algorithmSha256: alg.artifactSha256,
          revenueSplitBps: alg.revenueSplitBps,
          paymentRequirements: requirements,
        },
      };
    }

    const challenge = Object.hasOwn(ag.x402Challenges, proof.nonce) ? ag.x402Challenges[proof.nonce] : undefined;
    const nowMs = nowSec * 1000;
    const expectedBaseUnits = BigInt(usdcToBaseUnits(alg.pricePerRunUsdc));
    if (
      !challenge ||
      !challenge.memo.startsWith("ftdp:alg:") ||
      challenge.unionId !== unionId ||
      challenge.resourceKind !== "compute_algorithm" ||
      challenge.resourceId !== alg.id ||
      BigInt(challenge.amountBaseUnits) < expectedBaseUnits
    ) {
      recordKyaEvent(store, actorId, { policyViolations: 1 }, nowSec);
      store.persist();
      return { status: 402, body: { error: "invalid_payment_nonce", message: "Unknown, underpaid, or mismatched algorithm nonce" } };
    }
    if (challenge.buyerActorId && challenge.buyerActorId !== actorId) {
      return { status: 403, body: { error: "challenge_actor_mismatch" } };
    }
    if (challenge.consumedAtMs || Object.hasOwn(ag.x402ConsumedTxs, proof.txSignature)) {
      return { status: 409, body: { error: "tx_already_consumed" } };
    }
    if (nowMs > challenge.expiresAtMs) {
      return { status: 402, body: { error: "nonce_expired" } };
    }

    // Atomically reserve daily tenant ceiling before await; refund on failure (H6)
    const algCeiling = checkAndConsumeTenantCeiling(store, {
      tenantId,
      spendUsdc: challenge.amountUsdc,
      queriesDelta: 1,
      nowSec,
      dryRun: false,
    });
    if (!algCeiling.allowed) {
      return {
        status: 429,
        body: {
          error: "daily_ceiling_exceeded",
          message: algCeiling.reason,
          remainingSpendUsdc: algCeiling.remainingSpendUsdc,
          remainingQueries: algCeiling.remainingQueries,
        },
      };
    }
    refundAlgCeiling = () => {
      const rec = ag.tenantCeilings[tenantId];
      const dayKey = new Date(nowSec * 1000).toISOString().slice(0, 10);
      const usage = rec?.dailyUsage?.[dayKey];
      if (usage) {
        usage.spendUsdc = Math.max(0, Number((usage.spendUsdc - challenge.amountUsdc).toFixed(6)));
        usage.queries = Math.max(0, usage.queries - 1);
      }
    };

    const verified = paymentVerifier
      ? await paymentVerifier({ challenge, proof })
      : await verifySolanaSplX402Payment({ challenge, proof, signingSecret });
    if (!verified.verified) {
      refundAlgCeiling();
      return { status: 402, body: { error: "payment_verification_failed", message: verified.reason } };
    }
    if (challenge.consumedAtMs || Object.hasOwn(ag.x402ConsumedTxs, proof.txSignature)) {
      refundAlgCeiling();
      return { status: 409, body: { error: "replay_detected" } };
    }
    pendingPaidCommit = { challenge, txSig: proof.txSignature, nowMs };
  }

  // Consume cross-epoch budget + commit paid x402 tx ONLY AFTER WASM sandbox executes cleanly
  const generatedEpochId = Math.floor(nowSec / 3600) * 3600;
  const epsLock = lockEpochEpsilon(store, `c2d:${unionId}:${alg.id}`, generatedEpochId, effectiveEpsilon);
  if (!epsLock.ok) {
    refundAlgCeiling?.();
    return {
      status: 409,
      body: {
        error: "epsilon_locked_for_epoch",
        lockedEpsilon: epsLock.lockedEpsilon,
        message: `Epsilon is locked to ${epsLock.lockedEpsilon} for this union/algorithm in the current hourly epoch to prevent intra-hour averaging or subtraction attacks.`,
      },
    };
  }

  const preCohort = buildZeroPiiCohortPayload(store, unionId, topicFilter, {
    nowSec,
    antiReconstructionStrict: true,
    regionFilter,
    consumeEpochBudget: false,
  });

  // Execute pinned zero-import WebAssembly kernel inside isolated V8 worker sandbox BEFORE charging payment/budget
  const builtinWasm = getBuiltinWasmModule(alg.id);
  const wasmExec = builtinWasm
    ? await executeWasmInSandbox({
        bytes: builtinWasm.bytes,
        expectedSha256: alg.artifactSha256,
        fnName: builtinWasm.exportedFn,
        args: [
          Math.min(1000, preCohort.totalConsentedSignals),
          Math.min(100, Math.max(1, Math.round(preCohort.avgActiveReadSeconds || 10))),
          Math.min(100, Math.round(effectiveEpsilon * 10)),
        ],
        timeoutMs: 1_500,
      })
    : null;
  if (wasmExec && !wasmExec.ok) {
    refundAlgCeiling?.();
    return {
      status: 500,
      body: {
        error: "wasm_sandbox_execution_failed",
        code: wasmExec.code,
        message: wasmExec.error,
      },
    };
  }

  // Consume cross-epoch budget BEFORE mutating nonce/txSignature or crediting revenue so 429 never burns paid txs
  const crossEpochCharged = checkAndConsumeCrossEpochBudget(store, {
    unionId,
    topicFilter,
    regionFilter,
    buyerKey: actorId,
    nowSec,
    strict: true,
    dryRun: false,
  });
  if (!crossEpochCharged.allowed) {
    refundAlgCeiling?.();
    return {
      status: 429,
      body: {
        error: crossEpochCharged.error || "cross_epoch_privacy_budget_exhausted",
        retryAfterSec: crossEpochCharged.retryAfterSec,
      },
    };
  }

  if (pendingPaidCommit) {
    const { challenge, txSig, nowMs } = pendingPaidCommit;
    challenge.consumedAtMs = nowMs;
    challenge.txSignature = txSig;
    ag.x402ConsumedTxs[txSig] = nowSec;
    txSignature = txSig;
    settledAmountUsdc = challenge.amountUsdc;

    dataOwnerShareUsdc = Number(((settledAmountUsdc * alg.revenueSplitBps.dataOwners) / 10_000).toFixed(6));
    authorShareUsdc = Number(((settledAmountUsdc * alg.revenueSplitBps.algorithmAuthor) / 10_000).toFixed(6));
    protocolFeeUsdc = Number((settledAmountUsdc - dataOwnerShareUsdc - authorShareUsdc).toFixed(6));
    alg.runCount += 1;
    alg.totalUsdcEarned = Number((alg.totalUsdcEarned + authorShareUsdc).toFixed(6));
    profile.stats.totalUsdc = Number((profile.stats.totalUsdc + settledAmountUsdc).toFixed(6));
    profile.stats.publisherShareUsdc = Number((profile.stats.publisherShareUsdc + dataOwnerShareUsdc).toFixed(6));
    profile.stats.algorithmAuthorShareUsdc = Number(((profile.stats.algorithmAuthorShareUsdc || 0) + authorShareUsdc).toFixed(6));
    profile.stats.protocolFeeUsdc = Number((profile.stats.protocolFeeUsdc + protocolFeeUsdc).toFixed(6));
  }

  const cohort = buildZeroPiiCohortPayload(store, unionId, topicFilter, {
    nowSec,
    antiReconstructionStrict: true,
    regionFilter,
    consumeEpochBudget: !dryRun,
  });

  const topTopics = cohort.topCategories.slice(0, 5);
  const noiseSecret = getOrInitEpochNoiseSecret(store);
  const algoStream = createDeterministicByteStream(
    noiseSecret,
    `c2d:${alg.id}:${unionId}:${generatedEpochId}:${effectiveEpsilon.toFixed(2)}`
  );

  // Pull bounded recent sample (never full-table RAM!) for sketches, quantiles, MMM & MST marginal synthesis
  const depIds = store.state.unions[unionId]?.deploymentIds || [];
  const sampleAnonRows: MarginalSourceRow[] = [];
  const readValues: number[] = [];
  const scrollValues: number[] = [];
  const primaryHll = new HllSketch(10);
  const primaryTheta = new ThetaSketch(512);
  const distinctRealUids = new Set<string>();
  const channelSeries: Record<string, number[]> = {};
  const outcomeSeries = new Array<number>(8).fill(0);
  const rawTopicCounts: Record<string, number> = {};
  const sentimentObservations: SentimentObservation[] = [];
  const bucketSizeSec = 3600;

  const MAX_C2D_ROWS_PER_USER = 3;
  const perUserRowCounts = new Map<string, number>();
  const perUserReadStats = new Map<string, { sum: number; count: number }>();
  const perUserScrollStats = new Map<string, { sum: number; count: number }>();

  for (const depId of depIds) {
    const recent = await store.getRecentAnonRecordsAsync(depId, { limit: 1_000 });
    for (const rec of recent) {
      const uidH = rec.meta.uidHash || "";
      if (!uidH || rec.anon.syntheticCohort === true) continue;
      if (isConsentRevoked(store, { unionId, uidHash: uidH })) continue;

      const topic = typeof rec.anon.topic === "string" && rec.anon.topic.trim() ? rec.anon.topic.trim().toLowerCase() : "general";
      if (topicFilter && topic !== topicFilter) continue;
      const recRegRaw =
        typeof rec.anon.region === "string" && rec.anon.region.trim()
          ? normalizeRegionCohort(rec.anon.region) || undefined
          : undefined;
      if (regionFilter && !regionMatchesFilter(recRegRaw, regionFilter)) continue;

      const uidKey = uidH.toLowerCase();
      primaryHll.add(uidH);
      primaryTheta.add(uidH);
      distinctRealUids.add(uidKey);
      const sentObs = extractSentimentObservationFromAnon(uidH, rec.anon);
      if (sentObs) sentimentObservations.push(sentObs);

      const engagementBucket = typeof rec.anon.event === "string" && rec.anon.event.trim() ? rec.anon.event.trim().toLowerCase() : "page_view";
      const trafficChannel = typeof rec.anon.trafficChannel === "string" && rec.anon.trafficChannel.trim() ? rec.anon.trafficChannel.trim().toLowerCase() : "direct";
      const deviceClass = typeof rec.anon.deviceClass === "string" && rec.anon.deviceClass.trim() ? rec.anon.deviceClass.trim().toLowerCase() : "desktop";
      const regionCohort = recRegRaw || "GLOBAL";
      const activeReadSeconds = typeof rec.anon.activeReadSeconds === "number" && Number.isFinite(rec.anon.activeReadSeconds) ? rec.anon.activeReadSeconds : undefined;
      if (activeReadSeconds !== undefined) {
        const rs = perUserReadStats.get(uidKey) || { sum: 0, count: 0 };
        rs.sum += Math.max(0, Math.min(300, activeReadSeconds));
        rs.count += 1;
        perUserReadStats.set(uidKey, rs);
      }
      if (typeof rec.anon.maxScrollPct === "number" && Number.isFinite(rec.anon.maxScrollPct)) {
        const ss = perUserScrollStats.get(uidKey) || { sum: 0, count: 0 };
        ss.sum += Math.max(0, Math.min(100, rec.anon.maxScrollPct));
        ss.count += 1;
        perUserScrollStats.set(uidKey, ss);
      }

      // Enforce per-user contribution bound for histograms, MMM series, and MST synthesis
      const usedRows = perUserRowCounts.get(uidKey) || 0;
      if (usedRows >= MAX_C2D_ROWS_PER_USER) continue;
      perUserRowCounts.set(uidKey, usedRows + 1);

      rawTopicCounts[topic] = (rawTopicCounts[topic] || 0) + 1;
      sampleAnonRows.push({
        topic,
        intentStage: typeof rec.anon.intentStage === "string" ? rec.anon.intentStage : undefined,
        engagementBucket,
        trafficChannel,
        deviceClass,
        regionCohort,
        activeReadSeconds,
      });

      const ageBuckets = Math.floor(Math.max(0, nowSec - rec.meta.timestamp) / bucketSizeSec);
      if (ageBuckets < 8) {
        const slot = 7 - ageBuckets;
        if (!channelSeries[trafficChannel]) channelSeries[trafficChannel] = new Array<number>(8).fill(0);
        channelSeries[trafficChannel][slot] += 1;
        if (engagementBucket === "purchase" || engagementBucket === "article_read_complete" || engagementBucket === "add_to_cart") {
          outcomeSeries[slot] += 1;
        }
      }
    }
  }
  for (const rs of perUserReadStats.values()) readValues.push(rs.sum / rs.count);
  for (const ss of perUserScrollStats.values()) scrollValues.push(ss.sum / ss.count);

  const effectiveDistinctCount = distinctRealUids.size;
  let algorithmOutput: Record<string, unknown> = {};
  if (alg.baseComputeKind === "audience_overlap") {
    const compareUnionIdRaw =
      typeof input.compareUnionId === "string" && input.compareUnionId.trim()
        ? resolveCanonicalUnionId(input.compareUnionId.trim())
        : Object.keys(ag.unionCatalog).find((id) => id !== unionId);
    const compareHll = new HllSketch(10);
    const compareTheta = new ThetaSketch(512);
    if (compareUnionIdRaw) {
      for (const did of store.state.unions[compareUnionIdRaw]?.deploymentIds || []) {
        const otherRecent = await store.getRecentAnonRecordsAsync(did, { limit: 1_000 });
        for (const r of otherRecent) {
          if (r.meta.uidHash && r.anon.syntheticCohort !== true && !isConsentRevoked(store, { unionId: compareUnionIdRaw, uidHash: r.meta.uidHash })) {
            compareHll.add(r.meta.uidHash);
            compareTheta.add(r.meta.uidHash);
          }
        }
      }
    }
    const overlap = primaryTheta.overlap(compareTheta);
    const belowK = effectiveDistinctCount < effectiveKFloor;
    algorithmOutput = {
      algorithmFamily: "apache-datasketches-hll-theta",
      compareUnionId: compareUnionIdRaw || null,
      primaryHllCardinality: belowK ? 0 : primaryHll.estimate(),
      compareHllCardinality: belowK ? 0 : compareHll.estimate(),
      mergedUnionCardinality: belowK ? 0 : primaryHll.merge(compareHll).estimate(),
      thetaOverlap: belowK
        ? { suppressed: true, kThreshold: effectiveKFloor }
        : {
            intersectionEstimate: overlap.intersectionEstimate,
            unionEstimate: overlap.unionEstimate,
            jaccard: overlap.jaccard,
          },
    };
  } else if (alg.baseComputeKind === "conversion_attribution") {
    const belowK = effectiveDistinctCount < effectiveKFloor;
    algorithmOutput = {
      algorithmFamily: "meridian-robyn-mmm",
      mmm: belowK
        ? { suppressed: true, kThreshold: effectiveKFloor, model: "adstock-hill-ridge-nnls" }
        : runZeroPiiMmm({ channelSeries, outcomeSeries }),
    };
  } else if (alg.baseComputeKind === "engagement_benchmark") {
    const belowK = effectiveDistinctCount < effectiveKFloor;
    algorithmOutput = {
      algorithmFamily: "opendp-google-dp-quantiles",
      epsilonUsed: effectiveEpsilon,
      ...(belowK
        ? { suppressed: true, kThreshold: effectiveKFloor }
        : {
            activeReadSeconds: {
              ...dpBoundedMean(readValues, 0, 300, effectiveEpsilon * 0.25, algoStream),
              quantiles: dpQuantiles(readValues, 0, 300, [0.25, 0.5, 0.75, 0.9], effectiveEpsilon * 0.35, algoStream),
            },
            scrollDepthPct: {
              quantiles: dpQuantiles(scrollValues, 0, 100, [0.25, 0.5, 0.75, 0.9], effectiveEpsilon * 0.4, algoStream),
            },
          }),
    };
  } else if (alg.baseComputeKind === "topic_affinity_lift") {
    const belowK = effectiveDistinctCount < effectiveKFloor;
    const hist = belowK
      ? { buckets: {} as Record<string, number>, suppressedCount: Object.keys(rawTopicCounts).length }
      : dpNoisyHistogram(rawTopicCounts, effectiveEpsilon, effectiveKFloor, algoStream, MAX_C2D_ROWS_PER_USER);
    const totalNoisy = Object.values(hist.buckets).reduce((a, b) => a + b, 0);
    const nBuckets = Math.max(1, Object.keys(hist.buckets).length);
    const baselineShare = 1 / nBuckets;
    const affinityLift = Object.entries(hist.buckets)
      .map(([topic, count]) => {
        const share = totalNoisy > 0 ? count / totalNoisy : 0;
        return {
          topic,
          noisyCount: count,
          sharePct: Number((share * 100).toFixed(2)),
          liftRatio: Number((share / baselineShare).toFixed(3)),
        };
      })
      .sort((a, b) => b.liftRatio - a.liftRatio);
    algorithmOutput = {
      algorithmFamily: "opendp-laplace-affinity-lift",
      epsilonUsed: effectiveEpsilon,
      ...(belowK ? { suppressed: true, kThreshold: effectiveKFloor } : {}),
      suppressedBuckets: hist.suppressedCount,
      affinityLift,
    };
  } else if (alg.baseComputeKind === "ai_rag_feature_summary") {
    const belowK = effectiveDistinctCount < effectiveKFloor;
    algorithmOutput = {
      algorithmFamily: "opendp-bounded-mean-rag-quality",
      epsilonUsed: effectiveEpsilon,
      ...(belowK
        ? { suppressed: true, kThreshold: effectiveKFloor }
        : {
            dwellQuality: dpBoundedMean(readValues, 0, 300, effectiveEpsilon * 0.5, algoStream),
            scrollQuality: dpBoundedMean(scrollValues, 0, 100, effectiveEpsilon * 0.5, algoStream),
          }),
    };
  } else if (alg.baseComputeKind === "psi_conversion_match") {
    algorithmOutput = {
      algorithmFamily: "openmined-private-id-ristretto255-psi",
      protocol: "ristretto255-dh-oprf-psi-v1",
      evaluateEndpoint: "/v1/psi/evaluate",
      plaintextIdentifiersAccepted: false,
      kThreshold: effectiveKFloor,
    };
  } else if (alg.baseComputeKind === "sentiment_analysis") {
    algorithmOutput = computeDpSentimentRollup({
      observations: sentimentObservations,
      kThreshold: effectiveKFloor,
      epsilon: effectiveEpsilon,
      seedSecret: noiseSecret,
      epochId: generatedEpochId,
      unionId,
    });
  }

  const mstRows =
    isDpSynthetic && effectiveDistinctCount >= effectiveKFloor
      ? synthesizeDpMstRows({
          sourceRows: sampleAnonRows,
          unionId,
          epochId: generatedEpochId,
          rowCount: requestedRowCount,
          epsilon: effectiveEpsilon,
          secret: noiseSecret,
          kThreshold: effectiveKFloor,
          sensitivity: MAX_C2D_ROWS_PER_USER,
        })
      : [];
  const twinRows = isDpSynthetic
    ? mstRows.length > 0
      ? mstRows
      : generateDpSyntheticTwinRows({
          store,
          unionId,
          epochId: generatedEpochId,
          rowCount: requestedRowCount,
          cohort,
        })
    : undefined;
  const unionSchemaHash = computeSchemaHash(profile.schema);
  const consentRoot = computeUnionConsentRoot(store, unionId);
  const outputSummary: Record<string, unknown> = {
    computeKind: alg.baseComputeKind,
    runtime: alg.runtime,
    executionMode: isDpSynthetic
      ? "dp-synthetic-twin-export"
      : wasmExec
      ? "v8-wasm-isolate"
      : "aggregate-cohort-simulation",
    pinnedArtifactSha256: alg.artifactSha256,
    wasmVerified: Boolean(wasmExec?.verified),
    ...(wasmExec
      ? {
          wasmSandbox: {
            runtime: wasmExec.runtime,
            kernelScore: wasmExec.result,
            executionMs: wasmExec.executionMs,
            memoryBytes: wasmExec.memoryBytes,
            zeroHostImports: true,
          },
        }
      : {}),
    epsilonUsed: effectiveEpsilon,
    rhoUsed: Number(epsilonDeltaToRho(effectiveEpsilon, 1e-6).toFixed(6)),
    totalConsentedSignals: cohort.totalConsentedSignals,
    contributorCount: cohort.contributorCount,
    avgActiveReadSeconds: cohort.avgActiveReadSeconds,
    kThresholdEnforced: effectiveKFloor,
    topTopics,
    scoreHighlights: topTopics.map((t, i) => ({
      topic: t.category,
      normalizedScore:
        typeof wasmExec?.result === "number"
          ? Math.max(1, Math.min(100, Math.round((t.pct * 0.8 + wasmExec.result * 0.4))))
          : Math.max(1, Math.min(100, Math.round(t.pct * 1.15 + Math.max(0, 12 - i * 2)))),
      sharePct: t.pct,
    })),
    ...(Object.keys(algorithmOutput).length > 0 ? { analytics: algorithmOutput } : {}),
    ...(isDpSynthetic && twinRows
      ? {
          isSynthetic: true,
          syntheticCohort: true,
          dataOrigin: "dp_synthetic",
          synthesisModel: sampleAnonRows.length >= effectiveKFloor ? "mst-2way-marginal-dp" : "independent-marginal-dp",
          rowCount: twinRows.length,
          provenance: {
            dataOrigin: "dp_synthetic",
            syntheticCohort: true,
            minRealActorsGuaranteed: effectiveKFloor,
            kThresholdSatisfied: true,
            dpMechanism: "discrete_gaussian_zcdp",
            synthesisModel: sampleAnonRows.length >= effectiveKFloor ? "mst-2way-marginal-dp" : "independent-marginal-dp",
            dpEpsilon: effectiveEpsilon,
            rhoSpent: cohort.privacyGuarantees.rhoSpent,
            unionId,
            schemaHash: unionSchemaHash,
            consentRoot,
            generatedAtEpoch: generatedEpochId,
          },
          syntheticRows: twinRows,
        }
      : {}),
    privacyGuarantees: cohort.privacyGuarantees,
    piiFields: 0,
  };

  const executionId = `run_${crypto.randomBytes(6).toString("hex")}`;
  const receipt = issueConsentReceipt({
    unionId,
    contributorCount: cohort.contributorCount,
    consentRoot,
    schemaHash: computeSchemaHash({
      algorithmSha256: alg.artifactSha256,
      unionSchema: profile.schema,
      ...(isDpSynthetic
        ? {
            dataOrigin: "dp_synthetic",
            syntheticCohort: true,
            dpEpsilon: 1.0,
            minRealActorsGuaranteed: X402_K_THRESHOLD,
          }
        : {}),
    }),
    timestamp: nowSec,
    licenseType: "x402_query",
    signingSecret,
    buyerActorId: actorId,
    amountUsdc: dryRun ? 0 : settledAmountUsdc,
  });
  if (!dryRun) {
    ag.receipts[receipt.receiptId] = receipt;
    pruneAgenticMap(ag.receipts, MAX_RECEIPTS, (r) => r.timestamp);
    appendLedger(store, {
      timestamp: nowSec,
      kind: "compute_algorithm_run",
      unionId,
      actorId,
      amountUsdc: settledAmountUsdc,
      publisherShareUsdc: dataOwnerShareUsdc,
      protocolFeeUsdc,
      receiptId: receipt.receiptId,
      txSignature,
      summary: `Executed C2D algorithm ${alg.slug} (${alg.runtime}) on ${unionId} ($${settledAmountUsdc} USDC -> 85% data / 10% author / 5% FTDF)`,
    });
    store.persist();
  }

  return {
    status: 200,
    body: {
      executionId,
      dryRun,
      receiptPersisted: !dryRun,
      algorithmId: alg.id,
      algorithmSha256: alg.artifactSha256,
      unionId,
      piiFields: 0,
      revenueSplitUsdc: {
        grossUsdc: dryRun ? 0 : settledAmountUsdc,
        dataOwnersUsdc: dataOwnerShareUsdc,
        algorithmAuthorUsdc: authorShareUsdc,
        protocolFeeUsdc,
        authorPayoutWallet: alg.authorPayoutWallet,
      },
      output: outputSummary,
      receipt,
    },
  };
}

// =========================================================================
// (3) PUBLIC ESCROWED DATA BOUNTIES BOARD (OVER A2A RFDs)
// =========================================================================

export function listPublicBounties(store: FtdpStore, statusFilter?: string) {
  const ag = ensureAgenticState(store);
  return Object.values(ag.rfds)
    .filter((r) => !statusFilter || r.status === statusFilter)
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((r) => ({
      ...r,
      title: r.title || `Data Bounty: ${r.topic}`,
      description: r.description || `Requesting zero-PII consented cohorts for "${r.topic}".`,
      vertical: r.vertical || r.topic,
      isPublicBounty: Boolean(r.isPublicBounty),
      escrowStatus: r.escrowStatus || (r.status === "cleared" ? "released" : "unfunded"),
      claimsCount: r.quotes.length,
    }));
}

export async function createPublicBounty(params: {
  store: FtdpStore;
  buyerActorId: string;
  input: Record<string, unknown>;
  headers: Record<string, string | string[] | undefined>;
  nowSec: number;
  signingSecret: string;
  paymentVerifier?: X402PaymentVerifier;
}): Promise<{ ok: true; status: number; bounty: A2aRfdRecord; escrowChallenge?: X402PaymentRequirements } | { ok: false; status: number; error: string }> {
  const { store, buyerActorId, input, headers, nowSec, signingSecret, paymentVerifier } = params;
  const titleCheck =
    typeof input.title === "string" && input.title.trim()
      ? validateSafeStringField(input.title, "title", 120)
      : { ok: true as const, value: "" };
  if (!titleCheck.ok) return { ok: false, status: 400, error: titleCheck.error };

  const descCheck =
    typeof input.description === "string" && input.description.trim()
      ? validateSafeStringField(input.description, "description", 600)
      : { ok: true as const, value: "" };
  if (!descCheck.ok) return { ok: false, status: 400, error: descCheck.error };

  // Validate ALL A2A RFD fields (including vertical PII scan) BEFORE verifying/burning escrow payment proof!
  const rfdValidation = validateA2aRfdInput(input);
  if (!rfdValidation.ok) {
    return { ok: false, status: rfdValidation.status, error: rfdValidation.error };
  }

  const proof = parseX402PaymentHeader(
    headers,
    typeof input.paymentProof === "string"
      ? input.paymentProof
      : input.paymentProof && typeof input.paymentProof === "object"
      ? JSON.stringify(input.paymentProof)
      : null
  );

  // If paymentProof IS provided, fail closed BEFORE creating/persisting any bounty if invalid, underpaid, wrong actor, or replayed (C6)
  const ag = ensureAgenticState(store);
  let verifiedEscrow: { txSignature: string; amountUsdc: number } | undefined;
  const requestedBudget =
    typeof input.budgetUsdc === "number" && Number.isFinite(input.budgetUsdc) && input.budgetUsdc > 0
      ? Number(input.budgetUsdc.toFixed(6))
      : 0;
  if (proof) {
    const challenge = Object.hasOwn(ag.x402Challenges, proof.nonce) ? ag.x402Challenges[proof.nonce] : undefined;
    const nowMs = nowSec * 1000;
    if (
      !challenge ||
      !challenge.memo.startsWith("ftdp:bounty:") ||
      (challenge.resourceKind && challenge.resourceKind !== "bounty")
    ) {
      return { ok: false, status: 402, error: "invalid_payment_nonce: unknown or mismatched bounty escrow nonce" };
    }
    if (challenge.buyerActorId && challenge.buyerActorId !== buyerActorId) {
      return { ok: false, status: 403, error: "challenge_actor_mismatch: escrow challenge belongs to another buyer" };
    }
    if (challenge.consumedAtMs || Object.hasOwn(ag.x402ConsumedTxs, proof.txSignature)) {
      return { ok: false, status: 409, error: "tx_already_consumed: bounty escrow payment replay rejected" };
    }
    if (nowMs > challenge.expiresAtMs) {
      return { ok: false, status: 402, error: "nonce_expired: bounty escrow challenge expired" };
    }
    if (requestedBudget > 0 && BigInt(challenge.amountBaseUnits) < BigInt(usdcToBaseUnits(requestedBudget))) {
      return {
        ok: false,
        status: 402,
        error: `underpaid_escrow: challenge amount ($${challenge.amountUsdc}) is below bounty budgetUsdc ($${requestedBudget})`,
      };
    }
    const check = paymentVerifier
      ? await paymentVerifier({ challenge, proof })
      : await verifySolanaSplX402Payment({ challenge, proof, signingSecret });
    if (!check.verified) {
      return { ok: false, status: 402, error: check.reason || "payment_verification_failed" };
    }
    if (challenge.consumedAtMs || Object.hasOwn(ag.x402ConsumedTxs, proof.txSignature)) {
      return { ok: false, status: 409, error: "replay_detected" };
    }
    challenge.consumedAtMs = nowMs;
    challenge.txSignature = proof.txSignature;
    ag.x402ConsumedTxs[proof.txSignature] = nowSec;
    verifiedEscrow = { txSignature: proof.txSignature, amountUsdc: challenge.amountUsdc };
  }

  const res = createA2aRfd({ store, buyerActorId, input, nowSec });
  if (!res.ok) return res;

  const rfd = res.rfd;
  rfd.isPublicBounty = true;
  rfd.title = titleCheck.value || `Data Bounty: ${rfd.topic}`;
  rfd.description = descCheck.value || `Escrowed demand request for zero-PII "${rfd.topic}" cohorts.`;
  rfd.vertical = typeof input.vertical === "string" && input.vertical.trim() ? input.vertical.trim().slice(0, 64) : rfd.topic;
  rfd.escrowStatus = "unfunded";
  rfd.escrowMint = resolveUsdcMint();
  rfd.escrowRecipient = resolvePrimaryTreasuryRecipient(store, "ftdp-panorama-behavioral-ad-union");

  let escrowChallenge: X402PaymentRequirements | undefined;
  if (verifiedEscrow) {
    rfd.escrowStatus = "escrowed_usdc";
    rfd.escrowTxSignature = verifiedEscrow.txSignature;
    rfd.escrowAmountUsdc = verifiedEscrow.amountUsdc;
    appendLedger(store, {
      timestamp: nowSec,
      kind: "bounty_escrowed",
      actorId: buyerActorId,
      amountUsdc: verifiedEscrow.amountUsdc,
      txSignature: verifiedEscrow.txSignature,
      summary: `Escrowed $${verifiedEscrow.amountUsdc} USDC for public data bounty ${rfd.id} (${rfd.topic})`,
    });
  } else if (input.requestEscrowChallenge !== false) {
    escrowChallenge = issueX402Challenge({
      store,
      prefix: "bnty",
      memoPrefix: "ftdp:bounty",
      unionId: "ftdp-panorama-behavioral-ad-union",
      amountUsdc: rfd.budgetUsdc,
      actorId: buyerActorId,
      resourceKind: "bounty",
      resourceId: rfd.id,
      nowSec,
    }).requirements;
  }

  store.persist();
  return { ok: true, status: 201, bounty: rfd, ...(escrowChallenge ? { escrowChallenge } : {}) };
}

export function claimPublicBounty(params: {
  store: FtdpStore;
  bountyId: string;
  stewardActorId: string;
  input: Record<string, unknown>;
  nowSec: number;
}) {
  return submitA2aRfdQuote({
    store: params.store,
    rfdId: params.bountyId,
    stewardActorId: params.stewardActorId,
    input: params.input,
    nowSec: params.nowSec,
  });
}

export async function awardPublicBounty(params: {
  store: FtdpStore;
  piiCrypto?: PiiEnvelopeCrypto;
  bountyId: string;
  quoteId: string;
  actorId: string;
  tenantId: string;
  nowSec: number;
  signingSecret: string;
  webhookFetchOpts?: Pick<SafeFetchOptions, "lookupAll" | "fetchImpl" | "timeoutMs">;
}) {
  const ag = ensureAgenticState(params.store);
  const existing = Object.hasOwn(ag.rfds, params.bountyId) ? ag.rfds[params.bountyId] : undefined;
  if (!existing) return { ok: false as const, status: 404, error: "Bounty not found" };
  const quote = existing.quotes.find((q) => q.quoteId === params.quoteId);
  if (!quote) return { ok: false as const, status: 404, error: "Quote not found on bounty" };
  if (
    existing.escrowStatus !== "escrowed_usdc" ||
    typeof existing.escrowAmountUsdc !== "number" ||
    !Number.isFinite(existing.escrowAmountUsdc) ||
    existing.escrowAmountUsdc + 1e-9 < quote.priceUsdc
  ) {
    return {
      ok: false as const,
      status: 402,
      error: "payment_required: bounty must have verified escrowed_usdc covering quote.priceUsdc before awarding",
    };
  }
  const res = await clearA2aRfd({
    store: params.store,
    piiCrypto: params.piiCrypto,
    rfdId: params.bountyId,
    quoteId: params.quoteId,
    actorId: params.actorId,
    tenantId: params.tenantId,
    nowSec: params.nowSec,
    signingSecret: params.signingSecret,
    webhookFetchOpts: params.webhookFetchOpts,
  });
  if (!res.ok) return res;
  res.rfd.escrowStatus = "released";
  params.store.persist();
  return res;
}

// =========================================================================
// (4) FREE PUBLIC-GOODS TIER + EU AI ACT ARTICLE 53 TRAINING LINEAGE
// =========================================================================

const DEFAULT_PUBLIC_GOOD_DATASETS: Omit<PublicGoodDatasetRecord, "queryCount" | "createdAt">[] = [
  {
    id: "pg_open_web_taxonomy_benchmarks",
    name: "Open Web Topic Taxonomy & Human Dwell Benchmarks",
    category: "ai-training-rag",
    description:
      "Free public-goods dataset (CC-BY-4.0, $0.00 USDC) providing strictly k>=20 zero-PII reading depth and topic velocity aggregates for academic AI safety & RAG evaluations.",
    licenseSpdx: "CC-BY-4.0",
    publisherActorId: "ftdp-foundation",
    linkedUnionId: "du_ai_training_verified",
    priceUsdc: 0,
    piiFields: 0,
    schema: {
      topic: "string",
      avgActiveReadSeconds: "number",
      engagementBuckets: "map<string, integer>",
      piiFields: "0 (enforced fail-closed)",
    },
    curated: true,
  },
  {
    id: "pg_civic_local_news_pulse",
    name: "Civic & Independent News Attention Index",
    category: "crypto-news",
    description:
      "Free open-access journalism benchmark (CC0-1.0, $0.00 USDC) summarizing consented independent newsroom topic cohorts with zero tracking pixels or IP logs.",
    licenseSpdx: "CC0-1.0",
    publisherActorId: "ftdp-foundation",
    linkedUnionId: "du_topnews_crypto_pulse",
    priceUsdc: 0,
    piiFields: 0,
    schema: {
      topic: "string",
      regionCohorts: "map<iso2, integer>",
      engagementBuckets: "map<string, integer>",
      piiFields: "0 (enforced fail-closed)",
    },
    curated: true,
  },
];

export function ensureDefaultPublicGoodDatasets(store: FtdpStore): Record<string, PublicGoodDatasetRecord> {
  const ag = ensureAgenticState(store);
  if (!ag.publicGoodDatasets) ag.publicGoodDatasets = {};
  for (const def of DEFAULT_PUBLIC_GOOD_DATASETS) {
    if (!ag.publicGoodDatasets[def.id]) {
      ag.publicGoodDatasets[def.id] = { ...def, schema: { ...def.schema }, queryCount: 0, createdAt: 1_765_000_000 };
    }
  }
  return ag.publicGoodDatasets;
}

export function listPublicGoodDatasets(store: FtdpStore): PublicGoodDatasetRecord[] {
  const map = ensureDefaultPublicGoodDatasets(store);
  return Object.values(map).sort((a, b) => (b.curated ? 1 : 0) - (a.curated ? 1 : 0) || b.createdAt - a.createdAt);
}

export function publishPublicGoodDataset(params: {
  store: FtdpStore;
  publisherActorId: string;
  input: Record<string, unknown>;
  nowSec: number;
}): { ok: true; dataset: PublicGoodDatasetRecord } | { ok: false; status: number; error: string } {
  const { store, publisherActorId, input, nowSec } = params;
  const ag = ensureAgenticState(store);
  const map = ensureDefaultPublicGoodDatasets(store);

  const nameRes = validateSafeStringField(input.name, "name", 100);
  if (!nameRes.ok) return { ok: false, status: 400, error: nameRes.error };
  const descRes = validateSafeStringField(input.description, "description", 500);
  if (!descRes.ok) return { ok: false, status: 400, error: descRes.error };

  const license = (typeof input.licenseSpdx === "string" ? input.licenseSpdx.trim() : "CC-BY-4.0") as PublicGoodLicense;
  if (!VALID_LICENSES.has(license)) {
    return { ok: false, status: 400, error: "licenseSpdx must be CC-BY-4.0, CC0-1.0, Apache-2.0, or MIT" };
  }
  const linkedUnionId = resolveCanonicalUnionId(
    typeof input.linkedUnionId === "string" && input.linkedUnionId.trim()
      ? input.linkedUnionId
      : "du_ai_training_verified"
  );
  if (!ag.unionCatalog[linkedUnionId]) {
    return { ok: false, status: 400, error: "linkedUnionId must be a valid canonical Data Union" };
  }

  const MAX_PUBLIC_GOOD_DATASETS_PER_AUTHOR = 20;
  const authorDatasetCount = Object.values(map).filter((d) => !d.curated && d.publisherActorId === publisherActorId).length;
  if (authorDatasetCount >= MAX_PUBLIC_GOOD_DATASETS_PER_AUTHOR) {
    return { ok: false, status: 429, error: `Maximum ${MAX_PUBLIC_GOOD_DATASETS_PER_AUTHOR} public-good datasets per publisher reached` };
  }
  const id = `pg_${crypto.randomBytes(6).toString("hex")}`;
  const dataset: PublicGoodDatasetRecord = {
    id,
    name: nameRes.value,
    category: ag.unionCatalog[linkedUnionId].category,
    description: descRes.value,
    licenseSpdx: license,
    publisherActorId,
    linkedUnionId,
    priceUsdc: 0,
    piiFields: 0,
    schema: { ...ag.unionCatalog[linkedUnionId].schema },
    queryCount: 0,
    createdAt: nowSec,
  };
  map[id] = dataset;
  pruneAgenticMap(map, MAX_PUBLIC_GOOD_DATASETS, (d) => (d.curated ? Number.MAX_SAFE_INTEGER : d.createdAt));
  store.persist();
  return { ok: true, dataset };
}

export function queryPublicGoodDataset(params: {
  store: FtdpStore;
  datasetId: string;
  topicFilter?: string;
  regionFilter?: string;
  buyerKey?: string;
  nowSec: number;
  signingSecret: string;
}): { ok: true; result: Record<string, unknown> } | { ok: false; status: number; error: string } {
  const { store, datasetId, topicFilter, regionFilter, buyerKey, nowSec, signingSecret } = params;
  const map = ensureDefaultPublicGoodDatasets(store);
  const ds = Object.hasOwn(map, datasetId) ? map[datasetId] : undefined;
  if (!ds) return { ok: false, status: 404, error: "Public-goods dataset not found" };
  const regionNorm = normalizeRegionCohort(regionFilter);
  if (regionFilter !== undefined && regionNorm === null) {
    return { ok: false, status: 400, error: "invalid_region_filter" };
  }
  if (buyerKey) {
    const budget = checkAndConsumeCrossEpochBudget(store, {
      unionId: ds.linkedUnionId,
      topicFilter,
      regionFilter: typeof regionNorm === "string" ? regionNorm : undefined,
      buyerKey,
      nowSec,
      strict: true,
      dryRun: false,
    });
    if (!budget.allowed) {
      return { ok: false, status: 429, error: budget.error || "cross_epoch_privacy_budget_exhausted" };
    }
  }

  const data = buildZeroPiiCohortPayload(store, ds.linkedUnionId, topicFilter, {
    nowSec,
    antiReconstructionStrict: true,
    regionFilter: typeof regionNorm === "string" ? regionNorm : undefined,
    consumeEpochBudget: false,
  });
  // Read-only unauthenticated GET MUST NOT mint/persist a receipt into ag.receipts or hit disk synchronously (M5)
  const receipt = issueConsentReceipt({
    unionId: ds.linkedUnionId,
    contributorCount: data.contributorCount,
    consentRoot: computeUnionConsentRoot(store, ds.linkedUnionId),
    schemaHash: computeSchemaHash({ publicGoodId: ds.id, license: ds.licenseSpdx, schema: ds.schema }),
    timestamp: nowSec,
    licenseType: "mcp_query",
    signingSecret,
    buyerActorId: "public-goods",
    amountUsdc: 0,
  });

  return {
    ok: true,
    result: {
      dataset: { ...ds, queryCount: ds.queryCount },
      priceUsdc: 0,
      piiFields: 0,
      data,
      receipt,
      receiptPersisted: false,
    },
  };
}

export function createModelLineageManifest(params: {
  store: FtdpStore;
  ownerActorId: string;
  isOperator?: boolean;
  signingSecret?: string;
  input: Record<string, unknown>;
  nowSec: number;
}): { ok: true; manifest: ModelLineageManifestRecord } | { ok: false; status: number; error: string } {
  const { store, ownerActorId, isOperator = false, signingSecret, input, nowSec } = params;
  const ag = ensureAgenticState(store);

  const modelNameRes = validateSafeStringField(input.modelName, "modelName", 100);
  if (!modelNameRes.ok) return { ok: false, status: 400, error: modelNameRes.error };
  const modelVersionRes = validateSafeStringField(input.modelVersion || "1.0.0", "modelVersion", 40);
  if (!modelVersionRes.ok) return { ok: false, status: 400, error: modelVersionRes.error };
  const orgRes = validateSafeStringField(input.organizationName, "organizationName", 100);
  if (!orgRes.ok) return { ok: false, status: 400, error: orgRes.error };

  const modelArtifactSha256 = normalizeSha256Pin(input.modelArtifactSha256);
  if (!modelArtifactSha256) {
    return { ok: false, status: 400, error: "modelArtifactSha256 must be a valid 64-hex SHA-256 digest" };
  }

  const trainingPurpose = (
    typeof input.trainingPurpose === "string" ? input.trainingPurpose.trim() : "rag_grounding"
  ) as TrainingPurpose;
  if (!VALID_TRAINING_PURPOSES.has(trainingPurpose)) {
    return { ok: false, status: 400, error: "trainingPurpose must be pretraining, fine_tuning, rag_grounding, or rlhf_evaluation" };
  }

  const rawUnionIds = Array.isArray(input.unionIds)
    ? input.unionIds.map((u) => resolveCanonicalUnionId(String(u)))
    : [];
  const unionIds = Array.from(new Set(rawUnionIds.filter((id) => Boolean(ag.unionCatalog[id]))));

  const pgMap = ensureDefaultPublicGoodDatasets(store);
  const rawPublicGoods = Array.isArray(input.publicGoodIds) ? input.publicGoodIds.map(String) : [];
  const publicGoodIds = Array.from(new Set(rawPublicGoods.filter((id) => Boolean(pgMap[id]))));

  if (unionIds.length === 0 && publicGoodIds.length === 0) {
    return { ok: false, status: 400, error: "Select at least one valid Data Union or Public-Goods dataset" };
  }

  const rawReceiptIds = Array.isArray(input.receiptIds) ? input.receiptIds.map((s) => String(s).trim()).filter(Boolean) : [];
  const receiptIds = Array.from(new Set(rawReceiptIds)).slice(0, 50);
  const verifiedReceiptsCount = receiptIds.filter((id) => {
    const rec = Object.hasOwn(ag.receipts, id) ? ag.receipts[id] : undefined;
    if (!rec) return false;
    const ownsRec = isOperator || rec.buyerActorId === ownerActorId || rec.buyerActorId === "public-goods";
    if (!ownsRec) return false;
    if (signingSecret) {
      return verifyConsentReceipt(rec, signingSecret).valid;
    }
    return rec.piiFields === 0;
  }).length;

  const rawEpochIds = Array.isArray(input.complianceEpochIds)
    ? input.complianceEpochIds.map((s) => String(s).trim()).filter(Boolean)
    : [];
  const complianceEpochIds = Array.from(new Set(rawEpochIds)).slice(0, 50);
  const verifiedComplianceEpochsCount = complianceEpochIds.filter((id) => {
    const ep = ag.complianceEpochs && Object.hasOwn(ag.complianceEpochs, id) ? ag.complianceEpochs[id] : undefined;
    if (!ep) return false;
    if (!isOperator) {
      const dep = Object.hasOwn(store.state.deployments, ep.deploymentId)
        ? store.state.deployments[ep.deploymentId]
        : undefined;
      const ownerMatch =
        dep &&
        ((dep.ownerPrivyId && dep.ownerPrivyId === ownerActorId) ||
          (dep.ownerVerifiedWallet && dep.ownerVerifiedWallet.toLowerCase() === ownerActorId.toLowerCase()));
      if (!ownerMatch) return false;
    }
    const check = verifyComplianceEpochPublic(store, id);
    return check.ok && check.result.valid === true && ep.statement.piiFields === 0;
  }).length;

  const linkedUnionRoots = unionIds.map((uid) => {
    const profile = ag.unionCatalog[uid];
    const zkRec = ag.zkReceipts?.[uid];
    return {
      unionId: uid,
      consentRoot: computeUnionConsentRoot(store, uid),
      schemaHash: computeSchemaHash(profile.schema),
      zkClaimDigest: zkRec?.claimDigest || null,
      groth16Verified: Boolean(zkRec?.groth16Verified),
    };
  });

  const manifestId = `lin_${crypto.randomBytes(6).toString("hex")}`;
  const corePayload = {
    manifestId,
    schema: "ftdp-eu-ai-act-lineage.v1" as const,
    modelName: modelNameRes.value,
    modelVersion: modelVersionRes.value,
    modelArtifactSha256,
    organizationName: orgRes.value,
    trainingPurpose,
    unionIds,
    publicGoodIds,
    receiptIds,
    complianceEpochIds,
    linkedUnionRoots,
    piiFields: 0 as const,
    createdAt: nowSec,
  };
  const manifestHash = sha256Prefixed(stableJson(corePayload));
  const journalDigest = sha256Prefixed(`ftdp:lineage:${manifestHash}`);
  const imageId = resolvePinnedImageId();
  const claim = computeRisc0ReceiptClaim({ imageId, journalDigest });
  const kp = getFtdpGroth16Keypair();
  const generated = proveFtdpEpochGroth16({
    splitClaim: claim.splitClaim,
    piiFields: 0,
    epochSaltHex: manifestHash.slice(2),
    keypair: kp,
  });

  const euAiActArticle53Ready =
    verifiedReceiptsCount > 0 || verifiedComplianceEpochsCount > 0;

  const manifest: ModelLineageManifestRecord = {
    ...corePayload,
    ownerActorId,
    verifiedReceiptsCount,
    verifiedComplianceEpochsCount,
    arweaveUrl: ag.solanaEpochAnchor?.arweaveUrl || null,
    solanaExplorerUrl: ag.solanaEpochAnchor?.explorerUrl || null,
    euAiActArticle53Ready,
    manifestHash,
    journalDigest,
    imageId,
    claimDigest: claim.claimDigest,
    splitClaim: claim.splitClaim,
    groth16Proof: generated.proof,
    groth16PublicInputs: generated.publicInputs,
    proofBytesHex: generated.proofBytesHex,
    proofByteLength: generated.proofByteLength,
    vkDigest: computeVerifyingKeyDigest(kp.vk),
    groth16Verified: true,
    createdAt: nowSec,
  };

  if (!ag.modelLineageManifests) ag.modelLineageManifests = {};
  ag.modelLineageManifests[manifestId] = manifest;
  pruneAgenticMap(ag.modelLineageManifests, MAX_LINEAGE_MANIFESTS, (m) => m.createdAt);
  store.persist();
  return { ok: true, manifest };
}

export function listModelLineageManifests(store: FtdpStore) {
  const ag = ensureAgenticState(store);
  return Object.values(ag.modelLineageManifests || {})
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((m) => ({
      manifestId: m.manifestId,
      schema: m.schema,
      modelName: m.modelName,
      modelVersion: m.modelVersion,
      modelArtifactSha256: m.modelArtifactSha256,
      organizationName: m.organizationName,
      trainingPurpose: m.trainingPurpose,
      unionIds: m.unionIds,
      publicGoodIds: m.publicGoodIds,
      verifiedReceiptsCount: m.verifiedReceiptsCount,
      verifiedComplianceEpochsCount: m.verifiedComplianceEpochsCount,
      euAiActArticle53Ready: m.euAiActArticle53Ready,
      piiFields: m.piiFields,
      manifestHash: m.manifestHash,
      claimDigest: m.claimDigest,
      proofByteLength: m.proofByteLength,
      groth16Verified: m.groth16Verified,
      arweaveUrl: m.arweaveUrl,
      solanaExplorerUrl: m.solanaExplorerUrl,
      createdAt: m.createdAt,
    }));
}

export function verifyModelLineageManifestPublic(store: FtdpStore, manifestId: string) {
  const ag = ensureAgenticState(store);
  const m = ag.modelLineageManifests && Object.hasOwn(ag.modelLineageManifests, manifestId)
    ? ag.modelLineageManifests[manifestId]
    : undefined;
  if (!m) return { ok: false as const, status: 404, error: "Model lineage manifest not found" };

  const expectedHash = sha256Prefixed(
    stableJson({
      manifestId: m.manifestId,
      schema: m.schema,
      modelName: m.modelName,
      modelVersion: m.modelVersion,
      modelArtifactSha256: m.modelArtifactSha256,
      organizationName: m.organizationName,
      trainingPurpose: m.trainingPurpose,
      unionIds: m.unionIds,
      publicGoodIds: m.publicGoodIds,
      receiptIds: m.receiptIds,
      complianceEpochIds: m.complianceEpochIds,
      linkedUnionRoots: m.linkedUnionRoots,
      piiFields: m.piiFields,
      createdAt: m.createdAt,
    })
  );
  const hashMatches = expectedHash === m.manifestHash;
  const expectedJournalDigest = sha256Prefixed(`ftdp:lineage:${expectedHash}`);
  const journalMatches = expectedJournalDigest === m.journalDigest;
  const pinnedImageId = resolvePinnedImageId();
  const imageIdMatches = String(m.imageId || "").toLowerCase() === pinnedImageId.toLowerCase();
  const expectedClaim = computeRisc0ReceiptClaim({
    imageId: pinnedImageId,
    journalDigest: expectedJournalDigest,
  });
  const claimMatches = expectedClaim.claimDigest === m.claimDigest;
  const R = bls12_381.fields.Fr.ORDER;
  const expC0 = BigInt(expectedClaim.splitClaim[0]) % R;
  const expC1 = BigInt(expectedClaim.splitClaim[1]) % R;
  const expectedPub = [expC0, expC1, (expC0 * expC1) % R];
  let pubInputsMatch = false;
  let parsedPubInputs: bigint[] = [];
  if (Array.isArray(m.groth16PublicInputs) && m.groth16PublicInputs.length === 3) {
    try {
      parsedPubInputs = m.groth16PublicInputs.map((v) => BigInt(v));
      pubInputsMatch =
        parsedPubInputs[0] === expectedPub[0] &&
        parsedPubInputs[1] === expectedPub[1] &&
        parsedPubInputs[2] === expectedPub[2];
    } catch {
      pubInputsMatch = false;
    }
  }
  const kp = getFtdpGroth16Keypair();
  const pairingCheck = pubInputsMatch
    ? verifyGroth16PairingProof({
        vk: kp.vk,
        proof: m.groth16Proof,
        publicInputs: expectedPub,
      })
    : { valid: false, reason: "groth16PublicInputs mismatch against recomputed lineage claim" };
  const valid =
    hashMatches &&
    journalMatches &&
    imageIdMatches &&
    claimMatches &&
    pubInputsMatch &&
    pairingCheck.valid &&
    m.piiFields === 0;
  const readyComputed =
    valid &&
    (m.verifiedReceiptsCount > 0 || m.verifiedComplianceEpochsCount > 0);

  return {
    ok: true as const,
    result: {
      valid,
      hashMatches,
      journalMatches,
      imageIdMatches,
      claimMatches,
      pubInputsMatch,
      groth16Verified: pairingCheck.valid,
      piiFields: 0,
      euAiActArticle53Ready: readyComputed,
      manifestId: m.manifestId,
      modelName: m.modelName,
      modelVersion: m.modelVersion,
      modelArtifactSha256: m.modelArtifactSha256,
      organizationName: m.organizationName,
      trainingPurpose: m.trainingPurpose,
      manifestHash: m.manifestHash,
      claimDigest: m.claimDigest,
      vkDigest: m.vkDigest,
      proofByteLength: m.proofByteLength,
      unionIds: m.unionIds,
      publicGoodIds: m.publicGoodIds,
      linkedUnionRoots: m.linkedUnionRoots,
      verifiedReceiptsCount: m.verifiedReceiptsCount,
      verifiedComplianceEpochsCount: m.verifiedComplianceEpochsCount,
      arweaveUrl: m.arweaveUrl,
      solanaExplorerUrl: m.solanaExplorerUrl,
      createdAt: m.createdAt,
    },
  };
}
