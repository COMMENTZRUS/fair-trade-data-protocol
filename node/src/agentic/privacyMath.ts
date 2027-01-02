import crypto from "node:crypto";

/**
 * Default failure probability δ for (ε, δ)-DP and zCDP conversions.
 * Matches FTDP's cohort privacy budget standard (1e-6).
 */
export const DEFAULT_DP_DELTA = 1e-6;

/**
 * Strict canonical topic slug pattern (lowercase alphanumeric, hyphen, underscore; 1..64 chars).
 * Rejects regex metacharacters, wildcards, substring probes, and whitespace.
 */
export const CANONICAL_TOPIC_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/**
 * Coarse relative region cohort pattern (ISO-2 country or country + 2-3 letter state/timezone bucket).
 * Examples: "US", "US-CA", "US-NY", "US-ET", "US-PT", "CA-ON", "GB-ENG", "AU-NSW".
 * Rejects digits, ZIP/postal codes, cities, coordinates, and free text.
 */
export const REGION_COHORT_RE = /^[A-Z]{2}(?:-[A-Z]{2,3})?$/;

const regionDisplayNames = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });
const BLOCKED_SPECIAL_REGION_CODES = new Set(["AA", "EZ", "QO", "UN", "XA", "XB", "XC", "ZZ"]);
const APPROVED_REGION_SUBDIVISIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  US: new Set([
    "ET", "CT", "MT", "PT", "AT", "AK", "HI",
    "AL", "AR", "AZ", "CA", "CO", "DC", "DE", "FL", "GA", "IA", "ID", "IL", "IN",
    "KS", "KY", "LA", "MA", "MD", "ME", "MI", "MN", "MO", "MS", "NC", "ND", "NE",
    "NH", "NJ", "NM", "NV", "NY", "OH", "OK", "OR", "PA", "PR", "RI", "SC", "SD",
    "TN", "TX", "UT", "VA", "VT", "WA", "WI", "WV", "WY", "GU", "VI", "AS", "MP",
  ]),
  CA: new Set([
    "ET", "CT", "MT", "PT", "AT", "NT",
    "AB", "BC", "MB", "NB", "NL", "NS", "NU", "ON", "PE", "QC", "SK", "YT",
  ]),
  GB: new Set(["ENG", "SCT", "WLS", "NIR"]),
  AU: new Set(["NSW", "VIC", "QLD", "WA", "SA", "TAS", "ACT", "NT"]),
  EU: new Set(["CET", "EET", "WET", "CEST", "EEST", "WEST"]),
};

/**
 * Returns true if `code` is an assigned ISO-3166-1 alpha-2 country code (or "EU").
 * Rejects user-assigned (AA, QM-QZ, XA-XZ, ZZ) and unknown codes.
 */
export function isValidIsoCountryCode(code: string): boolean {
  const c = code.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(c)) return false;
  if (BLOCKED_SPECIAL_REGION_CODES.has(c)) return false;
  if (c[0] === "Q" && c[1] >= "M" && c[1] <= "Z") return false;
  if (c[0] === "X" && c !== "XK") return false;
  if (c === "EU") return true;
  const label = regionDisplayNames.of(c);
  return Boolean(label && label !== c && label !== "Unknown Region");
}

/**
 * Normalizes and validates a coarse region cohort code (e.g. "us-ca" -> "US-CA", "us-et" -> "US-ET").
 * Returns undefined for omitted/empty input, null for invalid/non-coarse/unallowlisted input.
 */
export function normalizeRegionCohort(raw: unknown): string | undefined | null {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().toUpperCase();
  if (!trimmed) return undefined;
  if (!REGION_COHORT_RE.test(trimmed)) return null;
  const dashIdx = trimmed.indexOf("-");
  if (dashIdx < 0) {
    return isValidIsoCountryCode(trimmed) ? trimmed : null;
  }
  const country = trimmed.slice(0, dashIdx);
  const sub = trimmed.slice(dashIdx + 1);
  if (!isValidIsoCountryCode(country)) return null;
  const allowedSubs = Object.hasOwn(APPROVED_REGION_SUBDIVISIONS, country)
    ? APPROVED_REGION_SUBDIVISIONS[country]
    : undefined;
  if (!allowedSubs || !allowedSubs.has(sub)) return null;
  return trimmed;
}

/**
 * Returns the parent ISO-2 country code for a region cohort ("US-CA" -> "US", "US" -> "US").
 */
export function getRegionParentCountry(region: string): string {
  const clean = region.trim().toUpperCase();
  const dashIdx = clean.indexOf("-");
  return dashIdx > 0 ? clean.slice(0, dashIdx) : clean;
}

/**
 * Returns true if `signalRegion` falls inside `targetRegion` (country matches its subregions; subregion requires exact match).
 */
export function regionMatchesFilter(signalRegion: string | undefined, targetRegion: string): boolean {
  if (!signalRegion) return false;
  const sig = signalRegion.trim().toUpperCase();
  const tgt = targetRegion.trim().toUpperCase();
  if (!sig || !tgt) return false;
  if (tgt.includes("-")) return sig === tgt;
  return sig === tgt || sig.startsWith(`${tgt}-`);
}

const US_SUBDIVISION_LABELS: Readonly<Record<string, string>> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California",
  CO: "Colorado", CT: "Connecticut", DE: "Delaware", DC: "District of Columbia",
  FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois",
  IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana",
  ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota",
  MS: "Mississippi", MO: "Missouri", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire",
  NJ: "New Jersey", NM: "New Mexico", NY: "New York", NC: "North Carolina",
  ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania",
  PR: "Puerto Rico", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota",
  TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia",
  WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
  GU: "Guam", VI: "U.S. Virgin Islands", AS: "American Samoa", MP: "Northern Mariana Islands",
  ET: "Eastern Time (US)", MT: "Mountain Time (US)", PT: "Pacific Time (US)", AT: "Atlantic Time (US)",
};

const CA_SUBDIVISION_LABELS: Readonly<Record<string, string>> = {
  AB: "Alberta", BC: "British Columbia", MB: "Manitoba", NB: "New Brunswick",
  NL: "Newfoundland & Labrador", NS: "Nova Scotia", NU: "Nunavut", ON: "Ontario",
  PE: "Prince Edward Island", QC: "Quebec", SK: "Saskatchewan", YT: "Yukon",
  ET: "Eastern Time (CA)", CT: "Central Time (CA)", MT: "Mountain Time (CA)",
  PT: "Pacific Time (CA)", AT: "Atlantic Time (CA)", NT: "North Time (CA)",
};

const TIMEZONE_SUBDIVISIONS = new Set(["ET", "CT", "MT", "PT", "AT", "CET", "EET", "WET", "CEST", "EEST", "WEST"]);

function readEdgeHeader(headers: Record<string, string | string[] | undefined> | undefined, name: string): string {
  if (!headers) return "";
  const raw = headers[name.toLowerCase()] ?? headers[name];
  if (typeof raw === "string") return raw.trim();
  if (Array.isArray(raw) && typeof raw[0] === "string") return raw[0].trim();
  return "";
}

/**
 * Derives a coarse validated ISO-2 or country-subdivision cohort (e.g. "US-TX", "US-CA", "CA-ON", "GB")
 * in memory from edge CDN geo headers. Never reads, logs, or stores any IP address.
 */
export function deriveRegionCohortFromHeaders(
  headers?: Record<string, string | string[] | undefined>
): string | undefined {
  if (!headers) return undefined;
  const country = (
    readEdgeHeader(headers, "cf-ipcountry") ||
    readEdgeHeader(headers, "x-vercel-ip-country") ||
    readEdgeHeader(headers, "cloudfront-viewer-country") ||
    readEdgeHeader(headers, "x-geo-country") ||
    ""
  ).toUpperCase();
  if (!country) return undefined;

  const sub = (
    readEdgeHeader(headers, "x-vercel-ip-country-region") ||
    readEdgeHeader(headers, "cf-region-code") ||
    readEdgeHeader(headers, "cloudfront-viewer-country-region") ||
    readEdgeHeader(headers, "x-geo-region") ||
    ""
  ).toUpperCase();

  if (sub) {
    const withSub = normalizeRegionCohort(`${country}-${sub}`);
    if (withSub) return withSub;
  }
  const bareCountry = normalizeRegionCohort(country);
  return bareCountry || undefined;
}

/**
 * Chooses the best privacy-safe region cohort without overwriting an explicit subregion/timezone tag.
 * If the client sent only a bare country (e.g. "US") and the edge header knows "US-FL", upgrades to "US-FL".
 */
export function resolveEnrichedRegionCohort(
  existingRegion: unknown,
  edgeRegion: string | undefined
): string | undefined {
  const existingNorm = normalizeRegionCohort(existingRegion);
  if (existingNorm && existingNorm.includes("-")) return existingNorm;
  if (existingNorm && edgeRegion && edgeRegion.includes("-") && getRegionParentCountry(edgeRegion) === existingNorm) {
    return edgeRegion;
  }
  return existingNorm || edgeRegion || undefined;
}

/**
 * Formats an approved country-subdivision cohort into display metadata for Site Owner Dashboards.
 * Note: "US-CT" can represent either Connecticut (edge CDN state code) or Central Time (legacy browser tz);
 * pass `source: "edge"` or check `US_SUBDIVISION_LABELS`.
 */
export function describeSubregionCohort(code: string, source?: string): {
  code: string;
  parentCountry: string;
  label: string;
  kind: "state" | "province" | "timezone" | "subregion";
} | null {
  const norm = normalizeRegionCohort(code);
  if (!norm || !norm.includes("-")) return null;
  const [country, sub] = norm.split("-");
  if (country === "US") {
    if (sub === "CT" && source !== "edge_cdn") {
      return {
        code: norm,
        parentCountry: "US",
        label: "Central Time (US) / CT",
        kind: "timezone",
      };
    }
    const isTz = sub === "ET" || sub === "MT" || sub === "PT" || sub === "AT";
    return {
      code: norm,
      parentCountry: "US",
      label: US_SUBDIVISION_LABELS[sub] || norm,
      kind: isTz ? "timezone" : "state",
    };
  }
  if (country === "CA") {
    const isTz = TIMEZONE_SUBDIVISIONS.has(sub);
    return {
      code: norm,
      parentCountry: "CA",
      label: CA_SUBDIVISION_LABELS[sub] || norm,
      kind: isTz ? "timezone" : "province",
    };
  }
  return {
    code: norm,
    parentCountry: country,
    label: norm,
    kind: TIMEZONE_SUBDIVISIONS.has(sub) ? "timezone" : "subregion",
  };
}

export interface DeterministicByteStream {
  nextBytes(count: number): Uint8Array;
  nextUInt32(): number;
  nextBit(): 0 | 1;
}

/**
 * Creates a deterministic, cryptographically strong HMAC-SHA256 counter-mode DRBG.
 * Same (secret, context) always yields the exact same byte sequence, so repeating
 * the same query inside an epoch returns identical Discrete Gaussian noise (defeating
 * averaging attacks across repeated queries).
 */
export function createDeterministicByteStream(
  secret: string,
  context: string
): DeterministicByteStream {
  let counter = 0;
  let buffer: Buffer = Buffer.alloc(0);
  let offset = 0;
  let bitBuffer = 0;
  let bitsRemaining = 0;

  function refill(): void {
    const hmac = crypto.createHmac("sha256", secret);
    hmac.update(context, "utf8");
    hmac.update("\0", "utf8");
    const ctr = Buffer.allocUnsafe(8);
    ctr.writeBigUInt64BE(BigInt(counter++), 0);
    hmac.update(ctr);
    buffer = hmac.digest();
    offset = 0;
  }

  function nextBytes(count: number): Uint8Array {
    if (count <= 0) return new Uint8Array(0);
    const out = new Uint8Array(count);
    let written = 0;
    while (written < count) {
      if (offset >= buffer.length) refill();
      const take = Math.min(count - written, buffer.length - offset);
      out.set(buffer.subarray(offset, offset + take), written);
      offset += take;
      written += take;
    }
    return out;
  }

  function nextUInt32(): number {
    const b = nextBytes(4);
    return (((b[0] << 24) >>> 0) + (b[1] << 16) + (b[2] << 8) + b[3]) >>> 0;
  }

  function nextBit(): 0 | 1 {
    if (bitsRemaining === 0) {
      bitBuffer = nextBytes(1)[0];
      bitsRemaining = 8;
    }
    const bit = (bitBuffer & 1) as 0 | 1;
    bitBuffer >>>= 1;
    bitsRemaining -= 1;
    return bit;
  }

  return { nextBytes, nextUInt32, nextBit };
}

function createCryptoRandomStream(): DeterministicByteStream {
  let bitBuffer = 0;
  let bitsRemaining = 0;
  const nextBytes = (count: number): Uint8Array => {
    if (count <= 0) return new Uint8Array(0);
    return crypto.randomBytes(count);
  };
  const nextUInt32 = (): number => crypto.randomBytes(4).readUInt32BE(0);
  const nextBit = (): 0 | 1 => {
    if (bitsRemaining === 0) {
      bitBuffer = crypto.randomBytes(1)[0];
      bitsRemaining = 8;
    }
    const bit = (bitBuffer & 1) as 0 | 1;
    bitBuffer >>>= 1;
    bitsRemaining -= 1;
    return bit;
  };
  return { nextBytes, nextUInt32, nextBit };
}

function bitLength(n: bigint): number {
  if (n <= 0n) return 0;
  return n.toString(2).length;
}

/**
 * Unbiased rejection-sampled uniform BigInt in [0, bound - 1].
 */
function sampleUniformBigInt(bound: bigint, stream: DeterministicByteStream): bigint {
  if (bound <= 1n) return 0n;
  const maxVal = bound - 1n;
  const bits = bitLength(maxVal);
  const byteCount = Math.ceil(bits / 8);
  const topMask = (1 << (bits % 8 === 0 ? 8 : bits % 8)) - 1;
  while (true) {
    const bytes = stream.nextBytes(byteCount);
    bytes[0] &= topMask;
    let val = 0n;
    for (let i = 0; i < byteCount; i++) {
      val = (val << 8n) | BigInt(bytes[i]);
    }
    if (val < bound) return val;
  }
}

/**
 * Exact rational Bernoulli(num / den) for 0 <= num <= den, den > 0.
 */
function sampleBernoulliRational(
  num: bigint,
  den: bigint,
  stream: DeterministicByteStream
): boolean {
  if (num <= 0n) return false;
  if (num >= den) return true;
  return sampleUniformBigInt(den, stream) < num;
}

/**
 * Exact integer Algorithm 1 from Canonne–Kamath–Steinke (2020):
 * Samples Bernoulli(exp(-num / den)) using zero floating-point calls.
 */
function sampleBernoulliExp(
  num: bigint,
  den: bigint,
  stream: DeterministicByteStream
): boolean {
  if (num <= 0n) return true;
  if (den <= 0n) return false;

  const q = num / den;
  const r = num % den;
  // exp(-1000) < 10^-434; safely indistinguishable from 0.
  if (q > 1000n) return false;

  for (let i = 0n; i < q; i++) {
    if (!sampleBernoulliExpUnit(den, den, stream)) return false;
  }
  return sampleBernoulliExpUnit(r, den, stream);
}

/**
 * Helper for 0 <= num <= den: returns true iff odd K is first index where
 * Bernoulli(num / (K * den)) returns false.
 */
function sampleBernoulliExpUnit(
  num: bigint,
  den: bigint,
  stream: DeterministicByteStream
): boolean {
  if (num <= 0n) return true;
  let k = 1n;
  while (sampleBernoulliRational(num, k * den, stream)) {
    k += 1n;
  }
  return (k & 1n) === 1n;
}

/**
 * Exact integer Algorithm 2 from Canonne–Kamath–Steinke (2020):
 * Samples Discrete Laplace DLap(t) with pmf proportional to exp(-|y| / t).
 */
function sampleDiscreteLaplaceInt(t: number, stream: DeterministicByteStream): number {
  const tBig = BigInt(t);
  while (true) {
    const u = sampleUniformBigInt(tBig, stream);
    if (!sampleBernoulliExp(u, tBig, stream)) continue;
    let v = 0;
    while (sampleBernoulliExp(1n, 1n, stream)) {
      v += 1;
    }
    const x = Number(u) + t * v;
    const neg = stream.nextBit() === 1;
    if (neg && x === 0) continue;
    return neg ? -x : x;
  }
}

const SIGMA_SQ_SCALE = 1_000_000n;

/**
 * Exact integer Discrete Gaussian sampler (Canonne–Kamath–Steinke 2020, Algorithm 3).
 * Samples an integer Z with pmf proportional to exp(-z^2 / (2 * sigmaSquared)).
 * Uses exact BigInt Bernoulli(exp(-num/den)) + Discrete Laplace proposal so there are
 * zero IEEE-754 Math.log precision artifacts (closing Mironov 2012 floating-point attacks).
 */
export function sampleDiscreteGaussian(
  sigmaSquared: number,
  stream?: DeterministicByteStream
): number {
  if (!Number.isFinite(sigmaSquared) || sigmaSquared < 0) {
    throw new Error(`Invalid Discrete Gaussian variance sigmaSquared=${sigmaSquared}`);
  }
  if (sigmaSquared > 1e12) {
    throw new Error(
      `Discrete Gaussian variance sigmaSquared=${sigmaSquared} exceeds safe sampling bound (1e12); refusing to under-noise`
    );
  }
  const rng = stream ?? createCryptoRandomStream();
  const clamped = Math.max(0.01, sigmaSquared);

  const t = Math.max(1, Math.floor(Math.sqrt(clamped)));
  const tBig = BigInt(t);
  const sigmaSqNum =
    clamped >= 1000
      ? BigInt(Math.round(clamped))
      : BigInt(Math.max(1, Math.round(clamped * 1_000_000)));
  const sigmaSqDen = clamped >= 1000 ? 1n : SIGMA_SQ_SCALE;
  const twoSigmaSqT2Sd = 2n * sigmaSqNum * tBig * tBig * sigmaSqDen;

  const maxAttempts = 10_000;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const y = sampleDiscreteLaplaceInt(t, rng);
    const absY = BigInt(Math.abs(y));
    const diff = absY * tBig * sigmaSqDen - sigmaSqNum;
    const num = diff * diff;
    if (sampleBernoulliExp(num, twoSigmaSqT2Sd, rng)) {
      return y;
    }
  }
  throw new Error(
    `Discrete Gaussian rejection sampler exceeded ${maxAttempts} attempts (sigmaSquared=${sigmaSquared}); refusing to return zero noise`
  );
}

/**
 * Converts (epsilon, delta)-DP guarantee to a conservative zCDP parameter rho
 * such that rho-zCDP implies (epsilon, delta)-DP:
 *   eps(rho, delta) = rho + 2 * sqrt(rho * ln(1 / delta))
 * Solving the quadratic in sqrt(rho):
 *   sqrt(rho) = sqrt(ln(1/delta) + epsilon) - sqrt(ln(1/delta))
 */
export function epsilonDeltaToRho(
  epsilon: number,
  delta: number = DEFAULT_DP_DELTA
): number {
  const eps = Number.isFinite(epsilon) ? Math.max(1e-6, epsilon) : 1.0;
  const d = Number.isFinite(delta) && delta > 0 && delta < 1 ? delta : DEFAULT_DP_DELTA;
  const logInvD = Math.log(1 / d);
  const sqrtRho = Math.sqrt(logInvD + eps) - Math.sqrt(logInvD);
  return Math.max(1e-9, sqrtRho * sqrtRho);
}

/**
 * Converts a rho-zCDP budget to (epsilon, delta)-DP using Bun & Steinke (2016) Proposition 1.3.
 */
export function rhoToEpsilon(
  rho: number,
  delta: number = DEFAULT_DP_DELTA
): number {
  const r = Number.isFinite(rho) ? Math.max(0, rho) : 0;
  if (r === 0) return 0;
  const d = Number.isFinite(delta) && delta > 0 && delta < 1 ? delta : DEFAULT_DP_DELTA;
  return r + 2 * Math.sqrt(r * Math.log(1 / d));
}

/**
 * Converts per-statistic zCDP budget rhoPerStat and L2 sensitivity to the Discrete Gaussian
 * variance parameter sigma^2 = l2Sensitivity^2 / (2 * rhoPerStat).
 */
export function rhoToSigmaSquared(
  rhoPerStat: number,
  l2Sensitivity: number = 1
): number {
  const r = Number.isFinite(rhoPerStat) ? Math.max(1e-9, rhoPerStat) : 1e-6;
  const sens = Number.isFinite(l2Sensitivity) ? Math.max(0, l2Sensitivity) : 1;
  return (sens * sens) / (2 * r);
}

/**
 * Normalizes a requested topic filter to an exact canonical slug, or returns null when invalid.
 * Returns "" (empty string) when no topic filter was requested.
 */
export function normalizeExactTopicFilter(raw?: string | null): string | null {
  if (raw === undefined || raw === null) return "";
  const trimmed = String(raw).trim().toLowerCase();
  if (!trimmed) return "";
  return CANONICAL_TOPIC_SLUG_RE.test(trimmed) ? trimmed : null;
}

/**
 * Computes a server-salted privacy odometer lookup hash for a partner-submitted keyHash,
 * avoiding exposing raw key hashes inside global privacy accounting state.
 */
export function saltedPrivacyKeyHash(secret: string, keyHash: string): string {
  return crypto
    .createHmac("sha256", secret)
    .update(String(keyHash || "").trim().toLowerCase(), "utf8")
    .digest("hex")
    .slice(0, 32);
}

/**
 * Computes Jaccard similarity |A ∩ B| / |A ∪ B| between two string sets.
 */
export function computeKeySetJaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 0;
  let intersection = 0;
  const smaller = a.size <= b.size ? a : b;
  const larger = a.size <= b.size ? b : a;
  for (const item of smaller) {
    if (larger.has(item)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/**
 * Determines whether strict anti-reconstruction enforcement (hourly frozen epochs,
 * k >= 20 suppression, deterministic Discrete Gaussian zCDP noise) is active.
 * Auto-enabled in production / Railway deployments or when FTDP_ANTI_RECONSTRUCTION_MODE=strict.
 */
let warnedProdAntiReconstructionOverride = false;

export function isAntiReconstructionStrict(override?: boolean): boolean {
  const isProd =
    process.env.NODE_ENV === "production" ||
    Boolean(process.env.RAILWAY_ENVIRONMENT);
  if (typeof override === "boolean") {
    if (isProd && override === false) {
      if (!warnedProdAntiReconstructionOverride) {
        warnedProdAntiReconstructionOverride = true;
        console.warn(
          "[FTDP Privacy] Refusing to disable antiReconstructionStrict in production/Railway environment."
        );
      }
      return true;
    }
    return override;
  }
  const mode = (process.env.FTDP_ANTI_RECONSTRUCTION_MODE || "").trim().toLowerCase();
  if (mode === "strict") return true;
  if (mode === "standard" || mode === "off" || mode === "dev") {
    if (isProd) {
      if (!warnedProdAntiReconstructionOverride) {
        warnedProdAntiReconstructionOverride = true;
        console.warn(
          `[FTDP Privacy] Ignoring FTDP_ANTI_RECONSTRUCTION_MODE=${mode} in production/Railway; keeping strict mode enabled.`
        );
      }
      return true;
    }
    return false;
  }
  return isProd;
}
