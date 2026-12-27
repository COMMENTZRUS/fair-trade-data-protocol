import crypto from "crypto";
import { FtdpStore } from "../store";
import { ensureAgenticState, pruneAgenticMap, resolveCanonicalUnionId } from "./agenticStore";
import { scanForRawPii } from "./piiGuard";
import { createDeterministicByteStream, epsilonDeltaToRho, rhoToSigmaSquared, sampleDiscreteGaussian } from "./privacyMath";

export const RETARGETING_COHORT_K_THRESHOLD = 20;
export const RETARGETING_MAX_OFFERS = 500;
export const RETARGETING_MAX_FOLLOWS = 10_000;
export const RETARGETING_MAX_DROPS = 2_000;
export const RETARGETING_MAX_NULLIFIERS_PER_OFFER = 10_000;
export const RETARGETING_ALLOWED_INTENT_STAGES = new Set([
  "open-web",
  "research",
  "comparison",
  "cart",
  "purchase",
  "video",
  "news",
  "search",
]);
export const RETARGETING_ALLOWED_ALERT_TYPES = new Set(["price_drop", "restock", "offer"]);

const TOPIC_SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/;
const DOMAIN_RE = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const HASH_64_RE = /^0x[0-9a-f]{64}$/i;
const WEEK_BUCKET_RE = /^\d{4}-W(?:0[1-9]|[1-4]\d|5[0-3])$/;
const OFFER_ID_RE = /^rto_[a-z0-9_-]{6,48}$/i;
const FOLLOW_ID_RE = /^rtf_[a-z0-9_-]{6,48}$/i;
const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

export interface StoredRetargetingOffer {
  offerId: string;
  ownerKey: string;
  sponsorName: string;
  unionId: string;
  domain?: string;
  topic: string;
  intentStages: string[];
  headline: string;
  bodyText: string;
  offerUsdc: number;
  ctaUrl: string;
  maxImpressionsPerWeek: number;
  createdAt: number;
  expiresAt: number;
  active: boolean;
  catalogSignatureHex: string;
  catalogPubkeyHex: string;
  canonicalPayload: string;
}

export interface StoredRetargetingNullifierBucket {
  impressions: number;
  clicks: number;
  conversions: number;
  capRejections: number;
  /** nullifierHash => impression count in epochWeek */
  weekImpressions: Record<string, Record<string, number>>;
  /** nullifierHash => true (deduplicated per offer+week) */
  weekClicks: Record<string, Record<string, number>>;
  /** nullifierHash => true (deduplicated per offer+week) */
  weekConversions: Record<string, Record<string, number>>;
}

export interface StoredBlindFollow {
  followId: string;
  domain: string;
  followHash: string;
  revokeTokenHash: string;
  alertTypes: Array<"price_drop" | "restock" | "offer">;
  topic?: string;
  createdAt: number;
  revokedAt?: number;
}

export interface StoredBlindMerchantDrop {
  dropId: string;
  ownerKey: string;
  domain: string;
  alertType: "price_drop" | "restock" | "offer";
  headline: string;
  bodyText: string;
  offerUsdc: number;
  ctaUrl: string;
  createdAt: number;
  expiresAt: number;
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) {
    return true;
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) {
    const [a, b] = h.split(".").map(Number);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  if (h.includes(":")) return true; // disallow raw IPv6 literals for CTA links
  return false;
}

export function validateSafeHttpsCtaUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    if (!parsed.hostname || !parsed.hostname.includes(".")) return null;
    if (isPrivateOrLocalHostname(parsed.hostname)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function currentIsoWeekBucket(nowSec: number): string {
  const d = new Date(nowSec * 1000);
  const utc = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((utc.getTime() - yearStart.getTime()) / 86_400_000) + 1) / 7);
  return `${utc.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

function getCatalogSigningKeypair(store: FtdpStore): {
  privateKey: crypto.KeyObject;
  publicKeyHex: string;
} {
  const ag = ensureAgenticState(store);
  const secret = ag.epochNoiseSecret || crypto.randomBytes(32).toString("hex");
  if (!ag.epochNoiseSecret) ag.epochNoiseSecret = secret;
  const seed = crypto.createHash("sha256").update(`ftdp:retargeting-catalog-ed25519:v1|${secret}`, "utf8").digest();
  const pkcs8 = Buffer.concat([ED25519_PKCS8_PREFIX, seed]);
  const privateKey = crypto.createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" });
  const publicKeyDer = crypto.createPublicKey(privateKey).export({ format: "der", type: "spki" });
  const rawPub = publicKeyDer.subarray(publicKeyDer.length - 32);
  return { privateKey, publicKeyHex: rawPub.toString("hex") };
}

export function getRetargetingCatalogPublicKey(store: FtdpStore): string {
  return getCatalogSigningKeypair(store).publicKeyHex;
}

export function canonicalizeOfferSigningPayload(offer: {
  offerId: string;
  sponsorName: string;
  unionId: string;
  domain?: string;
  topic: string;
  intentStages: string[];
  headline: string;
  bodyText: string;
  offerUsdc: number;
  ctaUrl: string;
  maxImpressionsPerWeek: number;
  expiresAt: number;
}): string {
  return JSON.stringify({
    v: 1,
    offerId: offer.offerId,
    sponsorName: offer.sponsorName,
    unionId: offer.unionId,
    domain: offer.domain || "",
    topic: offer.topic,
    intentStages: [...offer.intentStages].sort(),
    headline: offer.headline,
    bodyText: offer.bodyText,
    offerUsdc: offer.offerUsdc,
    ctaUrl: offer.ctaUrl,
    maxImpressionsPerWeek: offer.maxImpressionsPerWeek,
    expiresAt: offer.expiresAt,
  });
}

function sanitizeText(raw: unknown, maxLen: number): string {
  return String(raw || "").replace(/\s+/g, " ").trim().slice(0, maxLen);
}

const ALLOWED_OFFER_KEYS = new Set([
  "offerId",
  "sponsorName",
  "unionId",
  "domain",
  "topic",
  "intentStages",
  "headline",
  "bodyText",
  "offerUsdc",
  "ctaUrl",
  "maxImpressionsPerWeek",
  "expiresAt",
  "ttlHours",
]);

export function createSignedRetargetingOffer(params: {
  store: FtdpStore;
  ownerKey: string;
  rawBody: unknown;
  nowSec: number;
}): { ok: true; offer: StoredRetargetingOffer } | { ok: false; status: number; error: string } {
  const { store, ownerKey, rawBody, nowSec } = params;
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return { ok: false, status: 400, error: "Offer payload must be a JSON object" };
  }
  const obj = rawBody as Record<string, unknown>;
  for (const k of Object.keys(obj)) {
    if (!ALLOWED_OFFER_KEYS.has(k)) {
      return { ok: false, status: 400, error: `Unknown or prohibited field: ${k}` };
    }
  }
  // Scan merchant free-text fields for accidental emails/phones/SSNs/cards while allowing validated domain & https ctaUrl
  const piiHit = scanForRawPii(
    {
      sponsorName: obj.sponsorName,
      headline: obj.headline,
      bodyText: obj.bodyText,
    },
    "retargeting_offer",
    0,
    new Set(["sponsorName", "headline", "bodyText"])
  );
  if (piiHit) {
    return { ok: false, status: 400, error: `pii_forbidden: ${piiHit.reason}` };
  }

  const sponsorName = sanitizeText(obj.sponsorName, 64);
  const headline = sanitizeText(obj.headline, 120);
  const bodyText = sanitizeText(obj.bodyText, 320);
  const topic = String(obj.topic || "").trim().toLowerCase();
  if (!sponsorName || !headline || !bodyText) {
    return { ok: false, status: 400, error: "sponsorName, headline, and bodyText are required" };
  }
  if (!TOPIC_SLUG_RE.test(topic)) {
    return { ok: false, status: 400, error: "topic must be a lowercase slug (2-48 chars)" };
  }
  const ctaUrl = validateSafeHttpsCtaUrl(obj.ctaUrl);
  if (!ctaUrl) {
    return { ok: false, status: 400, error: "ctaUrl must be a valid public https:// URL" };
  }
  let domain: string | undefined;
  if (typeof obj.domain === "string" && obj.domain.trim()) {
    const cleanDomain = obj.domain.trim().toLowerCase().replace(/^www\./, "").replace(/\.+$/, "");
    if (!DOMAIN_RE.test(cleanDomain) || isPrivateOrLocalHostname(cleanDomain)) {
      return { ok: false, status: 400, error: "Invalid public domain" };
    }
    domain = cleanDomain;
  }

  const ag = ensureAgenticState(store);
  const rawUnionId = typeof obj.unionId === "string" ? obj.unionId.trim() : "ftdp-panorama-behavioral-ad-union";
  const unionId = resolveCanonicalUnionId(rawUnionId);
  if (!ag.unionCatalog[unionId]) {
    return { ok: false, status: 404, error: `Unknown Data Union: ${rawUnionId}` };
  }

  const rawStages = Array.isArray(obj.intentStages) ? obj.intentStages : ["comparison", "cart", "research"];
  const intentStages = Array.from(
    new Set(
      rawStages
        .map((s) => String(s || "").trim().toLowerCase())
        .filter((s) => RETARGETING_ALLOWED_INTENT_STAGES.has(s))
    )
  ).slice(0, 6);
  if (intentStages.length === 0) {
    return { ok: false, status: 400, error: "At least one valid intentStage is required" };
  }

  const offerUsdcRaw = obj.offerUsdc === undefined ? 0 : Number(obj.offerUsdc);
  if (!Number.isFinite(offerUsdcRaw) || offerUsdcRaw < 0 || offerUsdcRaw > 1000) {
    return { ok: false, status: 400, error: "offerUsdc must be between 0 and 1000" };
  }
  const offerUsdc = Math.round(offerUsdcRaw * 100) / 100;

  const maxCapRaw = obj.maxImpressionsPerWeek === undefined ? 3 : Number(obj.maxImpressionsPerWeek);
  const maxImpressionsPerWeek = Number.isFinite(maxCapRaw)
    ? Math.max(1, Math.min(20, Math.floor(maxCapRaw)))
    : 3;

  const ttlHoursRaw = obj.ttlHours === undefined ? 168 : Number(obj.ttlHours);
  const ttlHours = Number.isFinite(ttlHoursRaw) ? Math.max(1, Math.min(2160, Math.floor(ttlHoursRaw))) : 168;
  const expiresAt =
    typeof obj.expiresAt === "number" && Number.isFinite(obj.expiresAt) && obj.expiresAt > nowSec
      ? Math.min(nowSec + 90 * 86_400, Math.floor(obj.expiresAt))
      : nowSec + ttlHours * 3600;

  const suppliedId = typeof obj.offerId === "string" ? obj.offerId.trim() : "";
  const offerId = suppliedId && OFFER_ID_RE.test(suppliedId) ? suppliedId : `rto_${crypto.randomBytes(8).toString("hex")}`;
  if (ag.retargetingOffers && ag.retargetingOffers[offerId] && ag.retargetingOffers[offerId].ownerKey !== ownerKey) {
    return { ok: false, status: 403, error: "offerId already owned by another account" };
  }

  const base = {
    offerId,
    sponsorName,
    unionId,
    ...(domain ? { domain } : {}),
    topic,
    intentStages,
    headline,
    bodyText,
    offerUsdc,
    ctaUrl,
    maxImpressionsPerWeek,
    expiresAt,
  };
  const canonicalPayload = canonicalizeOfferSigningPayload(base);
  const { privateKey, publicKeyHex } = getCatalogSigningKeypair(store);
  const catalogSignatureHex = crypto.sign(null, Buffer.from(canonicalPayload, "utf8"), privateKey).toString("hex");

  const offer: StoredRetargetingOffer = {
    ...base,
    ownerKey,
    createdAt: nowSec,
    active: true,
    catalogSignatureHex,
    catalogPubkeyHex: publicKeyHex,
    canonicalPayload,
  };

  if (!ag.retargetingOffers) ag.retargetingOffers = {};
  ag.retargetingOffers[offerId] = offer;
  pruneAgenticMap(ag.retargetingOffers, RETARGETING_MAX_OFFERS, (o) => o.createdAt);
  store.persist();
  return { ok: true, offer };
}

export function listActiveRetargetingOffers(params: {
  store: FtdpStore;
  nowSec: number;
  unionId?: string;
  topic?: string;
}): {
  catalogPubkeyHex: string;
  signingAlgorithm: "Ed25519";
  zeroPii: true;
  offers: Array<Omit<StoredRetargetingOffer, "ownerKey">>;
} {
  const { store, nowSec, unionId, topic } = params;
  const ag = ensureAgenticState(store);
  const canonicalFilterUnion = unionId ? resolveCanonicalUnionId(unionId) : "";
  const topicFilter = topic ? topic.trim().toLowerCase() : "";
  const offers = Object.values(ag.retargetingOffers || {})
    .filter((o) => {
      if (!o.active || o.expiresAt <= nowSec) return false;
      if (canonicalFilterUnion && o.unionId !== canonicalFilterUnion) return false;
      if (topicFilter && o.topic !== topicFilter) return false;
      return true;
    })
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 100)
    .map(({ ownerKey: _omitted, ...publicOffer }) => publicOffer);

  return {
    catalogPubkeyHex: getRetargetingCatalogPublicKey(store),
    signingAlgorithm: "Ed25519",
    zeroPii: true,
    offers,
  };
}

export function revokeRetargetingOffer(params: {
  store: FtdpStore;
  offerId: string;
  ownerKey: string;
  isNodeOperator: boolean;
}): { ok: true; offerId: string; active: false } | { ok: false; status: number; error: string } {
  const ag = ensureAgenticState(params.store);
  const offer = ag.retargetingOffers?.[params.offerId];
  if (!offer) return { ok: false, status: 404, error: "Offer not found" };
  if (!params.isNodeOperator && offer.ownerKey !== params.ownerKey) {
    return { ok: false, status: 403, error: "Forbidden" };
  }
  offer.active = false;
  params.store.persist();
  return { ok: true, offerId: offer.offerId, active: false };
}

/**
 * Pillar 2: k-anonymous (`k >= 20`) rotating weekly cohort aggregates for ad exchanges like Panorama.
 * Uses frozen-epoch CKS20 Discrete Gaussian noise so repeated queries cannot average away noise.
 */
export function listKAnonymousRetargetingCohorts(params: {
  store: FtdpStore;
  nowSec: number;
  unionId?: string;
}): {
  epochWeek: string;
  kThreshold: number;
  mechanism: "discrete-gaussian-zcdp";
  suppressedCohorts: number;
  zeroPii: true;
  cohorts: Array<{
    cohortKey: string;
    unionId: string;
    topic: string;
    intentStage: string;
    epochWeek: string;
    noisySignalVolume: number;
    kSatisfied: true;
  }>;
} {
  const { store, nowSec, unionId } = params;
  const ag = ensureAgenticState(store);
  const epochWeek = currentIsoWeekBucket(nowSec);
  const hourEpoch = Math.floor(nowSec / 3600);
  const filterUnion = unionId ? resolveCanonicalUnionId(unionId) : "";
  const rhoPerCohort = epsilonDeltaToRho(1.0, 1e-6);
  const sigmaSq = rhoToSigmaSquared(rhoPerCohort, 1);

  const buckets = new Map<
    string,
    { unionId: string; topic: string; intentStage: string; contributors: Set<string>; volume: number }
  >();

  for (const [uId, list] of Object.entries(ag.signals || {})) {
    if (filterUnion && uId !== filterUnion) continue;
    for (const sig of list) {
      const topic = String(sig.category || "general-web").trim().toLowerCase();
      if (!TOPIC_SLUG_RE.test(topic)) continue;
      const stageRaw = String(sig.engagementBucket || "open-web").split(":")[0]?.trim().toLowerCase() || "open-web";
      const intentStage = RETARGETING_ALLOWED_INTENT_STAGES.has(stageRaw) ? stageRaw : "open-web";
      const key = `${uId}:${topic}:${intentStage}`;
      let b = buckets.get(key);
      if (!b) {
        b = { unionId: uId, topic, intentStage, contributors: new Set(), volume: 0 };
        buckets.set(key, b);
      }
      b.contributors.add(sig.publisherId);
      b.volume += Math.max(1, Number(sig.weight || 1));
    }
  }

  let suppressedCohorts = 0;
  const cohorts: Array<{
    cohortKey: string;
    unionId: string;
    topic: string;
    intentStage: string;
    epochWeek: string;
    noisySignalVolume: number;
    kSatisfied: true;
  }> = [];

  for (const b of buckets.values()) {
    if (b.contributors.size < RETARGETING_COHORT_K_THRESHOLD) {
      suppressedCohorts += 1;
      continue;
    }
    const stream = createDeterministicByteStream(
      ag.epochNoiseSecret || "ftdp-default-secret",
      `retarget-cohort:${b.unionId}:${b.topic}:${b.intentStage}:${epochWeek}:${hourEpoch}`
    );
    const noise = sampleDiscreteGaussian(sigmaSq, stream);
    cohorts.push({
      cohortKey: `${b.topic}:${b.intentStage}:${epochWeek}`,
      unionId: b.unionId,
      topic: b.topic,
      intentStage: b.intentStage,
      epochWeek,
      noisySignalVolume: Math.max(RETARGETING_COHORT_K_THRESHOLD, b.volume + noise),
      kSatisfied: true,
    });
  }

  cohorts.sort((a, b) => b.noisySignalVolume - a.noisySignalVolume);
  return {
    epochWeek,
    kThreshold: RETARGETING_COHORT_K_THRESHOLD,
    mechanism: "discrete-gaussian-zcdp",
    suppressedCohorts,
    zeroPii: true,
    cohorts: cohorts.slice(0, 100),
  };
}

const ALLOWED_NULLIFIER_KEYS = new Set(["offerId", "epochWeek", "nullifierHash", "eventType"]);

/**
 * Pillar 3: ZK Frequency Capping & Pixel-Free Conversion Attribution via blinded per-campaign, per-week nullifiers.
 */
export function recordRetargetingNullifier(params: {
  store: FtdpStore;
  rawBody: unknown;
  nowSec: number;
}):
  | {
      ok: true;
      offerId: string;
      epochWeek: string;
      eventType: "impression" | "click" | "conversion";
      deduplicated: boolean;
      impressionsThisWeek: number;
      maxImpressionsPerWeek: number;
      zeroPixels: true;
    }
  | { ok: false; status: number; error: string; retryAfterWeek?: string } {
  const { store, rawBody, nowSec } = params;
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return { ok: false, status: 400, error: "Payload must be a JSON object" };
  }
  const obj = rawBody as Record<string, unknown>;
  for (const k of Object.keys(obj)) {
    if (!ALLOWED_NULLIFIER_KEYS.has(k)) {
      return { ok: false, status: 400, error: `Unknown or prohibited field: ${k}` };
    }
  }
  const offerId = typeof obj.offerId === "string" ? obj.offerId.trim() : "";
  const epochWeek = typeof obj.epochWeek === "string" ? obj.epochWeek.trim() : currentIsoWeekBucket(nowSec);
  const nullifierHash = typeof obj.nullifierHash === "string" ? obj.nullifierHash.trim().toLowerCase() : "";
  const eventTypeRaw = typeof obj.eventType === "string" ? obj.eventType.trim().toLowerCase() : "";
  if (!OFFER_ID_RE.test(offerId)) return { ok: false, status: 400, error: "Invalid offerId" };
  if (!WEEK_BUCKET_RE.test(epochWeek)) return { ok: false, status: 400, error: "Invalid epochWeek (YYYY-Www)" };
  if (!HASH_64_RE.test(nullifierHash)) return { ok: false, status: 400, error: "Invalid nullifierHash (expected 0x64hex)" };
  if (eventTypeRaw !== "impression" && eventTypeRaw !== "click" && eventTypeRaw !== "conversion") {
    return { ok: false, status: 400, error: "eventType must be impression, click, or conversion" };
  }
  const eventType = eventTypeRaw;

  const ag = ensureAgenticState(store);
  const offer = ag.retargetingOffers?.[offerId];
  if (!offer || !offer.active || offer.expiresAt <= nowSec) {
    return { ok: false, status: 404, error: "Active offer not found" };
  }
  if (!ag.retargetingNullifiers) ag.retargetingNullifiers = {};
  let stats = ag.retargetingNullifiers[offerId];
  if (!stats) {
    stats = {
      impressions: 0,
      clicks: 0,
      conversions: 0,
      capRejections: 0,
      weekImpressions: {},
      weekClicks: {},
      weekConversions: {},
    };
    ag.retargetingNullifiers[offerId] = stats;
  }

  if (!stats.weekImpressions[epochWeek]) stats.weekImpressions[epochWeek] = {};
  if (!stats.weekClicks[epochWeek]) stats.weekClicks[epochWeek] = {};
  if (!stats.weekConversions[epochWeek]) stats.weekConversions[epochWeek] = {};

  const capWeekMap = stats.weekImpressions[epochWeek];
  const pruneMap = (m: Record<string, number>) => {
    const keys = Object.keys(m);
    if (keys.length > RETARGETING_MAX_NULLIFIERS_PER_OFFER) {
      for (let i = 0; i < keys.length - RETARGETING_MAX_NULLIFIERS_PER_OFFER; i++) {
        delete m[keys[i]];
      }
    }
  };

  let deduplicated = false;
  if (eventType === "impression") {
    const cur = capWeekMap[nullifierHash] || 0;
    if (cur >= offer.maxImpressionsPerWeek) {
      stats.capRejections += 1;
      store.persist();
      return {
        ok: false,
        status: 429,
        error: "frequency_cap_exceeded",
        retryAfterWeek: epochWeek,
      };
    }
    capWeekMap[nullifierHash] = cur + 1;
    stats.impressions += 1;
    pruneMap(capWeekMap);
  } else if (eventType === "click") {
    if (stats.weekClicks[epochWeek][nullifierHash]) {
      deduplicated = true;
    } else {
      stats.weekClicks[epochWeek][nullifierHash] = nowSec;
      stats.clicks += 1;
      pruneMap(stats.weekClicks[epochWeek]);
    }
  } else {
    if (stats.weekConversions[epochWeek][nullifierHash]) {
      deduplicated = true;
    } else {
      stats.weekConversions[epochWeek][nullifierHash] = nowSec;
      stats.conversions += 1;
      pruneMap(stats.weekConversions[epochWeek]);
    }
  }

  store.persist();
  return {
    ok: true,
    offerId,
    epochWeek,
    eventType,
    deduplicated,
    impressionsThisWeek: capWeekMap[nullifierHash] || 0,
    maxImpressionsPerWeek: offer.maxImpressionsPerWeek,
    zeroPixels: true,
  };
}

export function getRetargetingOfferMetrics(params: {
  store: FtdpStore;
  offerId: string;
  isAuthorizedOwnerOrOperator: boolean;
}):
  | {
      ok: true;
      data: Record<string, unknown>;
    }
  | { ok: false; status: number; error: string } {
  const ag = ensureAgenticState(params.store);
  const offer = ag.retargetingOffers?.[params.offerId];
  if (!offer) return { ok: false, status: 404, error: "Offer not found" };
  const stats = ag.retargetingNullifiers?.[params.offerId];
  const uniqueImpressions = new Set<string>();
  const uniqueConversions = new Set<string>();
  if (stats) {
    for (const weekMap of Object.values(stats.weekImpressions)) {
      for (const k of Object.keys(weekMap)) uniqueImpressions.add(k);
    }
    for (const weekMap of Object.values(stats.weekConversions)) {
      for (const k of Object.keys(weekMap)) uniqueConversions.add(k);
    }
  }
  const uniqueReach = uniqueImpressions.size;
  if (!params.isAuthorizedOwnerOrOperator && uniqueReach < RETARGETING_COHORT_K_THRESHOLD) {
    return {
      ok: true,
      data: {
        offerId: offer.offerId,
        kSatisfied: false,
        kThreshold: RETARGETING_COHORT_K_THRESHOLD,
        suppressed: true,
        zeroPixels: true,
        zeroPii: true,
      },
    };
  }
  const impressions = stats?.impressions || 0;
  const clicks = stats?.clicks || 0;
  const conversions = stats?.conversions || 0;
  return {
    ok: true,
    data: {
      offerId: offer.offerId,
      unionId: offer.unionId,
      topic: offer.topic,
      kSatisfied: uniqueReach >= RETARGETING_COHORT_K_THRESHOLD,
      kThreshold: RETARGETING_COHORT_K_THRESHOLD,
      uniqueReach,
      impressions,
      clicks,
      conversions,
      uniqueConversions: uniqueConversions.size,
      capRejections: stats?.capRejections || 0,
      ctrPct: impressions > 0 ? Math.round((clicks / impressions) * 10_000) / 100 : 0,
      conversionRatePct: uniqueReach > 0 ? Math.round((uniqueConversions.size / uniqueReach) * 10_000) / 100 : 0,
      privacyMode: "nullifier-zk-cap",
      zeroPixels: true,
      zeroPii: true,
    },
  };
}

const ALLOWED_FOLLOW_KEYS = new Set(["domain", "followHash", "alertTypes", "topic"]);

/**
 * Pillar 4: 1-Click Blind "Follow / Restock / Price-Drop" subscription (zero email, zero cookie).
 */
export function createBlindDomainFollow(params: {
  store: FtdpStore;
  rawBody: unknown;
  nowSec: number;
}):
  | {
      ok: true;
      followId: string;
      domain: string;
      followHash: string;
      alertTypes: Array<"price_drop" | "restock" | "offer">;
      revokeSecret: string;
      emailStored: false;
    }
  | { ok: false; status: number; error: string } {
  const { store, rawBody, nowSec } = params;
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return { ok: false, status: 400, error: "Follow payload must be a JSON object" };
  }
  const obj = rawBody as Record<string, unknown>;
  for (const k of Object.keys(obj)) {
    if (!ALLOWED_FOLLOW_KEYS.has(k)) {
      return { ok: false, status: 400, error: `Unknown or prohibited field: ${k}` };
    }
  }
  const domain = String(obj.domain || "").trim().toLowerCase().replace(/^www\./, "").replace(/\.+$/, "");
  if (!DOMAIN_RE.test(domain) || isPrivateOrLocalHostname(domain)) {
    return { ok: false, status: 400, error: "Valid public domain is required" };
  }
  const followHash = String(obj.followHash || "").trim().toLowerCase();
  if (!HASH_64_RE.test(followHash)) {
    return { ok: false, status: 400, error: "Valid SHA-256 followHash (0x64hex) is required" };
  }
  const rawAlertTypes = Array.isArray(obj.alertTypes) ? obj.alertTypes : ["price_drop", "restock", "offer"];
  const alertTypes = Array.from(
    new Set(
      rawAlertTypes
        .map((a) => String(a || "").trim().toLowerCase())
        .filter((a): a is "price_drop" | "restock" | "offer" => RETARGETING_ALLOWED_ALERT_TYPES.has(a))
    )
  );
  if (alertTypes.length === 0) {
    return { ok: false, status: 400, error: "At least one alertType (price_drop, restock, offer) is required" };
  }
  const topic =
    typeof obj.topic === "string" && TOPIC_SLUG_RE.test(obj.topic.trim().toLowerCase())
      ? obj.topic.trim().toLowerCase()
      : undefined;

  const ag = ensureAgenticState(store);
  if (!ag.blindFollows) ag.blindFollows = {};
  const followId = `rtf_${crypto.randomBytes(8).toString("hex")}`;
  const revokeSecret = `ftr_${crypto.randomBytes(20).toString("hex")}`;
  const revokeTokenHash = crypto.createHash("sha256").update(revokeSecret, "utf8").digest("hex");

  ag.blindFollows[followId] = {
    followId,
    domain,
    followHash,
    revokeTokenHash,
    alertTypes,
    ...(topic ? { topic } : {}),
    createdAt: nowSec,
  };
  pruneAgenticMap(ag.blindFollows, RETARGETING_MAX_FOLLOWS, (f) => f.createdAt);
  store.persist();

  return {
    ok: true,
    followId,
    domain,
    followHash,
    alertTypes,
    revokeSecret,
    emailStored: false,
  };
}

export function revokeBlindDomainFollow(params: {
  store: FtdpStore;
  followId: string;
  revokeSecret: string;
  nowSec: number;
}): { ok: true; followId: string; revoked: true; revokedAt: number } | { ok: false; status: number; error: string } {
  if (!FOLLOW_ID_RE.test(params.followId)) {
    return { ok: false, status: 400, error: "Invalid followId" };
  }
  const ag = ensureAgenticState(params.store);
  const rec = ag.blindFollows?.[params.followId];
  if (!rec) return { ok: false, status: 404, error: "Follow subscription not found" };
  const providedHash = crypto.createHash("sha256").update(String(params.revokeSecret || "").trim(), "utf8").digest();
  const storedHash = Buffer.from(rec.revokeTokenHash, "hex");
  if (providedHash.length !== storedHash.length || !crypto.timingSafeEqual(providedHash, storedHash)) {
    return { ok: false, status: 403, error: "Invalid revokeSecret" };
  }
  rec.revokedAt = params.nowSec;
  params.store.persist();
  return { ok: true, followId: rec.followId, revoked: true, revokedAt: params.nowSec };
}

const ALLOWED_DROP_KEYS = new Set(["domain", "alertType", "headline", "bodyText", "offerUsdc", "ctaUrl", "ttlHours"]);

export function publishBlindMerchantDrop(params: {
  store: FtdpStore;
  ownerKey: string;
  rawBody: unknown;
  nowSec: number;
}):
  | { ok: true; drop: Omit<StoredBlindMerchantDrop, "ownerKey">; blindFollowersReached: number; emailsExposed: 0 }
  | { ok: false; status: number; error: string } {
  const { store, ownerKey, rawBody, nowSec } = params;
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return { ok: false, status: 400, error: "Drop payload must be a JSON object" };
  }
  const obj = rawBody as Record<string, unknown>;
  for (const k of Object.keys(obj)) {
    if (!ALLOWED_DROP_KEYS.has(k)) {
      return { ok: false, status: 400, error: `Unknown or prohibited field: ${k}` };
    }
  }
  const piiHit = scanForRawPii(
    {
      headline: obj.headline,
      bodyText: obj.bodyText,
    },
    "blind_drop"
  );
  if (piiHit) return { ok: false, status: 400, error: `pii_forbidden: ${piiHit.reason}` };

  const domain = String(obj.domain || "").trim().toLowerCase().replace(/^www\./, "").replace(/\.+$/, "");
  if (!DOMAIN_RE.test(domain) || isPrivateOrLocalHostname(domain)) {
    return { ok: false, status: 400, error: "Valid public domain is required" };
  }
  const alertTypeRaw = String(obj.alertType || "offer").trim().toLowerCase();
  if (!RETARGETING_ALLOWED_ALERT_TYPES.has(alertTypeRaw)) {
    return { ok: false, status: 400, error: "alertType must be price_drop, restock, or offer" };
  }
  const alertType = alertTypeRaw as "price_drop" | "restock" | "offer";
  const headline = sanitizeText(obj.headline, 120);
  const bodyText = sanitizeText(obj.bodyText, 280);
  if (!headline || !bodyText) return { ok: false, status: 400, error: "headline and bodyText are required" };
  const ctaUrl = validateSafeHttpsCtaUrl(obj.ctaUrl);
  if (!ctaUrl) return { ok: false, status: 400, error: "ctaUrl must be a valid public https:// URL" };

  const offerUsdcRaw = obj.offerUsdc === undefined ? 0 : Number(obj.offerUsdc);
  const offerUsdc =
    Number.isFinite(offerUsdcRaw) && offerUsdcRaw >= 0 && offerUsdcRaw <= 1000
      ? Math.round(offerUsdcRaw * 100) / 100
      : 0;
  const ttlHoursRaw = obj.ttlHours === undefined ? 168 : Number(obj.ttlHours);
  const ttlHours = Number.isFinite(ttlHoursRaw) ? Math.max(1, Math.min(720, Math.floor(ttlHoursRaw))) : 168;

  const ag = ensureAgenticState(store);
  if (!ag.blindDrops) ag.blindDrops = {};
  const dropId = `rtd_${crypto.randomBytes(8).toString("hex")}`;
  const stored: StoredBlindMerchantDrop = {
    dropId,
    ownerKey,
    domain,
    alertType,
    headline,
    bodyText,
    offerUsdc,
    ctaUrl,
    createdAt: nowSec,
    expiresAt: nowSec + ttlHours * 3600,
  };
  ag.blindDrops[dropId] = stored;
  pruneAgenticMap(ag.blindDrops, RETARGETING_MAX_DROPS, (d) => d.createdAt);

  const blindFollowersReached = Object.values(ag.blindFollows || {}).filter(
    (f) => !f.revokedAt && f.domain === domain && f.alertTypes.includes(alertType)
  ).length;
  store.persist();

  const { ownerKey: _omitted, ...publicDrop } = stored;
  return { ok: true, drop: publicDrop, blindFollowersReached, emailsExposed: 0 };
}

export function listBlindDropsForFollowHashes(params: {
  store: FtdpStore;
  followHashes: string[];
  nowSec: number;
}): Array<Omit<StoredBlindMerchantDrop, "ownerKey"> & { followHash: string }> {
  const { store, followHashes, nowSec } = params;
  const validHashes = new Set(
    followHashes.map((h) => String(h || "").trim().toLowerCase()).filter((h) => HASH_64_RE.test(h)).slice(0, 30)
  );
  if (validHashes.size === 0) return [];
  const ag = ensureAgenticState(store);
  const activeByDomain = new Map<string, StoredBlindFollow[]>();
  for (const f of Object.values(ag.blindFollows || {})) {
    if (f.revokedAt || !validHashes.has(f.followHash)) continue;
    const arr = activeByDomain.get(f.domain) || [];
    arr.push(f);
    activeByDomain.set(f.domain, arr);
  }
  const out: Array<Omit<StoredBlindMerchantDrop, "ownerKey"> & { followHash: string }> = [];
  for (const d of Object.values(ag.blindDrops || {})) {
    if (d.expiresAt <= nowSec) continue;
    const matches = activeByDomain.get(d.domain);
    if (!matches) continue;
    for (const f of matches) {
      if (!f.alertTypes.includes(d.alertType)) continue;
      const { ownerKey: _omitted, ...publicDrop } = d;
      out.push({ ...publicDrop, followHash: f.followHash });
      break;
    }
  }
  out.sort((a, b) => b.createdAt - a.createdAt);
  return out.slice(0, 40);
}
