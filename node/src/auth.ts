import crypto from "crypto";
import { DeploymentConfig } from "@ftdp/sdk";

export interface AuthSession {
  /** Verified Privy DID (`did:privy:...`) from an ES256-verified Privy access token */
  privyUserId?: string;
  /** Cryptographically verified EVM or Solana wallet address (via EIP-191 or Ed25519 challenge) */
  verifiedWallet?: string;
  /** Primary subject identifier for logging/attribution */
  subject: string;
  authProvider: "privy" | "solana" | "evm";
  raw: Record<string, unknown>;
}

function decodeBase64UrlJson(segment: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function signJwt(payload: Record<string, unknown>, secret: string): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(`${header}.${body}`).digest("base64url");
  return `${header}.${body}.${sig}`;
}

/**
 * Verifies an HS256 FTDP Bearer JWT safely:
 * - checks 3-part format and `header.alg === "HS256"`
 * - compares signature buffers only after verifying identical byte lengths (prevents timingSafeEqual RangeError)
 * - wraps JSON parsing in try/catch
 * - requires a finite numeric `exp` claim strictly greater than `nowSec`
 */
export function verifyJwt(
  token: string,
  secret: string,
  nowSec: number = Date.now() / 1000
): Record<string, unknown> | null {
  if (typeof token !== "string" || !token) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;

  const [headerB64, bodyB64, sigB64] = parts;
  const header = decodeBase64UrlJson(headerB64);
  if (!header || header.alg !== "HS256") return null;

  const expected = crypto.createHmac("sha256", secret).update(`${headerB64}.${bodyB64}`).digest("base64url");
  const sigBuf = Buffer.from(sigB64, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (sigBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;

  const decoded = decodeBase64UrlJson(bodyB64);
  if (!decoded) return null;
  if (typeof decoded.exp !== "number" || !Number.isFinite(decoded.exp) || nowSec >= decoded.exp) {
    return null;
  }
  if (
    decoded.iat !== undefined &&
    (typeof decoded.iat !== "number" || !Number.isFinite(decoded.iat) || nowSec + 60 < decoded.iat)
  ) {
    return null;
  }
  return decoded;
}

export function getAuthSession(
  headers: Record<string, string | string[] | undefined>,
  jwtSecret: string,
  nowSec: number = Date.now() / 1000
): AuthSession | null {
  const auth = headers.authorization;
  if (typeof auth !== "string" || !auth.startsWith("Bearer ")) return null;
  const payload = verifyJwt(auth.slice(7).trim(), jwtSecret, nowSec);
  if (!payload) return null;

  if (payload.authProvider === "privy" && typeof payload.privyUserId === "string" && payload.privyUserId) {
    return {
      privyUserId: payload.privyUserId,
      subject: payload.privyUserId,
      authProvider: "privy",
      raw: payload,
    };
  }
  if (payload.chain === "solana" && typeof payload.publicKey === "string" && payload.publicKey) {
    return {
      verifiedWallet: payload.publicKey,
      subject: payload.publicKey,
      authProvider: "solana",
      raw: payload,
    };
  }
  if (typeof payload.wallet === "string" && payload.wallet) {
    return {
      verifiedWallet: payload.wallet,
      subject: payload.wallet,
      authProvider: "evm",
      raw: payload,
    };
  }
  return null;
}

const ZERO_ADDRESS_LC = "0x0000000000000000000000000000000000000000";
const EVM_ADDR_RE = /^0x[0-9a-fA-F]{40}$/;

/** Compares EVM addresses case-insensitively and Solana Base58 public keys strictly case-sensitively. */
export function walletsEqual(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  if (EVM_ADDR_RE.test(a) && EVM_ADDR_RE.test(b)) {
    return a.toLowerCase() === b.toLowerCase();
  }
  return a === b;
}

export function isDeploymentOwned(dep: DeploymentConfig): boolean {
  return Boolean(dep.ownerPrivyId || dep.ownerVerifiedWallet);
}

/**
 * Checks whether a caller is authorized to read/mutate a deployment.
 * - Valid `x-ftdp-api-key` (when configured) is always authorized (server-to-server / operator).
 * - If the deployment has a verified owner (`ownerPrivyId` or `ownerVerifiedWallet`), the caller MUST
 *   present a matching verified Bearer session (or valid `x-ftdp-api-key`); unverified `adminAddress`
 *   and `payoutWallet` are never consulted on owned deployments.
 * - If the deployment is unowned (legacy / test mode without Privy/wallet binding), only a non-zero
 *   `adminAddress` match (or false `apiKeyConfigured` in non-auth mode) grants access.
 */
export function canManageDeployment(
  dep: DeploymentConfig,
  session: AuthSession | null,
  hasValidApiKey: boolean,
  apiKeyConfigured: boolean
): { allowed: true } | { allowed: false; status: 401 | 403; error: string } {
  if (hasValidApiKey) return { allowed: true };

  if (isDeploymentOwned(dep)) {
    if (!session) {
      return { allowed: false, status: 401, error: "Authentication required for this deployment" };
    }
    if (dep.ownerPrivyId && session.privyUserId && dep.ownerPrivyId === session.privyUserId) {
      return { allowed: true };
    }
    if (
      dep.ownerVerifiedWallet &&
      session.verifiedWallet &&
      dep.ownerVerifiedWallet.toLowerCase() !== ZERO_ADDRESS_LC &&
      walletsEqual(dep.ownerVerifiedWallet, session.verifiedWallet)
    ) {
      return { allowed: true };
    }
    return { allowed: false, status: 403, error: "Forbidden: caller does not own this deployment" };
  }

  if (apiKeyConfigured) {
    const admin = dep.adminAddress || "";
    const wallet = session?.verifiedWallet || "";
    if (wallet && wallet.toLowerCase() !== ZERO_ADDRESS_LC && admin && admin.toLowerCase() !== ZERO_ADDRESS_LC && walletsEqual(admin, wallet)) {
      return { allowed: true };
    }
    return { allowed: false, status: 401, error: "Unauthorized" };
  }

  return { allowed: true };
}
