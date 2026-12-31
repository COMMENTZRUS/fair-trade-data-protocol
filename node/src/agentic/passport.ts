import crypto from "crypto";
import { ethers } from "ethers";
import { bls12_381 } from "@noble/curves/bls12-381";
import { isClaimableSolanaWallet, isValidPayoutWallet, UsdcPayoutRail } from "@ftdp/sdk";
import { FtdpStore } from "../store";
import {
  getConversionLiftScores,
  meterUnionContributions,
  ProportionalShareEntry,
} from "../metering";
import {
  ensureAgenticState,
  getOrInitEpochNoiseSecret,
  PassportContributorRecord,
  pruneAgenticMap,
  resolveCanonicalUnionId,
} from "./agenticStore";
import { getFtdpGroth16Keypair } from "./groth16Prover";
import { PublisherSybilLimiter, scanForRawPii } from "./piiGuard";
import { normalizeRegionCohort } from "./privacyMath";
import { computeSchemaHash } from "./receipts";
import {
  buildSolanaAnchorDescriptor,
  computeVerifyingKeyDigest,
  SolanaAnchorDescriptor,
} from "./solanaAnchor";
import {
  computeCanonicalShareWeightsRoot,
  getConsentRevocationSummary,
  isConsentRevoked,
  verifySolanaEd25519Signature,
} from "./forceRevoke";
import {
  computeRisc0ReceiptClaim,
  Groth16Proof,
  Groth16VerifyingKey,
  resolvePinnedImageId,
  RISC0_CLAIM_SPEC,
  RISC0_GROTH16_SELECTOR,
  StoredRisc0Receipt,
  verifyGroth16PairingProof,
} from "./risc0Verifier";

const ALLOWED_PASSPORT_KEYS = new Set([
  "unionId",
  "nodeId",
  "payoutWallet",
  "payoutRail",
  "topic",
  "intentChannel",
  "intentStage",
  "engagementBucket",
  "dwellBucket",
  "timeOfDayBucket",
  "deviceClass",
  "region",
  "consentGranted",
  "piiFields",
  "extensionVersion",
]);

const URL_OR_DOMAIN_RE = /(?:https?:\/\/|www\.|\.(?:com|org|net|io|co|gov|edu|ai|app|xyz)\b|[/?#&=])/i;
const TOPIC_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+){0,5}$/;
const NODE_ID_RE = /^node_[a-f0-9]{12,48}$/i;
const VALID_INTENT_CHANNELS = new Set(["ecommerce", "search", "video", "social", "news", "reading", "lead", "web"]);
const INTENT_STAGE_RE = /^[a-z0-9]+(?:-[a-z0-9]+){0,4}$/;
const DEFAULT_PASSPORT_UNION_ID = "ftdp-panorama-behavioral-ad-union";
const SHARE_UNITS_PER_SIGNAL = 100;

export interface PassportSignalInput {
  unionId: string;
  nodeId?: string;
  payoutWallet: string;
  payoutRail: UsdcPayoutRail;
  topic: string;
  intentChannel?: "ecommerce" | "search" | "video" | "social" | "news" | "reading" | "lead" | "web";
  intentStage?: string;
  engagementBucket: string;
  dwellBucket: string;
  timeOfDayBucket?: "morning" | "afternoon" | "evening" | "night";
  deviceClass?: "desktop" | "mobile" | "tablet";
  region?: string;
  consentGranted: true;
  piiFields: 0;
  extensionVersion?: string;
}

export type PassportValidationResult =
  | { ok: true; signal: PassportSignalInput }
  | { ok: false; code: "pii_forbidden" | "invalid_passport_signal"; error: string; field?: string };

export interface PassportStatsView {
  payoutWallet: string;
  payoutRail: UsdcPayoutRail;
  contributorIdHash: string;
  signalsContributed: number;
  shareUnits: number;
  witnessAttestations: number;
  witnessBonusShares: number;
  lastAttestedAt: number | null;
  estimatedSharePct: number;
  estimatedClaimableUsdc: number;
  revenueSplit: { contributorsPct: number; protocolPct: number };
  topTopics: Array<{ topic: string; count: number }>;
  enrolledUnions: Array<{
    unionId: string;
    name: string;
    unionTotalSignals: number;
    unionPublisherPoolUsdc: number;
  }>;
  lastSignalAt: number | null;
  piiFields: 0;
}

export interface WitnessUnionSnapshot {
  unionId: string;
  name: string;
  schemaHash: string;
  piiFields: 0;
  zeroPiiGuaranteed: true;
  signalCount: number;
  consentRoot: string;
  latestReceiptId: string | null;
  latestJournalDigest: string | null;
  epochUpToDate?: boolean;
  zkClaim: {
    spec: typeof RISC0_CLAIM_SPEC;
    imageId: string;
    journalDigest: string;
    outputDigest: string;
    claimDigest: string;
    splitClaim: [string, string];
    proofMode: StoredRisc0Receipt["proofMode"];
    groth16Verified: boolean;
    groth16Proof?: Groth16Proof | null;
    groth16PublicInputs?: string[] | null;
    proofByteLength: number | null;
    proofBytesHex: string | null;
    starkVerified: boolean;
    starkReceiptHash: string | null;
    sealPrefix: string | null;
  };
}

export interface LightNodeWitnessBundle {
  bundleVersion: "FTDP_LIGHT_WITNESS_V1";
  zkEngine: string;
  proverMode: "railway-hybrid-self-hosted";
  srsMode: "ceremony" | "operator-seeded" | "deterministic-dev-default";
  soundness?: "ceremony-groth16" | "dev-attestation-only";
  transcriptHash?: string;
  contributorCount?: number;
  proofModel: "risc0-stark-plus-bls12-381" | "bls12-381-epoch-attestation";
  boundlessRequired: false;
  pinnedImageId: string;
  groth16VkDigest: string;
  solanaAnchor: SolanaAnchorDescriptor;
  consentRevocationRoot: string;
  revokedCount: number;
  arweaveTxId: string | null;
  arweaveUrl: string | null;
  timestamp: number;
  unionCount: number;
  unions: WitnessUnionSnapshot[];
  networkDigest: string;
  bonusSharesPerAttestation: number;
  witnessIntervalMinutes: number;
}

export interface LightNodeNetworkHealthView {
  activeLightNodes: number;
  activeLightNodes7d: number;
  activeLightNodes30d: number;
  totalUniqueLightNodesEver: number;
  totalBatchUploads: number;
  extensionVersions: Record<string, number>;
  totalWitnessAttestations: number;
  groth16PairingVerifiedAttestations: number;
  solanaRpcVerifiedAttestations: number;
  arweaveReceiptVerifiedAttestations: number;
  edgeDpProtectedBatches: number;
  totalVerifiedUnions: number;
  groth16VerifiedUnions: number;
  starkVerifiedUnions: number;
  hybridVerifiedUnions: number;
  proverMode: "railway-hybrid-self-hosted";
  srsMode: "ceremony" | "operator-seeded" | "deterministic-dev-default";
  soundness: "ceremony-groth16" | "dev-attestation-only";
  transcriptHash?: string;
  contributorCount?: number;
  boundlessRequired: false;
  zkEngine: string;
  pinnedImageId: string;
  groth16VkDigest: string;
  solanaAnchor: SolanaAnchorDescriptor;
  latestNetworkDigest: string;
  lastAttestedAt: number | null;
  zeroPiiIntegrityPct: 100;
  bonusSharesPerAttestation: number;
  witnessIntervalMinutes: number;
}

export const LIGHT_NODE_BONUS_SHARES = 25;
export const LIGHT_NODE_COOLDOWN_SEC = 540; // 9 minutes (matches 10-minute chrome.alarms schedule)
const LIGHT_NODE_ACTIVE_WINDOW_SEC = 24 * 60 * 60; // Active if witnessed within last 24 hours
const LIGHT_NODE_7D_WINDOW_SEC = 7 * 24 * 60 * 60;
const LIGHT_NODE_30D_WINDOW_SEC = 30 * 24 * 60 * 60;
const EXT_VERSION_BUCKET_RE = /^\d{1,2}\.\d{1,2}\.\d{1,3}$/;
const MAX_EXT_VERSION_BUCKETS = 40;

function recordExtensionVersionCount(
  net: { extensionVersions?: Record<string, number> },
  rawVersion: unknown
): void {
  if (typeof rawVersion !== "string") return;
  const ver = rawVersion.trim();
  if (!EXT_VERSION_BUCKET_RE.test(ver)) return;
  if (!net.extensionVersions) net.extensionVersions = {};
  if (!(ver in net.extensionVersions) && Object.keys(net.extensionVersions).length >= MAX_EXT_VERSION_BUCKETS) {
    return;
  }
  net.extensionVersions[ver] = (net.extensionVersions[ver] || 0) + 1;
}

export function validatePassportSignalPayload(raw: unknown): PassportValidationResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, code: "invalid_passport_signal", error: "Passport signal must be a JSON object" };
  }
  const obj = raw as Record<string, unknown>;

  // 1. Fail-closed key allowlist + deep PII scan (blocks url, hostname, title, domain, email, ip, cookie, etc.)
  for (const key of Object.keys(obj)) {
    if (!ALLOWED_PASSPORT_KEYS.has(key)) {
      return {
        ok: false,
        code: "pii_forbidden",
        field: key,
        error: `pii_forbidden: field "${key}" is prohibited on Fair Trade Data Passport signals (only coarse topic buckets are permitted)`,
      };
    }
  }
  const piiHit = scanForRawPii(obj, "passport", 0, ALLOWED_PASSPORT_KEYS);
  if (piiHit) {
    return {
      ok: false,
      code: "pii_forbidden",
      field: piiHit.field,
      error: `pii_forbidden: ${piiHit.reason} in "${piiHit.field}"`,
    };
  }

  if (obj.consentGranted !== true) {
    return {
      ok: false,
      code: "pii_forbidden",
      field: "consentGranted",
      error: "pii_forbidden: explicit opt-in consentGranted=true is required",
    };
  }
  if (obj.piiFields !== 0) {
    return {
      ok: false,
      code: "pii_forbidden",
      field: "piiFields",
      error: "pii_forbidden: piiFields must equal 0",
    };
  }

  // 2. Validate either wallet-free B2B Light Node ID (`node_<hex>`) OR payout wallet
  const payoutRail: UsdcPayoutRail =
    obj.payoutRail === "ethereum-usdc" ? "ethereum-usdc" : "solana-usdc";
  const nodeIdRaw = typeof obj.nodeId === "string" ? obj.nodeId.trim().toLowerCase() : "";
  const payoutWallet = typeof obj.payoutWallet === "string" ? obj.payoutWallet.trim() : "";

  if (!payoutWallet) {
    if (!nodeIdRaw || !NODE_ID_RE.test(nodeIdRaw)) {
      return {
        ok: false,
        code: "invalid_passport_signal",
        field: "nodeId",
        error: "Either a valid anonymous nodeId (node_<hex>) or payoutWallet is required",
      };
    }
  } else {
    if (!isValidPayoutWallet(payoutRail, payoutWallet)) {
      return {
        ok: false,
        code: "invalid_passport_signal",
        field: "payoutWallet",
        error: `Valid ${payoutRail} payoutWallet is required`,
      };
    }
    if (payoutRail === "solana-usdc" && !isClaimableSolanaWallet(payoutWallet)) {
      return {
        ok: false,
        code: "invalid_passport_signal",
        field: "payoutWallet",
        error: "payoutWallet cannot be a known Solana program ID; provide a valid wallet or anonymous nodeId",
      };
    }
  }

  // 3. Validate coarse topic slug (MUST NOT be a URL, path, domain, or free-form sentence)
  const rawTopic = typeof obj.topic === "string" ? obj.topic.trim().toLowerCase() : "";
  if (!rawTopic || URL_OR_DOMAIN_RE.test(rawTopic) || !TOPIC_SLUG_RE.test(rawTopic) || rawTopic.length > 40) {
    return {
      ok: false,
      code: "pii_forbidden",
      field: "topic",
      error: "pii_forbidden: topic must be a coarse hyphenated bucket slug (e.g. 'running-shoes', 'clean-energy') — never a URL or domain",
    };
  }

  const rawIntentChannel = typeof obj.intentChannel === "string" ? obj.intentChannel.trim().toLowerCase() : "";
  const intentChannel = VALID_INTENT_CHANNELS.has(rawIntentChannel)
    ? (rawIntentChannel as PassportSignalInput["intentChannel"])
    : undefined;

  const rawIntentStage = typeof obj.intentStage === "string" ? obj.intentStage.trim().toLowerCase() : "";
  const intentStage =
    rawIntentStage && !URL_OR_DOMAIN_RE.test(rawIntentStage) && INTENT_STAGE_RE.test(rawIntentStage)
      ? rawIntentStage
      : undefined;

  const engagementBucket =
    typeof obj.engagementBucket === "string" && /^[a-z0-9_:-]{2,40}$/.test(obj.engagementBucket.trim().toLowerCase())
      ? obj.engagementBucket.trim().toLowerCase()
      : intentChannel && intentStage
      ? `${intentChannel}:${intentStage}`
      : "active_browse";

  const dwellBucket =
    typeof obj.dwellBucket === "string" && /^(10-30s|30-120s|120s\+|quick_scan)$/i.test(obj.dwellBucket.trim())
      ? obj.dwellBucket.trim().toLowerCase()
      : "30-120s";

  const normRegion = normalizeRegionCohort(obj.region);
  if (obj.region !== undefined && normRegion === null) {
    return {
      ok: false,
      code: "pii_forbidden",
      field: "region",
      error: "pii_forbidden: region must be a valid ISO-3166-1 alpha-2 country or approved country-subregion/timezone cohort (e.g. US, US-CA, US-ET)",
    };
  }

  const unionId =
    typeof obj.unionId === "string" && obj.unionId.trim()
      ? obj.unionId.trim()
      : DEFAULT_PASSPORT_UNION_ID;

  return {
    ok: true,
    signal: {
      unionId,
      ...(nodeIdRaw && NODE_ID_RE.test(nodeIdRaw) ? { nodeId: nodeIdRaw } : {}),
      payoutWallet,
      payoutRail,
      topic: rawTopic,
      ...(intentChannel ? { intentChannel } : {}),
      ...(intentStage ? { intentStage } : {}),
      engagementBucket,
      dwellBucket,
      ...(obj.timeOfDayBucket === "morning" ||
      obj.timeOfDayBucket === "afternoon" ||
      obj.timeOfDayBucket === "evening" ||
      obj.timeOfDayBucket === "night"
        ? { timeOfDayBucket: obj.timeOfDayBucket }
        : {}),
      ...(obj.deviceClass === "desktop" || obj.deviceClass === "mobile" || obj.deviceClass === "tablet"
        ? { deviceClass: obj.deviceClass }
        : {}),
      ...(normRegion ? { region: normRegion } : {}),
      ...(typeof obj.extensionVersion === "string" && /^[0-9.]{1,16}$/.test(obj.extensionVersion.trim())
        ? { extensionVersion: obj.extensionVersion.trim() }
        : {}),
      consentGranted: true,
      piiFields: 0,
    },
  };
}

export function buildPassportContributorStats(store: FtdpStore, wallet: string): PassportStatsView {
  const ag = ensureAgenticState(store);
  const key = wallet.trim().toLowerCase();
  const rec: PassportContributorRecord | undefined = ag.passportContributors?.[key];
  const contributorIdHash =
    rec?.contributorIdHash ||
    `0x${crypto.createHash("sha256").update(`ftdp:passport:${key}`).digest("hex")}`;

  const payoutRail: UsdcPayoutRail =
    rec?.payoutRail || (/^0x[a-fA-F0-9]{40}$/.test(wallet.trim()) ? "ethereum-usdc" : "solana-usdc");

  if (!rec) {
    return {
      payoutWallet: wallet.trim(),
      payoutRail,
      contributorIdHash,
      signalsContributed: 0,
      shareUnits: 0,
      witnessAttestations: 0,
      witnessBonusShares: 0,
      lastAttestedAt: null,
      estimatedSharePct: 0,
      estimatedClaimableUsdc: 0,
      revenueSplit: { contributorsPct: 96.5, protocolPct: 3.5 },
      topTopics: [],
      enrolledUnions: [],
      lastSignalAt: null,
      piiFields: 0,
    };
  }

  let estimatedClaimableUsdc = 0;
  let sharePctAccumulator = 0;
  const enrolledUnions: PassportStatsView["enrolledUnions"] = [];
  const pubKey = `passport:${rec.contributorIdHash.slice(2, 18)}`;

  for (const uid of rec.unionIds) {
    const profile = ag.unionCatalog[uid];
    if (!profile) continue;
    const unionCounts = ag.publisherSignalCounts[uid] || {};
    const myCount = unionCounts[pubKey] || 0;
    const unionDeployments = store.state.unions[uid]?.deploymentIds || [];
    const deploymentEvents = unionDeployments.reduce(
      (sum, did) => sum + store.getRecordCount(did),
      0
    );
    const totalUnionSignals = Math.max(profile.stats.signalCount, 0) + deploymentEvents;
    const poolUsdc = profile.stats.publisherShareUsdc || 0;

    if (totalUnionSignals > 0 && myCount > 0) {
      const shareRatio = myCount / totalUnionSignals;
      sharePctAccumulator += shareRatio * 100;
      estimatedClaimableUsdc += poolUsdc * shareRatio;
    }

    enrolledUnions.push({
      unionId: uid,
      name: profile.name,
      unionTotalSignals: totalUnionSignals,
      unionPublisherPoolUsdc: Number(poolUsdc.toFixed(6)),
    });
  }

  const avgSharePct =
    enrolledUnions.length > 0 ? Number((sharePctAccumulator / enrolledUnions.length).toFixed(4)) : 0;

  const topTopics = Object.entries(rec.topics)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([topic, count]) => ({ topic, count }));

  return {
    payoutWallet: rec.payoutWallet,
    payoutRail: rec.payoutRail,
    contributorIdHash: rec.contributorIdHash,
    signalsContributed: rec.signalsContributed,
    shareUnits: rec.shareUnits,
    witnessAttestations: rec.witnessAttestations || 0,
    witnessBonusShares: rec.witnessBonusShares || 0,
    lastAttestedAt: rec.lastAttestedAt || null,
    estimatedSharePct: avgSharePct,
    estimatedClaimableUsdc: Number(estimatedClaimableUsdc.toFixed(6)),
    revenueSplit: { contributorsPct: 96.5, protocolPct: 3.5 },
    topTopics,
    enrolledUnions,
    lastSignalAt: rec.lastSignalAt,
    piiFields: 0,
  };
}

const MAX_PASSPORT_CONTRIBUTORS = 10_000;
export const MAX_UNION_SIGNALS = 5_000;

function computePassportSybilGroupHash(store: FtdpStore, clientIp?: string): string | undefined {
  const clean = typeof clientIp === "string" ? clientIp.trim().toLowerCase() : "";
  if (!clean || clean === "unknown") return undefined;
  return crypto
    .createHmac("sha256", getOrInitEpochNoiseSecret(store))
    .update(`passport-ip:${clean}`, "utf8")
    .digest("hex")
    .slice(0, 16);
}

export function capUnionSignals(signals: Array<{ publisherId?: string; metadata?: Record<string, unknown> }>, maxEntries = MAX_UNION_SIGNALS): void {
  if (signals.length <= maxEntries) return;
  let excess = signals.length - maxEntries;
  // Evict oldest self-attested / anonymous b2b-node signals first so authenticated publisher signals are preserved
  for (let i = 0; i < signals.length && excess > 0; ) {
    const sig = signals[i];
    const isSelfAttested =
      sig?.metadata?.selfAttested === true ||
      (typeof sig?.publisherId === "string" && sig.publisherId.startsWith("b2b-node:"));
    if (isSelfAttested) {
      signals.splice(i, 1);
      excess -= 1;
    } else {
      i += 1;
    }
  }
  if (signals.length > maxEntries) {
    signals.splice(0, signals.length - maxEntries);
  }
}

function ensurePassportContributorCapacity(
  map: Record<string, PassportContributorRecord>,
  actorKey: string,
  incomingShareUnits: number
): boolean {
  if (Object.hasOwn(map, actorKey)) return true;
  if (Object.keys(map).length < MAX_PASSPORT_CONTRIBUTORS) return true;
  // Evict oldest zero-share ephemeral node entries first; never let anonymous uploads evict shareUnits > 0 wallets
  const zeroShare = Object.entries(map)
    .filter(([, c]) => !c.shareUnits || c.shareUnits <= 0)
    .sort((a, b) => (a[1].lastSignalAt || a[1].firstSeenAt) - (b[1].lastSignalAt || b[1].firstSeenAt));
  for (const [k] of zeroShare) {
    delete map[k];
    if (Object.keys(map).length < MAX_PASSPORT_CONTRIBUTORS) return true;
  }
  if (incomingShareUnits > 0) {
    pruneAgenticMap(map, MAX_PASSPORT_CONTRIBUTORS - 1, (c) => c.lastSignalAt || c.firstSeenAt);
    return Object.keys(map).length < MAX_PASSPORT_CONTRIBUTORS;
  }
  return false;
}

export function ingestPassportSignal(params: {
  store: FtdpStore;
  sybilLimiter: PublisherSybilLimiter;
  rawBody: unknown;
  nowSec: number;
  clientIp?: string;
}):
  | {
      ok: true;
      status: 201;
      payload: {
        accepted: true;
        signalId: string;
        unionId: string;
        topic: string;
        piiFields: 0;
        remainingInWindow: number;
        stats: PassportStatsView;
      };
    }
  | {
      ok: false;
      status: number;
      payload: Record<string, unknown>;
    } {
  const { store, sybilLimiter, rawBody, nowSec, clientIp } = params;
  const validated = validatePassportSignalPayload(rawBody);
  if (!validated.ok) {
    return {
      ok: false,
      status: 400,
      payload: {
        error: validated.code,
        message: validated.error,
        ...(validated.field ? { field: validated.field } : {}),
      },
    };
  }

  const sig = validated.signal;
  const ag = ensureAgenticState(store);
  const canonicalUnionId = resolveCanonicalUnionId(sig.unionId);
  const profile =
    ag.unionCatalog[canonicalUnionId] ||
    ag.unionCatalog[DEFAULT_PASSPORT_UNION_ID] ||
    Object.values(ag.unionCatalog)[0];

  if (!profile) {
    return {
      ok: false,
      status: 404,
      payload: { error: "union_not_found", message: `Data Union "${sig.unionId}" not found` },
    };
  }

  const targetUnionId = profile.id;
  const actorKey = (sig.payoutWallet || sig.nodeId || "anonymous-node").toLowerCase();
  if (isConsentRevoked(store, { unionId: targetUnionId, wallet: sig.payoutWallet || undefined })) {
    return {
      ok: false,
      status: 403,
      payload: {
        error: "consent_revoked",
        message: "Consent for this contributor has been revoked on FTDP/Solana",
      },
    };
  }
  const isPureB2bNode = !sig.payoutWallet;
  const contributorIdHash = `0x${crypto
    .createHash("sha256")
    .update(`ftdp:passport:${actorKey}`)
    .digest("hex")}`;
  const anonymousPublisherSlug = isPureB2bNode
    ? `b2b-node:${contributorIdHash.slice(2, 18)}`
    : `passport:${contributorIdHash.slice(2, 18)}`;

  // Sybil rate cap per contributor per union so no single extension instance can farm disproportionate shares
  const cap = sybilLimiter.consume(targetUnionId, anonymousPublisherSlug, nowSec * 1000);
  if (!cap.allowed) {
    return {
      ok: false,
      status: 429,
      payload: {
        error: "sybil_rate_cap_exceeded",
        message: "Fair Trade Data Passport signal rate cap reached for this window",
        resetAt: new Date(cap.resetAtMs).toISOString(),
      },
    };
  }

  const signalId = `psig_${crypto.randomBytes(8).toString("hex")}`;
  const sybilGroupHash = computePassportSybilGroupHash(store, clientIp);
  if (!ag.signals[targetUnionId]) ag.signals[targetUnionId] = [];
  ag.signals[targetUnionId].push({
    signalId,
    unionId: targetUnionId,
    publisherId: anonymousPublisherSlug,
    category: sig.topic,
    engagementBucket: sig.engagementBucket,
    consentGranted: true,
    piiFields: 0,
    ...(sig.region ? { region: sig.region } : {}),
    ...(sig.deviceClass ? { deviceClass: sig.deviceClass } : {}),
    event: "passport_topic_signal",
    weight: 1,
    metadata: {
      source: "fair_trade_passport_extension",
      contributorIdHash,
      selfAttested: true,
      ...(sybilGroupHash ? { sybilGroupHash } : {}),
      dwellBucket: sig.dwellBucket,
      ...(sig.timeOfDayBucket ? { timeOfDayBucket: sig.timeOfDayBucket } : {}),
      ...(sig.extensionVersion ? { extensionVersion: sig.extensionVersion } : {}),
    },
    receivedAt: nowSec,
  });
  capUnionSignals(ag.signals[targetUnionId], MAX_UNION_SIGNALS);

  if (!ag.publisherSignalCounts[targetUnionId]) ag.publisherSignalCounts[targetUnionId] = {};
  const pubMap = ag.publisherSignalCounts[targetUnionId];
  if (!Object.hasOwn(pubMap, anonymousPublisherSlug) && Object.keys(pubMap).length >= 5_000) {
    return {
      ok: false,
      status: 429,
      payload: {
        error: "publisher_capacity_reached",
        message: "Union contributor index is temporarily at capacity",
      },
    };
  }
  pubMap[anonymousPublisherSlug] = (pubMap[anonymousPublisherSlug] || 0) + 1;

  profile.stats.signalCount += 1;
  profile.stats.lastSignalAt = nowSec;

  if (!ag.passportContributors) ag.passportContributors = {};
  if (!ensurePassportContributorCapacity(ag.passportContributors, actorKey, isPureB2bNode ? 0 : SHARE_UNITS_PER_SIGNAL)) {
    return {
      ok: false,
      status: 429,
      payload: {
        error: "contributor_capacity_reached",
        message: "Passport contributor registry is temporarily at capacity",
      },
    };
  }
  const existing = ag.passportContributors[actorKey] || {
    payoutWallet: sig.payoutWallet || sig.nodeId || actorKey,
    payoutRail: sig.payoutRail,
    contributorIdHash,
    signalsContributed: 0,
    shareUnits: 0,
    topics: {},
    unionIds: [],
    firstSeenAt: nowSec,
    lastSignalAt: nowSec,
  };
  existing.payoutWallet = sig.payoutWallet || sig.nodeId || actorKey;
  existing.payoutRail = sig.payoutRail;
  existing.signalsContributed += 1;
  if (!isPureB2bNode) {
    existing.shareUnits += SHARE_UNITS_PER_SIGNAL;
  }
  existing.topics[sig.topic] = (existing.topics[sig.topic] || 0) + 1;
  if (!existing.unionIds.includes(targetUnionId)) {
    existing.unionIds.push(targetUnionId);
  }
  existing.lastSignalAt = nowSec;
  ag.passportContributors[actorKey] = existing;

  store.persist();

  return {
    ok: true,
    status: 201,
    payload: {
      accepted: true,
      signalId,
      unionId: targetUnionId,
      topic: sig.topic,
      piiFields: 0,
      remainingInWindow: cap.remaining,
      stats: buildPassportContributorStats(store, existing.payoutWallet),
    },
  };
}

/**
 * Computes the deterministic SHA-256 network digest across all Data Union snapshots.
 * Uses a fixed-order tuple array so browser WebCrypto SHA-256 produces the exact same digest.
 */
export function computeWitnessNetworkDigest(unions: WitnessUnionSnapshot[]): string {
  const canonical = JSON.stringify(
    unions.map((u) => [
      u.unionId,
      u.schemaHash,
      u.piiFields,
      u.zeroPiiGuaranteed,
      u.signalCount,
      u.consentRoot,
      u.latestReceiptId || "",
      u.latestJournalDigest || "",
      u.zkClaim.imageId,
      u.zkClaim.claimDigest,
    ])
  );
  return `0x${crypto.createHash("sha256").update(canonical, "utf8").digest("hex")}`;
}

/**
 * Recomputes the canonical live journal commitment for a Data Union from current store state
 * (including active zero-PII scanning, live revocation exclusion, canonical `shareWeightsRoot`,
 * and canonical `consentRevocationRoot`).
 */
export function computeLiveUnionJournal(
  store: FtdpStore,
  profile: { id: string; schema: Record<string, string>; stats: { signalCount: number } }
): {
  consentRoot: string;
  schemaHash: string;
  shareWeightsRoot: string;
  consentRevocationRoot: string;
  revokedExcludedCount: number;
  totalSignals: number;
  contributorCount: number;
  totalShares: string;
  shareTable: ProportionalShareEntry[];
  journalDigest: string;
} {
  const ag = ensureAgenticState(store);
  const unionRecord = store.state.unions[profile.id];
  const deploymentIds = unionRecord?.deploymentIds || [];
  const depRoots = deploymentIds.map((did) => store.buildConsentTree(did).root).sort();
  const consentRoot =
    depRoots.length === 1
      ? depRoots[0]
      : `0x${crypto
          .createHash("sha256")
          .update(`ftdp:union-consent:${profile.id}:${depRoots.join("|")}`, "utf8")
          .digest("hex")}`;

  let depEventCount = 0;
  let revokedExcludedCount = 0;
  let piiQuarantinedCount = 0;
  for (const did of deploymentIds) {
    // Stream in bounded chunks (zero full-table RAM hydration on SQL backends)
    for (const chunk of store.iterateAnonRecords(did, { batchSize: 1000 })) {
      for (const rec of chunk) {
        if (isConsentRevoked(store, { unionId: profile.id, uidHash: rec.meta.uidHash })) {
          revokedExcludedCount += 1;
          continue;
        }
        const piiHit = scanForRawPii(rec.anon, `union.${profile.id}.anon`);
        if (piiHit) {
          // Quarantine offending legacy anon record instead of 500-crashing all Data Unions
          piiQuarantinedCount += 1;
          continue;
        }
        depEventCount += 1;
      }
    }
  }
  const unionSignals = ag.signals[profile.id] || [];
  const activeSignalCounts = new Map<string, number>();
  for (const [pubId, cnt] of Object.entries(ag.publisherSignalCounts[profile.id] || {})) {
    if (isConsentRevoked(store, { unionId: profile.id, uidHash: pubId })) {
      revokedExcludedCount += 1;
      continue;
    }
    activeSignalCounts.set(pubId, cnt);
  }
  for (const sig of unionSignals.slice(-200)) {
    const piiHit = scanForRawPii(sig.metadata || {}, `union.${profile.id}.signal`);
    if (piiHit) {
      piiQuarantinedCount += 1;
    }
  }

  // Unify MultiSplitter proportional B2B share table into the ZK `shareWeightsRoot`
  // Only activate quality-weighted shares when explicit conversion-lift feedback exists
  // so default metering and existing ZK digests remain 100% unchanged.
  let shareTable: ProportionalShareEntry[] = [];
  let totalShares = "0";
  const weightEntries = new Map<string, number>();
  const conversionLiftScores = getConversionLiftScores(store, profile.id);
  const hasLiftTelemetry = Object.keys(conversionLiftScores).length > 0;
  if (unionRecord) {
    const metered = meterUnionContributions(store, unionRecord, {
      requiredFlags: 0n,
      weightPerRecord: 100n,
      ...(hasLiftTelemetry ? { conversionLiftScores } : {}),
    });
    shareTable = metered.shareTable;
    totalShares = metered.totalShares;
    for (const entry of metered.shareTable) {
      weightEntries.set(`b2b:${entry.shareholder}`, Number(entry.shares));
    }
  }
  for (const [pubId, cnt] of activeSignalCounts.entries()) {
    weightEntries.set(pubId, cnt);
  }

  const totalSignals = Math.max(profile.stats.signalCount, 0) + depEventCount;
  const schemaHash = computeSchemaHash(profile.schema);
  const revSummary = getConsentRevocationSummary(store);
  const shareWeightsRoot = computeCanonicalShareWeightsRoot(Array.from(weightEntries.entries()));

  const canonicalJournal = JSON.stringify({
    version: "FTDP_RISC0_V1",
    unionId: profile.id,
    consentRoot,
    schemaHash,
    shareWeightsRoot,
    consentRevocationRoot: revSummary.consentRevocationRoot,
    revokedExcludedCount,
    ...(piiQuarantinedCount > 0 ? { piiQuarantinedCount } : {}),
    signalCount: totalSignals,
    piiFields: 0,
  });
  const journalDigest = `0x${crypto.createHash("sha256").update(canonicalJournal, "utf8").digest("hex")}`;

  return {
    consentRoot,
    schemaHash,
    shareWeightsRoot,
    consentRevocationRoot: revSummary.consentRevocationRoot,
    revokedExcludedCount,
    totalSignals,
    contributorCount: Math.max(activeSignalCounts.size, shareTable.length),
    totalShares,
    shareTable,
    journalDigest,
  };
}

/**
 * Builds the lightweight RISC Zero ReceiptClaim + Merkle & zero-PII verification bundle polled every 10 minutes
 * by Browser Light Verification Nodes (Living History App v3.3.1+).
 */
export function buildLightNodeWitnessBundle(store: FtdpStore, nowSec: number): LightNodeWitnessBundle {
  const ag = ensureAgenticState(store);
  const pinnedImageId = resolvePinnedImageId();
  const profiles = Object.values(ag.unionCatalog).sort((a, b) => a.id.localeCompare(b.id));
  const allReceipts = Object.values(ag.receipts || {});
  const kp = getFtdpGroth16Keypair();

  const unions: WitnessUnionSnapshot[] = profiles.map((profile) => {
    const live = computeLiveUnionJournal(store, profile);
    const { consentRoot, totalSignals, schemaHash, journalDigest: liveJournalDigest } = live;

    const latestReceipt = allReceipts
      .filter((r) => r.unionId === profile.id)
      .sort((a, b) => b.timestamp - a.timestamp)[0];

    const storedZk = ag.zkReceipts?.[profile.id];
    const liveClaim = computeRisc0ReceiptClaim({ imageId: pinnedImageId, journalDigest: liveJournalDigest });
    let zkClaim: WitnessUnionSnapshot["zkClaim"];

    // Serve the latest verified proof even while live traffic advances between 10-minute proving cycles;
    // `proveAllUnionsEpochGroth16` always re-computes `computeLiveUnionJournal` directly (H-1 fixed) so
    // the next proving cycle updates the proof whenever live state/revocations change.
    const epochUpToDate = Boolean(
      storedZk && storedZk.claimDigest.toLowerCase() === liveClaim.claimDigest.toLowerCase()
    );
    if (storedZk && (storedZk.groth16Verified || storedZk.starkVerified)) {
      zkClaim = {
        spec: RISC0_CLAIM_SPEC,
        imageId: storedZk.imageId,
        journalDigest: storedZk.journalDigest,
        outputDigest: storedZk.outputDigest,
        claimDigest: storedZk.claimDigest,
        splitClaim: storedZk.splitClaim,
        proofMode: storedZk.proofMode,
        groth16Verified: Boolean(storedZk.groth16Verified),
        groth16Proof: storedZk.groth16Proof || null,
        groth16PublicInputs: storedZk.groth16PublicInputs || null,
        proofByteLength: storedZk.proofByteLength || (storedZk.groth16Verified ? 196 : null),
        proofBytesHex: storedZk.proofBytesHex || null,
        starkVerified: Boolean(storedZk.starkVerified),
        starkReceiptHash: storedZk.starkReceiptHash || null,
        sealPrefix: storedZk.sealPrefix || (storedZk.groth16Verified ? RISC0_GROTH16_SELECTOR : null),
      };
    } else {
      zkClaim = {
        spec: RISC0_CLAIM_SPEC,
        imageId: liveClaim.imageId,
        journalDigest: liveClaim.journalDigest,
        outputDigest: liveClaim.outputDigest,
        claimDigest: liveClaim.claimDigest,
        splitClaim: liveClaim.splitClaim,
        proofMode: "risc0-claim-digest-witness",
        groth16Verified: false,
        groth16Proof: null,
        groth16PublicInputs: null,
        proofByteLength: null,
        proofBytesHex: null,
        starkVerified: false,
        starkReceiptHash: null,
        sealPrefix: null,
      };
    }

    return {
      unionId: profile.id,
      name: profile.name,
      schemaHash,
      piiFields: 0,
      zeroPiiGuaranteed: true,
      signalCount: totalSignals,
      consentRoot,
      latestReceiptId: latestReceipt?.receiptId || null,
      latestJournalDigest: latestReceipt?.journalDigest || zkClaim.journalDigest,
      zkClaim,
      ...(storedZk ? { epochUpToDate } : {}),
    };
  });

  const networkDigest = computeWitnessNetworkDigest(unions);
  const groth16VkDigest = computeVerifyingKeyDigest(kp.vk);
  const solanaAnchor = buildSolanaAnchorDescriptor(store);
  const revSummary = getConsentRevocationSummary(store);
  const hasAnyStark = unions.some((u) => u.zkClaim.starkVerified);
  return {
    bundleVersion: "FTDP_LIGHT_WITNESS_V1",
    zkEngine: "RISC Zero zkVM + Railway BLS12-381 Groth16 (Hybrid)",
    proverMode: "railway-hybrid-self-hosted",
    srsMode: kp.srsMode,
    soundness: kp.soundness,
    ...(kp.transcriptHash ? { transcriptHash: kp.transcriptHash } : {}),
    ...(typeof kp.contributorCount === "number" ? { contributorCount: kp.contributorCount } : {}),
    proofModel: hasAnyStark ? "risc0-stark-plus-bls12-381" : "bls12-381-epoch-attestation",
    boundlessRequired: false,
    pinnedImageId,
    groth16VkDigest,
    solanaAnchor,
    consentRevocationRoot: revSummary.consentRevocationRoot,
    revokedCount: revSummary.revokedCount,
    arweaveTxId: solanaAnchor.latestEpochAnchor?.arweaveTxId || null,
    arweaveUrl: solanaAnchor.latestEpochAnchor?.arweaveUrl || null,
    timestamp: nowSec,
    unionCount: unions.length,
    unions,
    networkDigest,
    bonusSharesPerAttestation: LIGHT_NODE_BONUS_SHARES,
    witnessIntervalMinutes: 10,
  };
}

/**
 * Builds the strictly public, zero-PII epoch receipt artifact (`ftdp-union-epoch-receipt.v1`)
 * uploaded to permanent Arweave DA via ArDrive Turbo (<100 KB free subsidized tier).
 * NEVER includes raw user events, URLs, emails, IPs, or personal identifiers.
 */
export function buildPublicEpochReceiptPayload(
  bundle: LightNodeWitnessBundle,
  revSummary: { consentRevocationRoot: string; revokedCount: number }
): Record<string, unknown> {
  return {
    schema: "ftdp-union-epoch-receipt.v1",
    version: "1.0.0",
    proverMode: bundle.proverMode,
    srsMode: bundle.srsMode,
    ...(bundle.soundness ? { soundness: bundle.soundness } : {}),
    proofModel: bundle.proofModel,
    zkEngine: bundle.zkEngine,
    boundlessRequired: false,
    networkDigest: bundle.networkDigest,
    pinnedImageId: bundle.pinnedImageId,
    groth16VkDigest: bundle.groth16VkDigest,
    consentRevocationRoot: revSummary.consentRevocationRoot,
    revokedCount: revSummary.revokedCount,
    unionCount: bundle.unionCount,
    piiFields: 0,
    zeroPiiGuaranteed: true,
    timestamp: bundle.timestamp,
    unions: bundle.unions.map((u) => ({
      unionId: u.unionId,
      name: u.name,
      consentRoot: u.consentRoot,
      schemaHash: u.schemaHash,
      signalCount: u.signalCount,
      piiFields: 0,
      claimDigest: u.zkClaim.claimDigest,
      journalDigest: u.zkClaim.journalDigest,
      outputDigest: u.zkClaim.outputDigest,
      imageId: u.zkClaim.imageId,
      proofMode: u.zkClaim.proofMode,
      groth16Verified: u.zkClaim.groth16Verified,
      starkVerified: u.zkClaim.starkVerified,
    })),
  };
}

/**
 * Returns live community Light Verification Node network health metrics for the portal & popup.
 */
export function buildLightNodeNetworkHealth(store: FtdpStore, nowSec: number): LightNodeNetworkHealthView {
  const ag = ensureAgenticState(store);
  const net = ag.lightNodeNetwork || { totalAttestations: 0, witnessLastSeen: {} };
  const lastSeenMap = net.witnessLastSeen || {};
  const lastSeenValues = Object.values(lastSeenMap);
  const cutoff24h = nowSec - LIGHT_NODE_ACTIVE_WINDOW_SEC;
  const cutoff7d = nowSec - LIGHT_NODE_7D_WINDOW_SEC;
  const cutoff30d = nowSec - LIGHT_NODE_30D_WINDOW_SEC;
  const activeLightNodes = lastSeenValues.filter((ts) => ts >= cutoff24h).length;
  const activeLightNodes7d = lastSeenValues.filter((ts) => ts >= cutoff7d).length;
  const activeLightNodes30d = lastSeenValues.filter((ts) => ts >= cutoff30d).length;
  const totalUniqueLightNodesEver = Math.max(net.totalUniqueLightNodesEver || 0, lastSeenValues.length);
  const bundle = buildLightNodeWitnessBundle(store, nowSec);
  const groth16VerifiedUnions = bundle.unions.filter((u) => u.zkClaim.groth16Verified).length;
  const starkVerifiedUnions = bundle.unions.filter((u) => u.zkClaim.starkVerified).length;
  const hybridVerifiedUnions = bundle.unions.filter(
    (u) => u.zkClaim.groth16Verified && u.zkClaim.starkVerified
  ).length;

  return {
    activeLightNodes,
    activeLightNodes7d,
    activeLightNodes30d,
    totalUniqueLightNodesEver,
    totalBatchUploads: net.totalBatchUploads || 0,
    extensionVersions: { ...(net.extensionVersions || {}) },
    totalWitnessAttestations: net.totalAttestations || 0,
    groth16PairingVerifiedAttestations: net.groth16PairingVerifiedAttestations || 0,
    solanaRpcVerifiedAttestations: net.solanaRpcVerifiedAttestations || 0,
    arweaveReceiptVerifiedAttestations: net.arweaveReceiptVerifiedAttestations || 0,
    edgeDpProtectedBatches: net.edgeDpProtectedBatches || 0,
    totalVerifiedUnions: bundle.unionCount,
    groth16VerifiedUnions,
    starkVerifiedUnions,
    hybridVerifiedUnions,
    proverMode: "railway-hybrid-self-hosted",
    srsMode: bundle.srsMode,
    soundness: bundle.soundness || "dev-attestation-only",
    ...(bundle.transcriptHash ? { transcriptHash: bundle.transcriptHash } : {}),
    ...(typeof bundle.contributorCount === "number" ? { contributorCount: bundle.contributorCount } : {}),
    boundlessRequired: false,
    zkEngine: bundle.zkEngine,
    pinnedImageId: bundle.pinnedImageId,
    groth16VkDigest: bundle.groth16VkDigest,
    solanaAnchor: bundle.solanaAnchor,
    latestNetworkDigest: net.latestNetworkDigest || bundle.networkDigest,
    lastAttestedAt: net.lastAttestedAt || null,
    zeroPiiIntegrityPct: 100,
    bonusSharesPerAttestation: LIGHT_NODE_BONUS_SHARES,
    witnessIntervalMinutes: 10,
  };
}

export function computeStarkWorkerAttestation(params: {
  unionId: string;
  claimDigest: string;
  starkReceiptHash: string;
  secret: string;
}): string {
  return crypto
    .createHmac("sha256", params.secret)
    .update(`ftdp:stark-attest:v1:${params.unionId}:${params.claimDigest.toLowerCase()}:${params.starkReceiptHash.toLowerCase()}`, "utf8")
    .digest("hex");
}

/**
 * Verifies & stores a real RISC Zero Groth16 / attested STARK receipt (`POST /v1/zk/receipts`).
 * Security invariants:
 * - Pins the server's trusted BLS12-381 Groth16 Verifying Key (rejects arbitrary caller-supplied VKs).
 * - Derives Groth16 public inputs strictly from the server-recomputed RISC Zero ReceiptClaim (`[c0, c1, c0*c1 mod r]`).
 * - Verifies `journalHex` matches `body.journal` and `piiFields === 0`.
 * - Rejects unauthenticated/unverified bare `starkVerified: true` flags unless accompanied by a valid HMAC worker attestation.
 */
export function submitVerifiedRisc0Receipt(params: {
  store: FtdpStore;
  rawBody: unknown;
  nowSec: number;
  starkWorkerSecret?: string;
}):
  | { ok: true; status: 201; receipt: StoredRisc0Receipt }
  | { ok: false; status: number; error: string; code?: string } {
  const { store, rawBody, nowSec, starkWorkerSecret } = params;
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return { ok: false, status: 400, error: "Receipt payload must be a JSON object" };
  }
  const body = rawBody as {
    unionId?: string;
    epochId?: number;
    imageId?: string;
    journal?: StoredRisc0Receipt["journal"];
    journalHex?: string;
    journalJsonHex?: string;
    sealPrefix?: string;
    groth16Proof?: Groth16Proof;
    verifyingKey?: Groth16VerifyingKey;
    publicInputs?: string[];
    starkVerified?: boolean;
    starkReceiptHash?: string;
    starkAttestation?: string;
    starkProverHost?: string;
  };

  const unionId = typeof body.unionId === "string" ? body.unionId.trim() : "";
  const ag = ensureAgenticState(store);
  if (!unionId || !ag.unionCatalog[unionId]) {
    return { ok: false, status: 404, error: `Data Union "${unionId}" not found` };
  }
  if (!body.journal || typeof body.journal !== "object") {
    return { ok: false, status: 400, error: "journal object is required" };
  }
  if (body.journal.piiFields !== 0) {
    return { ok: false, status: 400, code: "pii_forbidden", error: "journal.piiFields must equal 0" };
  }
  if (body.journal.unionId && body.journal.unionId !== unionId) {
    return { ok: false, status: 400, code: "journal_mismatch", error: "journal.unionId must match unionId" };
  }

  const expectedImageId = resolvePinnedImageId();
  if (typeof body.imageId !== "string" || !body.imageId.trim()) {
    return {
      ok: false,
      status: 400,
      code: "image_id_required",
      error: `imageId is required and must match pinned FTDP RISC Zero guest imageId "${expectedImageId}"`,
    };
  }
  const imageId = body.imageId.trim().toLowerCase();
  if (imageId !== expectedImageId.toLowerCase()) {
    return {
      ok: false,
      status: 400,
      code: "image_id_mismatch",
      error: `imageId "${imageId}" does not match pinned FTDP RISC Zero guest imageId "${expectedImageId}"`,
    };
  }

  const liveRevocationRoot = getConsentRevocationSummary(store).consentRevocationRoot.toLowerCase();
  const checkRevocationRootMatch = (val: unknown, label: string) => {
    if (val === undefined) return null;
    if (typeof val !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(val.trim())) {
      return {
        ok: false as const,
        status: 400,
        code: "invalid_revocation_root",
        error: `${label} must be a 32-byte 0x-prefixed hex digest`,
      };
    }
    if (val.trim().toLowerCase() !== liveRevocationRoot) {
      return {
        ok: false as const,
        status: 400,
        code: "revocation_root_mismatch",
        error: `${label} does not match live consentRevocationRoot`,
      };
    }
    return null;
  };

  let journalBytes: Buffer;
  let boundJournal: StoredRisc0Receipt["journal"];
  const bodyJournalRecord = body.journal as Record<string, unknown>;
  if (typeof body.journalHex === "string" && body.journalHex.trim()) {
    const cleanHex = body.journalHex.trim();
    if (!/^0x(?:[0-9a-fA-F]{2})+$/.test(cleanHex)) {
      return { ok: false, status: 400, code: "invalid_journal_hex", error: "journalHex must be valid even-length 0x hex" };
    }
    journalBytes = Buffer.from(cleanHex.slice(2), "hex");
    // Support both raw committed `receipt.journal.bytes` (`journalHex`) + companion `journalJsonHex`
    // from zk/risc0-union-prover and legacy JSON-encoded `journalHex`.
    let jsonToDecode = journalBytes;
    if (typeof body.journalJsonHex === "string" && body.journalJsonHex.trim()) {
      const cleanJsonHex = body.journalJsonHex.trim();
      if (!/^0x(?:[0-9a-fA-F]{2})+$/.test(cleanJsonHex)) {
        return {
          ok: false,
          status: 400,
          code: "invalid_journal_hex",
          error: "journalJsonHex must be valid even-length 0x hex",
        };
      }
      jsonToDecode = Buffer.from(cleanJsonHex.slice(2), "hex");
    }
    // Strictly bind decoded journal JSON contents to unionId, piiFields === 0, AND stored.journal (prevent metadata spoofing)
    try {
      const decoded = JSON.parse(jsonToDecode.toString("utf8")) as Record<string, unknown>;
      if (decoded.piiFields !== 0) {
        return { ok: false, status: 400, code: "pii_forbidden", error: "Decoded journalHex violates piiFields === 0" };
      }
      if (typeof decoded.unionId !== "string" || decoded.unionId !== unionId) {
        return {
          ok: false,
          status: 400,
          code: "journal_mismatch",
          error: "Decoded journalHex must include unionId matching request unionId",
        };
      }
      for (const field of [
        "consentRoot",
        "schemaHash",
        "recordsRoot",
        "shareWeightsRoot",
        "revocationRoot",
        "consentRevocationRoot",
        "totalShareUnits",
      ] as const) {
        const bodyVal = bodyJournalRecord[field];
        const decVal = decoded[field];
        if (bodyVal !== undefined && decVal !== undefined && String(bodyVal).toLowerCase() !== String(decVal).toLowerCase()) {
          return {
            ok: false,
            status: 400,
            code: "journal_mismatch",
            error: `body.journal.${field} does not match decoded journalHex`,
          };
        }
      }
      // Cross-check Rust guest `revocationRoot` vs node `consentRevocationRoot` and live revocation root
      const decRevRoot = typeof decoded.revocationRoot === "string" ? decoded.revocationRoot.trim() : undefined;
      const decConsentRevRoot =
        typeof decoded.consentRevocationRoot === "string" ? decoded.consentRevocationRoot.trim() : undefined;
      const bodyRevRoot = typeof bodyJournalRecord.revocationRoot === "string" ? bodyJournalRecord.revocationRoot.trim() : undefined;
      const bodyConsentRevRoot =
        typeof bodyJournalRecord.consentRevocationRoot === "string" ? bodyJournalRecord.consentRevocationRoot.trim() : undefined;
      if (decRevRoot && decConsentRevRoot && decRevRoot.toLowerCase() !== decConsentRevRoot.toLowerCase()) {
        return {
          ok: false,
          status: 400,
          code: "journal_mismatch",
          error: "decoded journalHex revocationRoot does not match consentRevocationRoot",
        };
      }
      if (bodyRevRoot && bodyConsentRevRoot && bodyRevRoot.toLowerCase() !== bodyConsentRevRoot.toLowerCase()) {
        return {
          ok: false,
          status: 400,
          code: "journal_mismatch",
          error: "body.journal.revocationRoot does not match body.journal.consentRevocationRoot",
        };
      }
      const effectiveRevErr =
        checkRevocationRootMatch(decoded.revocationRoot, "journalHex.revocationRoot") ||
        checkRevocationRootMatch(decoded.consentRevocationRoot, "journalHex.consentRevocationRoot") ||
        checkRevocationRootMatch(bodyJournalRecord.revocationRoot, "body.journal.revocationRoot") ||
        checkRevocationRootMatch(bodyJournalRecord.consentRevocationRoot, "body.journal.consentRevocationRoot");
      if (effectiveRevErr) return effectiveRevErr;

      const boundRevRoot = decRevRoot || bodyRevRoot || decConsentRevRoot || bodyConsentRevRoot;
      const boundConsentRevRoot = decConsentRevRoot || decRevRoot || bodyConsentRevRoot || bodyRevRoot;
      const boundRecordsRoot =
        typeof decoded.recordsRoot === "string"
          ? decoded.recordsRoot
          : typeof bodyJournalRecord.recordsRoot === "string"
            ? bodyJournalRecord.recordsRoot
            : undefined;
      const boundTotalShareUnits =
        typeof decoded.totalShareUnits === "number" && Number.isFinite(decoded.totalShareUnits)
          ? decoded.totalShareUnits
          : typeof bodyJournalRecord.totalShareUnits === "number" && Number.isFinite(bodyJournalRecord.totalShareUnits)
            ? bodyJournalRecord.totalShareUnits
            : undefined;

      boundJournal = {
        version: "FTDP_RISC0_V1",
        unionId,
        epochId: typeof decoded.epochId === "number" ? decoded.epochId : body.journal.epochId || 1,
        consentRoot: typeof decoded.consentRoot === "string" ? decoded.consentRoot : body.journal.consentRoot,
        schemaHash: typeof decoded.schemaHash === "string" ? decoded.schemaHash : body.journal.schemaHash,
        ...(boundRecordsRoot !== undefined ? { recordsRoot: boundRecordsRoot } : {}),
        shareWeightsRoot:
          typeof decoded.shareWeightsRoot === "string" ? decoded.shareWeightsRoot : body.journal.shareWeightsRoot,
        ...(boundRevRoot !== undefined ? { revocationRoot: boundRevRoot } : {}),
        ...(boundConsentRevRoot !== undefined ? { consentRevocationRoot: boundConsentRevRoot } : {}),
        ...(typeof decoded.revokedExcludedCount === "number"
          ? { revokedExcludedCount: decoded.revokedExcludedCount }
          : {}),
        totalRecords:
          typeof decoded.totalRecords === "number"
            ? decoded.totalRecords
            : typeof decoded.signalCount === "number"
              ? decoded.signalCount
              : body.journal.totalRecords,
        contributorCount:
          typeof decoded.contributorCount === "number" ? decoded.contributorCount : body.journal.contributorCount,
        ...(boundTotalShareUnits !== undefined ? { totalShareUnits: boundTotalShareUnits } : {}),
        piiFields: 0,
      };
    } catch {
      return {
        ok: false,
        status: 400,
        code: "invalid_journal_hex",
        error: "journalHex must decode to valid canonical FTDP_RISC0_V1 JSON journal matching body.journal",
      };
    }
  } else {
    const bodyRevRoot = typeof bodyJournalRecord.revocationRoot === "string" ? bodyJournalRecord.revocationRoot.trim() : undefined;
    const bodyConsentRevRoot =
      typeof bodyJournalRecord.consentRevocationRoot === "string" ? bodyJournalRecord.consentRevocationRoot.trim() : undefined;
    if (bodyRevRoot && bodyConsentRevRoot && bodyRevRoot.toLowerCase() !== bodyConsentRevRoot.toLowerCase()) {
      return {
        ok: false,
        status: 400,
        code: "journal_mismatch",
        error: "body.journal.revocationRoot does not match body.journal.consentRevocationRoot",
      };
    }
    const revErr =
      checkRevocationRootMatch(bodyJournalRecord.revocationRoot, "body.journal.revocationRoot") ||
      checkRevocationRootMatch(bodyJournalRecord.consentRevocationRoot, "body.journal.consentRevocationRoot");
    if (revErr) return revErr;

    journalBytes = Buffer.from(JSON.stringify(body.journal), "utf8");
    const boundRevRoot = bodyRevRoot || bodyConsentRevRoot;
    boundJournal = {
      ...body.journal,
      version: "FTDP_RISC0_V1",
      unionId,
      ...(boundRevRoot !== undefined ? { revocationRoot: boundRevRoot, consentRevocationRoot: boundRevRoot } : {}),
      ...(typeof bodyJournalRecord.recordsRoot === "string" ? { recordsRoot: bodyJournalRecord.recordsRoot } : {}),
      ...(typeof bodyJournalRecord.totalShareUnits === "number" && Number.isFinite(bodyJournalRecord.totalShareUnits)
        ? { totalShareUnits: bodyJournalRecord.totalShareUnits }
        : {}),
      piiFields: 0,
    };
  }
  const journalDigest = `0x${crypto.createHash("sha256").update(journalBytes).digest("hex")}`;
  const claim = computeRisc0ReceiptClaim({ imageId, journalDigest });

  const trustedKp = getFtdpGroth16Keypair();
  const hasGroth16 = Boolean(body.groth16Proof);

  // If caller supplied verifyingKey, it MUST exactly match the server's pinned VK (never accept attacker VKs!)
  if (body.verifyingKey && JSON.stringify(body.verifyingKey) !== JSON.stringify(trustedKp.vk)) {
    return {
      ok: false,
      status: 400,
      code: "untrusted_verifying_key",
      error: "Supplied verifyingKey does not match the server's pinned BLS12-381 Groth16 verifying key",
    };
  }

  // Require cryptographic HMAC worker attestation for STARK receipts — never trust bare starkVerified: true flag
  let hasVerifiedStark = false;
  if (body.starkVerified === true) {
    const hashRaw = typeof body.starkReceiptHash === "string" ? body.starkReceiptHash.trim().toLowerCase() : "";
    const attestRaw = typeof body.starkAttestation === "string" ? body.starkAttestation.trim().toLowerCase() : "";
    if (!/^0x[0-9a-f]{64}$/.test(hashRaw)) {
      return {
        ok: false,
        status: 400,
        code: "invalid_stark_receipt",
        error: "Valid 32-byte 0x-prefixed starkReceiptHash is required",
      };
    }
    const secret = (starkWorkerSecret || process.env.FTDP_ZK_WORKER_SECRET || "").trim();
    if (!secret || !/^[0-9a-f]{64}$/.test(attestRaw)) {
      return {
        ok: false,
        status: 400,
        code: "unverified_stark_flag",
        error: "STARK receipt requires a valid HMAC-SHA256 starkAttestation signed with FTDP_ZK_WORKER_SECRET",
      };
    }
    const expectedAttest = computeStarkWorkerAttestation({
      unionId,
      claimDigest: claim.claimDigest,
      starkReceiptHash: hashRaw,
      secret,
    });
    const aBuf = Buffer.from(attestRaw, "hex");
    const eBuf = Buffer.from(expectedAttest, "hex");
    if (aBuf.length !== eBuf.length || !crypto.timingSafeEqual(aBuf, eBuf)) {
      return {
        ok: false,
        status: 400,
        code: "invalid_stark_attestation",
        error: "STARK worker cryptographic attestation mismatch",
      };
    }
    hasVerifiedStark = true;
  }

  if (!hasGroth16 && !hasVerifiedStark) {
    return {
      ok: false,
      status: 400,
      code: "missing_groth16_proof",
      error:
        "Provide either a valid groth16Proof verified under the pinned VK or an HMAC-attested RISC Zero STARK receipt",
    };
  }

  let groth16Verified = false;
  let groth16PublicInputs: string[] | undefined;
  if (hasGroth16) {
    // Derive publicInputs strictly from the server-recomputed RISC Zero ReceiptClaim
    const R = bls12_381.fields.Fr.ORDER;
    const c0 = BigInt(claim.splitClaim[0]) % R;
    const c1 = BigInt(claim.splitClaim[1]) % R;
    const claimProd = (c0 * c1) % R;
    const expectedPubInputs = [c0, c1, claimProd];

    if (Array.isArray(body.publicInputs) && body.publicInputs.length > 0) {
      if (body.publicInputs.length !== expectedPubInputs.length) {
        return {
          ok: false,
          status: 400,
          code: "public_inputs_mismatch",
          error: "publicInputs length does not match pinned circuit (expected 3)",
        };
      }
      for (let i = 0; i < expectedPubInputs.length; i++) {
        let parsedInput: bigint;
        try {
          parsedInput = BigInt(body.publicInputs[i]);
        } catch {
          return { ok: false, status: 400, code: "public_inputs_mismatch", error: "Malformed publicInputs scalar" };
        }
        if (parsedInput !== expectedPubInputs[i]) {
          return {
            ok: false,
            status: 400,
            code: "public_inputs_mismatch",
            error: `publicInputs[${i}] does not match server-recomputed RISC Zero ReceiptClaim`,
          };
        }
      }
    }

    const pairingCheck = verifyGroth16PairingProof({
      vk: trustedKp.vk,
      proof: body.groth16Proof!,
      publicInputs: expectedPubInputs,
    });
    if (!pairingCheck.valid) {
      return {
        ok: false,
        status: 400,
        code: "invalid_groth16_proof",
        error: pairingCheck.reason || "Groth16 proof verification failed",
      };
    }
    groth16Verified = true;
    groth16PublicInputs = expectedPubInputs.map((v) => `0x${v.toString(16)}`);
  }

  const existing = ag.zkReceipts?.[unionId];
  const mergedGroth16 = groth16Verified || Boolean(existing?.groth16Verified && existing.claimDigest === claim.claimDigest);
  const mergedStark = hasVerifiedStark || Boolean(existing?.starkVerified && existing.claimDigest === claim.claimDigest);
  const proofMode: StoredRisc0Receipt["proofMode"] =
    mergedGroth16 && mergedStark
      ? "hybrid-risc0-stark+groth16"
      : mergedGroth16
        ? "risc0-groth16-verified"
        : "risc0-stark-verified";

  const stored: StoredRisc0Receipt = {
    unionId,
    epochId: typeof body.epochId === "number" ? body.epochId : body.journal.epochId || 1,
    imageId: claim.imageId,
    journalDigest: claim.journalDigest,
    outputDigest: claim.outputDigest,
    claimDigest: claim.claimDigest,
    splitClaim: claim.splitClaim,
    proofMode,
    srsMode: trustedKp.srsMode,
    soundness: trustedKp.soundness,
    groth16Verified: mergedGroth16,
    ...(groth16Verified
      ? { groth16Proof: body.groth16Proof, groth16PublicInputs }
      : existing?.groth16Proof && existing.claimDigest === claim.claimDigest
        ? {
            groth16Proof: existing.groth16Proof,
            groth16PublicInputs: existing.groth16PublicInputs,
            proofBytesHex: existing.proofBytesHex,
            proofByteLength: existing.proofByteLength,
          }
        : {}),
    ...(mergedStark
      ? {
          starkVerified: true,
          starkReceiptHash: hasVerifiedStark ? body.starkReceiptHash!.trim().toLowerCase() : existing?.starkReceiptHash,
          starkProverHost:
            typeof body.starkProverHost === "string"
              ? body.starkProverHost.trim().slice(0, 80)
              : existing?.starkProverHost || "railway-risc0-stark-worker",
        }
      : {}),
    sealPrefix: mergedGroth16 ? RISC0_GROTH16_SELECTOR : undefined,
    journal: boundJournal,
    verifiedAt: nowSec,
  };

  if (!ag.zkReceipts) ag.zkReceipts = {};
  ag.zkReceipts[unionId] = stored;
  store.persist();

  return { ok: true, status: 201, receipt: stored };
}

const ALLOWED_REPLICA_CONSENSUS = new Set([
  "single-node",
  "multi-replica-consensus",
  "equivocation-alert",
]);

const ALLOWED_ATTEST_KEYS = new Set([
  "nodeId",
  "payoutWallet",
  "payoutRail",
  "verifiedNetworkDigest",
  "unionsVerified",
  "zeroPiiVerified",
  "schemaIntegrityVerified",
  "groth16PairingVerifiedCount",
  "solanaRpcVerified",
  "solanaAnchorVerified",
  "arweaveReceiptVerified",
  "replicaConsensus",
  "pairingLatencyMs",
  "latencyMs",
  "extensionVersion",
  "signature",
  "attestationSignature",
]);

/**
 * Validates and records a Browser Light Verification Node integrity attestation (`POST /v1/passport/attest`).
 * Verifies the contributor actually recomputed the live cryptographic `networkDigest` and awards
 * +25 Bonus USDC Share Units per 10-minute verification window.
 */
export function recordLightNodeAttestation(params: {
  store: FtdpStore;
  rawBody: unknown;
  nowSec: number;
}):
  | {
      ok: true;
      status: 201;
      payload: {
        accepted: true;
        attestationId: string;
        bonusShareUnits: number;
        networkDigest: string;
        unionsVerified: number;
        stats: PassportStatsView;
        networkHealth: LightNodeNetworkHealthView;
      };
    }
  | {
      ok: false;
      status: number;
      payload: Record<string, unknown>;
    } {
  const { store, rawBody, nowSec } = params;
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return { ok: false, status: 400, payload: { error: "invalid_attestation", message: "Attestation must be a JSON object" } };
  }
  const obj = rawBody as Record<string, unknown>;

  for (const key of Object.keys(obj)) {
    if (!ALLOWED_ATTEST_KEYS.has(key)) {
      return {
        ok: false,
        status: 400,
        payload: { error: "pii_forbidden", message: `Field "${key}" is prohibited on Light Node attestations` },
      };
    }
  }
  const piiHit = scanForRawPii(obj, "attest", 0, ALLOWED_ATTEST_KEYS);
  if (piiHit) {
    return { ok: false, status: 400, payload: { error: "pii_forbidden", message: piiHit.reason } };
  }

  const payoutRail: UsdcPayoutRail = obj.payoutRail === "ethereum-usdc" ? "ethereum-usdc" : "solana-usdc";
  const nodeIdRaw = typeof obj.nodeId === "string" ? obj.nodeId.trim().toLowerCase() : "";
  const payoutWallet = typeof obj.payoutWallet === "string" ? obj.payoutWallet.trim() : "";
  const isPureB2bNode = !payoutWallet;

  if (isPureB2bNode) {
    if (!nodeIdRaw || !NODE_ID_RE.test(nodeIdRaw)) {
      return {
        ok: false,
        status: 400,
        payload: { error: "invalid_wallet", message: "Valid anonymous nodeId (node_<hex>) or payoutWallet is required" },
      };
    }
  } else {
    if (!isValidPayoutWallet(payoutRail, payoutWallet)) {
      return {
        ok: false,
        status: 400,
        payload: { error: "invalid_wallet", message: `Valid ${payoutRail} payoutWallet is required` },
      };
    }
    if (payoutRail === "solana-usdc" && !isClaimableSolanaWallet(payoutWallet)) {
      return {
        ok: false,
        status: 400,
        payload: { error: "invalid_wallet", message: "payoutWallet cannot be a known Solana program ID" },
      };
    }
  }

  if (obj.zeroPiiVerified !== true || obj.schemaIntegrityVerified !== true) {
    return {
      ok: false,
      status: 400,
      payload: {
        error: "integrity_check_failed",
        message: "Both zeroPiiVerified and schemaIntegrityVerified must be true",
      },
    };
  }
  if (obj.replicaConsensus !== undefined) {
    if (typeof obj.replicaConsensus !== "string" || !ALLOWED_REPLICA_CONSENSUS.has(obj.replicaConsensus)) {
      return {
        ok: false,
        status: 400,
        payload: {
          error: "invalid_replica_consensus",
          message: "replicaConsensus must be one of: single-node, multi-replica-consensus, equivocation-alert",
        },
      };
    }
  }

  const providedDigest = typeof obj.verifiedNetworkDigest === "string" ? obj.verifiedNetworkDigest.trim().toLowerCase() : "";
  const liveBundle = buildLightNodeWitnessBundle(store, nowSec);
  if (!providedDigest || providedDigest !== liveBundle.networkDigest.toLowerCase()) {
    return {
      ok: false,
      status: 400,
      payload: {
        error: "digest_mismatch",
        message: "verifiedNetworkDigest does not match the current live Data Union Merkle & schema digest",
        expectedDigest: liveBundle.networkDigest,
      },
    };
  }

  const ag = ensureAgenticState(store);
  if (!ag.passportContributors) ag.passportContributors = {};
  if (!ag.lightNodeNetwork) {
    ag.lightNodeNetwork = { totalAttestations: 0, witnessLastSeen: {} };
  }

  const walletKey = (payoutWallet || nodeIdRaw).toLowerCase();
  const contributorIdHash = `0x${crypto
    .createHash("sha256")
    .update(`ftdp:passport:${walletKey}`)
    .digest("hex")}`;

  const existing = ag.passportContributors[walletKey] || {
    payoutWallet: payoutWallet || nodeIdRaw,
    payoutRail,
    contributorIdHash,
    signalsContributed: 0,
    shareUnits: 0,
    witnessAttestations: 0,
    witnessBonusShares: 0,
    topics: {},
    unionIds: [DEFAULT_PASSPORT_UNION_ID],
    firstSeenAt: nowSec,
    lastSignalAt: nowSec,
  };

  if (existing.lastAttestedAt && nowSec - existing.lastAttestedAt < LIGHT_NODE_COOLDOWN_SEC) {
    const retryAfterSec = LIGHT_NODE_COOLDOWN_SEC - (nowSec - existing.lastAttestedAt);
    return {
      ok: false,
      status: 429,
      payload: {
        error: "attestation_cooldown",
        message: `Light Node already attested recently; next verification window in ${retryAfterSec}s`,
        retryAfterSec,
      },
    };
  }

  // Require cryptographic Ed25519 (Solana) or EIP-191 (EVM) wallet signature to earn +25 attestation bonus shares
  let walletSigVerified = false;
  if (!isPureB2bNode) {
    const rawSig =
      typeof obj.attestationSignature === "string"
        ? obj.attestationSignature.trim()
        : typeof obj.signature === "string"
          ? obj.signature.trim()
          : "";
    if (rawSig) {
      const attestMsg = `ftdp:attest:v1|wallet=${payoutWallet}|digest=${providedDigest}`;
      if (payoutRail === "solana-usdc") {
        walletSigVerified = verifySolanaEd25519Signature({
          pubkeyBase58: payoutWallet,
          message: attestMsg,
          signatureBase58: rawSig,
        });
      } else {
        try {
          const recovered = ethers.verifyMessage(attestMsg, rawSig);
          walletSigVerified = recovered.toLowerCase() === payoutWallet.toLowerCase();
        } catch {
          walletSigVerified = false;
        }
      }
    }
  }
  const awardedShares = !isPureB2bNode && walletSigVerified ? LIGHT_NODE_BONUS_SHARES : 0;
  existing.payoutWallet = payoutWallet || nodeIdRaw;
  existing.payoutRail = payoutRail;
  existing.witnessAttestations = (existing.witnessAttestations || 0) + 1;
  existing.witnessBonusShares = (existing.witnessBonusShares || 0) + awardedShares;
  existing.shareUnits += awardedShares;
  existing.lastAttestedAt = nowSec;
  if (!existing.unionIds.includes(DEFAULT_PASSPORT_UNION_ID)) {
    existing.unionIds.push(DEFAULT_PASSPORT_UNION_ID);
  }
  if (!ensurePassportContributorCapacity(ag.passportContributors, walletKey, awardedShares)) {
    return {
      ok: false,
      status: 429,
      payload: {
        error: "contributor_capacity_reached",
        message: "Passport contributor registry is temporarily at capacity",
      },
    };
  }
  ag.passportContributors[walletKey] = existing;

  ag.lightNodeNetwork.totalAttestations += 1;
  // Self-reported client verification telemetry (not server-challenged proofs)
  if (typeof obj.groth16PairingVerifiedCount === "number" && obj.groth16PairingVerifiedCount > 0) {
    ag.lightNodeNetwork.groth16PairingVerifiedAttestations =
      (ag.lightNodeNetwork.groth16PairingVerifiedAttestations || 0) + 1;
  }
  if (obj.solanaRpcVerified === true) {
    ag.lightNodeNetwork.solanaRpcVerifiedAttestations =
      (ag.lightNodeNetwork.solanaRpcVerifiedAttestations || 0) + 1;
  }
  if (obj.arweaveReceiptVerified === true) {
    ag.lightNodeNetwork.arweaveReceiptVerifiedAttestations =
      (ag.lightNodeNetwork.arweaveReceiptVerifiedAttestations || 0) + 1;
  }
  const isNewWitness = !(contributorIdHash in ag.lightNodeNetwork.witnessLastSeen);
  ag.lightNodeNetwork.totalUniqueLightNodesEver = Math.max(
    ag.lightNodeNetwork.totalUniqueLightNodesEver || 0,
    Object.keys(ag.lightNodeNetwork.witnessLastSeen).length
  );
  ag.lightNodeNetwork.witnessLastSeen[contributorIdHash] = nowSec;
  if (isNewWitness) {
    ag.lightNodeNetwork.totalUniqueLightNodesEver += 1;
  }
  recordExtensionVersionCount(ag.lightNodeNetwork, obj.extensionVersion);
  const witnessKeys = Object.keys(ag.lightNodeNetwork.witnessLastSeen);
  if (witnessKeys.length > 10_000) {
    const sortedW = witnessKeys.sort(
      (a, b) => (ag.lightNodeNetwork!.witnessLastSeen[a] || 0) - (ag.lightNodeNetwork!.witnessLastSeen[b] || 0)
    );
    for (let i = 0; i < sortedW.length - 10_000; i++) {
      delete ag.lightNodeNetwork.witnessLastSeen[sortedW[i]];
    }
  }
  ag.lightNodeNetwork.latestNetworkDigest = liveBundle.networkDigest;
  ag.lightNodeNetwork.lastAttestedAt = nowSec;

  store.persist();

  const attestationId = `att_${crypto.randomBytes(8).toString("hex")}`;
  return {
    ok: true,
    status: 201,
    payload: {
      accepted: true,
      attestationId,
      bonusShareUnits: awardedShares,
      networkDigest: liveBundle.networkDigest,
      unionsVerified: liveBundle.unionCount,
      stats: buildPassportContributorStats(store, existing.payoutWallet),
      networkHealth: buildLightNodeNetworkHealth(store, nowSec),
    },
  };
}

const ALLOWED_BATCH_KEYS = new Set([
  "nodeId",
  "unionId",
  "unionIds",
  "items",
  "batchCommitment",
  "consentGranted",
  "piiFields",
  "extensionVersion",
  "privacyMode",
  "edgeEpsilon",
  "region",
]);

const VALID_BATCH_PRIVACY_MODES = new Set(["edge-ldp-krr", "standard"]);

const ALLOWED_BATCH_ITEM_KEYS = new Set([
  "topic",
  "count",
  "intentChannel",
  "intentStage",
  "region",
]);

/**
 * Edge-Aggregated Zero-PII Intent Batch Rollup (`POST /v1/passport/batch-signals`).
 * Offloads aggregation to user browsers: instead of 1 HTTP request per page visit,
 * each Living History App node aggregates counts locally every 15m and sends 1 compact batch
 * (0 bytes raw URLs/queries/PII, 100% USDC routed to verified B2B websites).
 */
export function ingestPassportBatchSignals(params: {
  store: FtdpStore;
  sybilLimiter: PublisherSybilLimiter;
  rawBody: unknown;
  nowSec: number;
  clientIp?: string;
}): { ok: boolean; status: number; payload: Record<string, unknown> } {
  const { store, sybilLimiter, rawBody, nowSec, clientIp } = params;
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return { ok: false, status: 400, payload: { error: "invalid_batch", message: "Batch payload must be a JSON object" } };
  }
  const obj = rawBody as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!ALLOWED_BATCH_KEYS.has(key)) {
      return {
        ok: false,
        status: 400,
        payload: {
          error: "pii_forbidden",
          field: key,
          message: `pii_forbidden: unrecognized field "${key}" rejected on batch-signals endpoint`,
        },
      };
    }
  }
  if (obj.consentGranted !== true || obj.piiFields !== 0) {
    return {
      ok: false,
      status: 400,
      payload: { error: "pii_forbidden", message: "consentGranted=true and piiFields=0 are mandatory" },
    };
  }
  const privacyModeRaw = typeof obj.privacyMode === "string" ? obj.privacyMode.trim() : "standard";
  if (!VALID_BATCH_PRIVACY_MODES.has(privacyModeRaw)) {
    return {
      ok: false,
      status: 400,
      payload: { error: "invalid_privacy_mode", message: 'privacyMode must be "edge-ldp-krr" or "standard"' },
    };
  }
  let edgeEpsilon: number | undefined;
  if (obj.edgeEpsilon !== undefined) {
    const parsedEps = Number(obj.edgeEpsilon);
    if (!Number.isFinite(parsedEps) || parsedEps < 0.5 || parsedEps > 10) {
      return {
        ok: false,
        status: 400,
        payload: { error: "invalid_edge_epsilon", message: "edgeEpsilon must be between 0.5 and 10" },
      };
    }
    edgeEpsilon = parsedEps;
  }
  const nodeId = typeof obj.nodeId === "string" ? obj.nodeId.trim().toLowerCase() : "";
  if (!NODE_ID_RE.test(nodeId)) {
    return { ok: false, status: 400, payload: { error: "invalid_node_id", message: "Valid nodeId (node_<hex>) is required" } };
  }
  const items = Array.isArray(obj.items) ? obj.items.slice(0, 30) : [];
  if (items.length === 0) {
    return { ok: false, status: 400, payload: { error: "empty_batch", message: "At least one rolled-up intent item is required" } };
  }

  const piiHit = scanForRawPii(obj, "batch", 0, new Set([...ALLOWED_BATCH_KEYS, ...ALLOWED_BATCH_ITEM_KEYS]));
  if (piiHit) {
    return { ok: false, status: 400, payload: { error: "pii_forbidden", message: `${piiHit.reason} in ${piiHit.field}` } };
  }

  const hasMultiUnions = Array.isArray(obj.unionIds) && obj.unionIds.length > 0;
  const rawUnionIds = hasMultiUnions
    ? Array.from(
        new Set(
          (obj.unionIds as unknown[])
            .filter((u): u is string => typeof u === "string" && u.trim().length > 0)
            .map((u) => u.trim())
        )
      ).slice(0, 12)
    : [];
  const reqUnionId =
    typeof obj.unionId === "string" && obj.unionId.trim()
      ? obj.unionId.trim()
      : rawUnionIds[0] || DEFAULT_PASSPORT_UNION_ID;

  const batchRegionNorm = normalizeRegionCohort(obj.region);
  if (batchRegionNorm === null) {
    return {
      ok: false,
      status: 400,
      payload: {
        error: "pii_forbidden",
        field: "region",
        message: "region must be a coarse ISO-2 country or state/timezone cohort (e.g. US, US-CA, US-ET)",
      },
    };
  }
  const hasBatchRegion = typeof batchRegionNorm === "string";

  // Verify optional client-computed SHA-256 batch commitment (proving integrity of edge rollup)
  let commitmentVerified = false;
  if (typeof obj.batchCommitment === "string" && obj.batchCommitment.trim()) {
    const provided = obj.batchCommitment.trim().toLowerCase();
    const commitmentPayload = hasMultiUnions
      ? JSON.stringify({ nodeId, unionIds: rawUnionIds, ...(hasBatchRegion ? { region: batchRegionNorm } : {}), items })
      : JSON.stringify({ nodeId, unionId: reqUnionId, ...(hasBatchRegion ? { region: batchRegionNorm } : {}), items });
    const expected = `0x${crypto.createHash("sha256").update(commitmentPayload, "utf8").digest("hex")}`;
    if (provided !== expected) {
      return {
        ok: false,
        status: 400,
        payload: {
          error: "commitment_mismatch",
          message: "Client-side batchCommitment SHA-256 hash does not match rolled-up items",
        },
      };
    }
    commitmentVerified = true;
  }

  const ag = ensureAgenticState(store);
  const targetProfiles = Array.from(
    new Map(
      (hasMultiUnions ? rawUnionIds : [reqUnionId])
        .map((id) => ag.unionCatalog[resolveCanonicalUnionId(id)])
        .filter((p): p is NonNullable<typeof p> => Boolean(p))
        .map((p) => [p.id, p])
    ).values()
  );

  if (targetProfiles.length === 0) {
    const fallback = ag.unionCatalog[DEFAULT_PASSPORT_UNION_ID] || Object.values(ag.unionCatalog)[0];
    if (!fallback) {
      return { ok: false, status: 404, payload: { error: "union_not_found", message: "Target Data Union not found" } };
    }
    targetProfiles.push(fallback);
  }

  // Validate every rolled-up item strictly BEFORE charging rate limits or mutating any Data Union
  const validatedItems: Array<{ topic: string; count: number; engagementBucket: string; region?: string }> = [];
  for (const rawItem of items) {
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
      return {
        ok: false,
        status: 400,
        payload: { error: "invalid_batch", message: "Each batch item must be a JSON object" },
      };
    }
    const it = rawItem as Record<string, unknown>;
    for (const ik of Object.keys(it)) {
      if (!ALLOWED_BATCH_ITEM_KEYS.has(ik)) {
        return {
          ok: false,
          status: 400,
          payload: {
            error: "pii_forbidden",
            field: `items.${ik}`,
            message: `pii_forbidden: unrecognized field "${ik}" inside batch item`,
          },
        };
      }
    }
    const itemRegionNorm = normalizeRegionCohort(it.region);
    if (itemRegionNorm === null) {
      return {
        ok: false,
        status: 400,
        payload: {
          error: "pii_forbidden",
          field: "items.region",
          message: "item.region must be a coarse ISO-2 country or state/timezone cohort (e.g. US, US-CA, US-ET)",
        },
      };
    }
    const topic = typeof it.topic === "string" ? it.topic.trim().toLowerCase() : "";
    if (!topic || URL_OR_DOMAIN_RE.test(topic) || !TOPIC_SLUG_RE.test(topic)) {
      return {
        ok: false,
        status: 400,
        payload: { error: "pii_forbidden", message: `Invalid or non-coarse topic "${topic}" in edge rollup batch` },
      };
    }
    const count = Math.max(1, Math.min(25, Math.floor(Number(it.count || 1))));
    const channel = typeof it.intentChannel === "string" && VALID_INTENT_CHANNELS.has(it.intentChannel) ? it.intentChannel : "web";
    const stage = typeof it.intentStage === "string" && INTENT_STAGE_RE.test(it.intentStage) ? it.intentStage : "open-web";
    const engagementBucket = channel !== "web" ? `${channel}:${stage}` : "edge_rollup";
    const resolvedRegion = itemRegionNorm ?? batchRegionNorm;
    validatedItems.push({ topic, count, engagementBucket, ...(resolvedRegion ? { region: resolvedRegion } : {}) });
  }

  let totalWeightPerUnion = 0;
  for (const it of validatedItems) {
    totalWeightPerUnion += it.count;
  }

  const primaryProfile = targetProfiles[0];
  const contributorIdHash = `0x${crypto.createHash("sha256").update(`ftdp:passport:${nodeId}`).digest("hex")}`;
  const anonymousPublisherSlug = `b2b-node:${contributorIdHash.slice(2, 18)}`;

  // Charge Sybil rate cap proportionally per target union (prevents farming weight via batching across unions)
  for (const profile of targetProfiles) {
    const cap = sybilLimiter.consume(profile.id, anonymousPublisherSlug, nowSec * 1000, totalWeightPerUnion);
    if (!cap.allowed) {
      return {
        ok: false,
        status: 429,
        payload: {
          error: "sybil_rate_cap_exceeded",
          unionId: profile.id,
          message: `Batch rate cap reached for union "${profile.id}"`,
        },
      };
    }
  }

  if (!ag.passportContributors) ag.passportContributors = {};
  const existing = ag.passportContributors[nodeId] || {
    payoutWallet: nodeId,
    payoutRail: "solana-usdc" as UsdcPayoutRail,
    contributorIdHash,
    signalsContributed: 0,
    shareUnits: 0,
    topics: {},
    unionIds: [primaryProfile.id],
    firstSeenAt: nowSec,
    lastSignalAt: nowSec,
  };

  for (const it of validatedItems) {
    existing.topics[it.topic] = (existing.topics[it.topic] || 0) + it.count;
  }

  const sybilGroupHash = computePassportSybilGroupHash(store, clientIp);
  if (!ag.passportContributors) ag.passportContributors = {};
  if (!ensurePassportContributorCapacity(ag.passportContributors, nodeId, 0)) {
    return {
      ok: false,
      status: 429,
      payload: {
        error: "contributor_capacity_reached",
        message: "Passport contributor registry is temporarily at capacity",
      },
    };
  }
  for (const profile of targetProfiles) {
    if (!ag.signals[profile.id]) ag.signals[profile.id] = [];
    if (!ag.publisherSignalCounts[profile.id]) ag.publisherSignalCounts[profile.id] = {};

    for (const it of validatedItems) {
      ag.signals[profile.id].push({
        signalId: `bsig_${crypto.randomBytes(6).toString("hex")}`,
        unionId: profile.id,
        publisherId: anonymousPublisherSlug,
        category: it.topic,
        engagementBucket: it.engagementBucket,
        ...(it.region ? { region: it.region } : {}),
        consentGranted: true,
        piiFields: 0,
        weight: it.count,
        metadata: {
          source: "fair_trade_passport_batch",
          contributorIdHash,
          selfAttested: true,
          ...(sybilGroupHash ? { sybilGroupHash } : {}),
        },
        receivedAt: nowSec,
      });
    }

    capUnionSignals(ag.signals[profile.id], MAX_UNION_SIGNALS);
    ag.publisherSignalCounts[profile.id][anonymousPublisherSlug] =
      (ag.publisherSignalCounts[profile.id][anonymousPublisherSlug] || 0) + totalWeightPerUnion;
    profile.stats.signalCount += totalWeightPerUnion;
    profile.stats.lastSignalAt = nowSec;
    if (!existing.unionIds.includes(profile.id)) existing.unionIds.push(profile.id);
  }

  existing.signalsContributed += totalWeightPerUnion;
  existing.lastSignalAt = nowSec;
  ag.passportContributors[nodeId] = existing;
  if (!ag.lightNodeNetwork) {
    ag.lightNodeNetwork = { totalAttestations: 0, witnessLastSeen: {} };
  }
  ag.lightNodeNetwork.totalBatchUploads = (ag.lightNodeNetwork.totalBatchUploads || 0) + 1;
  recordExtensionVersionCount(ag.lightNodeNetwork, obj.extensionVersion);
  if (privacyModeRaw === "edge-ldp-krr") {
    ag.lightNodeNetwork.edgeDpProtectedBatches = (ag.lightNodeNetwork.edgeDpProtectedBatches || 0) + 1;
  }
  store.persist();

  return {
    ok: true,
    status: 201,
    payload: {
      accepted: true,
      unionId: primaryProfile.id,
      unionIds: targetProfiles.map((p) => p.id),
      acceptedBuckets: validatedItems.length,
      totalSignalsRolledUp: totalWeightPerUnion,
      commitmentVerified,
      privacyMode: privacyModeRaw,
      ...(edgeEpsilon !== undefined ? { edgeEpsilon } : {}),
      piiFields: 0,
      consumerShareUnits: 0,
      b2bPoolAllocationPct: 100,
    },
  };
}
