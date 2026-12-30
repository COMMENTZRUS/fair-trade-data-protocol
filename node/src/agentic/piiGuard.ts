import { normalizeRegionCohort } from "./privacyMath";

/**
 * Fail-closed zero-PII signal validator & per-publisher Sybil rate limiter
 * for `POST /v1/unions/:id/signals` (1-snippet Panorama / publisher bridge).
 */

const FORBIDDEN_KEY_RE =
  /(^|_|-)(email|e-mail|ip|ipaddress|clientip|remoteaddr|userid|user_id|uid|cookie|cookies|phone|mobile|tel|ssn|password|passwd|pwd|secret|token|jwt|auth|csrf|card|cvv|cvc|iban|address|street|firstname|lastname|fullname|name|fingerprint|deviceid|device_id|sessionid|session_id|dob|birthdate|birth_date|api_key|apikey|pubkey|lat|lng|latitude|longitude|zip|zipcode|postal|postalcode|privatekey|private_key|mnemonic|seedphrase)($|_|-)/i;

function isForbiddenPiiKey(key: string): boolean {
  if (FORBIDDEN_KEY_RE.test(key)) return true;
  // Normalize camelCase / PascalCase into snake_case so keys like `userEmail`, `clientIp`, `authToken` are caught
  const snake = key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
  return FORBIDDEN_KEY_RE.test(snake);
}

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;
const IPV4_RE = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/;
const IPV6_RE =
  /(?:^|[\s,;"'(])(?:(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|(?:[0-9a-fA-F]{1,4}:){1,7}:|(?:[0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|(?:[0-9a-fA-F]{1,4}:){1,5}(?::[0-9a-fA-F]{1,4}){1,2}|(?:[0-9a-fA-F]{1,4}:){1,4}(?::[0-9a-fA-F]{1,4}){1,3}|(?:[0-9a-fA-F]{1,4}:){1,3}(?::[0-9a-fA-F]{1,4}){1,4}|(?:[0-9a-fA-F]{1,4}:){1,2}(?::[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:(?::[0-9a-fA-F]{1,4}){1,6}|::(?:[0-9a-fA-F]{1,4}:){0,5}(?:[0-9a-fA-F]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d))|::1)(?=$|[\s,;"')])/i;
const SSN_RE = /\b\d{3}[-\s]?\d{2}[-\s]?\d{4}\b/;
const CARD_CANDIDATE_RE = /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g;
const IBAN_CANDIDATE_RE = /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g;
const PHONE_RE = /(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4}\b/;
const INTL_PHONE_RE = /(?<!\d)\+[1-9]\d{0,2}[\s.-]?\d{2,4}[\s.-]?\d{3,4}[\s.-]?\d{3,4}(?!\d)/;
const PLAIN_US_PHONE_RE = /(?<![A-Za-z0-9])[2-9]\d{2}[2-9]\d{6}(?![A-Za-z0-9])/;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/;
const SECRET_TOKEN_RE =
  /\b(?:sk-[A-Za-z0-9_-]{20,}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|ya29\.[0-9A-Za-z._-]+|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{16,}|privy_app_secret_[A-Za-z0-9]{16,}|ftdp_(?:agt|lh|ctx|sub)_[A-Za-z0-9_-]{12,}|ftdp_cap_v1\.[A-Za-z0-9_-]+|whsec_[A-Za-z0-9_-]{12,}|v1(?:-client)?:[0-9a-f]{24}:)|-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/i;
const QUERY_URL_RE = /https?:\/\/[^\s?]+\?[^\s]+/i;
const PLAIN_URL_RE = /https?:\/\/[^\s]+/i;
const PII_QUERY_PARAM_RE = /[?&/](?:email|e-mail|user_?email|email_?address|phone|mobile|contact|token|password|passwd|ssn|secret|api_?key|authorization)=/i;
const COOKIE_PAIR_RE = /\b(session_?id|auth_?token|connect\.sid|_ga|_fbp|csrf_?token)\s*=/i;

function isValidIban(candidate: string): boolean {
  const rearranged = candidate.slice(4) + candidate.slice(0, 4);
  let remainder = 0;
  for (let i = 0; i < rearranged.length; i++) {
    const code = rearranged.charCodeAt(i);
    if (code >= 48 && code <= 57) {
      remainder = (remainder * 10 + (code - 48)) % 97;
    } else if (code >= 65 && code <= 90) {
      const val = code - 55;
      remainder = (remainder * 100 + val) % 97;
    } else {
      return false;
    }
  }
  return remainder === 1;
}

function hasIban(val: string): boolean {
  const matches = val.toUpperCase().match(IBAN_CANDIDATE_RE);
  if (!matches) return false;
  for (const m of matches) {
    if (m.length >= 15 && m.length <= 34 && isValidIban(m)) {
      return true;
    }
  }
  return false;
}

function passesLuhn(digits: string): boolean {
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

function hasCardSequence(val: string): boolean {
  const matches = val.match(CARD_CANDIDATE_RE);
  if (!matches) return false;
  for (const m of matches) {
    const digits = m.replace(/\D/g, "");
    if (digits.length >= 13 && digits.length <= 19 && passesLuhn(digits)) {
      return true;
    }
  }
  return false;
}

export interface ZeroPiiSignalInput {
  unionId: string;
  publisherId: string;
  category: string;
  engagementBucket: string;
  consentGranted: true;
  piiFields: 0;
  region?: string;
  deviceClass?: string;
  trafficChannel?: string;
  event?: string;
  weight?: number;
  metadata?: Record<string, string | number | boolean>;
}

export type ZeroPiiValidationResult =
  | { ok: true; signal: ZeroPiiSignalInput }
  | { ok: false; code: "pii_forbidden" | "invalid_signal"; error: string; field?: string };

function scanStringForPii(
  val: string,
  path: string,
  opts?: { allowPlainUrls?: boolean }
): { field: string; reason: string } | null {
  const trimmed = val.trim();
  if (/^(?:0x)?[0-9a-fA-F]{64}$/.test(trimmed)) return null;
  if (/^node_[0-9a-fA-F]{12,48}$/.test(trimmed)) return null;
  if (/(?:^|\.)recordId$/.test(path) && /^(?:ga4|plaus|shop|hist)-[0-9a-f]{22}$/.test(trimmed)) return null;
  if (EMAIL_RE.test(val)) return { field: path, reason: "Raw email address detected" };
  if (IPV4_RE.test(val) || IPV6_RE.test(val)) return { field: path, reason: "Raw IP address detected" };
  if (QUERY_URL_RE.test(val)) return { field: path, reason: "Full URL with query string is forbidden" };
  if (!opts?.allowPlainUrls && PLAIN_URL_RE.test(val)) {
    return { field: path, reason: "Raw URL is forbidden in zero-PII payload" };
  }
  if (PII_QUERY_PARAM_RE.test(val)) return { field: path, reason: "Sensitive query/path parameter detected" };
  if (JWT_RE.test(val)) return { field: path, reason: "Authentication JWT/token detected" };
  if (SECRET_TOKEN_RE.test(val)) return { field: path, reason: "API secret/token/ciphertext prefix detected" };
  if (COOKIE_PAIR_RE.test(val)) return { field: path, reason: "Tracking or auth cookie string detected" };
  if (SSN_RE.test(val)) return { field: path, reason: "SSN-like identifier detected" };
  if (hasIban(val)) return { field: path, reason: "IBAN bank account identifier detected" };
  if (hasCardSequence(val)) return { field: path, reason: "Payment card digit sequence detected" };
  if (PHONE_RE.test(val) || INTL_PHONE_RE.test(val) || PLAIN_US_PHONE_RE.test(val)) {
    return { field: path, reason: "Phone number detected" };
  }
  return null;
}

function safeDecodePercentSequences(input: string): string {
  try {
    return decodeURIComponent(input);
  } catch {
    // Decode valid %XX runs independently so a stray '%' (e.g. '?discount=50%&e=alice%40example.com')
    // never aborts decoding of encoded PII elsewhere in the string.
    return input.replace(/(?:%[0-9a-fA-F]{2})+/g, (seq) => {
      try {
        return decodeURIComponent(seq);
      } catch {
        return seq.replace(/%[0-9a-fA-F]{2}/g, (pair) => {
          try {
            return decodeURIComponent(pair);
          } catch {
            return pair;
          }
        });
      }
    });
  }
}

export function scanForRawPii(
  val: unknown,
  path = "",
  depth = 0,
  allowedKeys?: ReadonlySet<string>,
  opts?: { allowPlainUrls?: boolean }
): { field: string; reason: string } | null {
  if (depth > 5) {
    return { field: path, reason: "Nesting depth exceeded for zero-PII signal" };
  }
  if (val === null || val === undefined) return null;

  if (typeof val === "string") {
    const directHit = scanStringForPii(val, path, opts);
    if (directHit) return directHit;
    if (val.includes("%")) {
      let current = val;
      for (let pass = 0; pass < 3 && current.includes("%"); pass++) {
        const decoded = safeDecodePercentSequences(current);
        if (decoded === current) break;
        const decodedHit = scanStringForPii(decoded, path, opts);
        if (decodedHit) return decodedHit;
        current = decoded;
      }
    }
    return null;
  }

  if (Array.isArray(val)) {
    for (let i = 0; i < val.length; i++) {
      const hit = scanForRawPii(val[i], `${path}[${i}]`, depth + 1, allowedKeys, opts);
      if (hit) return hit;
    }
    return null;
  }

  if (typeof val === "object") {
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      const childPath = path ? `${path}.${k}` : k;
      if (!allowedKeys?.has(k) && isForbiddenPiiKey(k)) {
        return { field: childPath, reason: `Forbidden PII/identity field "${k}"` };
      }
      // Also scan object keys against value regexes (prevents {"alice@example.com": 1} bypass)
      if (!allowedKeys?.has(k)) {
        const keyValHit = scanStringForPii(k, childPath, opts);
        if (keyValHit) return { field: childPath, reason: `Sensitive value in key name: ${keyValHit.reason}` };
      }
      const hit = scanForRawPii(v, childPath, depth + 1, allowedKeys, opts);
      if (hit) return hit;
    }
  }
  return null;
}

function scanValueForPii(val: unknown, path: string, depth = 0): { field: string; reason: string } | null {
  return scanForRawPii(val, path, depth);
}

const ALLOWED_TOP_LEVEL_KEYS = new Set([
  "unionId",
  "publisherId",
  "category",
  "engagementBucket",
  "consentGranted",
  "piiFields",
  "region",
  "deviceClass",
  "trafficChannel",
  "event",
  "weight",
  "metadata",
]);

/**
 * Strictly validates an inbound zero-PII aggregate signal payload (fail closed).
 */
export function validateZeroPiiSignalPayload(
  raw: unknown,
  routeUnionId: string
): ZeroPiiValidationResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, code: "invalid_signal", error: "Signal payload must be a JSON object" };
  }
  const obj = raw as Record<string, unknown>;

  // First run deep PII scan across all keys and values before any further acceptance
  for (const [k, v] of Object.entries(obj)) {
    if (isForbiddenPiiKey(k)) {
      return {
        ok: false,
        code: "pii_forbidden",
        field: k,
        error: `pii_forbidden: field "${k}" is prohibited on zero-PII signal bridge`,
      };
    }
    const valueHit = scanValueForPii(v, k);
    if (valueHit) {
      return {
        ok: false,
        code: "pii_forbidden",
        field: valueHit.field,
        error: `pii_forbidden: ${valueHit.reason} in "${valueHit.field}"`,
      };
    }
    if (!ALLOWED_TOP_LEVEL_KEYS.has(k)) {
      return {
        ok: false,
        code: "pii_forbidden",
        field: k,
        error: `pii_forbidden: unrecognized field "${k}" rejected (fail-closed zero-PII schema)`,
      };
    }
  }

  // Enforce strict flat primitive metadata (max 12 keys, no nested objects/arrays)
  let cleanMetadata: Record<string, string | number | boolean> | undefined;
  if (obj.metadata !== undefined) {
    if (!obj.metadata || typeof obj.metadata !== "object" || Array.isArray(obj.metadata)) {
      return {
        ok: false,
        code: "invalid_signal",
        field: "metadata",
        error: "metadata must be a flat JSON object of primitive values",
      };
    }
    const entries = Object.entries(obj.metadata as Record<string, unknown>);
    if (entries.length > 12) {
      return {
        ok: false,
        code: "invalid_signal",
        field: "metadata",
        error: "metadata may contain at most 12 flat primitive keys",
      };
    }
    cleanMetadata = {};
    for (const [mk, mv] of entries) {
      if (!/^[a-zA-Z0-9_.-]{1,32}$/.test(mk)) {
        return {
          ok: false,
          code: "pii_forbidden",
          field: `metadata.${mk}`,
          error: `pii_forbidden: invalid metadata key "${mk}"`,
        };
      }
      if (typeof mv !== "string" && typeof mv !== "number" && typeof mv !== "boolean") {
        return {
          ok: false,
          code: "pii_forbidden",
          field: `metadata.${mk}`,
          error: `pii_forbidden: nested objects or arrays are prohibited in metadata.${mk}`,
        };
      }
      if (typeof mv === "string" && mv.length > 120) {
        return {
          ok: false,
          code: "pii_forbidden",
          field: `metadata.${mk}`,
          error: `pii_forbidden: metadata.${mk} exceeds 120 character limit`,
        };
      }
      cleanMetadata[mk] = mv;
    }
  }

  if (obj.consentGranted !== true) {
    return {
      ok: false,
      code: "pii_forbidden",
      field: "consentGranted",
      error: "pii_forbidden: consentGranted must explicitly equal true",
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

  const unionId = typeof obj.unionId === "string" && obj.unionId.trim() ? obj.unionId.trim() : routeUnionId;
  if (unionId !== routeUnionId) {
    return { ok: false, code: "invalid_signal", field: "unionId", error: "unionId must match route :id" };
  }
  if (typeof obj.publisherId !== "string" || !/^[a-zA-Z0-9._:-]{2,96}$/.test(obj.publisherId.trim())) {
    return {
      ok: false,
      code: "invalid_signal",
      field: "publisherId",
      error: "publisherId must be a 2-96 char alphanumeric/domain slug",
    };
  }
  if (typeof obj.category !== "string" || !/^[a-zA-Z0-9._:/ -]{1,64}$/.test(obj.category.trim())) {
    return {
      ok: false,
      code: "invalid_signal",
      field: "category",
      error: "category must be a clean non-empty cohort slug (max 64 chars)",
    };
  }
  if (
    typeof obj.engagementBucket !== "string" ||
    !/^[a-zA-Z0-9._:+-]{1,48}$/.test(obj.engagementBucket.trim())
  ) {
    return {
      ok: false,
      code: "invalid_signal",
      field: "engagementBucket",
      error: "engagementBucket must be a clean bucket label (e.g. 'read_complete', 'deep_scroll_75', 'click')",
    };
  }

  const normRegion = normalizeRegionCohort(obj.region);
  if (obj.region !== undefined && normRegion === null) {
    return {
      ok: false,
      code: "invalid_signal",
      field: "region",
      error: "region must be a valid ISO-3166-1 alpha-2 country or approved country-subregion/timezone cohort (e.g. US, US-CA, US-ET)",
    };
  }

  const weight =
    typeof obj.weight === "number" && Number.isFinite(obj.weight) && obj.weight >= 1 && obj.weight <= 10
      ? Math.floor(obj.weight)
      : 1;

  return {
    ok: true,
    signal: {
      unionId,
      publisherId: obj.publisherId.trim().toLowerCase(),
      category: obj.category.trim().toLowerCase(),
      engagementBucket: obj.engagementBucket.trim().toLowerCase(),
      consentGranted: true,
      piiFields: 0,
      ...(normRegion ? { region: normRegion } : {}),
      ...(typeof obj.deviceClass === "string" && /^(desktop|mobile|tablet)$/i.test(obj.deviceClass.trim())
        ? { deviceClass: obj.deviceClass.trim().toLowerCase() }
        : {}),
      ...(typeof obj.trafficChannel === "string" &&
      /^(direct|search|social|newsletter|referral)$/i.test(obj.trafficChannel.trim())
        ? { trafficChannel: obj.trafficChannel.trim().toLowerCase() }
        : {}),
      ...(typeof obj.event === "string" && /^[a-zA-Z0-9_:-]{1,48}$/.test(obj.event.trim())
        ? { event: obj.event.trim() }
        : {}),
      weight,
      ...(cleanMetadata && Object.keys(cleanMetadata).length > 0 ? { metadata: cleanMetadata } : {}),
    },
  };
}

/**
 * Per-publisher sliding-window Sybil rate cap so no single publisher can farm
 * disproportionate contributor split weights in a Data Union.
 */
export class PublisherSybilLimiter {
  private readonly windows = new Map<string, { count: number; resetAtMs: number }>();
  private lastPruneMs = 0;

  constructor(
    public readonly maxPerWindow = 120,
    public readonly windowMs = 60_000,
    private readonly maxTrackedKeys = 5000
  ) {}

  private prune(nowMs: number) {
    if (this.windows.size < 1000 && nowMs - this.lastPruneMs < this.windowMs) return;
    this.lastPruneMs = nowMs;
    for (const [k, v] of this.windows.entries()) {
      if (nowMs >= v.resetAtMs) this.windows.delete(k);
    }
  }

  consume(unionId: string, publisherId: string, nowMs = Date.now(), units = 1): {
    allowed: boolean;
    remaining: number;
    resetAtMs: number;
  } {
    this.prune(nowMs);
    const charge = Math.max(1, Math.floor(units));
    const key = `${unionId}:${publisherId.toLowerCase()}`;
    let entry = this.windows.get(key);
    if (!entry || nowMs >= entry.resetAtMs) {
      if (!entry && this.windows.size >= this.maxTrackedKeys) {
        // Never evict live unexpired Sybil counters — try one expired sweep, then fail closed for new keys
        for (const [k, v] of this.windows.entries()) {
          if (nowMs >= v.resetAtMs) this.windows.delete(k);
        }
        if (this.windows.size >= this.maxTrackedKeys) {
          return {
            allowed: false,
            remaining: 0,
            resetAtMs: nowMs + this.windowMs,
          };
        }
      }
      entry = { count: 0, resetAtMs: nowMs + this.windowMs };
      this.windows.set(key, entry);
    }
    if (entry.count + charge > this.maxPerWindow) {
      return {
        allowed: false,
        remaining: Math.max(0, this.maxPerWindow - entry.count),
        resetAtMs: entry.resetAtMs,
      };
    }
    entry.count += charge;
    return {
      allowed: true,
      remaining: Math.max(0, this.maxPerWindow - entry.count),
      resetAtMs: entry.resetAtMs,
    };
  }
}
