import crypto from "crypto";
import { decodeBase58, encodeBase58 } from "./solana";

export const CAPABILITY_TOKEN_PREFIX = "ftdp_cap_v1";
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const HEX32_RE = /^0x[0-9a-f]{64}$/i;
const TOPIC_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const RESOURCE_RE = /^(\*|[a-z0-9][a-z0-9_:*./-]{1,127})$/;

export type CapabilityAction =
  | "read"
  | "query"
  | "stream"
  | "compute"
  | "decrypt_envelope"
  | "delegate";

export const ALL_CAPABILITY_ACTIONS: ReadonlySet<CapabilityAction> = new Set([
  "read",
  "query",
  "stream",
  "compute",
  "decrypt_envelope",
  "delegate",
]);

export interface Ed25519CapabilityKeyPair {
  publicKeyBase58: string;
  secretKeyHex: string;
}

export interface CapabilityPayload {
  v: 1;
  id: string;
  /** Issuer Ed25519 public key (Base58) */
  iss: string;
  /** Audience / holder Ed25519 public key (Base58) */
  aud: string;
  /** Resource URN (e.g. "union:du_topnews_crypto_pulse", "private-union:pu_123", "envelope:env_1", "*") */
  res: string;
  /** Allowed capability actions */
  act: CapabilityAction[];
  /** Optional topic slug allowlist (omitted means all topics within `res`) */
  topics?: string[];
  /** Optional read quota ceiling */
  maxReads?: number;
  /** Issued-at Unix timestamp (seconds) */
  iat: number;
  /** Expiry Unix timestamp (seconds) */
  exp: number;
  /** Canonical revocation hash checked locally & against Solana SPL Memo v2 Force-Revoke inbox */
  revHash: string;
  /** Optional parent capability token (`ftdp_cap_v1...`) for monotonic delegation chains */
  prf?: string;
}

export interface IssueCapabilityParams {
  id?: string;
  aud: string;
  res: string;
  act: CapabilityAction[];
  topics?: string[];
  maxReads?: number;
  iat?: number;
  exp: number;
}

export interface DelegateCapabilityParams {
  parentToken: string;
  aud: string;
  res?: string;
  act: CapabilityAction[];
  topics?: string[];
  maxReads?: number;
  iat?: number;
  exp: number;
  id?: string;
}

export interface CapabilityVerificationOptions {
  nowSec?: number;
  expectedResource?: string;
  requiredAction?: CapabilityAction;
  requestedTopic?: string;
  trustedRootIssuers?: string[];
  allowAnyRootIssuer?: boolean;
  isRevoked?: (revHash: string, id: string, issuer: string) => boolean;
  maxDepth?: number;
}

export interface CapabilityVerificationResult {
  valid: boolean;
  reason?: string;
  payload?: CapabilityPayload;
  rootIssuer?: string;
  chainIds?: string[];
  revocationHashes?: string[];
  depth?: number;
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) {
        out[key] = canonicalizeValue(v);
      }
    }
    return out;
  }
  return value;
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value));
}

function secretKeyToKeyObjects(secretKeyHex: string): {
  privateKey: crypto.KeyObject;
  publicKeyBase58: string;
} {
  const cleaned = secretKeyHex.trim().replace(/^0x/i, "");
  if (!/^[0-9a-f]{64}$/i.test(cleaned)) {
    throw new Error("Ed25519 secretKeyHex must be exactly 32 bytes (64 hex chars)");
  }
  const seed = Buffer.from(cleaned, "hex");
  const privateKey = crypto.createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]),
    format: "der",
    type: "pkcs8",
  });
  const spki = crypto.createPublicKey(privateKey).export({ format: "der", type: "spki" });
  const rawPub = spki.subarray(spki.length - 32);
  return {
    privateKey,
    publicKeyBase58: encodeBase58(rawPub),
  };
}

function publicKeyFromBase58(publicKeyBase58: string): crypto.KeyObject | null {
  try {
    const raw = decodeBase58(publicKeyBase58);
    if (raw.length !== 32) return null;
    return crypto.createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, raw]),
      format: "der",
      type: "spki",
    });
  } catch {
    return null;
  }
}

export function generateEd25519CapabilityKeyPair(): Ed25519CapabilityKeyPair {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  const pkcs8 = privateKey.export({ format: "der", type: "pkcs8" });
  const spki = publicKey.export({ format: "der", type: "spki" });
  return {
    publicKeyBase58: encodeBase58(spki.subarray(spki.length - 32)),
    secretKeyHex: pkcs8.subarray(pkcs8.length - 32).toString("hex"),
  };
}

export function deriveEd25519CapabilityKeyPairFromSeed(seed: string | Buffer): Ed25519CapabilityKeyPair {
  const rawSeed = typeof seed === "string" ? Buffer.from(seed, "utf8") : seed;
  if (rawSeed.length === 0) {
    throw new Error("Capability seed must be non-empty");
  }
  const digest = crypto.createHash("sha256").update("ftdp:capability-issuer:v1\0").update(rawSeed).digest();
  const { publicKeyBase58 } = secretKeyToKeyObjects(digest.toString("hex"));
  return {
    publicKeyBase58,
    secretKeyHex: digest.toString("hex"),
  };
}

export function computeCapabilityRevocationHash(id: string, issuerPubkeyBase58: string): string {
  return `0x${crypto
    .createHash("sha256")
    .update(`ftdp:cap-revoke:${id}:${issuerPubkeyBase58}`, "utf8")
    .digest("hex")}`;
}

function normalizeActions(raw: CapabilityAction[]): CapabilityAction[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error("Capability must include at least one action");
  }
  const unique = Array.from(new Set(raw));
  for (const act of unique) {
    if (!ALL_CAPABILITY_ACTIONS.has(act)) {
      throw new Error(`Unsupported capability action: ${String(act)}`);
    }
  }
  return unique.sort();
}

function normalizeTopics(raw?: string[]): string[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    throw new Error("Capability topics allowlist must be an array of topic slugs");
  }
  const cleaned = Array.from(new Set(raw.map((t) => String(t).trim().toLowerCase()).filter(Boolean))).sort();
  if (cleaned.length === 0) {
    throw new Error("Capability topics allowlist must be non-empty when specified");
  }
  if (cleaned.length > 64) {
    throw new Error("Capability topics allowlist exceeds 64 entries");
  }
  for (const t of cleaned) {
    if (!TOPIC_SLUG_RE.test(t)) {
      throw new Error(`Invalid capability topic slug: ${t}`);
    }
  }
  return cleaned;
}

function assertValidResource(res: string): string {
  const cleaned = res.trim();
  if (!RESOURCE_RE.test(cleaned)) {
    throw new Error(`Invalid capability resource URI: ${res}`);
  }
  return cleaned;
}

function assertValidPubkeyBase58(pub: string, label: string): string {
  const cleaned = pub.trim();
  if (!publicKeyFromBase58(cleaned)) {
    throw new Error(`Invalid Base58 Ed25519 ${label} public key`);
  }
  return cleaned;
}

function signPayload(payload: CapabilityPayload, privateKey: crypto.KeyObject): string {
  const encodedPayload = Buffer.from(canonicalJson(payload), "utf8").toString("base64url");
  const signingInput = `${CAPABILITY_TOKEN_PREFIX}.${encodedPayload}`;
  const sig = crypto.sign(null, Buffer.from(signingInput, "utf8"), privateKey);
  return `${signingInput}.${sig.toString("base64url")}`;
}

export function issueCapabilityToken(
  params: IssueCapabilityParams,
  issuerSecretKeyHex: string
): { token: string; payload: CapabilityPayload } {
  const { privateKey, publicKeyBase58 } = secretKeyToKeyObjects(issuerSecretKeyHex);
  const aud = assertValidPubkeyBase58(params.aud, "audience");
  const res = assertValidResource(params.res);
  const act = normalizeActions(params.act);
  const topics = normalizeTopics(params.topics);
  const iat = Math.floor(params.iat ?? Date.now() / 1000);
  const exp = Math.floor(params.exp);
  if (!Number.isFinite(iat) || !Number.isFinite(exp) || exp <= iat) {
    throw new Error("Capability exp must be strictly greater than iat");
  }
  let maxReads: number | undefined;
  if (params.maxReads !== undefined) {
    const mr = Math.floor(params.maxReads);
    if (!Number.isFinite(mr) || mr < 1 || mr > 1_000_000) {
      throw new Error("Capability maxReads must be between 1 and 1,000,000");
    }
    maxReads = mr;
  }
  const id = (params.id?.trim() || `cap_${crypto.randomBytes(10).toString("hex")}`).slice(0, 64);
  if (!/^[a-zA-Z0-9_-]{4,64}$/.test(id)) {
    throw new Error("Capability id must match ^[a-zA-Z0-9_-]{4,64}$");
  }
  const payload: CapabilityPayload = {
    v: 1,
    id,
    iss: publicKeyBase58,
    aud,
    res,
    act,
    ...(topics ? { topics } : {}),
    ...(maxReads !== undefined ? { maxReads } : {}),
    iat,
    exp,
    revHash: computeCapabilityRevocationHash(id, publicKeyBase58),
  };
  return { token: signPayload(payload, privateKey), payload };
}

export function delegateCapabilityToken(
  params: DelegateCapabilityParams,
  delegatorSecretKeyHex: string
): { token: string; payload: CapabilityPayload } {
  const { privateKey, publicKeyBase58 } = secretKeyToKeyObjects(delegatorSecretKeyHex);
  const iat = Math.floor(params.iat ?? Date.now() / 1000);
  const parentCheck = verifyCapabilityChain(params.parentToken, { nowSec: iat, allowAnyRootIssuer: true });
  if (!parentCheck.valid || !parentCheck.payload) {
    throw new Error(`Invalid parent capability token: ${parentCheck.reason || "unknown"}`);
  }
  const parent = parentCheck.payload;
  if (iat < parent.iat) {
    throw new Error("Delegated capability iat cannot precede parent iat");
  }
  if (publicKeyBase58 !== parent.aud) {
    throw new Error("Delegator key does not match parent capability audience");
  }
  if (!parent.act.includes("delegate")) {
    throw new Error("Parent capability does not grant 'delegate' action");
  }

  const aud = assertValidPubkeyBase58(params.aud, "audience");
  const res = assertValidResource(params.res ?? parent.res);
  if (parent.res !== "*" && res !== parent.res) {
    throw new Error(`Cannot widen delegated resource from ${parent.res} to ${res}`);
  }
  const act = normalizeActions(params.act);
  for (const a of act) {
    if (!parent.act.includes(a)) {
      throw new Error(`Cannot widen delegated action '${a}' beyond parent grant`);
    }
  }
  const exp = Math.floor(params.exp);
  if (!Number.isFinite(exp) || exp <= iat) {
    throw new Error("Delegated capability exp must be strictly greater than iat");
  }
  if (exp > parent.exp) {
    throw new Error("Cannot extend delegated capability expiry beyond parent expiry");
  }

  const topics = normalizeTopics(params.topics);
  if (parent.topics) {
    if (!topics) {
      throw new Error("Delegated capability must stay within parent topics allowlist");
    }
    for (const t of topics) {
      if (!parent.topics.includes(t)) {
        throw new Error(`Cannot widen delegated topic '${t}' beyond parent allowlist`);
      }
    }
  }

  let maxReads: number | undefined;
  if (params.maxReads !== undefined) {
    const mr = Math.floor(params.maxReads);
    if (!Number.isFinite(mr) || mr < 1 || mr > 1_000_000) {
      throw new Error("Delegated maxReads must be between 1 and 1,000,000");
    }
    if (parent.maxReads !== undefined && mr > parent.maxReads) {
      throw new Error("Cannot exceed parent capability maxReads");
    }
    maxReads = mr;
  } else if (parent.maxReads !== undefined) {
    maxReads = parent.maxReads;
  }

  const id = (params.id?.trim() || `cap_${crypto.randomBytes(10).toString("hex")}`).slice(0, 64);
  if (!/^[a-zA-Z0-9_-]{4,64}$/.test(id)) {
    throw new Error("Capability id must match ^[a-zA-Z0-9_-]{4,64}$");
  }
  const payload: CapabilityPayload = {
    v: 1,
    id,
    iss: publicKeyBase58,
    aud,
    res,
    act,
    ...(topics ? { topics } : {}),
    ...(maxReads !== undefined ? { maxReads } : {}),
    iat,
    exp,
    revHash: computeCapabilityRevocationHash(id, publicKeyBase58),
    prf: params.parentToken,
  };
  return { token: signPayload(payload, privateKey), payload };
}

export function parseCapabilityToken(
  token: string
): { payload: CapabilityPayload; signingInput: string; signature: Buffer } | null {
  if (typeof token !== "string") return null;
  const trimmed = token.trim();
  if (!trimmed || trimmed.length > 16_384) return null;
  const parts = trimmed.split(".");
  if (parts.length !== 3 || parts[0] !== CAPABILITY_TOKEN_PREFIX) return null;
  try {
    const rawPayload = Buffer.from(parts[1], "base64url").toString("utf8");
    const sig = Buffer.from(parts[2], "base64url");
    if (sig.length !== 64 || sig.toString("base64url") !== parts[2]) return null;
    const parsed = JSON.parse(rawPayload) as Partial<CapabilityPayload>;
    if (!parsed || typeof parsed !== "object" || parsed.v !== 1) return null;
    if (typeof parsed.id !== "string" || !/^[a-zA-Z0-9_-]{4,64}$/.test(parsed.id)) return null;
    if (typeof parsed.iss !== "string" || typeof parsed.aud !== "string") return null;
    if (typeof parsed.res !== "string" || !RESOURCE_RE.test(parsed.res)) return null;
    if (!Array.isArray(parsed.act) || parsed.act.length === 0) return null;
    for (const a of parsed.act) {
      if (!ALL_CAPABILITY_ACTIONS.has(a as CapabilityAction)) return null;
    }
    if (typeof parsed.iat !== "number" || typeof parsed.exp !== "number") return null;
    if (typeof parsed.revHash !== "string" || !HEX32_RE.test(parsed.revHash)) return null;
    if (parsed.topics !== undefined) {
      if (!Array.isArray(parsed.topics) || parsed.topics.length === 0) return null;
      for (const t of parsed.topics) {
        if (typeof t !== "string" || !TOPIC_SLUG_RE.test(t)) return null;
      }
    }
    if (parsed.maxReads !== undefined) {
      if (typeof parsed.maxReads !== "number" || !Number.isInteger(parsed.maxReads) || parsed.maxReads < 1) {
        return null;
      }
    }
    if (parsed.prf !== undefined && typeof parsed.prf !== "string") return null;

    return {
      payload: parsed as CapabilityPayload,
      signingInput: `${parts[0]}.${parts[1]}`,
      signature: sig,
    };
  } catch {
    return null;
  }
}

/**
 * Verifies a self-contained Ed25519 capability / UCAN delegation chain:
 * - Every link's Ed25519 signature & canonical revocation hash
 * - Expiration / issuance windows (`exp > now >= iat`)
 * - Strict monotonic attenuation across every delegation hop
 * - Optional trusted root issuers, resource, action, topic, maxDepth & cascading revocation check
 */
export function verifyCapabilityChain(
  token: string,
  opts: CapabilityVerificationOptions = {}
): CapabilityVerificationResult {
  const nowSec = Math.floor(opts.nowSec ?? Date.now() / 1000);
  const maxDepth = Math.max(1, Math.min(10, opts.maxDepth ?? 5));

  const links: CapabilityPayload[] = [];
  let cursor: string | undefined = token;

  while (cursor) {
    if (links.length >= maxDepth) {
      return { valid: false, reason: `Delegation chain exceeds maxDepth (${maxDepth})` };
    }
    const parsed = parseCapabilityToken(cursor);
    if (!parsed) {
      return { valid: false, reason: "Malformed capability token" };
    }
    const { payload, signingInput, signature } = parsed;
    const issKey = publicKeyFromBase58(payload.iss);
    if (!issKey) {
      return { valid: false, reason: "Invalid issuer Ed25519 public key" };
    }
    if (!publicKeyFromBase58(payload.aud)) {
      return { valid: false, reason: "Invalid audience Ed25519 public key" };
    }
    const okSig = crypto.verify(null, Buffer.from(signingInput, "utf8"), issKey, signature);
    if (!okSig) {
      return { valid: false, reason: "Invalid Ed25519 capability signature" };
    }
    const expectedRev = computeCapabilityRevocationHash(payload.id, payload.iss);
    if (payload.revHash.toLowerCase() !== expectedRev.toLowerCase()) {
      return { valid: false, reason: "Capability revocation hash mismatch" };
    }
    if (payload.exp <= payload.iat) {
      return { valid: false, reason: "Invalid capability validity window" };
    }
    if (nowSec >= payload.exp) {
      return { valid: false, reason: "Capability token expired" };
    }
    if (nowSec + 60 < payload.iat) {
      return { valid: false, reason: "Capability token is not yet valid" };
    }
    if (opts.isRevoked && opts.isRevoked(payload.revHash, payload.id, payload.iss)) {
      return { valid: false, reason: `Capability revoked (${payload.id})` };
    }
    links.push(payload);
    cursor = payload.prf;
  }

  // Validate monotonic attenuation from root -> leaf
  const root = links[links.length - 1];
  for (let i = links.length - 2; i >= 0; i--) {
    const parent = links[i + 1];
    const child = links[i];
    if (child.iss !== parent.aud) {
      return { valid: false, reason: "Broken delegation chain: child issuer != parent audience" };
    }
    if (!parent.act.includes("delegate")) {
      return { valid: false, reason: "Parent capability lacks 'delegate' permission" };
    }
    if (parent.res !== "*" && child.res !== parent.res) {
      return { valid: false, reason: "Delegated child widens resource scope" };
    }
    if (child.exp > parent.exp) {
      return { valid: false, reason: "Delegated child extends expiry beyond parent" };
    }
    if (child.iat < parent.iat) {
      return { valid: false, reason: "Delegated child issued before parent capability" };
    }
    for (const a of child.act) {
      if (!parent.act.includes(a)) {
        return { valid: false, reason: `Delegated child widens action '${a}'` };
      }
    }
    if (parent.topics !== undefined) {
      if (!child.topics || child.topics.length === 0 || child.topics.some((t) => !parent.topics!.includes(t))) {
        return { valid: false, reason: "Delegated child widens topics beyond parent allowlist" };
      }
    }
    if (parent.maxReads !== undefined) {
      if (child.maxReads === undefined || child.maxReads > parent.maxReads) {
        return { valid: false, reason: "Delegated child exceeds parent maxReads" };
      }
    }
  }

  if (!opts.allowAnyRootIssuer) {
    if (!opts.trustedRootIssuers || opts.trustedRootIssuers.length === 0) {
      return {
        valid: false,
        reason: "Capability trustedRootIssuers allowlist is required (pass allowAnyRootIssuer: true to opt out)",
      };
    }
    if (!opts.trustedRootIssuers.includes(root.iss)) {
      return { valid: false, reason: "Capability root issuer is not trusted" };
    }
  } else if (opts.trustedRootIssuers && opts.trustedRootIssuers.length > 0) {
    if (!opts.trustedRootIssuers.includes(root.iss)) {
      return { valid: false, reason: "Capability root issuer is not trusted" };
    }
  }

  const leaf = links[0];
  if (opts.expectedResource && leaf.res !== "*" && leaf.res !== opts.expectedResource) {
    return { valid: false, reason: `Capability resource '${leaf.res}' does not match '${opts.expectedResource}'` };
  }
  if (opts.requiredAction && !leaf.act.includes(opts.requiredAction)) {
    return { valid: false, reason: `Capability missing required action '${opts.requiredAction}'` };
  }
  if (opts.requestedTopic && leaf.topics !== undefined) {
    const cleanTopic = opts.requestedTopic.trim().toLowerCase();
    if (leaf.topics.length === 0 || !leaf.topics.includes(cleanTopic)) {
      return { valid: false, reason: `Capability does not permit topic '${cleanTopic}'` };
    }
  }

  return {
    valid: true,
    payload: leaf,
    rootIssuer: root.iss,
    chainIds: links.map((l) => l.id),
    revocationHashes: links.map((l) => l.revHash.toLowerCase()),
    depth: links.length,
  };
}
