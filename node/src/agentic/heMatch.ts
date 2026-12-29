import { PublicKey } from "paillier-bigint";
import { FtdpStore } from "../store";
import { ensureAgenticState, resolveCanonicalUnionId } from "./agenticStore";
import { validateSafeHttpsCtaUrl } from "./retargeting";

export const HE_SCHEME_ID = "paillier-phe-2048";
export const HE_MIN_MODULUS_BITS = 1024;
export const HE_MAX_MODULUS_BITS = 4096;
export const HE_MAX_SLOTS = 96;
export const HE_MAX_OFFERS_EVALUATED = 60;

const SLOT_KEY_RE = /^(?:[a-z0-9][a-z0-9_-]{1,47}|stage:[a-z-]{2,20}|region:[A-Z]{2})$/;
const HEX_RE = /^[0-9a-f]+$/i;

function gcdBigInt(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

function bigIntToHex(n: bigint): string {
  const hex = n.toString(16);
  return hex.length % 2 === 0 ? hex : `0${hex}`;
}

function parseHexBigInt(raw: unknown, maxHexLen = 2048): bigint | null {
  if (typeof raw !== "string") return null;
  const clean = raw.trim().toLowerCase().replace(/^0x/, "");
  if (!clean || clean.length > maxHexLen || !HEX_RE.test(clean)) return null;
  try {
    return BigInt(`0x${clean}`);
  } catch {
    return null;
  }
}

function bitLength(n: bigint): number {
  if (n <= 0n) return 0;
  return n.toString(2).length;
}

export interface HeAuctionMatchResult {
  scheme: string;
  fheRoadmapNote: string;
  evaluatedCount: number;
  zeroPlaintextInterestsSeen: boolean;
  slotVocabPrivacyNote: string;
  evaluatedOffers: Array<{
    offerId: string;
    sponsorName: string;
    unionId: string;
    domain?: string;
    topic: string;
    headline: string;
    bodyText: string;
    offerUsdc: number;
    ctaUrl: string;
    maxImpressionsPerWeek: number;
    expiresAt: number;
    intentStages: string[];
    regionCohorts?: string[];
    catalogPubkeyHex: string;
    catalogSignatureHex: string;
    canonicalPayload: string;
    encryptedScoreHex: string;
    maxPossibleScore: number;
  }>;
}

/**
 * Evaluates active signed retargeting offers blindly in Paillier ciphertext space:
 *   E(score_j) = E(sum_k w_{j,k} * x_k)
 * The server never sees plaintext user topics, intent stages, regions, profile traits, or PII.
 *
 * Honest distinction: Paillier is additively homomorphic encryption (PHE), providing exact
 * zero-WASM encrypted linear/weighted matching in MV3 browsers today. Full ciphertext×ciphertext
 * FHE (TFHE / BFV / CKKS) remains on the roadmap.
 */
export function evaluateEncryptedHeAuction(params: {
  store: FtdpStore;
  rawBody: unknown;
  nowSec: number;
  unionIdFilter?: string;
}): { ok: true; data: HeAuctionMatchResult } | { ok: false; status: number; error: string } {
  const { store, rawBody, nowSec, unionIdFilter } = params;
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return { ok: false, status: 400, error: "Request body must be a JSON object" };
  }
  const obj = rawBody as Record<string, unknown>;
  const pkObj = obj.publicKey && typeof obj.publicKey === "object" && !Array.isArray(obj.publicKey)
    ? (obj.publicKey as Record<string, unknown>)
    : null;
  if (!pkObj) {
    return { ok: false, status: 400, error: "publicKey { nHex, gHex } is required" };
  }
  const n = parseHexBigInt(pkObj.nHex, 1024);
  const g = parseHexBigInt(pkObj.gHex, 2048);
  if (!n || !g) {
    return { ok: false, status: 400, error: "Invalid hex public key parameters" };
  }
  const nBits = bitLength(n);
  if (nBits < HE_MIN_MODULUS_BITS || nBits > HE_MAX_MODULUS_BITS) {
    return {
      ok: false,
      status: 400,
      error: `Paillier modulus must be between ${HE_MIN_MODULUS_BITS} and ${HE_MAX_MODULUS_BITS} bits`,
    };
  }
  if (n % 2n !== 1n) {
    return { ok: false, status: 400, error: "Paillier modulus n must be odd" };
  }
  // Reject trivially small prime factors (guards against smooth/primorial modulus randBetween/gcd DoS)
  const smallPrimes = [3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n, 41n, 43n, 47n, 53n, 59n, 61n, 67n, 71n, 73n, 79n, 83n, 89n, 97n];
  for (const sp of smallPrimes) {
    if (n % sp === 0n) {
      return { ok: false, status: 400, error: "Paillier modulus n contains invalid small prime factors" };
    }
  }
  const n2 = n * n;
  if (g <= 1n || g >= n2 || gcdBigInt(g, n2) !== 1n) {
    return { ok: false, status: 400, error: "Invalid Paillier generator g (must satisfy 1 < g < n^2 and gcd(g, n^2) = 1)" };
  }

  const ctMapRaw =
    obj.ciphertexts && typeof obj.ciphertexts === "object" && !Array.isArray(obj.ciphertexts)
      ? (obj.ciphertexts as Record<string, unknown>)
      : null;
  if (!ctMapRaw) {
    return { ok: false, status: 400, error: "ciphertexts map is required" };
  }
  const entries = Object.entries(ctMapRaw);
  if (entries.length === 0 || entries.length > HE_MAX_SLOTS) {
    return { ok: false, status: 400, error: `ciphertexts must contain 1..${HE_MAX_SLOTS} canonical slots` };
  }

  const ciphertexts = new Map<string, bigint>();
  for (const [k, rawCt] of entries) {
    if (!SLOT_KEY_RE.test(k)) {
      return { ok: false, status: 400, error: `Invalid canonical slot key: ${k}` };
    }
    const ct = parseHexBigInt(rawCt, 2048);
    if (ct === null || ct <= 0n || ct >= n2) {
      return { ok: false, status: 400, error: `Invalid ciphertext for slot: ${k}` };
    }
    ciphertexts.set(k, ct);
  }

  const publicKey = new PublicKey(n, g);
  const ag = ensureAgenticState(store);
  const targetUnion =
    unionIdFilter && unionIdFilter.trim()
      ? resolveCanonicalUnionId(unionIdFilter.trim())
      : typeof obj.unionId === "string" && obj.unionId.trim()
        ? resolveCanonicalUnionId(obj.unionId.trim())
        : "";

  // Bound max offers evaluated more tightly for large moduli (>2048 bits) to keep synchronous event-loop work bounded
  const maxOffersForModulus = nBits > 2048 ? Math.min(HE_MAX_OFFERS_EVALUATED, 15) : HE_MAX_OFFERS_EVALUATED;
  const activeOffers = Object.values(ag.retargetingOffers || {})
    .filter((o) => {
      if (!o || !o.active || o.expiresAt <= nowSec) return false;
      if (targetUnion && o.unionId !== targetUnion) return false;
      return Boolean(validateSafeHttpsCtaUrl(o.ctaUrl));
    })
    .slice(0, maxOffersForModulus);

  const evaluatedOffers: HeAuctionMatchResult["evaluatedOffers"] = [];

  for (const offer of activeOffers) {
    // Initialize with fresh encryption of 0 for IND-CPA re-randomization on every offer
    let acc = publicKey.encrypt(0n);
    let maxPossibleScore = 0;

    // Topic weight = 3 (strongest predicate signal)
    const topicCt = ciphertexts.get(offer.topic.toLowerCase());
    if (topicCt !== undefined) {
      acc = publicKey.addition(acc, publicKey.multiply(topicCt, 3n));
      maxPossibleScore += 9;
    }

    // Intent stage weights = 2 each (take up to 3 distinct stages)
    const seenStages = new Set<string>();
    for (const rawStage of (offer.intentStages || []).slice(0, 3)) {
      const stage = String(rawStage || "").toLowerCase();
      if (seenStages.has(stage)) continue;
      seenStages.add(stage);
      const stageCt = ciphertexts.get(`stage:${stage}`);
      if (stageCt !== undefined) {
        acc = publicKey.addition(acc, publicKey.multiply(stageCt, 2n));
        maxPossibleScore += 6;
      }
    }

    // Broad ISO-2 country region weights = 2 each (dedup country prefix)
    const seenCountries = new Set<string>();
    for (const rawRc of offer.regionCohorts || []) {
      const cc = String(rawRc || "").trim().toUpperCase().split("-")[0];
      if (!/^[A-Z]{2}$/.test(cc) || seenCountries.has(cc)) continue;
      seenCountries.add(cc);
      const regCt = ciphertexts.get(`region:${cc}`);
      if (regCt !== undefined) {
        acc = publicKey.addition(acc, publicKey.multiply(regCt, 2n));
        maxPossibleScore += 2;
      }
    }

    evaluatedOffers.push({
      offerId: offer.offerId,
      sponsorName: offer.sponsorName,
      unionId: offer.unionId,
      ...(offer.domain ? { domain: offer.domain } : {}),
      topic: offer.topic,
      headline: offer.headline,
      bodyText: offer.bodyText,
      offerUsdc: offer.offerUsdc,
      ctaUrl: offer.ctaUrl,
      maxImpressionsPerWeek: offer.maxImpressionsPerWeek,
      expiresAt: offer.expiresAt,
      intentStages: offer.intentStages,
      ...(offer.regionCohorts ? { regionCohorts: offer.regionCohorts } : {}),
      catalogPubkeyHex: offer.catalogPubkeyHex,
      catalogSignatureHex: offer.catalogSignatureHex,
      canonicalPayload: offer.canonicalPayload,
      encryptedScoreHex: bigIntToHex(acc),
      maxPossibleScore,
    });
  }

  const hasFullVocab = entries.length >= 20;
  return {
    ok: true,
    data: {
      scheme: `paillier-phe-${nBits}`,
      fheRoadmapNote:
        "Additive PHE (Paillier) evaluates encrypted linear/weighted predicates live with zero WASM; full ciphertext×ciphertext FHE (TFHE/BFV/CKKS) remains on the roadmap.",
      evaluatedCount: evaluatedOffers.length,
      zeroPlaintextInterestsSeen: hasFullVocab,
      slotVocabPrivacyNote: hasFullVocab
        ? "Ciphertext slot dictionary meets padded vocabulary threshold; individual weights remain Paillier-encrypted."
        : "Sparse ciphertext dictionary reveals which canonical slot keys were sent (values remain encrypted). Send a fixed padded vocabulary (>=20 slots with E(0) dummies) to hide active slot membership.",
      evaluatedOffers,
    },
  };
}
