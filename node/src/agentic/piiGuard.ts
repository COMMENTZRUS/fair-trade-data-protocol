/**
 * Fail-closed zero-PII signal validator & per-publisher Sybil rate limiter
 * for `POST /v1/unions/:id/signals` (1-snippet Panorama / publisher bridge).
 */

const FORBIDDEN_KEY_RE =
  /(^|_|-)(email|e-mail|ip|ipaddress|clientip|remoteaddr|userid|user_id|uid|cookie|cookies|phone|mobile|tel|ssn|password|passwd|pwd|secret|token|jwt|auth|csrf|card|cvv|cvc|iban|address|street|firstname|lastname|fullname|name|fingerprint|deviceid|device_id|sessionid|session_id)($|_|-)/i;

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;
const IPV4_RE = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/;
const IPV6_RE = /\b(?:[0-9a-fA-F]{1,4}:){3,7}[0-9a-fA-F]{1,4}\b|::1\b/;
const SSN_RE = /\b\d{3}[-\s]?\d{2}[-\s]?\d{4}\b/;
const CARD_RE = /(?:\d[ -]*?){13,19}/;
const PHONE_RE = /(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4}\b/;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/;
const QUERY_URL_RE = /https?:\/\/[^\s]+\?[^\s]+/i;
const COOKIE_PAIR_RE = /\b(session_?id|auth_?token|connect\.sid|_ga|_fbp|csrf_?token)\s*=/i;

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

export function scanForRawPii(
  val: unknown,
  path = "",
  depth = 0,
  allowedKeys?: ReadonlySet<string>
): { field: string; reason: string } | null {
  if (depth > 5) {
    return { field: path, reason: "Nesting depth exceeded for zero-PII signal" };
  }
  if (val === null || val === undefined) return null;

  if (typeof val === "string") {
    // Valid 32-byte cryptographic hashes and anonymous B2B Light Node IDs are never raw PII/card numbers
    if (/^0x[0-9a-fA-F]{64}$/.test(val.trim())) return null;
    if (/^node_[0-9a-fA-F]{12,48}$/.test(val.trim())) return null;
    if (EMAIL_RE.test(val)) return { field: path, reason: "Raw email address detected" };
    if (IPV4_RE.test(val) || IPV6_RE.test(val)) return { field: path, reason: "Raw IP address detected" };
    if (QUERY_URL_RE.test(val)) return { field: path, reason: "Full URL with query string is forbidden" };
    if (JWT_RE.test(val)) return { field: path, reason: "Authentication JWT/token detected" };
    if (COOKIE_PAIR_RE.test(val)) return { field: path, reason: "Tracking or auth cookie string detected" };
    if (SSN_RE.test(val)) return { field: path, reason: "SSN-like identifier detected" };
    if (CARD_RE.test(val)) return { field: path, reason: "Payment card digit sequence detected" };
    if (PHONE_RE.test(val)) return { field: path, reason: "Phone number detected" };
    return null;
  }

  if (Array.isArray(val)) {
    for (let i = 0; i < val.length; i++) {
      const hit = scanForRawPii(val[i], `${path}[${i}]`, depth + 1, allowedKeys);
      if (hit) return hit;
    }
    return null;
  }

  if (typeof val === "object") {
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      const childPath = path ? `${path}.${k}` : k;
      if (!allowedKeys?.has(k) && FORBIDDEN_KEY_RE.test(k)) {
        return { field: childPath, reason: `Forbidden PII/identity field "${k}"` };
      }
      const hit = scanForRawPii(v, childPath, depth + 1, allowedKeys);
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
    if (FORBIDDEN_KEY_RE.test(k)) {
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
      ...(typeof obj.region === "string" && /^[A-Za-z]{2,8}$/.test(obj.region.trim())
        ? { region: obj.region.trim().toUpperCase() }
        : {}),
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
      ...(obj.metadata && typeof obj.metadata === "object" && !Array.isArray(obj.metadata)
        ? { metadata: obj.metadata as Record<string, string | number | boolean> }
        : {}),
    },
  };
}

/**
 * Per-publisher sliding-window Sybil rate cap so no single publisher can farm
 * disproportionate contributor split weights in a Data Union.
 */
export class PublisherSybilLimiter {
  private readonly windows = new Map<string, { count: number; resetAtMs: number }>();

  constructor(
    public readonly maxPerWindow = 120,
    public readonly windowMs = 60_000
  ) {}

  consume(unionId: string, publisherId: string, nowMs = Date.now()): {
    allowed: boolean;
    remaining: number;
    resetAtMs: number;
  } {
    const key = `${unionId}:${publisherId.toLowerCase()}`;
    let entry = this.windows.get(key);
    if (!entry || nowMs >= entry.resetAtMs) {
      entry = { count: 0, resetAtMs: nowMs + this.windowMs };
      this.windows.set(key, entry);
    }
    if (entry.count >= this.maxPerWindow) {
      return { allowed: false, remaining: 0, resetAtMs: entry.resetAtMs };
    }
    entry.count += 1;
    return {
      allowed: true,
      remaining: Math.max(0, this.maxPerWindow - entry.count),
      resetAtMs: entry.resetAtMs,
    };
  }
}
