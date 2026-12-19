import crypto from "crypto";
import { isClaimableSolanaWallet, isValidPayoutWallet, UsdcPayoutRail } from "@ftdp/sdk";
import { FtdpStore } from "../store";
import { ensureAgenticState, PassportContributorRecord } from "./agenticStore";
import { PublisherSybilLimiter, scanForRawPii } from "./piiGuard";

const ALLOWED_PASSPORT_KEYS = new Set([
  "unionId",
  "payoutWallet",
  "payoutRail",
  "topic",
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
const DEFAULT_PASSPORT_UNION_ID = "ftdp-panorama-behavioral-ad-union";
const SHARE_UNITS_PER_SIGNAL = 100;

export interface PassportSignalInput {
  unionId: string;
  payoutWallet: string;
  payoutRail: UsdcPayoutRail;
  topic: string;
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

  // 2. Validate payout rail & wallet (reject executable Solana program IDs)
  const payoutRail: UsdcPayoutRail =
    obj.payoutRail === "ethereum-usdc" ? "ethereum-usdc" : "solana-usdc";
  const payoutWallet = typeof obj.payoutWallet === "string" ? obj.payoutWallet.trim() : "";
  if (!payoutWallet || !isValidPayoutWallet(payoutRail, payoutWallet)) {
    return {
      ok: false,
      code: "invalid_passport_signal",
      field: "payoutWallet",
      error: `Valid ${payoutRail} payoutWallet is required to credit USDC shares`,
    };
  }
  if (payoutRail === "solana-usdc" && !isClaimableSolanaWallet(payoutWallet)) {
    return {
      ok: false,
      code: "invalid_passport_signal",
      field: "payoutWallet",
      error: "payoutWallet cannot be a known Solana program ID; provide a user-owned USDC wallet",
    };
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

  const engagementBucket =
    typeof obj.engagementBucket === "string" && /^[a-z0-9_:-]{2,32}$/.test(obj.engagementBucket.trim().toLowerCase())
      ? obj.engagementBucket.trim().toLowerCase()
      : "active_browse";

  const dwellBucket =
    typeof obj.dwellBucket === "string" && /^(10-30s|30-120s|120s\+|quick_scan)$/i.test(obj.dwellBucket.trim())
      ? obj.dwellBucket.trim().toLowerCase()
      : "30-120s";

  const unionId =
    typeof obj.unionId === "string" && obj.unionId.trim()
      ? obj.unionId.trim()
      : DEFAULT_PASSPORT_UNION_ID;

  return {
    ok: true,
    signal: {
      unionId,
      payoutWallet,
      payoutRail,
      topic: rawTopic,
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
      ...(typeof obj.region === "string" && /^[A-Za-z]{2,8}$/.test(obj.region.trim())
        ? { region: obj.region.trim().toUpperCase() }
        : {}),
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
      (sum, did) => sum + (store.state.anonRecords[did]?.length || 0),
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
    estimatedSharePct: avgSharePct,
    estimatedClaimableUsdc: Number(estimatedClaimableUsdc.toFixed(6)),
    revenueSplit: { contributorsPct: 96.5, protocolPct: 3.5 },
    topTopics,
    enrolledUnions,
    lastSignalAt: rec.lastSignalAt,
    piiFields: 0,
  };
}

export function ingestPassportSignal(params: {
  store: FtdpStore;
  sybilLimiter: PublisherSybilLimiter;
  rawBody: unknown;
  nowSec: number;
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
  const { store, sybilLimiter, rawBody, nowSec } = params;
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
  const profile =
    ag.unionCatalog[sig.unionId] ||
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
  const walletKey = sig.payoutWallet.toLowerCase();
  const contributorIdHash = `0x${crypto
    .createHash("sha256")
    .update(`ftdp:passport:${walletKey}`)
    .digest("hex")}`;
  const anonymousPublisherSlug = `passport:${contributorIdHash.slice(2, 18)}`;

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
      dwellBucket: sig.dwellBucket,
      ...(sig.timeOfDayBucket ? { timeOfDayBucket: sig.timeOfDayBucket } : {}),
      ...(sig.extensionVersion ? { extensionVersion: sig.extensionVersion } : {}),
    },
    receivedAt: nowSec,
  });
  if (ag.signals[targetUnionId].length > 5000) {
    ag.signals[targetUnionId] = ag.signals[targetUnionId].slice(-5000);
  }

  if (!ag.publisherSignalCounts[targetUnionId]) ag.publisherSignalCounts[targetUnionId] = {};
  ag.publisherSignalCounts[targetUnionId][anonymousPublisherSlug] =
    (ag.publisherSignalCounts[targetUnionId][anonymousPublisherSlug] || 0) + 1;

  profile.stats.signalCount += 1;
  profile.stats.lastSignalAt = nowSec;

  if (!ag.passportContributors) ag.passportContributors = {};
  const existing = ag.passportContributors[walletKey] || {
    payoutWallet: sig.payoutWallet,
    payoutRail: sig.payoutRail,
    contributorIdHash,
    signalsContributed: 0,
    shareUnits: 0,
    topics: {},
    unionIds: [],
    firstSeenAt: nowSec,
    lastSignalAt: nowSec,
  };
  existing.payoutWallet = sig.payoutWallet;
  existing.payoutRail = sig.payoutRail;
  existing.signalsContributed += 1;
  existing.shareUnits += SHARE_UNITS_PER_SIGNAL;
  existing.topics[sig.topic] = (existing.topics[sig.topic] || 0) + 1;
  if (!existing.unionIds.includes(targetUnionId)) {
    existing.unionIds.push(targetUnionId);
  }
  existing.lastSignalAt = nowSec;
  ag.passportContributors[walletKey] = existing;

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
      stats: buildPassportContributorStats(store, sig.payoutWallet),
    },
  };
}
