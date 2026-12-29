import crypto from "crypto";

export interface PrivyClaims {
  sub: string;
  iss: string;
  aud: string;
  exp: number;
  iat?: number;
  nbf?: number;
  sid?: string;
}

export interface PrivyVerifierOptions {
  appId: string;
  /** Optional static PEM ES256 verification key (from Privy Dashboard) to verify offline without JWKS fetch */
  verificationKeyPem?: string;
  /** Optional custom JWKS URL (defaults to https://auth.privy.io/api/v1/apps/<appId>/jwks.json) */
  jwksUrl?: string;
}

interface CachedJwks {
  keys: Array<Record<string, unknown>>;
  fetchedAt: number;
  lastForcedRefreshAt?: number;
}

const jwksCache = new Map<string, CachedJwks>();
const JWKS_TTL_MS = 10 * 60_000;
const JWKS_FORCE_REFRESH_COOLDOWN_MS = 60_000;

async function fetchJwksKeys(url: string, forceRefresh = false): Promise<Array<Record<string, unknown>>> {
  const now = Date.now();
  const cached = jwksCache.get(url);
  if (cached) {
    if (!forceRefresh && now - cached.fetchedAt < JWKS_TTL_MS) {
      return cached.keys;
    }
    if (
      forceRefresh &&
      cached.lastForcedRefreshAt &&
      now - cached.lastForcedRefreshAt < JWKS_FORCE_REFRESH_COOLDOWN_MS
    ) {
      return cached.keys;
    }
  }
  const res = await fetch(url, { signal: AbortSignal.timeout(8_000) });
  if (!res.ok) {
    throw new Error(`Failed to fetch Privy JWKS (${res.status})`);
  }
  const body = (await res.json()) as { keys?: Array<Record<string, unknown>> };
  const keys = Array.isArray(body.keys) ? body.keys : [];
  jwksCache.set(url, {
    keys,
    fetchedAt: now,
    ...(forceRefresh ? { lastForcedRefreshAt: now } : cached?.lastForcedRefreshAt ? { lastForcedRefreshAt: cached.lastForcedRefreshAt } : {}),
  });
  return keys;
}

/**
 * Verifies a Privy ES256 access/identity JWT using zero external dependencies (Node native `crypto`).
 * Validates algorithm (`ES256`), signature (via pinned PEM or Privy JWKS), `iss === "privy.io"`,
 * `aud === appId`, and `exp > now`.
 */
export async function verifyPrivyAccessToken(
  token: string,
  options: PrivyVerifierOptions
): Promise<PrivyClaims | null> {
  try {
    if (!token || !options.appId) return null;
    const parts = token.split(".");
    if (parts.length !== 3) return null;

    const [headerB64, payloadB64, sigB64] = parts;
    const header = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8")) as {
      alg?: string;
      kid?: string;
    };
    if (header.alg !== "ES256") return null;

    const nowSec = Date.now() / 1000;
    const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as Partial<PrivyClaims>;
    if (payload.iss !== "privy.io") return null;
    if (payload.aud !== options.appId) return null;
    if (typeof payload.sub !== "string" || !payload.sub) return null;
    if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp) || nowSec >= payload.exp) return null;
    if (
      payload.iat !== undefined &&
      (typeof payload.iat !== "number" || !Number.isFinite(payload.iat) || nowSec + 60 < payload.iat)
    ) {
      return null;
    }
    if (
      payload.nbf !== undefined &&
      (typeof payload.nbf !== "number" || !Number.isFinite(payload.nbf) || nowSec + 60 < payload.nbf)
    ) {
      return null;
    }

    const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, "utf8");
    const sigBytes = Buffer.from(sigB64, "base64url");

    const isEs256Key = (keyObj: crypto.KeyObject): boolean => {
      if (keyObj.asymmetricKeyType !== "ec") return false;
      const curve = keyObj.asymmetricKeyDetails?.namedCurve;
      return curve === "prime256v1" || curve === "P-256";
    };

    const verifyWithKey = (keyObj: crypto.KeyObject): boolean => {
      if (!isEs256Key(keyObj)) return false;
      return crypto.verify(
        "sha256",
        signingInput,
        { key: keyObj, dsaEncoding: "ieee-p1363" },
        sigBytes
      );
    };

    if (options.verificationKeyPem) {
      const pem = options.verificationKeyPem.replace(/\\n/g, "\n");
      const keyObj = crypto.createPublicKey(pem);
      return verifyWithKey(keyObj) ? (payload as PrivyClaims) : null;
    }

    const jwksUrl = options.jwksUrl || `https://auth.privy.io/api/v1/apps/${encodeURIComponent(options.appId)}/jwks.json`;
    let keys = await fetchJwksKeys(jwksUrl);
    let matching = header.kid ? keys.filter((k) => k.kid === header.kid) : keys;
    // Force-refresh JWKS once on unknown kid to handle live Privy key rotation without a 10m outage
    if (header.kid && matching.length === 0) {
      keys = await fetchJwksKeys(jwksUrl, true);
      matching = keys.filter((k) => k.kid === header.kid);
    }
    // Fail closed if the token explicitly specifies a kid that is not present in JWKS
    if (header.kid && matching.length === 0) {
      return null;
    }
    const candidates = matching;

    for (const jwk of candidates) {
      try {
        const keyObj = crypto.createPublicKey({ key: jwk as crypto.JsonWebKey, format: "jwk" });
        if (verifyWithKey(keyObj)) {
          return payload as PrivyClaims;
        }
      } catch {
        // Try next key in JWKS
      }
    }
    return null;
  } catch {
    return null;
  }
}
