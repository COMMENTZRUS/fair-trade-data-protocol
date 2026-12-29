import crypto from "crypto";
import { FtdpStore } from "../store";
import {
  ensureAgenticState,
  getOrInitEpochNoiseSecret,
  pruneAgenticMap,
  resolveCanonicalUnionId,
} from "./agenticStore";
import { scanForRawPii } from "./piiGuard";
import { isConsentRevoked } from "./forceRevoke";
import {
  createDeterministicByteStream,
  epsilonDeltaToRho,
  getRegionParentCountry,
  normalizeRegionCohort,
  regionMatchesFilter,
  rhoToSigmaSquared,
  sampleDiscreteGaussian,
} from "./privacyMath";
import { checkAndConsumeCrossEpochBudget } from "./x402";

export const RETARGETING_COHORT_K_THRESHOLD = 20;
export const RETARGETING_MAX_OFFERS = 500;
export const RETARGETING_MAX_OFFERS_PER_OWNER = 50;
export const RETARGETING_MAX_FOLLOWS = 10_000;
export const RETARGETING_MAX_DROPS = 2_000;
export const RETARGETING_MAX_NULLIFIERS_PER_OFFER = 10_000;
export const RETARGETING_MAX_NULLIFIERS_PER_CALLER_PER_WEEK = 2_000;
export const RETARGETING_MAX_WEEKS_PER_OFFER = 4;
export const RETARGETING_MAX_SUPPRESSIONS = 500;
export const RETARGETING_MAX_SUPPRESSIONS_PER_OWNER = 25;
const MAX_RETARGETING_ACTOR_WEIGHT = 3;
const MAX_WARM_EVENTS_PER_MERCHANT_DAY = 25;
const COARSE_DAILY_EPOCH_SEC = 86_400;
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

const TOPIC_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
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
  regionCohorts?: string[];
  headline: string;
  bodyText: string;
  offerUsdc: number;
  ctaUrl: string;
  maxImpressionsPerWeek: number;
  createdAt: number;
  expiresAt: number;
  active: boolean;
  publisherGrants?: string[];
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
  /** epochWeek => (callerKey => new unique nullifier slots consumed this week) */
  weekCallerCounts?: Record<string, Record<string, number>>;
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
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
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

export function isDomainOwnedByCaller(
  store: FtdpStore,
  domain: string,
  ownerKey: string,
  isNodeOperator = false
): boolean {
  if (isNodeOperator) return true;
  const cleanDomain = domain.trim().toLowerCase().replace(/^www\./, "").replace(/\.+$/, "");
  const cleanOwner = ownerKey.trim().toLowerCase();
  if (!cleanDomain || !cleanOwner) return false;
  const domainsByDep = store.state.domains || {};
  for (const [depId, records] of Object.entries(domainsByDep)) {
    if (!Object.hasOwn(store.state.deployments, depId)) continue;
    const dep = store.state.deployments[depId];
    const ownerMatches = Boolean(
      (dep.ownerPrivyId && dep.ownerPrivyId.toLowerCase() === cleanOwner) ||
        (dep.ownerVerifiedWallet && dep.ownerVerifiedWallet.toLowerCase() === cleanOwner)
    );
    if (!ownerMatches) continue;
    for (const rec of records || []) {
      const recDomain = String(rec.domain || "").trim().toLowerCase().replace(/^www\./, "").replace(/\.+$/, "");
      if (rec.verified && recDomain === cleanDomain) {
        return true;
      }
    }
  }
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
    const pathAndQuery = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    const piiHit = scanForRawPii({ cta: pathAndQuery }, "ctaUrl", 0, new Set(["cta"]), {
      allowPlainUrls: true,
    });
    if (piiHit) return null;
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

function isAllowedIsoWeekBucket(week: string, nowSec: number): boolean {
  if (!WEEK_BUCKET_RE.test(week)) return false;
  return (
    week === currentIsoWeekBucket(nowSec - 7 * 86_400) ||
    week === currentIsoWeekBucket(nowSec) ||
    week === currentIsoWeekBucket(nowSec + 7 * 86_400)
  );
}

function getCatalogSigningKeypair(store: FtdpStore): {
  privateKey: crypto.KeyObject;
  publicKeyHex: string;
} {
  const secret = getOrInitEpochNoiseSecret(store);
  const seed = Buffer.from(
    crypto.hkdfSync("sha256", secret, "ftdp:retargeting-catalog:v1", "ed25519-seed", 32)
  );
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
  regionCohorts?: string[];
  headline: string;
  bodyText: string;
  offerUsdc: number;
  ctaUrl: string;
  maxImpressionsPerWeek: number;
  expiresAt: number;
}): string {
  const cleanRegions =
    Array.isArray(offer.regionCohorts) && offer.regionCohorts.length > 0
      ? [...offer.regionCohorts].sort()
      : [];
  return JSON.stringify({
    v: 1,
    offerId: offer.offerId,
    sponsorName: offer.sponsorName,
    unionId: offer.unionId,
    domain: offer.domain || "",
    topic: offer.topic,
    intentStages: [...offer.intentStages].sort(),
    ...(cleanRegions.length > 0 ? { regionCohorts: cleanRegions } : {}),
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
  "regionCohorts",
  "headline",
  "bodyText",
  "offerUsdc",
  "ctaUrl",
  "maxImpressionsPerWeek",
  "publisherGrants",
  "expiresAt",
  "ttlHours",
]);

export function createSignedRetargetingOffer(params: {
  store: FtdpStore;
  ownerKey: string;
  isNodeOperator?: boolean;
  rawBody: unknown;
  nowSec: number;
}): { ok: true; offer: StoredRetargetingOffer } | { ok: false; status: number; error: string } {
  const { store, ownerKey, isNodeOperator = false, rawBody, nowSec } = params;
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
    return { ok: false, status: 400, error: "topic must be a lowercase slug (1-64 chars)" };
  }
  const ctaUrl = validateSafeHttpsCtaUrl(obj.ctaUrl);
  if (!ctaUrl) {
    return { ok: false, status: 400, error: "ctaUrl must be a valid public https:// URL without sensitive parameters" };
  }
  let domain: string | undefined;
  if (typeof obj.domain === "string" && obj.domain.trim()) {
    const cleanDomain = obj.domain.trim().toLowerCase().replace(/^www\./, "").replace(/\.+$/, "");
    if (!DOMAIN_RE.test(cleanDomain) || isPrivateOrLocalHostname(cleanDomain)) {
      return { ok: false, status: 400, error: "Invalid public domain" };
    }
    if (!isDomainOwnedByCaller(store, cleanDomain, ownerKey, isNodeOperator)) {
      return {
        ok: false,
        status: 403,
        error: "domain_not_verified: verify DNS ownership of this domain before publishing domain-bound offers",
      };
    }
    domain = cleanDomain;
  }

  const ag = ensureAgenticState(store);
  const rawUnionId = typeof obj.unionId === "string" ? obj.unionId.trim() : "ftdp-panorama-behavioral-ad-union";
  const unionId = resolveCanonicalUnionId(rawUnionId);
  if (!Object.hasOwn(ag.unionCatalog, unionId)) {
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

  let regionCohorts: string[] | undefined;
  if (obj.regionCohorts !== undefined) {
    if (!Array.isArray(obj.regionCohorts)) {
      return { ok: false, status: 400, error: "regionCohorts must be an array of ISO-2 country or state/timezone codes" };
    }
    const normalizedSet = new Set<string>();
    for (const rawRc of obj.regionCohorts.slice(0, 20)) {
      const norm = normalizeRegionCohort(rawRc);
      if (typeof norm !== "string") {
        return {
          ok: false,
          status: 400,
          error: `Invalid regionCohort "${String(rawRc)}" (expected ISO-2 country or country-subregion, e.g. US, US-CA, US-ET)`,
        };
      }
      normalizedSet.add(norm);
    }
    if (normalizedSet.size > 0) {
      regionCohorts = Array.from(normalizedSet).sort();
    }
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
  const existingOffer =
    ag.retargetingOffers && Object.hasOwn(ag.retargetingOffers, offerId)
      ? ag.retargetingOffers[offerId]
      : undefined;
  if (existingOffer && !isNodeOperator && existingOffer.ownerKey !== ownerKey) {
    return { ok: false, status: 403, error: "offerId already owned by another account" };
  }
  if (!existingOffer && !isNodeOperator) {
    const ownerActiveOffers = Object.values(ag.retargetingOffers || {}).filter(
      (o) => o.ownerKey === ownerKey && o.active && o.expiresAt > nowSec
    ).length;
    if (ownerActiveOffers >= RETARGETING_MAX_OFFERS_PER_OWNER) {
      return { ok: false, status: 429, error: `Maximum ${RETARGETING_MAX_OFFERS_PER_OWNER} active offers per account` };
    }
  }

  const base = {
    offerId,
    sponsorName,
    unionId,
    ...(domain ? { domain } : {}),
    topic,
    intentStages,
    ...(regionCohorts ? { regionCohorts } : {}),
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

  let publisherGrants: string[] | undefined;
  if (obj.publisherGrants !== undefined) {
    if (!Array.isArray(obj.publisherGrants)) {
      return { ok: false, status: 400, error: "publisherGrants must be an array of caller keys" };
    }
    const cleanGrants = new Set<string>();
    for (const rawGrant of obj.publisherGrants.slice(0, 20)) {
      if (typeof rawGrant !== "string") continue;
      const trimmed = rawGrant.trim().toLowerCase();
      if (!/^[a-z0-9:._-]{2,128}$/.test(trimmed)) {
        return { ok: false, status: 400, error: "Invalid publisherGrants entry (expected opaque caller key)" };
      }
      cleanGrants.add(trimmed);
    }
    if (cleanGrants.size > 0) publisherGrants = Array.from(cleanGrants).sort();
  }

  const offer: StoredRetargetingOffer = {
    ...base,
    ownerKey,
    createdAt: nowSec,
    active: true,
    ...(publisherGrants ? { publisherGrants } : {}),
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
  region?: string;
}): {
  catalogPubkeyHex: string;
  signingAlgorithm: "Ed25519";
  zeroPii: true;
  offers: Array<Omit<StoredRetargetingOffer, "ownerKey">>;
} {
  const { store, nowSec, unionId, topic, region } = params;
  const ag = ensureAgenticState(store);
  const canonicalFilterUnion = unionId ? resolveCanonicalUnionId(unionId) : "";
  const topicFilter = topic ? topic.trim().toLowerCase() : "";
  const regionFilter = normalizeRegionCohort(region);
  const offers = Object.values(ag.retargetingOffers || {})
    .filter((o) => {
      if (!o.active || o.expiresAt <= nowSec) return false;
      if (canonicalFilterUnion && o.unionId !== canonicalFilterUnion) return false;
      if (topicFilter && o.topic !== topicFilter) return false;
      if (typeof regionFilter === "string" && Array.isArray(o.regionCohorts) && o.regionCohorts.length > 0) {
        if (!o.regionCohorts.some((rc) => regionMatchesFilter(regionFilter, rc))) return false;
      }
      return true;
    })
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 100)
    .map(({ ownerKey: _omitted, publisherGrants: _grants, ...publicOffer }) => publicOffer);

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
  const offer =
    ag.retargetingOffers && Object.hasOwn(ag.retargetingOffers, params.offerId)
      ? ag.retargetingOffers[params.offerId]
      : undefined;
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
  region?: string;
  buyerKey?: string;
}): {
  epochWeek: string;
  kThreshold: number;
  mechanism: "discrete-gaussian-zcdp";
  suppressedCohorts: number;
  zeroPii: true;
  rateLimited?: boolean;
  regionFilter?: {
    requestedRegion: string;
    resolvedRegion: string;
    regionRolledUp: boolean;
    regionRollupReason?: "subregion_below_k_threshold" | "country_below_k_threshold";
  };
  cohorts: Array<{
    cohortKey: string;
    unionId: string;
    topic: string;
    intentStage: string;
    region?: string;
    epochWeek: string;
    noisySignalVolume: number;
    kSatisfied: true;
  }>;
} {
  const { store, nowSec, unionId, region, buyerKey } = params;
  const ag = ensureAgenticState(store);
  const epochWeek = currentIsoWeekBucket(nowSec);
  const dailyEpoch = Math.floor(nowSec / COARSE_DAILY_EPOCH_SEC);
  const filterUnion = unionId ? resolveCanonicalUnionId(unionId) : "";
  const regionNorm = normalizeRegionCohort(region);
  const noiseSecret = getOrInitEpochNoiseSecret(store);

  const collectBuckets = (activeRegion?: string) => {
    const buckets = new Map<
      string,
      { unionId: string; topic: string; intentStage: string; contributors: Set<string>; volume: number }
    >();
    const actorVolume = new Map<string, number>();
    const distinctContributors = new Set<string>();
    for (const [uId, list] of Object.entries(ag.signals || {})) {
      if (filterUnion && uId !== filterUnion) continue;
      for (const sig of list) {
        if (activeRegion && !regionMatchesFilter(sig.region, activeRegion)) continue;
        const meta = sig.metadata as Record<string, unknown> | undefined;
        const contribHash = typeof meta?.contributorIdHash === "string" ? meta.contributorIdHash : undefined;
        if (
          (sig.publisherId && isConsentRevoked(store, { unionId: uId, uidHash: sig.publisherId })) ||
          (contribHash && isConsentRevoked(store, { unionId: uId, uidHash: contribHash }))
        ) {
          continue;
        }
        const topic = String(sig.category || "general-web").trim().toLowerCase();
        if (!TOPIC_SLUG_RE.test(topic)) continue;
        const stageRaw = String(sig.engagementBucket || "open-web").split(":")[0]?.trim().toLowerCase() || "open-web";
        const intentStage = RETARGETING_ALLOWED_INTENT_STAGES.has(stageRaw) ? stageRaw : "open-web";
        const sybilGroup = typeof meta?.sybilGroupHash === "string" && meta.sybilGroupHash ? meta.sybilGroupHash : undefined;
        const contribActor = sybilGroup ? `sg:${sybilGroup}` : sig.publisherId;
        const actorKey = `${uId}:${topic}:${intentStage}:${contribActor}`;
        const prior = actorVolume.get(actorKey) || 0;
        const remaining = MAX_RETARGETING_ACTOR_WEIGHT - prior;
        if (remaining <= 0) continue;
        const rawW = Math.max(1, Math.floor(Number.isFinite(sig.weight) ? Number(sig.weight) : 1));
        const clampedW = Math.min(remaining, rawW);
        actorVolume.set(actorKey, prior + clampedW);

        const key = `${uId}:${topic}:${intentStage}`;
        let b = buckets.get(key);
        if (!b) {
          b = { unionId: uId, topic, intentStage, contributors: new Set(), volume: 0 };
          buckets.set(key, b);
        }
        b.contributors.add(contribActor);
        distinctContributors.add(contribActor);
        b.volume += clampedW;
      }
    }
    return { buckets, distinctContributors };
  };

  let collected = collectBuckets(typeof regionNorm === "string" ? regionNorm : undefined);
  let resolvedRegion: string | undefined;
  let regionFilterMeta:
    | {
        requestedRegion: string;
        resolvedRegion: string;
        regionRolledUp: boolean;
        regionRollupReason?: "subregion_below_k_threshold" | "country_below_k_threshold";
      }
    | undefined;

  if (typeof regionNorm === "string") {
    resolvedRegion = regionNorm;
    let regionRolledUp = false;
    let regionRollupReason: "subregion_below_k_threshold" | "country_below_k_threshold" | undefined;
    if (collected.distinctContributors.size < RETARGETING_COHORT_K_THRESHOLD) {
      if (regionNorm.includes("-")) {
        const parent = getRegionParentCountry(regionNorm);
        const parentCollected = collectBuckets(parent);
        if (parentCollected.distinctContributors.size >= RETARGETING_COHORT_K_THRESHOLD) {
          collected = parentCollected;
          resolvedRegion = parent;
          regionRolledUp = true;
          regionRollupReason = "subregion_below_k_threshold";
        } else {
          collected = collectBuckets(undefined);
          resolvedRegion = "GLOBAL";
          regionRolledUp = true;
          regionRollupReason = "country_below_k_threshold";
        }
      } else {
        collected = collectBuckets(undefined);
        resolvedRegion = "GLOBAL";
        regionRolledUp = true;
        regionRollupReason = "country_below_k_threshold";
      }
    } else if (regionNorm.includes("-")) {
      // Residual-k check: suppress child release if parent \ child has 1..k-1 actors
      const parent = getRegionParentCountry(regionNorm);
      const parentCollected = collectBuckets(parent);
      const residual = parentCollected.distinctContributors.size - collected.distinctContributors.size;
      if (residual > 0 && residual < RETARGETING_COHORT_K_THRESHOLD) {
        collected = parentCollected;
        resolvedRegion = parent;
        regionRolledUp = true;
        regionRollupReason = "subregion_below_k_threshold";
      }
    }
    regionFilterMeta = {
      requestedRegion: regionNorm,
      resolvedRegion,
      regionRolledUp,
      ...(regionRollupReason ? { regionRollupReason } : {}),
    };
  }

  if (buyerKey) {
    const budget = checkAndConsumeCrossEpochBudget(store, {
      unionId: filterUnion || "retargeting-shared",
      topicFilter: "retarget-cohort",
      buyerKey,
      nowSec,
      strict: true,
      dryRun: false,
      epochDurationSec: COARSE_DAILY_EPOCH_SEC,
    });
    if (!budget.allowed) {
      return {
        epochWeek,
        kThreshold: RETARGETING_COHORT_K_THRESHOLD,
        mechanism: "discrete-gaussian-zcdp",
        suppressedCohorts: collected.buckets.size,
        zeroPii: true,
        rateLimited: true,
        ...(regionFilterMeta ? { regionFilter: regionFilterMeta } : {}),
        cohorts: [],
      };
    }
  }

  const eligibleBuckets: Array<{ unionId: string; topic: string; intentStage: string; contributors: Set<string>; volume: number }> = [];
  let suppressedCohorts = 0;
  for (const b of collected.buckets.values()) {
    if (b.contributors.size < RETARGETING_COHORT_K_THRESHOLD) {
      suppressedCohorts += 1;
    } else {
      eligibleBuckets.push(b);
    }
  }
  const totalRho = epsilonDeltaToRho(1.0, 1e-6);
  const rhoPerCohort = totalRho / Math.max(1, eligibleBuckets.length);
  const sigmaSq = rhoToSigmaSquared(rhoPerCohort, MAX_RETARGETING_ACTOR_WEIGHT * Math.SQRT2);

  const cohorts: Array<{
    cohortKey: string;
    unionId: string;
    topic: string;
    intentStage: string;
    region?: string;
    epochWeek: string;
    noisySignalVolume: number;
    kSatisfied: true;
  }> = [];

  for (const b of eligibleBuckets) {
    const regionNoiseTag = resolvedRegion ? `:${resolvedRegion}` : "";
    const stream = createDeterministicByteStream(
      noiseSecret,
      `retarget-cohort:${b.unionId}:${b.topic}:${b.intentStage}${regionNoiseTag}:${epochWeek}:${dailyEpoch}`
    );
    const noise = sampleDiscreteGaussian(sigmaSq, stream);
    const cohortKey =
      resolvedRegion && resolvedRegion !== "GLOBAL"
        ? `${b.topic}:${b.intentStage}:${resolvedRegion}:${epochWeek}`
        : `${b.topic}:${b.intentStage}:${epochWeek}`;
    cohorts.push({
      cohortKey,
      unionId: b.unionId,
      topic: b.topic,
      intentStage: b.intentStage,
      ...(resolvedRegion ? { region: resolvedRegion } : {}),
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
    ...(regionFilterMeta ? { regionFilter: regionFilterMeta } : {}),
    cohorts: cohorts.slice(0, 100),
  };
}

const ALLOWED_NULLIFIER_KEYS = new Set(["offerId", "epochWeek", "nullifierHash", "eventType"]);

/**
 * Pillar 3: ZK Frequency Capping & Pixel-Free Conversion Attribution via blinded per-campaign, per-week nullifiers.
 */
export function recordRetargetingNullifier(params: {
  store: FtdpStore;
  callerKey: string;
  isNodeOperator?: boolean;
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
  const { store, callerKey, isNodeOperator = false, rawBody, nowSec } = params;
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
  if (!isAllowedIsoWeekBucket(epochWeek, nowSec)) {
    return { ok: false, status: 400, error: "epochWeek must be within current +/- 1 ISO week (YYYY-Www)" };
  }
  if (!HASH_64_RE.test(nullifierHash)) return { ok: false, status: 400, error: "Invalid nullifierHash (expected 0x64hex)" };
  if (eventTypeRaw !== "impression" && eventTypeRaw !== "click" && eventTypeRaw !== "conversion") {
    return { ok: false, status: 400, error: "eventType must be impression, click, or conversion" };
  }
  const eventType = eventTypeRaw;

  const ag = ensureAgenticState(store);
  const offer =
    ag.retargetingOffers && Object.hasOwn(ag.retargetingOffers, offerId)
      ? ag.retargetingOffers[offerId]
      : undefined;
  if (!offer || !offer.active || offer.expiresAt <= nowSec) {
    return { ok: false, status: 404, error: "Active offer not found" };
  }

  const callerNorm = callerKey.trim().toLowerCase();
  const isOfferOwner = Boolean(callerNorm && offer.ownerKey.trim().toLowerCase() === callerNorm);
  const isGrantedPublisher = Boolean(
    callerNorm && Array.isArray(offer.publisherGrants) && offer.publisherGrants.includes(callerNorm)
  );
  if (!isNodeOperator && !isOfferOwner && !isGrantedPublisher) {
    return {
      ok: false,
      status: 403,
      error: "Forbidden: nullifier writes require operator, offer owner, or an offer-scoped publisher grant",
    };
  }

  if (!ag.retargetingNullifiers) ag.retargetingNullifiers = {};
  let stats = Object.hasOwn(ag.retargetingNullifiers, offerId) ? ag.retargetingNullifiers[offerId] : undefined;
  if (!stats) {
    stats = {
      impressions: 0,
      clicks: 0,
      conversions: 0,
      capRejections: 0,
      weekImpressions: {},
      weekClicks: {},
      weekConversions: {},
      weekCallerCounts: {},
    };
    ag.retargetingNullifiers[offerId] = stats;
  }
  if (!stats.weekCallerCounts) stats.weekCallerCounts = {};

  // Prune strictly expired week buckets (outside current +/- 1 ISO week) & cap weeks per offer
  const pruneExpiredWeeks = (bucketMap: Record<string, Record<string, number>>) => {
    for (const wk of Object.keys(bucketMap)) {
      if (!isAllowedIsoWeekBucket(wk, nowSec)) {
        delete bucketMap[wk];
      }
    }
    const weeks = Object.keys(bucketMap).sort();
    while (weeks.length > RETARGETING_MAX_WEEKS_PER_OFFER) {
      const oldest = weeks.shift();
      if (oldest && oldest !== epochWeek) delete bucketMap[oldest];
      else break;
    }
  };
  pruneExpiredWeeks(stats.weekImpressions);
  pruneExpiredWeeks(stats.weekClicks);
  pruneExpiredWeeks(stats.weekConversions);
  pruneExpiredWeeks(stats.weekCallerCounts);

  if (!Object.hasOwn(stats.weekImpressions, epochWeek)) stats.weekImpressions[epochWeek] = {};
  if (!Object.hasOwn(stats.weekClicks, epochWeek)) stats.weekClicks[epochWeek] = {};
  if (!Object.hasOwn(stats.weekConversions, epochWeek)) stats.weekConversions[epochWeek] = {};
  if (!Object.hasOwn(stats.weekCallerCounts, epochWeek)) stats.weekCallerCounts[epochWeek] = {};

  const capWeekMap = stats.weekImpressions[epochWeek];
  const clickWeekMap = stats.weekClicks[epochWeek];
  const convWeekMap = stats.weekConversions[epochWeek];
  const callerWeekMap = stats.weekCallerCounts[epochWeek];
  const callerBucketKey = isNodeOperator ? "operator" : callerNorm || "unknown";
  const callerLimit =
    isNodeOperator || isOfferOwner
      ? RETARGETING_MAX_NULLIFIERS_PER_OFFER
      : RETARGETING_MAX_NULLIFIERS_PER_CALLER_PER_WEEK;
  const consumeCallerSlot = () => {
    const used = Object.hasOwn(callerWeekMap, callerBucketKey) ? callerWeekMap[callerBucketKey] : 0;
    if (used >= callerLimit) return false;
    callerWeekMap[callerBucketKey] = used + 1;
    return true;
  };

  let deduplicated = false;
  if (eventType === "impression") {
    const hasKey = Object.hasOwn(capWeekMap, nullifierHash);
    if (!hasKey && Object.keys(capWeekMap).length >= RETARGETING_MAX_NULLIFIERS_PER_OFFER) {
      // Never evict live current-week frequency cap entries
      return { ok: false, status: 429, error: "nullifier_capacity_reached", retryAfterWeek: epochWeek };
    }
    const cur = hasKey ? capWeekMap[nullifierHash] : 0;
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
    if (!hasKey && !consumeCallerSlot()) {
      return { ok: false, status: 429, error: "caller_nullifier_quota_exceeded", retryAfterWeek: epochWeek };
    }
    capWeekMap[nullifierHash] = cur + 1;
    stats.impressions += 1;
  } else if (eventType === "click") {
    if (Object.hasOwn(clickWeekMap, nullifierHash)) {
      deduplicated = true;
    } else {
      if (Object.keys(clickWeekMap).length >= RETARGETING_MAX_NULLIFIERS_PER_OFFER) {
        return { ok: false, status: 429, error: "nullifier_capacity_reached", retryAfterWeek: epochWeek };
      }
      if (!consumeCallerSlot()) {
        return { ok: false, status: 429, error: "caller_nullifier_quota_exceeded", retryAfterWeek: epochWeek };
      }
      clickWeekMap[nullifierHash] = nowSec;
      stats.clicks += 1;
    }
  } else {
    if (Object.hasOwn(convWeekMap, nullifierHash)) {
      deduplicated = true;
    } else {
      if (Object.keys(convWeekMap).length >= RETARGETING_MAX_NULLIFIERS_PER_OFFER) {
        return { ok: false, status: 429, error: "nullifier_capacity_reached", retryAfterWeek: epochWeek };
      }
      if (!consumeCallerSlot()) {
        return { ok: false, status: 429, error: "caller_nullifier_quota_exceeded", retryAfterWeek: epochWeek };
      }
      convWeekMap[nullifierHash] = nowSec;
      stats.conversions += 1;
    }
  }

  store.persist();
  return {
    ok: true,
    offerId,
    epochWeek,
    eventType,
    deduplicated,
    impressionsThisWeek: Object.hasOwn(capWeekMap, nullifierHash) ? capWeekMap[nullifierHash] : 0,
    maxImpressionsPerWeek: offer.maxImpressionsPerWeek,
    zeroPixels: true,
  };
}

export function getRetargetingOfferMetrics(params: {
  store: FtdpStore;
  offerId: string;
  isAuthorizedOwnerOrOperator: boolean;
  nowSec?: number;
}):
  | {
      ok: true;
      data: Record<string, unknown>;
    }
  | { ok: false; status: number; error: string } {
  const ag = ensureAgenticState(params.store);
  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  const offer =
    ag.retargetingOffers && Object.hasOwn(ag.retargetingOffers, params.offerId)
      ? ag.retargetingOffers[params.offerId]
      : undefined;
  if (!offer) return { ok: false, status: 404, error: "Offer not found" };
  const stats =
    ag.retargetingNullifiers && Object.hasOwn(ag.retargetingNullifiers, params.offerId)
      ? ag.retargetingNullifiers[params.offerId]
      : undefined;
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
  const rawImpressions = stats?.impressions || 0;
  const rawClicks = stats?.clicks || 0;
  const rawConversions = stats?.conversions || 0;
  const rawUniqueConversions = uniqueConversions.size;
  const rawCapRejections = stats?.capRejections || 0;

  if (!params.isAuthorizedOwnerOrOperator) {
    const dailyEpoch = Math.floor(nowSec / COARSE_DAILY_EPOCH_SEC);
    const weeklyEpoch = Math.floor(nowSec / (7 * COARSE_DAILY_EPOCH_SEC));
    const stream = createDeterministicByteStream(
      getOrInitEpochNoiseSecret(params.store),
      // Pin public noised offer metrics to weekly epoch so daily polling cannot average out noise
      `offer-metrics:${offer.offerId}:${weeklyEpoch}`
    );
    // Scale sensitivity to RETARGETING_MAX_WEEKS_PER_OFFER since cumulative stats span up to 4 weeks
    const maxWeeks = RETARGETING_MAX_WEEKS_PER_OFFER;
    const rhoPerStat = epsilonDeltaToRho(1.0, 1e-6) / 6;
    const unitSigmaSq = rhoToSigmaSquared(rhoPerStat, maxWeeks);
    const impSigmaSq = rhoToSigmaSquared(rhoPerStat, Math.max(1, offer.maxImpressionsPerWeek) * maxWeeks);
    const noisyReach = Math.max(RETARGETING_COHORT_K_THRESHOLD, uniqueReach + sampleDiscreteGaussian(rhoToSigmaSquared(rhoPerStat, 1), stream));
    const noisyImpressions = Math.max(noisyReach, rawImpressions + sampleDiscreteGaussian(impSigmaSq, stream));
    const noisyClicks = Math.max(0, rawClicks + sampleDiscreteGaussian(unitSigmaSq, stream));
    const noisyConversions = Math.max(0, rawConversions + sampleDiscreteGaussian(unitSigmaSq, stream));
    const noisyUniqueConv = Math.max(0, rawUniqueConversions + sampleDiscreteGaussian(unitSigmaSq, stream));
    const noisyCapRej = Math.max(0, rawCapRejections + sampleDiscreteGaussian(impSigmaSq, stream));
    void dailyEpoch;
    return {
      ok: true,
      data: {
        offerId: offer.offerId,
        unionId: offer.unionId,
        topic: offer.topic,
        kSatisfied: true,
        kThreshold: RETARGETING_COHORT_K_THRESHOLD,
        uniqueReach: noisyReach,
        impressions: noisyImpressions,
        clicks: noisyClicks,
        conversions: noisyConversions,
        uniqueConversions: noisyUniqueConv,
        capRejections: noisyCapRej,
        ctrPct: noisyImpressions > 0 ? Math.round((Math.min(noisyClicks, noisyImpressions) / noisyImpressions) * 10_000) / 100 : 0,
        conversionRatePct: noisyReach > 0 ? Math.round((Math.min(noisyUniqueConv, noisyReach) / noisyReach) * 10_000) / 100 : 0,
        privacyMode: "nullifier-zk-cap-dp",
        mechanism: "discrete-gaussian-zcdp",
        zeroPixels: true,
        zeroPii: true,
      },
    };
  }
  return {
    ok: true,
    data: {
      offerId: offer.offerId,
      unionId: offer.unionId,
      topic: offer.topic,
      kSatisfied: uniqueReach >= RETARGETING_COHORT_K_THRESHOLD,
      kThreshold: RETARGETING_COHORT_K_THRESHOLD,
      uniqueReach,
      impressions: rawImpressions,
      clicks: rawClicks,
      conversions: rawConversions,
      uniqueConversions: rawUniqueConversions,
      capRejections: rawCapRejections,
      ctrPct: rawImpressions > 0 ? Math.round((rawClicks / rawImpressions) * 10_000) / 100 : 0,
      conversionRatePct: uniqueReach > 0 ? Math.round((rawUniqueConversions / uniqueReach) * 10_000) / 100 : 0,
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
  const rec =
    ag.blindFollows && Object.hasOwn(ag.blindFollows, params.followId)
      ? ag.blindFollows[params.followId]
      : undefined;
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
  isNodeOperator?: boolean;
  rawBody: unknown;
  nowSec: number;
}):
  | {
      ok: true;
      drop: Omit<StoredBlindMerchantDrop, "ownerKey">;
      blindFollowersReached: number;
      blindFollowersSuppressed: boolean;
      emailsExposed: 0;
    }
  | { ok: false; status: number; error: string } {
  const { store, ownerKey, isNodeOperator = false, rawBody, nowSec } = params;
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
  if (!isDomainOwnedByCaller(store, domain, ownerKey, isNodeOperator)) {
    return {
      ok: false,
      status: 403,
      error: "domain_not_verified: verify DNS ownership of this domain before publishing blind drops",
    };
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

  const rawBlindFollowersReached = Object.values(ag.blindFollows || {}).filter(
    (f) => !f.revokedAt && f.domain === domain && f.alertTypes.includes(alertType)
  ).length;
  const blindFollowersSuppressed = rawBlindFollowersReached < RETARGETING_COHORT_K_THRESHOLD;
  let blindFollowersReached = 0;
  if (!blindFollowersSuppressed) {
    const dailyEpoch = Math.floor(nowSec / COARSE_DAILY_EPOCH_SEC);
    const stream = createDeterministicByteStream(
      getOrInitEpochNoiseSecret(store),
      `blind-drop-reach:${domain}:${alertType}:${dailyEpoch}`
    );
    const sigmaSq = rhoToSigmaSquared(epsilonDeltaToRho(1.0, 1e-6), 1);
    blindFollowersReached = Math.max(
      RETARGETING_COHORT_K_THRESHOLD,
      rawBlindFollowersReached + sampleDiscreteGaussian(sigmaSq, stream)
    );
  }
  store.persist();

  const { ownerKey: _omitted, ...publicDrop } = stored;
  return {
    ok: true,
    drop: publicDrop,
    blindFollowersReached,
    blindFollowersSuppressed,
    emailsExposed: 0,
  };
}

export function listBlindDropsForFollowHashes(params: {
  store: FtdpStore;
  followHashes: string[];
  nowSec: number;
}): Array<
  Omit<StoredBlindMerchantDrop, "ownerKey"> & {
    followHash: string;
    offerId: string;
    sponsorName: string;
    unionId: string;
    topic: string;
    intentStages: string[];
    maxImpressionsPerWeek: number;
    canonicalPayload: string;
    catalogSignatureHex: string;
    catalogPubkeyHex: string;
  }
> {
  const { store, followHashes, nowSec } = params;
  const validHashes = new Set(
    followHashes.map((h) => String(h || "").trim().toLowerCase()).filter((h) => HASH_64_RE.test(h)).slice(0, 30)
  );
  if (validHashes.size === 0) return [];
  const ag = ensureAgenticState(store);
  const { privateKey, publicKeyHex } = getCatalogSigningKeypair(store);
  const activeByDomain = new Map<string, StoredBlindFollow[]>();
  for (const f of Object.values(ag.blindFollows || {})) {
    if (f.revokedAt || !validHashes.has(f.followHash)) continue;
    const arr = activeByDomain.get(f.domain) || [];
    arr.push(f);
    activeByDomain.set(f.domain, arr);
  }
  const out: Array<
    Omit<StoredBlindMerchantDrop, "ownerKey"> & {
      followHash: string;
      offerId: string;
      sponsorName: string;
      unionId: string;
      topic: string;
      intentStages: string[];
      maxImpressionsPerWeek: number;
      canonicalPayload: string;
      catalogSignatureHex: string;
      catalogPubkeyHex: string;
    }
  > = [];
  for (const d of Object.values(ag.blindDrops || {})) {
    if (d.expiresAt <= nowSec) continue;
    const matches = activeByDomain.get(d.domain);
    if (!matches) continue;
    for (const f of matches) {
      if (!f.alertTypes.includes(d.alertType)) continue;
      const { ownerKey: _omitted, ...publicDrop } = d;
      const signFields = {
        offerId: d.dropId,
        sponsorName: d.domain,
        unionId: "blind-follow",
        domain: d.domain,
        topic: d.alertType,
        intentStages: [] as string[],
        headline: d.headline,
        bodyText: d.bodyText,
        offerUsdc: d.offerUsdc,
        ctaUrl: d.ctaUrl,
        maxImpressionsPerWeek: 1,
        expiresAt: d.expiresAt,
      };
      const canonicalPayload = canonicalizeOfferSigningPayload(signFields);
      const catalogSignatureHex = crypto.sign(null, Buffer.from(canonicalPayload, "utf8"), privateKey).toString("hex");
      out.push({
        ...publicDrop,
        followHash: f.followHash,
        ...signFields,
        canonicalPayload,
        catalogSignatureHex,
        catalogPubkeyHex: publicKeyHex,
      });
      break;
    }
  }
  out.sort((a, b) => b.createdAt - a.createdAt);
  return out.slice(0, 40);
}

// ==================== 5 ADVANCED PANORAMA / DATA UNION RETARGETING CAPABILITIES ====================

export type AttentionTier = "deep" | "engaged" | "casual" | "low_confidence";

export interface StoredSuppressionEntry {
  suppressionId: string;
  ownerKey: string;
  offerId?: string;
  domain?: string;
  suppressedHashes: string[];
  createdAt: number;
  expiresAt: number;
}

export interface StoredWarmCategoryPool {
  poolKey: string;
  unionId: string;
  category: string;
  stage: "cart" | "checkout" | "comparison";
  dayBucket: string;
  merchantHashes: Record<string, number>;
  totalEvents: number;
  updatedAt: number;
}

export interface StoredLookalikeReceipt {
  receiptHash: string;
  unionId: string;
  seedCohortCount: number;
  seedKeyHashCount: number;
  outputCohortCount: number;
  kThreshold: number;
  createdAt: number;
}

const DAY_BUCKET_RE = /^\d{4}-\d{2}-\d{2}$/;
const WARM_STAGES = new Set(["cart", "checkout", "comparison"]);
const ATTENTION_TIERS: Record<AttentionTier, number> = {
  deep: 1.85,
  engaged: 1.35,
  casual: 1.0,
  low_confidence: 0.5,
};

/**
 * Capability 5: Verified Human Attention Tiers (Anti-Bot Bid Multiplier, zero CAPTCHAs/biometrics).
 */
export function computeAttentionTierAndMultiplier(params: {
  avgDwellSeconds?: number;
  maxScrollPct?: number;
  interactionSignals?: number;
  botFlagged?: boolean;
}): {
  attentionTier: AttentionTier;
  attentionMultiplier: number;
  publisherSplitBps: 9650;
  protocolFeeBps: 350;
  biometricsUsed: false;
  captchaRequired: false;
} {
  const dwell = Math.max(0, Number(params.avgDwellSeconds || 0));
  const scroll = Math.max(0, Math.min(100, Number(params.maxScrollPct || 0)));
  const interactions = Math.max(0, Math.floor(Number(params.interactionSignals || 0)));
  let attentionTier: AttentionTier = "casual";
  if (params.botFlagged === true || (dwell > 0 && dwell < 10 && scroll < 15 && interactions === 0)) {
    attentionTier = "low_confidence";
  } else if (dwell >= 180 || (scroll >= 75 && dwell >= 30)) {
    attentionTier = "deep";
  } else if (dwell >= 45 || scroll >= 40 || interactions >= 2) {
    attentionTier = "engaged";
  }
  return {
    attentionTier,
    attentionMultiplier: ATTENTION_TIERS[attentionTier],
    publisherSplitBps: 9650,
    protocolFeeBps: 350,
    biometricsUsed: false,
    captchaRequired: false,
  };
}

/**
 * Capability 1: Lookalike Cohort Seed Exchange (Clean Room -> Panorama, zero customer emails).
 */
export function generateLookalikeCohorts(params: {
  store: FtdpStore;
  ownerKey: string;
  rawBody: unknown;
  nowSec: number;
}):
  | {
      ok: true;
      data: {
        unionId: string;
        epochWeek: string;
        kThreshold: number;
        mechanism: "discrete-gaussian-zcdp";
        receiptHash: string;
        seedKeyHashesConsumed: number;
        cohorts: Array<{
          cohortKey: string;
          topic: string;
          intentStage: string;
          affinityScore: number;
          noisyPoolSize: number;
          kSatisfied: true;
        }>;
        zeroPii: true;
        rawSeedsStored: false;
      };
    }
  | { ok: false; status: number; error: string } {
  const { store, ownerKey, rawBody, nowSec } = params;
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return { ok: false, status: 400, error: "Payload must be a JSON object" };
  }
  const obj = rawBody as Record<string, unknown>;
  const rawUnionId = typeof obj.unionId === "string" && obj.unionId.trim() ? obj.unionId.trim() : "ftdp-panorama-behavioral-ad-union";
  const unionId = resolveCanonicalUnionId(rawUnionId);
  const ag = ensureAgenticState(store);
  if (!Object.hasOwn(ag.unionCatalog, unionId)) {
    return { ok: false, status: 404, error: `Unknown Data Union: ${rawUnionId}` };
  }

  const seedCohortsRaw = Array.isArray(obj.seedCohorts) ? obj.seedCohorts.slice(0, 20) : [];
  const seedTopics = new Map<string, number>();
  const seedStages = new Set<string>();
  for (const sc of seedCohortsRaw) {
    if (!sc || typeof sc !== "object") continue;
    const item = sc as Record<string, unknown>;
    const topic = String(item.topic || "").trim().toLowerCase();
    if (!TOPIC_SLUG_RE.test(topic)) continue;
    const weightRaw = Number(item.weight ?? 1);
    const weight = Number.isFinite(weightRaw) ? Math.max(0.1, Math.min(10, weightRaw)) : 1;
    seedTopics.set(topic, Math.max(seedTopics.get(topic) || 0, weight));
    const st = String(item.intentStage || "").trim().toLowerCase();
    if (RETARGETING_ALLOWED_INTENT_STAGES.has(st)) seedStages.add(st);
  }

  const seedKeyHashesRaw = Array.isArray(obj.seedKeyHashes) ? obj.seedKeyHashes.slice(0, 5000) : [];
  const validSeedHashCount = seedKeyHashesRaw.filter(
    (h) => typeof h === "string" && HASH_64_RE.test(h.trim())
  ).length;
  if (seedTopics.size === 0 && validSeedHashCount === 0) {
    return { ok: false, status: 400, error: "Provide seedCohorts or salted 0x64hex seedKeyHashes" };
  }

  const budget = checkAndConsumeCrossEpochBudget(store, {
    unionId,
    topicFilter: "retarget-lookalike",
    buyerKey: ownerKey,
    nowSec,
    strict: true,
    dryRun: false,
    epochDurationSec: COARSE_DAILY_EPOCH_SEC,
  });
  if (!budget.allowed) {
    return { ok: false, status: 429, error: budget.error || "cross_epoch_privacy_budget_exhausted" };
  }

  const topKRaw = Number(obj.topK ?? 10);
  const topK = Number.isFinite(topKRaw) ? Math.max(1, Math.min(15, Math.floor(topKRaw))) : 10;
  const epochWeek = currentIsoWeekBucket(nowSec);
  const dailyEpoch = Math.floor(nowSec / COARSE_DAILY_EPOCH_SEC);
  const noiseSecret = getOrInitEpochNoiseSecret(store);

  const buckets = new Map<string, { topic: string; stage: string; contributors: Set<string>; volume: number }>();
  const actorVolume = new Map<string, number>();
  for (const sig of ag.signals[unionId] || []) {
    const meta = sig.metadata as Record<string, unknown> | undefined;
    const contribHash = typeof meta?.contributorIdHash === "string" ? meta.contributorIdHash : undefined;
    if (
      (sig.publisherId && isConsentRevoked(store, { unionId, uidHash: sig.publisherId })) ||
      (contribHash && isConsentRevoked(store, { unionId, uidHash: contribHash }))
    ) {
      continue;
    }
    const topic = String(sig.category || "general-web").trim().toLowerCase();
    if (!TOPIC_SLUG_RE.test(topic)) continue;
    const stRaw = String(sig.engagementBucket || "open-web").split(":")[0]?.trim().toLowerCase() || "open-web";
    const stage = RETARGETING_ALLOWED_INTENT_STAGES.has(stRaw) ? stRaw : "open-web";
    const sybilGroup = typeof meta?.sybilGroupHash === "string" && meta.sybilGroupHash ? meta.sybilGroupHash : undefined;
    const contribActor = sybilGroup ? `sg:${sybilGroup}` : sig.publisherId;
    const actorKey = `${topic}:${stage}:${contribActor}`;
    const prior = actorVolume.get(actorKey) || 0;
    const remaining = MAX_RETARGETING_ACTOR_WEIGHT - prior;
    if (remaining <= 0) continue;
    const rawW = Math.max(1, Math.floor(Number.isFinite(sig.weight) ? Number(sig.weight) : 1));
    const clampedW = Math.min(remaining, rawW);
    actorVolume.set(actorKey, prior + clampedW);

    const k = `${topic}:${stage}`;
    let b = buckets.get(k);
    if (!b) {
      b = { topic, stage, contributors: new Set(), volume: 0 };
      buckets.set(k, b);
    }
    b.contributors.add(sig.publisherId);
    b.volume += clampedW;
  }

  const eligibleBuckets = Array.from(buckets.values()).filter(
    (b) => b.contributors.size >= RETARGETING_COHORT_K_THRESHOLD
  );
  const rhoPerCohort = epsilonDeltaToRho(1.0, 1e-6) / Math.max(1, eligibleBuckets.length);
  const sigmaSq = rhoToSigmaSquared(rhoPerCohort, MAX_RETARGETING_ACTOR_WEIGHT * Math.SQRT2);

  const ranked: Array<{
    cohortKey: string;
    topic: string;
    intentStage: string;
    affinityScore: number;
    noisyPoolSize: number;
    kSatisfied: true;
  }> = [];

  for (const b of eligibleBuckets) {
    const stream = createDeterministicByteStream(
      noiseSecret,
      `lookalike:${unionId}:${b.topic}:${b.stage}:${epochWeek}:${dailyEpoch}`
    );
    const noisyPoolSize = Math.max(RETARGETING_COHORT_K_THRESHOLD, b.volume + sampleDiscreteGaussian(sigmaSq, stream));
    const topicBoost = seedTopics.get(b.topic) || 0;
    const stageBoost = seedStages.has(b.stage) ? 0.35 : 0;
    const baseSignalScore = Math.min(0.65, Math.log10(noisyPoolSize + 1) / 4);
    const affinityScore = Math.round(Math.min(0.99, Math.max(0.1, baseSignalScore + (topicBoost > 0 ? 0.45 : 0) + stageBoost)) * 100) / 100;
    ranked.push({
      cohortKey: `${b.topic}:${b.stage}:${epochWeek}`,
      topic: b.topic,
      intentStage: b.stage,
      affinityScore,
      noisyPoolSize,
      kSatisfied: true,
    });
  }

  ranked.sort((a, b) => b.affinityScore - a.affinityScore || b.noisyPoolSize - a.noisyPoolSize);
  const topCohorts = ranked.slice(0, topK);

  const receiptHash = `0x${crypto
    .createHash("sha256")
    .update(JSON.stringify({ unionId, epochWeek, seedTopicCount: seedTopics.size, validSeedHashCount, topCohorts }), "utf8")
    .digest("hex")}`;

  if (!ag.retargetingLookalikes) ag.retargetingLookalikes = [];
  ag.retargetingLookalikes.unshift({
    receiptHash,
    unionId,
    seedCohortCount: seedTopics.size,
    seedKeyHashCount: validSeedHashCount,
    outputCohortCount: topCohorts.length,
    kThreshold: RETARGETING_COHORT_K_THRESHOLD,
    createdAt: nowSec,
  });
  ag.retargetingLookalikes = ag.retargetingLookalikes.slice(0, 100);
  store.persist();

  return {
    ok: true,
    data: {
      unionId,
      epochWeek,
      kThreshold: RETARGETING_COHORT_K_THRESHOLD,
      mechanism: "discrete-gaussian-zcdp",
      receiptHash,
      seedKeyHashesConsumed: validSeedHashCount,
      cohorts: topCohorts,
      zeroPii: true,
      rawSeedsStored: false,
    },
  };
}

/**
 * Capability 2: Suppression-Only "Already Bought" Blind Filter (stops wasting ads on converters).
 */
export function publishBlindSuppressions(params: {
  store: FtdpStore;
  ownerKey: string;
  isNodeOperator?: boolean;
  rawBody: unknown;
  nowSec: number;
}): { ok: true; suppressionId: string; count: number; expiresAt: number; emailsStored: false } | { ok: false; status: number; error: string } {
  const { store, ownerKey, isNodeOperator = false, rawBody, nowSec } = params;
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return { ok: false, status: 400, error: "Payload must be a JSON object" };
  }
  const obj = rawBody as Record<string, unknown>;
  const offerId = typeof obj.offerId === "string" && OFFER_ID_RE.test(obj.offerId.trim()) ? obj.offerId.trim() : undefined;
  let domain: string | undefined;
  if (typeof obj.domain === "string" && obj.domain.trim()) {
    const cleanDomain = obj.domain.trim().toLowerCase().replace(/^www\./, "").replace(/\.+$/, "");
    if (!DOMAIN_RE.test(cleanDomain) || isPrivateOrLocalHostname(cleanDomain)) {
      return { ok: false, status: 400, error: "Invalid public domain" };
    }
    domain = cleanDomain;
  }
  if (!offerId && !domain) {
    return { ok: false, status: 400, error: "Provide offerId or domain" };
  }
  const ag = ensureAgenticState(store);
  if (offerId) {
    const offer =
      ag.retargetingOffers && Object.hasOwn(ag.retargetingOffers, offerId)
        ? ag.retargetingOffers[offerId]
        : undefined;
    if (!offer) {
      return { ok: false, status: 404, error: "Offer not found" };
    }
    if (!isNodeOperator && offer.ownerKey !== ownerKey) {
      return { ok: false, status: 403, error: "Forbidden: only the offer owner can publish suppressions for this offer" };
    }
  }
  if (domain && !isDomainOwnedByCaller(store, domain, ownerKey, isNodeOperator)) {
    return {
      ok: false,
      status: 403,
      error: "domain_not_verified: verify DNS ownership of this domain before publishing suppressions",
    };
  }
  const rawHashes = Array.isArray(obj.suppressedHashes) ? obj.suppressedHashes.slice(0, 5000) : [];
  const suppressedHashes = Array.from(
    new Set(
      rawHashes
        .map((h) => String(h || "").trim().toLowerCase())
        .filter((h) => HASH_64_RE.test(h))
    )
  );
  if (suppressedHashes.length === 0) {
    return { ok: false, status: 400, error: "Provide at least one valid 0x64hex salted post_purchase / nullifier hash" };
  }
  const ttlHoursRaw = Number(obj.ttlHours ?? 720);
  const ttlHours = Number.isFinite(ttlHoursRaw) ? Math.max(1, Math.min(2160, Math.floor(ttlHoursRaw))) : 720;
  const expiresAt = nowSec + ttlHours * 3600;
  const suppressionId = `rts_${crypto.randomBytes(8).toString("hex")}`;

  if (!ag.retargetingSuppressions) ag.retargetingSuppressions = {};
  for (const [k, s] of Object.entries(ag.retargetingSuppressions)) {
    if (s.expiresAt <= nowSec) delete ag.retargetingSuppressions[k];
  }
  const activeSuppressions = Object.values(ag.retargetingSuppressions);
  if (!isNodeOperator) {
    const ownerActiveCount = activeSuppressions.filter((s) => s.ownerKey === ownerKey).length;
    if (ownerActiveCount >= RETARGETING_MAX_SUPPRESSIONS_PER_OWNER) {
      return {
        ok: false,
        status: 429,
        error: `Maximum ${RETARGETING_MAX_SUPPRESSIONS_PER_OWNER} active suppression lists per account`,
      };
    }
  }
  if (activeSuppressions.length >= RETARGETING_MAX_SUPPRESSIONS) {
    return {
      ok: false,
      status: 429,
      error: "Suppression capacity reached; wait for expired entries to clear",
    };
  }
  ag.retargetingSuppressions[suppressionId] = {
    suppressionId,
    ownerKey,
    ...(offerId ? { offerId } : {}),
    ...(domain ? { domain } : {}),
    suppressedHashes,
    createdAt: nowSec,
    expiresAt,
  };
  store.persist();
  return { ok: true, suppressionId, count: suppressedHashes.length, expiresAt, emailsStored: false };
}

export function listBlindSuppressions(params: {
  store: FtdpStore;
  nowSec: number;
  offerId?: string;
  domain?: string;
}): {
  epochWeek: string;
  count: number;
  suppressedHashes: string[];
  zeroPii: true;
} {
  const { store, nowSec, offerId, domain } = params;
  const cleanDomain = domain ? domain.trim().toLowerCase().replace(/^www\./, "").replace(/\.+$/, "") : "";
  if (!offerId && !cleanDomain) {
    return {
      epochWeek: currentIsoWeekBucket(nowSec),
      count: 0,
      suppressedHashes: [],
      zeroPii: true,
    };
  }
  const ag = ensureAgenticState(store);
  const out = new Set<string>();
  for (const s of Object.values(ag.retargetingSuppressions || {})) {
    if (s.expiresAt <= nowSec) continue;
    if (offerId && s.offerId !== offerId) continue;
    if (cleanDomain && s.domain !== cleanDomain) continue;
    for (const h of s.suppressedHashes) out.add(h);
    if (out.size >= 5000) break;
  }
  return {
    epochWeek: currentIsoWeekBucket(nowSec),
    count: out.size,
    suppressedHashes: Array.from(out).slice(0, 5000),
    zeroPii: true,
  };
}

/**
 * Capability 3: Cross-Merchant "Warm Category" Abandonment Pools (`category:cart:YYYY-MM-DD`).
 * Never accepts SKUs, emails, URLs, or cart line items.
 * Isolated strictly in `ag.warmCategoryPools` (never injected into global `ag.signals`).
 */
export function recordWarmCategoryAbandonment(params: {
  store: FtdpStore;
  ownerKey: string;
  isNodeOperator?: boolean;
  rawBody: unknown;
  nowSec: number;
}): { ok: true; poolKey: string; unionId: string; acceptedCount: number; piiFields: 0 } | { ok: false; status: number; error: string } {
  const { store, ownerKey, isNodeOperator = false, rawBody, nowSec } = params;
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return { ok: false, status: 400, error: "Payload must be a JSON object" };
  }
  const obj = rawBody as Record<string, unknown>;
  const allowed = new Set(["unionId", "merchantId", "category", "stage", "dayBucket", "count"]);
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k)) {
      return { ok: false, status: 400, error: `Prohibited or unknown field (zero SKUs/PII allowed): ${k}` };
    }
  }
  const piiHit = scanForRawPii(obj, "warm_abandonment", 0, allowed);
  if (piiHit) {
    return { ok: false, status: 400, error: `pii_forbidden: ${piiHit.reason} in ${piiHit.field}` };
  }
  const category = String(obj.category || "").trim().toLowerCase();
  if (!TOPIC_SLUG_RE.test(category)) return { ok: false, status: 400, error: "Invalid category slug" };
  const stageRaw = String(obj.stage || "cart").trim().toLowerCase();
  if (!WARM_STAGES.has(stageRaw)) return { ok: false, status: 400, error: "stage must be cart, checkout, or comparison" };
  const stage = stageRaw as "cart" | "checkout" | "comparison";
  const todayUtc = new Date(nowSec * 1000).toISOString().slice(0, 10);
  const yesterdayUtc = new Date((nowSec - 86_400) * 1000).toISOString().slice(0, 10);
  const tomorrowUtc = new Date((nowSec + 86_400) * 1000).toISOString().slice(0, 10);
  let dayRaw = todayUtc;
  if (obj.dayBucket !== undefined) {
    const candidateDay = typeof obj.dayBucket === "string" ? obj.dayBucket.trim() : "";
    if (!DAY_BUCKET_RE.test(candidateDay) || (candidateDay !== todayUtc && candidateDay !== yesterdayUtc && candidateDay !== tomorrowUtc)) {
      return { ok: false, status: 400, error: "dayBucket must be within current +/- 1 UTC day (YYYY-MM-DD)" };
    }
    dayRaw = candidateDay;
  }
  const merchantRaw = String(obj.merchantId || "").trim().toLowerCase();
  if (!merchantRaw || merchantRaw.length < 3 || merchantRaw.length > 96 || merchantRaw.includes("@")) {
    return { ok: false, status: 400, error: "Valid opaque merchantId slug or domain is required" };
  }
  // Bind non-operator merchant identity strictly to verified ownerKey so one account cannot forge k>=20 merchants
  const merchantIdentity = isNodeOperator ? merchantRaw : ownerKey.trim().toLowerCase();
  const merchantHash = crypto
    .createHash("sha256")
    .update(`ftdp:merchant:${merchantIdentity}`, "utf8")
    .digest("hex")
    .slice(0, 20);
  const countRaw = Number(obj.count ?? 1);
  const requestedCount = Number.isFinite(countRaw)
    ? Math.max(1, Math.min(MAX_WARM_EVENTS_PER_MERCHANT_DAY, Math.floor(countRaw)))
    : 1;

  const ag = ensureAgenticState(store);
  const rawUnionId = typeof obj.unionId === "string" && obj.unionId.trim() ? obj.unionId.trim() : "ftdp-panorama-behavioral-ad-union";
  const unionId = resolveCanonicalUnionId(rawUnionId);
  if (!Object.hasOwn(ag.unionCatalog, unionId)) {
    return { ok: false, status: 404, error: `Unknown Data Union: ${rawUnionId}` };
  }

  const poolKey = `${unionId}:${category}:${stage}:${dayRaw}`;
  if (!ag.warmCategoryPools) ag.warmCategoryPools = {};
  const existing = Object.hasOwn(ag.warmCategoryPools, poolKey)
    ? ag.warmCategoryPools[poolKey]
    : {
        poolKey,
        unionId,
        category,
        stage,
        dayBucket: dayRaw,
        merchantHashes: {},
        totalEvents: 0,
        updatedAt: nowSec,
      };
  const priorMerchantTotal = Object.hasOwn(existing.merchantHashes, merchantHash)
    ? existing.merchantHashes[merchantHash]
    : 0;
  const remainingQuota = MAX_WARM_EVENTS_PER_MERCHANT_DAY - priorMerchantTotal;
  if (remainingQuota <= 0) {
    return { ok: false, status: 429, error: "merchant_daily_warm_pool_cap_reached" };
  }
  const acceptedCount = Math.min(remainingQuota, requestedCount);
  existing.merchantHashes[merchantHash] = priorMerchantTotal + acceptedCount;
  existing.totalEvents += acceptedCount;
  existing.updatedAt = nowSec;
  ag.warmCategoryPools[poolKey] = existing;
  pruneAgenticMap(ag.warmCategoryPools, 2000, (p) => p.updatedAt);
  store.persist();

  return { ok: true, poolKey, unionId, acceptedCount, piiFields: 0 };
}

export function listWarmCategoryPools(params: {
  store: FtdpStore;
  nowSec: number;
  category?: string;
  unionId?: string;
}): {
  kThreshold: number;
  mechanism: "discrete-gaussian-zcdp";
  suppressedPools: number;
  zeroPii: true;
  pools: Array<{
    poolKey: string;
    unionId: string;
    category: string;
    stage: string;
    dayBucket: string;
    merchantCount: number;
    noisyEventVolume: number;
    kSatisfied: true;
  }>;
} {
  const { store, nowSec, category, unionId } = params;
  const ag = ensureAgenticState(store);
  const catFilter = category ? category.trim().toLowerCase() : "";
  const unionFilter = unionId && unionId.trim() ? resolveCanonicalUnionId(unionId.trim()) : "";
  const dailyEpoch = Math.floor(nowSec / COARSE_DAILY_EPOCH_SEC);
  const noiseSecret = getOrInitEpochNoiseSecret(store);
  let suppressedPools = 0;
  const eligible: Array<{ pool: StoredWarmCategoryPool; merchantCount: number }> = [];

  for (const p of Object.values(ag.warmCategoryPools || {})) {
    if (catFilter && p.category !== catFilter) continue;
    if (unionFilter && p.unionId !== unionFilter) continue;
    const merchantCount = Object.keys(p.merchantHashes).length;
    if (merchantCount < RETARGETING_COHORT_K_THRESHOLD) {
      suppressedPools += 1;
      continue;
    }
    eligible.push({ pool: p, merchantCount });
  }

  const rhoPerPool = epsilonDeltaToRho(1.0, 1e-6) / Math.max(1, eligible.length);
  const sigmaSq = rhoToSigmaSquared(rhoPerPool, MAX_WARM_EVENTS_PER_MERCHANT_DAY);
  const pools: Array<{
    poolKey: string;
    unionId: string;
    category: string;
    stage: string;
    dayBucket: string;
    merchantCount: number;
    noisyEventVolume: number;
    kSatisfied: true;
  }> = [];

  const weeklyEpoch = Math.floor(nowSec / (7 * COARSE_DAILY_EPOCH_SEC));
  void dailyEpoch;
  for (const { pool: p, merchantCount } of eligible) {
    const stream = createDeterministicByteStream(
      noiseSecret,
      // Weekly epoch pin prevents day-over-day noise averaging on public warm pools
      `warm-pool:${p.poolKey}:${weeklyEpoch}`
    );
    const noisyEventVolume = Math.max(
      RETARGETING_COHORT_K_THRESHOLD,
      p.totalEvents + sampleDiscreteGaussian(sigmaSq, stream)
    );
    // Coarsely bucket merchantCount so exact merchant cardinality is never leaked while preserving >= 20 floor
    const bucketedMerchantCount =
      merchantCount < 50
        ? Math.floor(merchantCount / 5) * 5
        : merchantCount < 100
          ? Math.floor(merchantCount / 10) * 10
          : Math.floor(merchantCount / 25) * 25;
    pools.push({
      poolKey: p.poolKey,
      unionId: p.unionId,
      category: p.category,
      stage: p.stage,
      dayBucket: p.dayBucket,
      merchantCount: bucketedMerchantCount,
      noisyEventVolume,
      kSatisfied: true,
    });
  }
  pools.sort((a, b) => b.noisyEventVolume - a.noisyEventVolume);
  return {
    kThreshold: RETARGETING_COHORT_K_THRESHOLD,
    mechanism: "discrete-gaussian-zcdp",
    suppressedPools,
    zeroPii: true,
    pools: pools.slice(0, 100),
  };
}

/**
 * Capability 4: Panorama First-Party Context-Slot Auctions (zero cookies, zero user IDs).
 */
export function evaluateContextSlotAuction(params: {
  store: FtdpStore;
  topic: string;
  unionId?: string;
  cohortPass?: string;
  avgDwellSeconds?: number;
  maxScrollPct?: number;
  interactionSignals?: number;
  nowSec: number;
}): {
  topic: string;
  unionId: string;
  unionHeatScore: number;
  heatSuppressed: boolean;
  activeOfferCount: number;
  cohortPassAccepted: boolean;
  cohortPassVerified: false;
  attentionTier: AttentionTier;
  attentionMultiplier: number;
  attentionVerified: false;
  suggestedCpmFloorUsdc: number;
  publisherSplitBps: 9650;
  protocolFeeBps: 350;
  cookieUsed: false;
  zeroPii: true;
  topOfferPreview: {
    offerId: string;
    sponsorName: string;
    headline: string;
    offerUsdc: number;
  } | null;
} {
  const { store, nowSec } = params;
  const cleanTopic = TOPIC_SLUG_RE.test(String(params.topic || "").trim().toLowerCase())
    ? String(params.topic).trim().toLowerCase()
    : "general-web";
  const ag = ensureAgenticState(store);
  const rawUnionId = params.unionId ? params.unionId.trim() : "ftdp-panorama-behavioral-ad-union";
  const canonicalCandidate = resolveCanonicalUnionId(rawUnionId);
  const unionId = Object.hasOwn(ag.unionCatalog, canonicalCandidate)
    ? canonicalCandidate
    : "ftdp-panorama-behavioral-ad-union";

  const contributors = new Set<string>();
  const actorVolume = new Map<string, number>();
  let matchingSignals = 0;
  for (const sig of ag.signals[unionId] || []) {
    const meta = sig.metadata as Record<string, unknown> | undefined;
    const contribHash = typeof meta?.contributorIdHash === "string" ? meta.contributorIdHash : undefined;
    if (
      (sig.publisherId && isConsentRevoked(store, { unionId, uidHash: sig.publisherId })) ||
      (contribHash && isConsentRevoked(store, { unionId, uidHash: contribHash }))
    ) {
      continue;
    }
    if (String(sig.category || "").toLowerCase() === cleanTopic) {
      const sybilGroup = typeof meta?.sybilGroupHash === "string" && meta.sybilGroupHash ? meta.sybilGroupHash : undefined;
      const contribActor = sybilGroup ? `sg:${sybilGroup}` : sig.publisherId;
      const prior = actorVolume.get(contribActor) || 0;
      const rem = MAX_RETARGETING_ACTOR_WEIGHT - prior;
      if (rem <= 0) continue;
      const w = Math.min(rem, Math.max(1, Math.floor(Number.isFinite(sig.weight) ? Number(sig.weight) : 1)));
      actorVolume.set(contribActor, prior + w);
      contributors.add(contribActor);
      matchingSignals += w;
    }
  }
  const heatSuppressed = contributors.size < RETARGETING_COHORT_K_THRESHOLD;
  let unionHeatScore = 0;
  if (!heatSuppressed) {
    const weeklyEpoch = Math.floor(nowSec / (7 * COARSE_DAILY_EPOCH_SEC));
    const stream = createDeterministicByteStream(
      getOrInitEpochNoiseSecret(store),
      // Pin public heat score to weekly epoch so day-over-day queries cannot average out noise
      `context-slot-heat:${unionId}:${cleanTopic}:${weeklyEpoch}`
    );
    const sigmaSq = rhoToSigmaSquared(epsilonDeltaToRho(1.0, 1e-6), MAX_RETARGETING_ACTOR_WEIGHT);
    const noisySignals = Math.max(0, matchingSignals + sampleDiscreteGaussian(sigmaSq, stream));
    unionHeatScore = Math.min(100, Math.round(Math.min(1, noisySignals / 100) * 100));
  }

  const activeOffers = Object.values(ag.retargetingOffers || {}).filter(
    (o) => o.active && o.expiresAt > nowSec && o.unionId === unionId && o.topic === cleanTopic
  );
  activeOffers.sort((a, b) => b.offerUsdc - a.offerUsdc);
  const cohortPassClean = String(params.cohortPass || "").trim().toLowerCase();
  const cohortPassAccepted = /^[a-z0-9_-]{1,64}:[a-z_-]{2,20}:\d{4}-w(?:0[1-9]|[1-4]\d|5[0-3])$/.test(cohortPassClean);
  const attention = computeAttentionTierAndMultiplier({
    avgDwellSeconds: params.avgDwellSeconds,
    maxScrollPct: params.maxScrollPct,
    interactionSignals: params.interactionSignals,
  });

  // Unverified caller-supplied cohortPass / attention strings do not confer an unverified cohortPass pricing boost
  const baseCpm = 1.5 + (unionHeatScore / 100) * 3.5;
  const suggestedCpmFloorUsdc = Math.round(baseCpm * attention.attentionMultiplier * 100) / 100;
  const top = activeOffers[0];

  return {
    topic: cleanTopic,
    unionId,
    unionHeatScore,
    heatSuppressed,
    activeOfferCount: activeOffers.length,
    cohortPassAccepted,
    cohortPassVerified: false,
    attentionTier: attention.attentionTier,
    attentionMultiplier: attention.attentionMultiplier,
    attentionVerified: false,
    suggestedCpmFloorUsdc,
    publisherSplitBps: 9650,
    protocolFeeBps: 350,
    cookieUsed: false,
    zeroPii: true,
    topOfferPreview: top
      ? {
          offerId: top.offerId,
          sponsorName: top.sponsorName,
          headline: top.headline,
          offerUsdc: top.offerUsdc,
        }
      : null,
  };
}

