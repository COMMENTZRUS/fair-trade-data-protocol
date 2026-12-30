/**
 * Living History App — Privacy-Preserving Web3 Retargeting Engine (v3.14.0, MIT)
 *
 * Implements the 4 zero-PII, Chrome/Firefox store-compliant alternatives to retargeting cookies:
 *   1. On-Device Intent Matching: matches signed Offer Catalog entries 100% locally against
 *      on-device sessions (zero URLs, zero cookies, and zero identities leave the browser).
 *   2. Rotating Epoch Cohort Pass: derives coarse, auto-expiring weekly cohort tags
 *      (e.g. "trail-running:comparison:2026-W52") with zero URLs/hosts/titles.
 *   3. ZK Frequency Capping & Attribution Nullifiers: un-linkable per-campaign, per-week
 *      HMAC-SHA256 nullifiers enforce weekly caps without third-party pixels or cross-site IDs.
 *   4. Blind Domain Follow Commitments: SHA-256 blinded follow hashes for 1-click price-drop /
 *      restock alerts inside Quiet OfferBox (0 email, instant revoke kill switch).
 */

import { PINNED_RETARGETING_CATALOG_PUBKEYS } from "./pinnedTrustAnchor.js";

const HASH_64_RE = /^0x[0-9a-f]{64}$/i;
const TOPIC_SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/;
const ALLOWED_STAGES = new Set([
  "open-web",
  "research",
  "comparison",
  "cart",
  "purchase",
  "video",
  "news",
  "search",
]);

function bytesToHex(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

function hexToBytes(hex) {
  const clean = String(hex || "").trim().toLowerCase().replace(/^0x/, "");
  if (!clean || clean.length % 2 !== 0 || !/^[0-9a-f]+$/.test(clean)) return null;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function validateSafeHttpsOfferUrl(raw) {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return "";
    if (parsed.username || parsed.password) return "";
    const h = parsed.hostname.toLowerCase();
    if (!h || !h.includes(".")) return "";
    if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return "";
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) {
      const [a, b] = h.split(".").map(Number);
      if (a === 10 || a === 127 || a === 0 || (a === 169 && b === 254)) return "";
      if ((a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return "";
      if (a === 100 && b >= 64 && b <= 127) return "";
    }
    if (h.includes(":")) return "";
    return parsed.toString();
  } catch {
    return "";
  }
}

export function getIsoWeekBucket(nowMs = Date.now()) {
  const d = new Date(nowMs);
  const utc = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((utc.getTime() - yearStart.getTime()) / 86_400_000) + 1) / 7);
  return `${utc.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

export function getWeekExpiryIso(nowMs = Date.now()) {
  const d = new Date(nowMs);
  const utc = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = utc.getUTCDay() || 7;
  const daysUntilNextMon = 8 - dayNum;
  utc.setUTCDate(utc.getUTCDate() + daysUntilNextMon);
  return utc.toISOString();
}

export function regionMatchesOfferTarget(userRegion, offerTargetRegion) {
  const user = String(userRegion || "").trim().toUpperCase();
  const target = String(offerTargetRegion || "").trim().toUpperCase();
  if (!user || !target) return false;
  if (target.includes("-")) return user === target;
  return user === target || user.startsWith(`${target}-`);
}

export function canonicalizeOfferForVerify(offer) {
  const cleanRegions = Array.isArray(offer.regionCohorts)
    ? offer.regionCohorts
        .map((r) => String(r || "").trim().toUpperCase())
        .filter((r) => /^[A-Z]{2}(?:-[A-Z]{2,3})?$/.test(r))
        .sort()
    : [];
  return JSON.stringify({
    v: 1,
    offerId: String(offer.offerId || ""),
    sponsorName: String(offer.sponsorName || ""),
    unionId: String(offer.unionId || ""),
    domain: String(offer.domain || ""),
    topic: String(offer.topic || ""),
    intentStages: Array.isArray(offer.intentStages) ? [...offer.intentStages].sort() : [],
    ...(cleanRegions.length > 0 ? { regionCohorts: cleanRegions } : {}),
    headline: String(offer.headline || ""),
    bodyText: String(offer.bodyText || ""),
    offerUsdc: Number(offer.offerUsdc || 0),
    ctaUrl: String(offer.ctaUrl || ""),
    maxImpressionsPerWeek: Number(offer.maxImpressionsPerWeek || 3),
    expiresAt: Number(offer.expiresAt || 0),
  });
}

export async function verifyOfferCatalogSignature(offer, expectedPubkeyHex, opts = {}) {
  const pubHex = String(expectedPubkeyHex || offer?.catalogPubkeyHex || "").trim().toLowerCase();
  const sigHex = String(offer?.catalogSignatureHex || "").trim().toLowerCase();
  if (!pubHex || !sigHex) return { ok: false, pinned: false, reason: "missing_signature" };
  if (offer?.catalogPubkeyHex && pubHex !== String(offer.catalogPubkeyHex).trim().toLowerCase()) {
    return { ok: false, pinned: false, reason: "pubkey_mismatch" };
  }
  const pinnedList = Array.isArray(opts.pinnedPubkeys)
    ? opts.pinnedPubkeys
    : PINNED_RETARGETING_CATALOG_PUBKEYS;
  const normalizedPins = pinnedList
    .map((k) => String(k || "").trim().toLowerCase())
    .filter((k) => /^[0-9a-f]{64}$/.test(k));
  const isPinned = normalizedPins.length > 0;
  if (isPinned && !normalizedPins.includes(pubHex)) {
    return { ok: false, pinned: false, reason: "unpinned_catalog_key" };
  }
  const pubBytes = hexToBytes(pubHex);
  const sigBytes = hexToBytes(sigHex);
  if (!pubBytes || pubBytes.length !== 32 || !sigBytes || sigBytes.length !== 64) {
    return { ok: false, pinned: false, reason: "invalid_key_or_sig_length" };
  }
  const canonical =
    typeof offer.canonicalPayload === "string" && offer.canonicalPayload.length > 0
      ? offer.canonicalPayload
      : canonicalizeOfferForVerify(offer);
  // Ensure canonical JSON matches the displayed offer fields (prevents payload substitution)
  if (canonical !== canonicalizeOfferForVerify(offer)) {
    return { ok: false, pinned: false, reason: "payload_mismatch" };
  }
  try {
    const key = await crypto.subtle.importKey("raw", pubBytes, { name: "Ed25519" }, false, ["verify"]);
    const valid = await crypto.subtle.verify(
      { name: "Ed25519" },
      key,
      sigBytes,
      new TextEncoder().encode(canonical)
    );
    return valid ? { ok: true, pinned: isPinned } : { ok: false, pinned: false, reason: "invalid_signature" };
  } catch {
    // Fail closed on any WebCrypto import/verify failure (never accept unverified offers)
    return { ok: false, pinned: false, reason: "signature_verification_error" };
  }
}

export async function computeCampaignNullifier(localSeed, offerId, epochWeek = getIsoWeekBucket()) {
  const enc = new TextEncoder();
  const keyData = enc.encode(String(localSeed || "ftdp-local-seed"));
  const key = await crypto.subtle.importKey("raw", keyData, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const msg = enc.encode(`ftdp:freqcap:v1|${String(offerId || "").trim()}|${String(epochWeek || "").trim()}`);
  const sig = await crypto.subtle.sign("HMAC", key, msg);
  return `0x${bytesToHex(new Uint8Array(sig))}`;
}

export async function computeBlindFollowHash(localSeed, domain) {
  const cleanDomain = String(domain || "").trim().toLowerCase().replace(/^www\./, "").replace(/\.+$/, "");
  const msg = new TextEncoder().encode(`ftdp:follow:v1|${String(localSeed || "")}|${cleanDomain}`);
  const digest = await crypto.subtle.digest("SHA-256", msg);
  return `0x${bytesToHex(new Uint8Array(digest))}`;
}

function normalizeStageFromEntry(entry) {
  const rawStage = String(entry?.intentStage || "").trim().toLowerCase();
  if (ALLOWED_STAGES.has(rawStage)) return rawStage;
  const rawCh = String(entry?.intentChannel || "").trim().toLowerCase();
  if (rawCh === "shopping" || rawCh === "ecommerce") return "comparison";
  if (ALLOWED_STAGES.has(rawCh)) return rawCh;
  return "open-web";
}

function toDwellTier(sec) {
  if (sec >= 900) return "deep";
  if (sec >= 180) return "engaged";
  return "casual";
}

function toSessionBucket(count) {
  if (count >= 10) return "10+";
  if (count >= 3) return "3-9";
  return "1-2";
}

/**
 * Derives coarse, auto-expiring weekly cohort passes locally (0 URLs, 0 hosts, 0 titles).
 */
export function deriveRotatingCohortPasses(localSessions, nowMs = Date.now(), { region = "" } = {}) {
  const epochWeek = getIsoWeekBucket(nowMs);
  const expiresAtIso = getWeekExpiryIso(nowMs);
  const cleanRegion = String(region || "").trim().toUpperCase();
  const validRegion = /^[A-Z]{2}(?:-[A-Z]{2,3})?$/.test(cleanRegion) ? cleanRegion : "";
  const cutoffSec = Math.floor(nowMs / 1000) - 14 * 86_400;
  const buckets = new Map();

  for (const s of Array.isArray(localSessions) ? localSessions : []) {
    if (!s || typeof s !== "object") continue;
    const rawTs = Number(s.startedAt || 0);
    const tsSec = rawTs > 1e12 ? Math.floor(rawTs / 1000) : Math.floor(rawTs);
    if (tsSec > 0 && tsSec < cutoffSec) continue;
    for (const e of Array.isArray(s.entries) ? s.entries : []) {
      const topic = String(e?.topic || "").trim().toLowerCase();
      if (!TOPIC_SLUG_RE.test(topic)) continue;
      const stage = normalizeStageFromEntry(e);
      const key = `${topic}:${stage}`;
      const prev = buckets.get(key) || { topic, intentStage: stage, dwellSec: 0, sessionIds: new Set() };
      prev.dwellSec += Math.max(1, Number(e?.dwellSeconds || 20));
      prev.sessionIds.add(String(s.sessionId || tsSec));
      buckets.set(key, prev);
    }
  }

  return Array.from(buckets.values())
    .sort((a, b) => b.dwellSec - a.dwellSec)
    .slice(0, 5)
    .map((b) => ({
      cohortKey: `${b.topic}:${b.intentStage}:${epochWeek}`,
      topic: b.topic,
      intentStage: b.intentStage,
      ...(validRegion ? { regionCohort: validRegion } : {}),
      epochWeek,
      expiresAtIso,
      dwellTier: toDwellTier(b.dwellSec),
      sessionBucket: toSessionBucket(b.sessionIds.size),
      zeroPii: true,
    }));
}

export function computeAttentionTier({ avgDwellSeconds = 0, maxScrollPct = 0, interactionSignals = 0 } = {}) {
  const dwell = Math.max(0, Number(avgDwellSeconds || 0));
  const scroll = Math.max(0, Math.min(100, Number(maxScrollPct || 0)));
  const interactions = Math.max(0, Math.floor(Number(interactionSignals || 0)));
  if (dwell >= 180 || (scroll >= 75 && dwell >= 30)) {
    return { attentionTier: "deep", attentionMultiplier: 1.85 };
  }
  if (dwell >= 45 || scroll >= 40 || interactions >= 2) {
    return { attentionTier: "engaged", attentionMultiplier: 1.35 };
  }
  return { attentionTier: "casual", attentionMultiplier: 1.0 };
}

function extractVaultOfferSignals(vaultPayload) {
  const topics = new Map();
  const profileTokens = new Set();
  let vaultRegion = "";
  let vaultLocationText = "";
  if (!vaultPayload || typeof vaultPayload !== "object") {
    return { topics, profileTokens, vaultRegion, vaultLocationText };
  }
  const addKwHits = (rawText, weight = 1) => {
    const low = String(rawText || "").toLowerCase();
    if (!low) return;
    const tokens = low.split(/[^a-z0-9-]+/).filter((t) => t.length >= 3 && t.length <= 40);
    for (const tok of tokens) {
      topics.set(tok, (topics.get(tok) || 0) + weight);
      profileTokens.add(tok);
    }
  };
  for (const s of Array.isArray(vaultPayload.siteContent) ? vaultPayload.siteContent : []) {
    if (!s || typeof s !== "object") continue;
    const slug = String(s.topic || "").trim().toLowerCase();
    if (TOPIC_SLUG_RE.test(slug)) {
      topics.set(slug, (topics.get(slug) || 0) + 2);
      for (const part of slug.split(/[-_]+/)) {
        if (part.length >= 3) profileTokens.add(part);
      }
    }
    addKwHits(`${s.titleClean || ""} ${String(s.excerpt || "").slice(0, 600)}`, 1);
  }
  if (vaultPayload.profile && typeof vaultPayload.profile === "object") {
    for (const [k, v] of Object.entries(vaultPayload.profile)) {
      addKwHits(`${k} ${v}`, 2);
    }
  }
  if (vaultPayload.location && typeof vaultPayload.location === "object") {
    const rc = String(vaultPayload.location.regionCohort || "").trim().toUpperCase();
    if (/^[A-Z]{2}(?:-[A-Z]{2,3})?$/.test(rc)) vaultRegion = rc;
    vaultLocationText = String(vaultPayload.location.label || "").trim().toLowerCase();
  }
  return { topics, profileTokens, vaultRegion, vaultLocationText };
}

/**
 * Matches signed Offer Catalog entries 100% locally against on-device browsing sessions
 * AND optional decrypted-in-memory Personal Vault data (site_content keywords, profile traits,
 * local city/ZIP3/region override). Zero URLs, zero vault text, and zero PII leave the browser.
 */
export function matchOffersLocally({
  offers = [],
  localSessions = [],
  personalVault = null,
  dismissedOfferIds = [],
  suppressedOfferIds = [],
  suppressedNullifiers = [],
  offerNullifiersById = {},
  freqLedger = {},
  userRegion = "",
  nowMs = Date.now(),
  lookbackDays = 14,
}) {
  const vaultSig = extractVaultOfferSignals(personalVault);
  const cleanUserRegion = String(userRegion || vaultSig.vaultRegion || "").trim().toUpperCase();
  const validUserRegion = /^[A-Z]{2}(?:-[A-Z]{2,3})?$/.test(cleanUserRegion) ? cleanUserRegion : "";
  const nowSec = Math.floor(nowMs / 1000);
  const cutoffSec = nowSec - Math.max(1, Math.min(90, lookbackDays)) * 86_400;
  const epochWeek = getIsoWeekBucket(nowMs);
  const dismissed = new Set([
    ...(Array.isArray(dismissedOfferIds) ? dismissedOfferIds : []),
    ...(Array.isArray(suppressedOfferIds) ? suppressedOfferIds : []),
  ]);
  const suppressedHashSet = new Set(
    (Array.isArray(suppressedNullifiers) ? suppressedNullifiers : []).map((h) => String(h || "").trim().toLowerCase())
  );

  const topicStages = new Map();
  const topicDwell = new Map();
  const topicMaxScroll = new Map();
  const topicVisits = new Map();
  const topicInteractions = new Map();

  for (const s of Array.isArray(localSessions) ? localSessions : []) {
    if (!s || typeof s !== "object") continue;
    const rawTs = Number(s.startedAt || 0);
    const tsSec = rawTs > 1e12 ? Math.floor(rawTs / 1000) : Math.floor(rawTs);
    if (tsSec > 0 && tsSec < cutoffSec) continue;
    const scrollPct = Number(s.maxScrollPct || 0);
    const highlightCount = Array.isArray(s.highlights) ? s.highlights.length : 0;
    for (const e of Array.isArray(s.entries) ? s.entries : []) {
      const topic = String(e?.topic || "").trim().toLowerCase();
      if (!TOPIC_SLUG_RE.test(topic)) continue;
      const stage = normalizeStageFromEntry(e);
      let stages = topicStages.get(topic);
      if (!stages) {
        stages = new Set();
        topicStages.set(topic, stages);
      }
      stages.add(stage);
      stages.add("open-web");
      topicDwell.set(topic, (topicDwell.get(topic) || 0) + Math.max(1, Number(e?.dwellSeconds || 20)));
      topicVisits.set(topic, (topicVisits.get(topic) || 0) + 1);
      topicMaxScroll.set(topic, Math.max(topicMaxScroll.get(topic) || 0, scrollPct));
      topicInteractions.set(topic, (topicInteractions.get(topic) || 0) + highlightCount);
    }
  }

  const matched = [];
  for (const o of Array.isArray(offers) ? offers : []) {
    if (!o || typeof o !== "object" || o.active === false) continue;
    if (typeof o.expiresAt !== "number" || !Number.isFinite(o.expiresAt) || o.expiresAt <= nowSec) continue;
    if (o.catalogSignatureHex && o.catalogSignatureVerified === false) continue;
    const offerId = String(o.offerId || "").trim();
    if (!offerId || dismissed.has(offerId)) continue;
    const localNullifier = String(offerNullifiersById?.[offerId] || "").trim().toLowerCase();
    if (localNullifier && suppressedHashSet.has(localNullifier)) continue;
    const ctaUrl = validateSafeHttpsOfferUrl(o.ctaUrl);
    if (!ctaUrl) continue;

    const topic = String(o.topic || "").trim().toLowerCase();
    const userStages = topicStages.get(topic);
    const topicParts = topic.split(/[-_]+/).filter((p) => p.length >= 3);
    const vaultTopicScore =
      (vaultSig.topics.get(topic) || 0) * 30 +
      topicParts.reduce((acc, part) => acc + (vaultSig.profileTokens.has(part) ? 20 : 0), 0);
    const offerTextLow = `${o.headline || ""} ${o.bodyText || ""} ${o.sponsorName || ""}`.toLowerCase();
    let vaultTraitBonus = 0;
    if (personalVault?.profile && typeof personalVault.profile === "object") {
      for (const [, val] of Object.entries(personalVault.profile)) {
        const cleanVal = String(val || "").trim().toLowerCase();
        if (cleanVal.length >= 3 && offerTextLow.includes(cleanVal)) {
          vaultTraitBonus += 45;
        }
      }
    }
    const vaultMatched = vaultTopicScore > 0 || vaultTraitBonus > 0;
    if (!userStages && !vaultMatched) continue;
    const offerStages = Array.isArray(o.intentStages) ? o.intentStages.map((x) => String(x || "").toLowerCase()) : ["open-web"];
    const matchedStage = userStages
      ? offerStages.find((st) => userStages.has(st))
      : vaultMatched
        ? offerStages[0] || "open-web"
        : undefined;
    if (!matchedStage) continue;

    // Local relative regionCohorts matching (plus opt-in local vault city/ZIP3 match — never uploaded)
    let matchedRegion = "";
    const offerRegions = Array.isArray(o.regionCohorts)
      ? o.regionCohorts.map((r) => String(r || "").trim().toUpperCase()).filter((r) => /^[A-Z]{2}(?:-[A-Z]{2,3})?$/.test(r))
      : [];
    if (offerRegions.length > 0) {
      const hit =
        (validUserRegion && offerRegions.find((rc) => regionMatchesOfferTarget(validUserRegion, rc))) ||
        (vaultSig.vaultRegion && offerRegions.find((rc) => regionMatchesOfferTarget(vaultSig.vaultRegion, rc)));
      if (!hit) continue;
      matchedRegion = hit;
    }
    let vaultLocalGeoBoost = 0;
    if (vaultSig.vaultLocationText && vaultSig.vaultLocationText.length >= 3) {
      const cityToken = vaultSig.vaultLocationText.split(/[\s,]+/)[0];
      if (cityToken && cityToken.length >= 3 && offerTextLow.includes(cityToken)) {
        vaultLocalGeoBoost = 40;
      }
    }

    const maxCap = Math.max(1, Math.min(20, Math.floor(Number(o.maxImpressionsPerWeek || 3))));
    const usedCount = Number(freqLedger?.[`${offerId}:${epochWeek}`] || 0);
    if (usedCount >= maxCap) continue;

    const totalDwell = (topicDwell.get(topic) || 0) + vaultTopicScore + vaultTraitBonus + vaultLocalGeoBoost;
    const visits = Math.max(1, topicVisits.get(topic) || 1);
    const attention = computeAttentionTier({
      avgDwellSeconds: (topicDwell.get(topic) || 0) / visits,
      maxScrollPct: topicMaxScroll.get(topic) || 0,
      interactionSignals: topicInteractions.get(topic) || 0,
    });

    matched.push({
      offerId,
      sponsorName: String(o.sponsorName || ""),
      unionId: String(o.unionId || ""),
      domain: String(o.domain || ""),
      topic,
      matchedStage,
      ...(matchedRegion ? { matchedRegion } : {}),
      headline: String(o.headline || ""),
      bodyText: String(o.bodyText || ""),
      offerUsdc: Number(o.offerUsdc || 0),
      ctaUrl,
      maxImpressionsPerWeek: maxCap,
      remainingImpressionsThisWeek: maxCap - usedCount,
      attentionTier: attention.attentionTier,
      attentionMultiplier: attention.attentionMultiplier,
      epochWeek,
      expiresAt: Number(o.expiresAt || 0),
      dwellScore: totalDwell,
      source: vaultMatched ? "local-vault-match" : "local-match",
      ...(vaultMatched ? { vaultEnriched: true } : {}),
      catalogSignatureVerified: Boolean(o.catalogSignatureVerified),
      catalogPinned: Boolean(o.catalogPinned),
      zeroPiiSent: true,
    });
  }

  matched.sort((a, b) => b.dwellScore - a.dwellScore || b.offerUsdc - a.offerUsdc);
  return matched.slice(0, 10);
}

export function isValidFollowHash(raw) {
  return HASH_64_RE.test(String(raw || "").trim());
}
