/**
 * Living History App — Encrypted Homomorphic Ad-Auction Matcher (Paillier PHE, MIT)
 *
 * Evaluates weighted retargeting offer relevance BLINDLY on the FTDP server using
 * real Paillier additive homomorphic encryption (pure-JS BigInt, zero WASM, zero eval):
 *   - Client holds the private key strictly locally (never sent over the wire).
 *   - Client encrypts a FIXED, padded dictionary of canonical slots (topics + stages + regions)
 *     so the server cannot infer active interests from slot names or ciphertext values.
 *   - Server computes E(score_j) = E(sum_k w_{j,k} * x_k) homomorphically via Paillier addition
 *     and scalar multiplication and returns re-randomized encrypted scores.
 *   - Client decrypts scores locally and displays matches >= minScore in Quiet OfferBox.
 *
 * Honest cryptographic note:
 *   Paillier is Partially / Additively Homomorphic Encryption (PHE) — ideal for encrypted linear
 *   dot-product auctions inside MV3 extensions with zero WASM. General ciphertext×ciphertext
 *   Fully Homomorphic Encryption (TFHE / BFV / CKKS) remains on the roadmap.
 */

import { CANONICAL_EDGE_TOPICS } from "./firewall.js";
import { generateRandomKeys, PrivateKey, PublicKey } from "./paillierBundle.js";
import { PINNED_RETARGETING_CATALOG_PUBKEYS } from "./pinnedTrustAnchor.js";
import { validateSafeHttpsOfferUrl, verifyOfferCatalogSignature } from "./retargeting.js";

export const HE_SCHEME_ID = "paillier-phe-2048";
export const HE_STAGE_SLOTS = [
  "open-web",
  "research",
  "comparison",
  "cart",
  "video",
  "news",
  "search",
];
export const HE_REGION_SLOTS = ["US", "CA", "GB", "DE", "FR", "AU", "JP", "SG", "IN", "BR"];

export const HE_ALL_FEATURE_SLOTS = Array.from(
  new Set([
    ...CANONICAL_EDGE_TOPICS.map((t) => String(t).trim().toLowerCase()),
    ...HE_STAGE_SLOTS.map((s) => `stage:${s}`),
    ...HE_REGION_SLOTS.map((r) => `region:${r}`),
  ])
);

function bigIntToHex(n) {
  const hex = BigInt(n).toString(16);
  return hex.length % 2 === 0 ? hex : `0${hex}`;
}

function hexToBigInt(hex) {
  const clean = String(hex || "").trim().toLowerCase().replace(/^0x/, "");
  if (!clean || !/^[0-9a-f]+$/.test(clean)) {
    throw new Error("Invalid hex integer in HE payload.");
  }
  return BigInt(`0x${clean}`);
}

/**
 * Generates (or restores) a Paillier keypair. Defaults to 2048-bit in production;
 * tests may pass `{ bitLength: 1024 }` for fast execution.
 */
export async function generateHeKeypair({ bitLength = 2048 } = {}) {
  const keys = await generateRandomKeys(bitLength, true);
  return {
    publicKey: keys.publicKey,
    privateKey: keys.privateKey,
  };
}

export function serializeHeKeypair(keys) {
  return {
    publicKey: {
      nHex: bigIntToHex(keys.publicKey.n),
      gHex: bigIntToHex(keys.publicKey.g),
    },
    privateKey: {
      lambdaHex: bigIntToHex(keys.privateKey.lambda),
      muHex: bigIntToHex(keys.privateKey.mu),
    },
  };
}

export function restoreHeKeypair(serialized) {
  const pub = new PublicKey(
    hexToBigInt(serialized.publicKey.nHex),
    hexToBigInt(serialized.publicKey.gHex)
  );
  const priv = new PrivateKey(
    hexToBigInt(serialized.privateKey.lambdaHex),
    hexToBigInt(serialized.privateKey.muHex),
    pub
  );
  return { publicKey: pub, privateKey: priv };
}

/**
 * Builds a bounded integer feature vector (0..3 per canonical slot) strictly locally
 * from browsing sessions + optional decrypted-in-memory Personal Vault + coarse region.
 */
export function buildClientHeFeatureVector({
  localSessions = [],
  personalVault = null,
  userRegion = "",
  nowMs = Date.now(),
  lookbackDays = 14,
} = {}) {
  const cutoffSec = Math.floor(nowMs / 1000) - Math.max(1, Math.min(90, lookbackDays)) * 86_400;
  const counts = {};
  for (const slot of HE_ALL_FEATURE_SLOTS) {
    counts[slot] = 0;
  }

  const bump = (slot, delta = 1) => {
    if (!Object.hasOwn(counts, slot)) return;
    counts[slot] = Math.min(3, (counts[slot] || 0) + delta);
  };

  for (const s of Array.isArray(localSessions) ? localSessions : []) {
    if (!s || typeof s !== "object") continue;
    const rawTs = Number(s.startedAt || 0);
    const tsSec = rawTs > 1e12 ? Math.floor(rawTs / 1000) : Math.floor(rawTs);
    if (tsSec > 0 && tsSec < cutoffSec) continue;
    for (const e of Array.isArray(s.entries) ? s.entries : []) {
      const topic = String(e?.topic || "").trim().toLowerCase();
      if (topic) bump(topic, 1);
      const stage = String(e?.intentStage || "").trim().toLowerCase();
      if (stage) bump(`stage:${stage}`, 1);
      const ch = String(e?.intentChannel || "").trim().toLowerCase();
      if (ch === "shopping" || ch === "ecommerce") bump("stage:comparison", 1);
      else if (ch === "video") bump("stage:video", 1);
      else if (ch === "news") bump("stage:news", 1);
      else if (ch === "search") bump("stage:search", 1);
    }
  }

  if (personalVault && typeof personalVault === "object") {
    for (const item of Array.isArray(personalVault.siteContent) ? personalVault.siteContent : []) {
      const topic = String(item?.topic || "").trim().toLowerCase();
      if (topic) bump(topic, 1);
    }
    if (personalVault.profile && typeof personalVault.profile === "object") {
      const joined = Object.values(personalVault.profile).join(" ").toLowerCase();
      for (const topic of CANONICAL_EDGE_TOPICS) {
        const clean = String(topic).toLowerCase();
        const words = clean.split(/[-_]+/).filter((w) => w.length >= 4);
        if (words.some((w) => joined.includes(w))) {
          bump(clean, 2);
        }
      }
    }
  }

  const resolvedRegion = String(
    userRegion || personalVault?.location?.regionCohort || ""
  )
    .trim()
    .toUpperCase()
    .split("-")[0];
  if (resolvedRegion && Object.hasOwn(counts, `region:${resolvedRegion}`)) {
    counts[`region:${resolvedRegion}`] = 1;
  }

  return counts;
}

/**
 * Encrypts EVERY canonical feature slot (including zeros) under the client's Paillier public key
 * so semantic security hides which slots are active.
 */
export function encryptHeFeatureVector({ publicKey, featureVector }) {
  const ciphertexts = {};
  for (const slot of HE_ALL_FEATURE_SLOTS) {
    const rawVal = Number(featureVector?.[slot] || 0);
    const clamped = BigInt(Math.max(0, Math.min(3, Math.floor(rawVal))));
    ciphertexts[slot] = bigIntToHex(publicKey.encrypt(clamped));
  }
  return {
    scheme: HE_SCHEME_ID,
    publicKey: {
      nHex: bigIntToHex(publicKey.n),
      gHex: bigIntToHex(publicKey.g),
    },
    ciphertexts,
  };
}

export async function verifyAndAnnotateHeOffers(evaluatedOffers = [], { expectedPubkeyHex = "", pinnedPubkeys = PINNED_RETARGETING_CATALOG_PUBKEYS } = {}) {
  const out = [];
  for (const item of Array.isArray(evaluatedOffers) ? evaluatedOffers : []) {
    if (!item || typeof item !== "object") continue;
    if (item.catalogSignatureHex || item.catalogPubkeyHex) {
      const check = await verifyOfferCatalogSignature(item, expectedPubkeyHex || item.catalogPubkeyHex, { pinnedPubkeys });
      if (!check.ok) continue;
      out.push({ ...item, catalogSignatureVerified: true, catalogPinned: Boolean(check.pinned) });
    } else {
      out.push({ ...item, catalogSignatureVerified: false, catalogPinned: false });
    }
  }
  return out;
}

/**
 * Decrypts homomorphically computed offer relevance scores strictly on-device.
 */
export function decryptHeAuctionOffers({
  privateKey,
  evaluatedOffers = [],
  minScore = 3,
  dismissedOfferIds = [],
  suppressedOfferIds = [],
  freqLedger = {},
  epochWeek = "",
  nowSec = Math.floor(Date.now() / 1000),
}) {
  const dismissed = new Set([
    ...(Array.isArray(dismissedOfferIds) ? dismissedOfferIds : []),
    ...(Array.isArray(suppressedOfferIds) ? suppressedOfferIds : []),
  ]);
  const n = privateKey.publicKey.n;
  const halfN = n / 2n;
  const matched = [];
  for (const item of Array.isArray(evaluatedOffers) ? evaluatedOffers : []) {
    if (!item || typeof item !== "object" || !item.encryptedScoreHex || !item.offerId) continue;
    if (item.catalogSignatureHex && item.catalogSignatureVerified === false) continue;
    if (typeof item.expiresAt === "number" && (!Number.isFinite(item.expiresAt) || item.expiresAt <= nowSec)) continue;
    if (dismissed.has(item.offerId)) continue;
    const ctaUrl = validateSafeHttpsOfferUrl(item.ctaUrl);
    if (!ctaUrl) continue;
    const maxCap = Math.max(1, Math.min(20, Math.floor(Number(item.maxImpressionsPerWeek || 3))));
    const usedCount = epochWeek ? Number(freqLedger?.[`${item.offerId}:${epochWeek}`] || 0) : 0;
    if (usedCount >= maxCap) continue;

    let rawDec;
    try {
      rawDec = privateKey.decrypt(hexToBigInt(item.encryptedScoreHex));
    } catch {
      continue;
    }
    const score = rawDec > halfN ? 0 : rawDec > 1_000_000n ? 1_000_000 : Number(rawDec);
    if (!Number.isFinite(score) || score < minScore) continue;
    matched.push({
      offerId: String(item.offerId),
      sponsorName: String(item.sponsorName || ""),
      unionId: String(item.unionId || ""),
      domain: String(item.domain || ""),
      topic: String(item.topic || ""),
      matchedStage: "encrypted-he",
      headline: String(item.headline || ""),
      bodyText: String(item.bodyText || ""),
      offerUsdc: Number(item.offerUsdc || 0),
      ctaUrl,
      maxImpressionsPerWeek: maxCap,
      remainingImpressionsThisWeek: maxCap - usedCount,
      epochWeek,
      expiresAt: Number(item.expiresAt || 0),
      dwellScore: score * 100,
      heScore: score,
      heVerified: true,
      catalogSignatureVerified: Boolean(item.catalogSignatureVerified),
      catalogPinned: Boolean(item.catalogPinned),
      source: "he-auction-match",
      zeroPiiSent: true,
    });
  }
  matched.sort((a, b) => b.heScore - a.heScore || b.offerUsdc - a.offerUsdc);
  return matched.slice(0, 10);
}
