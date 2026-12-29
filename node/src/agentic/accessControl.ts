import crypto from "crypto";
import {
  ALL_CAPABILITY_ACTIONS,
  buildGrantAccessInstruction,
  buildRevokeAccessInstruction,
  CapabilityAction,
  CapabilityPayload,
  CapabilityVerificationResult,
  delegateCapabilityToken,
  deriveAccessGrantPda,
  deriveEd25519CapabilityKeyPairFromSeed,
  Ed25519CapabilityKeyPair,
  generateEd25519CapabilityKeyPair,
  isValidSolanaPubkey,
  issueCapabilityToken,
  parseCapabilityToken,
  SealedMultiRecipientEnvelope,
  SOLANA_ACCESS_SCOPE,
  SOLANA_MAINNET_PROGRAMS,
  verifyCapabilityChain,
  verifySolanaAccessGrantOnChain,
  WrappedDekEnvelope,
} from "@ftdp/sdk";
import { FtdpStore } from "../store";
import { ensureAgenticState, pruneAgenticMap, resolveCanonicalUnionId } from "./agenticStore";
import { isConsentRevoked, prepareForceRevokePayload } from "./forceRevoke";
import { scanForRawPii } from "./piiGuard";
import { redactUrlsInText, resolveSolanaRpcUrl } from "./solanaAnchor";

export const MAX_CAPABILITY_RECORDS = 5_000;
export const MAX_CAPABILITIES_PER_ACTOR = 200;
export const MAX_CAPABILITIES_PER_PARENT = 50;
export const MAX_REVOKED_CAPABILITY_HASHES = 10_000;
export const MAX_SEALED_ENVELOPES = 1_000;
export const MAX_ENVELOPE_RECIPIENTS = 50;
export const MAX_ENVELOPE_JSON_BYTES = 262_144;

const HEX24_RE = /^[0-9a-f]{24}$/i;
const HEX32_RE = /^[0-9a-f]{32}$/i;
const HEX64_RE = /^(?:0x)?[0-9a-f]{64}$/i;
const EVEN_HEX_RE = /^(?:[0-9a-f]{2})+$/i;
const RESOURCE_RE = /^(\*|[a-z0-9][a-z0-9_:*./-]{1,127})$/;

const FORBIDDEN_ENVELOPE_KEYS = new Set([
  "dekHex",
  "plaintext",
  "payload",
  "privateKeyHex",
  "secretKeyHex",
]);
const DANGEROUS_PROTO_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const LOW_ORDER_X25519_POINTS = new Set([
  "0000000000000000000000000000000000000000000000000000000000000000",
  "0100000000000000000000000000000000000000000000000000000000000000",
  "e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800",
  "5f9c95bca3508c24b1d0b1559c83ef5b04445cc4581c8e86d8224eddd09f1157",
  "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
  "edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
  "eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
]);

export interface StoredCapabilityRecord {
  id: string;
  /** SHA-256 hex digest of plaintext token (never stores raw `ftdp_cap_v1...` token) */
  tokenHash: string;
  iss: string;
  aud: string;
  res: string;
  act: CapabilityAction[];
  topics?: string[];
  maxReads?: number;
  readsUsed: number;
  iat: number;
  exp: number;
  revHash: string;
  parentId?: string;
  /** Optional linked SubscriptionPass ID whose queryQuota is decremented atomically on reads */
  passId?: string;
  ownerActorId: string;
  revokedAt?: number;
  createdAt: number;
}

export interface StoredSealedEnvelope {
  id: string;
  resourceId: string;
  label: string;
  ownerActorId: string;
  envelope: SealedMultiRecipientEnvelope;
  recipientCount: number;
  createdAt: number;
  updatedAt: number;
}

function hashToken(raw: string): string {
  return crypto.createHash("sha256").update(raw.trim(), "utf8").digest("hex");
}

function parseCsv(raw?: string): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

let warnedDerivedIssuerSeed = false;

function isProductionEnv(): boolean {
  return process.env.NODE_ENV === "production" || Boolean(process.env.RAILWAY_ENVIRONMENT);
}

function getRevocationExpiryMap(ag: ReturnType<typeof ensureAgenticState>): Record<string, number> {
  const rec = ag as unknown as Record<string, unknown>;
  if (!rec.revokedCapabilityExpirations || typeof rec.revokedCapabilityExpirations !== "object") {
    rec.revokedCapabilityExpirations = {};
  }
  return rec.revokedCapabilityExpirations as Record<string, number>;
}

function extractUnionIdFromResource(res?: string): string | undefined {
  if (!res || !res.startsWith("union:")) return undefined;
  return resolveCanonicalUnionId(res.slice("union:".length));
}

function extractUnionIdFromToken(token: string): string | undefined {
  const parsed = parseCapabilityToken(token);
  return extractUnionIdFromResource(parsed?.payload.res);
}

function decodeCapabilityChainLinks(token: string, maxDepth = 10): Array<{ token: string; payload: CapabilityPayload }> {
  const links: Array<{ token: string; payload: CapabilityPayload }> = [];
  let cursor: string | undefined = token;
  while (cursor && links.length < maxDepth) {
    const parsed = parseCapabilityToken(cursor);
    if (!parsed) break;
    links.push({ token: cursor, payload: parsed.payload });
    cursor = parsed.payload.prf;
  }
  return links;
}

/**
 * Deterministic Ed25519 issuer keypair for this `ftdp-node`.
 * Derives via HKDF-SHA256 from `FTDP_CAPABILITY_SIGNING_SEED` (or HKDF of `signingSecret`
 * with warning; never uses a hardcoded literal seed in production).
 */
export function getNodeCapabilityIssuer(signingSecret: string): Ed25519CapabilityKeyPair {
  const explicitSeed = (process.env.FTDP_CAPABILITY_SIGNING_SEED || "").trim();
  const fallbackSecret = (signingSecret || "").trim();
  let ikm: string;
  if (explicitSeed) {
    ikm = explicitSeed;
  } else if (fallbackSecret) {
    if (isProductionEnv() && !warnedDerivedIssuerSeed) {
      warnedDerivedIssuerSeed = true;
      console.warn(
        "[ftdp-node] FTDP_CAPABILITY_SIGNING_SEED is unset in production; deriving capability issuer seed via HKDF from signingSecret."
      );
    }
    ikm = fallbackSecret;
  } else if (isProductionEnv()) {
    throw new Error("FTDP_CAPABILITY_SIGNING_SEED (or signingSecret) is required in production");
  } else {
    ikm = "ftdp-node-dev-cap-seed";
  }
  const derivedSeedHex = Buffer.from(
    crypto.hkdfSync(
      "sha256",
      Buffer.from(ikm, "utf8"),
      Buffer.from("ftdp-capability-issuer-salt-v1", "utf8"),
      Buffer.from("ed25519-issuer-seed-v1", "utf8"),
      32
    )
  ).toString("hex");
  return deriveEd25519CapabilityKeyPairFromSeed(derivedSeedHex);
}

export function getTrustedCapabilityRootIssuers(signingSecret: string): string[] {
  const own = getNodeCapabilityIssuer(signingSecret).publicKeyBase58;
  const extras = parseCsv(process.env.FTDP_TRUSTED_CAPABILITY_ISSUERS);
  return Array.from(new Set([own, ...extras]));
}

export function ownerScopedVaultResource(actorId: string): string {
  const ownerHash = crypto.createHash("sha256").update(actorId.trim().toLowerCase(), "utf8").digest("hex").slice(0, 16);
  return `vault:living-history:${ownerHash}`;
}

export function isCapabilityRevokedAnywhere(store: FtdpStore, revHash: string, unionId?: string): boolean {
  const ag = ensureAgenticState(store);
  const norm = revHash.trim().toLowerCase();
  if (ag.revokedCapabilityHashes && Object.hasOwn(ag.revokedCapabilityHashes, norm)) return true;
  // Also honor Solana L1 SPL Memo v2 Force-Revoke inbox (global "*" AND union-specific revocations)
  return isConsentRevoked(store, { unionId: unionId?.trim() || "*", consentHash: norm });
}

function pruneExpiredRevocations(ag: ReturnType<typeof ensureAgenticState>, nowSec: number): void {
  const revMap = ag.revokedCapabilityHashes;
  if (!revMap) return;
  const expMap = getRevocationExpiryMap(ag);
  const expByRevHash = new Map<string, number>();
  for (const rec of Object.values(ag.capabilityRecords || {})) {
    const h = rec.revHash.toLowerCase();
    const prev = expByRevHash.get(h);
    if (prev === undefined || rec.exp > prev) expByRevHash.set(h, rec.exp);
  }
  for (const revHash of Object.keys(revMap)) {
    const knownExp = Object.hasOwn(expMap, revHash) ? expMap[revHash] : expByRevHash.get(revHash);
    // NEVER evict entries without a known past expiry (unexpired revocations stay pinned!)
    if (typeof knownExp === "number" && knownExp <= nowSec) {
      delete revMap[revHash];
      delete expMap[revHash];
    }
  }
}

function pruneExpiredCapabilityRecords(ag: ReturnType<typeof ensureAgenticState>, nowSec: number): void {
  const records = ag.capabilityRecords;
  if (!records) return;
  for (const [id, rec] of Object.entries(records)) {
    if (typeof rec.exp === "number" && rec.exp <= nowSec) {
      delete records[id];
    }
  }
}

class CapacityError extends Error {
  constructor(message: string) {
    super(message);
  }
}

function recordCapabilityMetadata(params: {
  store: FtdpStore;
  token: string;
  payload: CapabilityPayload;
  ownerActorId: string;
  parentId?: string;
  passId?: string;
  nowSec: number;
}): StoredCapabilityRecord {
  const ag = ensureAgenticState(params.store);
  if (!ag.capabilityRecords) ag.capabilityRecords = {};
  if (!Object.hasOwn(ag.capabilityRecords, params.payload.id)) {
    const existingCount = Object.keys(ag.capabilityRecords).length;
    if (existingCount >= MAX_CAPABILITY_RECORDS) {
      pruneExpiredCapabilityRecords(ag, params.nowSec);
    }
    if (Object.keys(ag.capabilityRecords).length >= MAX_CAPABILITY_RECORDS) {
      throw new CapacityError("Capability registry capacity reached; wait for expired capabilities to clear");
    }
    let actorActive = 0;
    let parentActive = 0;
    for (const existing of Object.values(ag.capabilityRecords)) {
      if (typeof existing.exp === "number" && existing.exp <= params.nowSec) continue;
      if (existing.ownerActorId === params.ownerActorId) actorActive += 1;
      if (params.parentId && existing.parentId === params.parentId) parentActive += 1;
    }
    if (actorActive >= MAX_CAPABILITIES_PER_ACTOR) {
      throw new CapacityError(
        `Per-actor capability limit (${MAX_CAPABILITIES_PER_ACTOR}) reached; wait for expired capabilities to clear`
      );
    }
    if (params.parentId && parentActive >= MAX_CAPABILITIES_PER_PARENT) {
      throw new CapacityError(
        `Per-parent capability delegation limit (${MAX_CAPABILITIES_PER_PARENT}) reached`
      );
    }
  }
  const record: StoredCapabilityRecord = {
    id: params.payload.id,
    tokenHash: hashToken(params.token),
    iss: params.payload.iss,
    aud: params.payload.aud,
    res: params.payload.res,
    act: [...params.payload.act],
    ...(params.payload.topics ? { topics: [...params.payload.topics] } : {}),
    ...(params.payload.maxReads !== undefined ? { maxReads: params.payload.maxReads } : {}),
    readsUsed: 0,
    iat: params.payload.iat,
    exp: params.payload.exp,
    revHash: params.payload.revHash.toLowerCase(),
    ...(params.parentId ? { parentId: params.parentId } : {}),
    ...(params.passId ? { passId: params.passId } : {}),
    ownerActorId: params.ownerActorId,
    createdAt: params.nowSec,
  };
  ag.capabilityRecords[record.id] = record;
  return record;
}

function enforceAndConsumeCapabilityChain(params: {
  store: FtdpStore;
  token: string;
  check: CapabilityVerificationResult;
  nowSec: number;
  increment: boolean;
}): { ok: true; readsUsed: number; quotaRemaining: number | null } | { ok: false; status: number; error: string } {
  const { store, token, check, nowSec, increment } = params;
  if (!check.valid || !check.payload) {
    return { ok: false, status: 403, error: check.reason || "Invalid capability token" };
  }
  const ag = ensureAgenticState(store);
  if (!ag.capabilityRecords) ag.capabilityRecords = {};

  const links = decodeCapabilityChainLinks(token);
  const linkById = new Map<string, { token: string; payload: CapabilityPayload }>();
  for (const l of links) linkById.set(l.payload.id, l);

  const chainIds = Array.from(new Set(check.chainIds && check.chainIds.length > 0 ? check.chainIds : [check.payload.id]));
  const passIds = new Set<string>();

  // First pass: verify ALL existing records and linked Subscription Passes atomically before mutating anything
  for (const cid of chainIds) {
    const rec = Object.hasOwn(ag.capabilityRecords, cid) ? ag.capabilityRecords[cid] : undefined;
    const link = linkById.get(cid);
    const effectiveMaxReads = rec?.maxReads ?? link?.payload.maxReads;
    const used = rec?.readsUsed ?? 0;
    if (effectiveMaxReads !== undefined && used >= effectiveMaxReads) {
      return { ok: false, status: 429, error: "Capability read quota exhausted" };
    }
    if (rec?.passId) passIds.add(rec.passId);
  }

  for (const pid of passIds) {
    const pass = ag.subscriptionPasses && Object.hasOwn(ag.subscriptionPasses, pid)
      ? ag.subscriptionPasses[pid]
      : undefined;
    if (!pass || pass.status !== "active") {
      return { ok: false, status: 403, error: "Linked Subscription Pass is inactive or revoked" };
    }
    if (pass.expiresAt <= nowSec) {
      return { ok: false, status: 403, error: "Linked Subscription Pass has expired" };
    }
    if (pass.queriesUsed >= pass.queryQuota) {
      return { ok: false, status: 429, error: "Linked Subscription Pass query quota exhausted" };
    }
  }

  if (increment) {
    // Lazily insert EVERY missing ancestor + leaf link so federated/pruned chains cannot amplify maxReads
    try {
      for (let i = links.length - 1; i >= 0; i--) {
        const l = links[i];
        if (!Object.hasOwn(ag.capabilityRecords, l.payload.id)) {
          const parentPayload = i + 1 < links.length ? links[i + 1].payload : undefined;
          recordCapabilityMetadata({
            store,
            token: l.token,
            payload: l.payload,
            ownerActorId: l.payload.iss,
            parentId: parentPayload?.id,
            nowSec,
          });
        }
      }
    } catch (err) {
      if (err instanceof CapacityError) {
        return { ok: false, status: 429, error: err.message };
      }
      throw err;
    }

    for (const cid of chainIds) {
      const rec = ag.capabilityRecords[cid];
      if (rec) rec.readsUsed += 1;
    }
    for (const pid of passIds) {
      const pass = ag.subscriptionPasses?.[pid];
      if (pass) pass.queriesUsed += 1;
    }
    store.persist();
  }

  const storedLeaf = ag.capabilityRecords[check.payload.id];
  const readsUsed = storedLeaf?.readsUsed ?? 0;
  const quotaRemaining =
    check.payload.maxReads !== undefined ? Math.max(0, check.payload.maxReads - readsUsed) : null;
  return { ok: true, readsUsed, quotaRemaining };
}

/**
 * Helper used by Subscription Passes and Living History BYOC Context Grants so every
 * issued pass/grant also ships with a portable self-verifying Ed25519 capability keycard.
 */
export function mintNodeCapabilityForGrant(params: {
  store: FtdpStore;
  signingSecret: string;
  ownerActorId: string;
  aud?: string;
  res: string;
  act: CapabilityAction[];
  topics?: string[];
  maxReads?: number;
  expiresAt: number;
  nowSec: number;
  id?: string;
  passId?: string;
}): { token: string; payload: CapabilityPayload; record: StoredCapabilityRecord } {
  const issuer = getNodeCapabilityIssuer(params.signingSecret);
  const suppliedAud = params.aud?.trim() || "";
  // Never derive predictable unkeyed holder Ed25519 keys; omit "delegate" unless caller supplies its own holder pubkey.
  const aud = suppliedAud || generateEd25519CapabilityKeyPair().publicKeyBase58;
  const effectiveAct = suppliedAud ? params.act : params.act.filter((a) => a !== "delegate");
  if (effectiveAct.length === 0) {
    throw new Error("aud (holder Ed25519 public key) is required to issue a delegatable capability");
  }
  const issued = issueCapabilityToken(
    {
      id: params.id,
      aud,
      res: params.res,
      act: effectiveAct,
      topics: params.topics,
      maxReads: params.maxReads,
      iat: params.nowSec,
      exp: params.expiresAt,
    },
    issuer.secretKeyHex
  );
  const record = recordCapabilityMetadata({
    store: params.store,
    token: issued.token,
    payload: issued.payload,
    ownerActorId: params.ownerActorId,
    passId: params.passId,
    nowSec: params.nowSec,
  });
  return { token: issued.token, payload: issued.payload, record };
}

function normalizeActionList(raw: unknown): CapabilityAction[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const out: CapabilityAction[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || !ALL_CAPABILITY_ACTIONS.has(item as CapabilityAction)) {
      return null;
    }
    out.push(item as CapabilityAction);
  }
  return Array.from(new Set(out));
}

export function issueCapabilityFromApi(params: {
  store: FtdpStore;
  signingSecret: string;
  actorId: string;
  callerIdentities: Set<string>;
  isOperator: boolean;
  input: Record<string, unknown>;
  nowSec: number;
}):
  | { ok: true; token: string; payload: CapabilityPayload; record: StoredCapabilityRecord }
  | { ok: false; status: number; error: string } {
  const { store, signingSecret, actorId, callerIdentities, isOperator, input, nowSec } = params;
  const ag = ensureAgenticState(store);

  const act = normalizeActionList(input.act ?? ["query", "read"]);
  if (!act) return { ok: false, status: 400, error: "act must be a non-empty array of valid capability actions" };

  let res = typeof input.res === "string" ? input.res.trim() : "";
  if (!res || !RESOURCE_RE.test(res)) {
    return { ok: false, status: 400, error: "res must be a valid resource URI (e.g. union:<id>, private-union:<id>, clean-room:<id>, envelope:<id>)" };
  }

  const rawTtl = Number(input.ttlSec ?? 86_400);
  const ttlSec = Number.isFinite(rawTtl) ? Math.max(60, Math.min(365 * 86_400, Math.floor(rawTtl))) : 86_400;
  let expiresAt = typeof input.exp === "number" && Number.isFinite(input.exp) ? Math.floor(input.exp) : nowSec + ttlSec;
  let maxReads =
    typeof input.maxReads === "number" && Number.isFinite(input.maxReads)
      ? Math.max(1, Math.min(1_000_000, Math.floor(input.maxReads)))
      : undefined;

  if (expiresAt <= nowSec) {
    return { ok: false, status: 400, error: "exp must be in the future" };
  }

  let boundPassId: string | undefined;
  // Enforce strict resource ownership / authorization before issuing a root capability
  if (res === "*") {
    if (!isOperator) {
      return { ok: false, status: 403, error: "Forbidden: wildcard '*' capability requires operator auth" };
    }
  } else if (res === "vault:living-history") {
    res = ownerScopedVaultResource(actorId);
  } else if (res.startsWith("vault:living-history:")) {
    if (!isOperator && res !== ownerScopedVaultResource(actorId)) {
      return { ok: false, status: 403, error: "Forbidden: cannot issue a capability for another user's vault" };
    }
  } else if (res.startsWith("private-union:")) {
    const unionId = res.slice("private-union:".length);
    const pu = ag.privateUnions?.[unionId];
    if (!pu) return { ok: false, status: 404, error: "Private Data Union not found" };
    if (!isOperator && !callerIdentities.has(pu.ownerId.toLowerCase())) {
      return { ok: false, status: 403, error: "Forbidden: only the Private Union owner or operator can issue capabilities" };
    }
  } else if (res.startsWith("clean-room:")) {
    const roomId = res.slice("clean-room:".length);
    const room = ag.cleanRooms?.[roomId];
    if (!room) return { ok: false, status: 404, error: "Data Clean Room not found" };
    if (!isOperator && !callerIdentities.has(room.ownerId.toLowerCase())) {
      return { ok: false, status: 403, error: "Forbidden: only the Clean Room owner or operator can issue capabilities" };
    }
  } else if (res.startsWith("envelope:")) {
    const envId = res.slice("envelope:".length);
    const env = ag.sealedEnvelopes?.[envId];
    if (!env) return { ok: false, status: 404, error: "Sealed envelope not found" };
    if (!isOperator && env.ownerActorId !== actorId) {
      return { ok: false, status: 403, error: "Forbidden: only the envelope owner or operator can issue capabilities" };
    }
  } else if (res.startsWith("union:")) {
    const rawUid = res.slice("union:".length);
    const unionId = resolveCanonicalUnionId(rawUid);
    if (!ag.unionCatalog[unionId]) {
      return { ok: false, status: 404, error: "Data Union not found" };
    }
    res = `union:${unionId}`;
    if (!isOperator) {
      // Non-operators may only mint/re-issue capabilities backed by an active Subscription Pass they own
      const activePass = Object.values(ag.subscriptionPasses || {}).find(
        (p) =>
          p.unionId === unionId &&
          p.buyerActorId === actorId &&
          p.status === "active" &&
          p.expiresAt > nowSec &&
          p.queriesUsed < p.queryQuota
      );
      if (!activePass) {
        return {
          ok: false,
          status: 403,
          error: "Forbidden: mint a USDC Subscription Pass or use operator auth to issue union capabilities",
        };
      }
      expiresAt = Math.min(expiresAt, activePass.expiresAt);
      const remaining = activePass.queryQuota - activePass.queriesUsed;
      maxReads = maxReads !== undefined ? Math.min(maxReads, remaining) : remaining;
      boundPassId = activePass.passId;
    }
  } else if (!isOperator) {
    return { ok: false, status: 403, error: "Forbidden: unrecognized resource namespace" };
  }

  const topics = Array.isArray(input.topics)
    ? input.topics.filter((t): t is string => typeof t === "string")
    : undefined;

  try {
    const minted = mintNodeCapabilityForGrant({
      store,
      signingSecret,
      ownerActorId: actorId,
      aud: typeof input.aud === "string" ? input.aud : undefined,
      res,
      act,
      topics,
      maxReads,
      expiresAt,
      nowSec,
      passId: boundPassId,
    });
    store.persist();
    return { ok: true, ...minted };
  } catch (err) {
    if (err instanceof CapacityError) {
      return { ok: false, status: 429, error: err.message };
    }
    return { ok: false, status: 400, error: err instanceof Error ? err.message : String(err) };
  }
}

export function delegateCapabilityFromApi(params: {
  store: FtdpStore;
  signingSecret: string;
  actorId: string;
  input: Record<string, unknown>;
  nowSec: number;
}):
  | { ok: true; token: string; payload: CapabilityPayload; record: StoredCapabilityRecord }
  | { ok: false; status: number; error: string } {
  const { store, signingSecret, actorId, input, nowSec } = params;
  const trusted = getTrustedCapabilityRootIssuers(signingSecret);
  const ag = ensureAgenticState(store);

  // Mode A: Caller already signed the child delegation token client-side (pure zero-trust UCAN!)
  if (typeof input.delegatedToken === "string" && input.delegatedToken.trim()) {
    const token = input.delegatedToken.trim();
    const targetUnion = extractUnionIdFromToken(token);
    const check = verifyCapabilityChain(token, {
      nowSec,
      trustedRootIssuers: trusted,
      isRevoked: (revHash) => isCapabilityRevokedAnywhere(store, revHash, targetUnion),
    });
    if (!check.valid || !check.payload) {
      return { ok: false, status: 400, error: check.reason || "Invalid delegatedToken" };
    }
    // NEVER allow Mode A to overwrite existing metadata, reset readsUsed, or steal ownerActorId!
    if (ag.capabilityRecords && Object.hasOwn(ag.capabilityRecords, check.payload.id)) {
      return {
        ok: false,
        status: 409,
        error: "Capability ID is already registered; mint a fresh delegated token with a unique ID",
      };
    }
    // Check ancestor quota / pass exhaustion before accepting delegation registration
    const quotaCheck = enforceAndConsumeCapabilityChain({
      store,
      token,
      check,
      nowSec,
      increment: false,
    });
    if (!quotaCheck.ok) return quotaCheck;

    const links = decodeCapabilityChainLinks(token);
    const parentId = check.chainIds && check.chainIds.length > 1 ? check.chainIds[1] : undefined;
    try {
      if (!ag.capabilityRecords) ag.capabilityRecords = {};
      for (let i = links.length - 1; i >= 1; i--) {
        const l = links[i];
        if (!Object.hasOwn(ag.capabilityRecords, l.payload.id)) {
          recordCapabilityMetadata({
            store,
            token: l.token,
            payload: l.payload,
            ownerActorId: l.payload.iss,
            parentId: i + 1 < links.length ? links[i + 1].payload.id : undefined,
            nowSec,
          });
        }
      }
      const record = recordCapabilityMetadata({
        store,
        token,
        payload: check.payload,
        ownerActorId: actorId,
        parentId,
        nowSec,
      });
      store.persist();
      return { ok: true, token, payload: check.payload, record };
    } catch (err) {
      if (err instanceof CapacityError) {
        return { ok: false, status: 429, error: err.message };
      }
      throw err;
    }
  }

  // Mode B: Disabled in production; requires explicit non-prod opt-in so raw private keys never traverse servers
  if (isProductionEnv() || process.env.FTDP_ALLOW_SERVER_SIDE_DELEGATION !== "true") {
    return {
      ok: false,
      status: 403,
      error:
        "server_side_delegation_disabled: sign delegated capabilities client-side and submit delegatedToken (Mode A)",
    };
  }

  const parentToken = typeof input.parentToken === "string" ? input.parentToken.trim() : "";
  const aud = typeof input.aud === "string" ? input.aud.trim() : "";
  const delegatorSecretKeyHex =
    typeof input.delegatorSecretKeyHex === "string" ? input.delegatorSecretKeyHex.trim() : "";
  if (!parentToken || !aud || !delegatorSecretKeyHex) {
    return {
      ok: false,
      status: 400,
      error: "Provide either delegatedToken (client-signed) OR parentToken + aud + delegatorSecretKeyHex",
    };
  }
  const act = normalizeActionList(input.act ?? ["query"]);
  if (!act) return { ok: false, status: 400, error: "act must be a non-empty array of valid capability actions" };
  const topics = Array.isArray(input.topics)
    ? input.topics.filter((t): t is string => typeof t === "string")
    : undefined;
  const exp = typeof input.exp === "number" && Number.isFinite(input.exp) ? Math.floor(input.exp) : nowSec + 3600;
  const maxReads =
    typeof input.maxReads === "number" && Number.isFinite(input.maxReads) ? Math.floor(input.maxReads) : undefined;

  const parentUnion = extractUnionIdFromToken(parentToken);
  const parentCheck = verifyCapabilityChain(parentToken, {
    nowSec,
    trustedRootIssuers: trusted,
    isRevoked: (revHash) => isCapabilityRevokedAnywhere(store, revHash, parentUnion),
  });
  if (!parentCheck.valid || !parentCheck.payload) {
    return { ok: false, status: 400, error: parentCheck.reason || "Invalid parent capability" };
  }
  const parentQuota = enforceAndConsumeCapabilityChain({
    store,
    token: parentToken,
    check: parentCheck,
    nowSec,
    increment: false,
  });
  if (!parentQuota.ok) return parentQuota;

  try {
    const delegated = delegateCapabilityToken(
      {
        parentToken,
        aud,
        res: typeof input.res === "string" ? input.res : undefined,
        act,
        topics,
        maxReads,
        iat: nowSec,
        exp,
      },
      delegatorSecretKeyHex
    );
    if (ag.capabilityRecords && Object.hasOwn(ag.capabilityRecords, delegated.payload.id)) {
      return { ok: false, status: 409, error: "Capability ID already exists" };
    }
    const record = recordCapabilityMetadata({
      store,
      token: delegated.token,
      payload: delegated.payload,
      ownerActorId: actorId,
      parentId: parentCheck.payload.id,
      nowSec,
    });
    store.persist();
    return { ok: true, token: delegated.token, payload: delegated.payload, record };
  } catch (err) {
    if (err instanceof CapacityError) {
      return { ok: false, status: 429, error: err.message };
    }
    return { ok: false, status: 400, error: err instanceof Error ? err.message : String(err) };
  }
}

export function verifyCapabilityFromApi(params: {
  store: FtdpStore;
  signingSecret: string;
  token: string;
  expectedResource?: string;
  requiredAction?: CapabilityAction;
  requestedTopic?: string;
  nowSec: number;
}): CapabilityVerificationResult & { readsUsed?: number; quotaRemaining?: number | null } {
  const { store, signingSecret, token, expectedResource, requiredAction, requestedTopic, nowSec } = params;
  const targetUnion = extractUnionIdFromResource(expectedResource) || extractUnionIdFromToken(token);
  const res = verifyCapabilityChain(token, {
    nowSec,
    expectedResource,
    requiredAction,
    requestedTopic,
    trustedRootIssuers: getTrustedCapabilityRootIssuers(signingSecret),
    isRevoked: (revHash) => isCapabilityRevokedAnywhere(store, revHash, targetUnion),
  });
  if (!res.valid || !res.payload) return res;

  const quota = enforceAndConsumeCapabilityChain({
    store,
    token,
    check: res,
    nowSec,
    increment: false,
  });
  if (!quota.ok) {
    return { valid: false, reason: quota.error, readsUsed: undefined, quotaRemaining: 0 };
  }
  return { ...res, readsUsed: quota.readsUsed, quotaRemaining: quota.quotaRemaining };
}

export function consumeVerifiedCapabilityQuota(params: {
  store: FtdpStore;
  token: string;
  check: CapabilityVerificationResult;
  nowSec: number;
}): { ok: true; readsUsed: number; quotaRemaining: number | null } | { ok: false; status: number; error: string } {
  return enforceAndConsumeCapabilityChain({
    store: params.store,
    token: params.token,
    check: params.check,
    nowSec: params.nowSec,
    increment: true,
  });
}

export function authenticateUnionCapabilityHeader(params: {
  store: FtdpStore;
  signingSecret: string;
  token: string;
  unionId: string;
  topicFilter?: string;
  nowSec: number;
  increment?: boolean;
}): { ok: true; verification: CapabilityVerificationResult } | { ok: false; status: number; error: string } {
  const { store, signingSecret, token, unionId, topicFilter, nowSec, increment = true } = params;
  const canonicalUnionId = resolveCanonicalUnionId(unionId);
  const check = verifyCapabilityChain(token, {
    nowSec,
    expectedResource: `union:${canonicalUnionId}`,
    requiredAction: "query",
    requestedTopic: topicFilter,
    trustedRootIssuers: getTrustedCapabilityRootIssuers(signingSecret),
    isRevoked: (revHash) => isCapabilityRevokedAnywhere(store, revHash, canonicalUnionId),
  });
  if (!check.valid || !check.payload) {
    const isRev = (check.reason || "").toLowerCase().includes("revoked");
    const isTopic = (check.reason || "").toLowerCase().includes("topic");
    const isRes = (check.reason || "").toLowerCase().includes("resource");
    const isAct = (check.reason || "").toLowerCase().includes("action");
    return {
      ok: false,
      status: isRev || isTopic || isRes || isAct ? 403 : 401,
      error: check.reason || "Invalid capability token",
    };
  }

  // Enforce topic-scoped capabilities even when ?topic= is omitted (including defensive array check)
  if (Array.isArray(check.payload.topics) && !topicFilter?.trim()) {
    return {
      ok: false,
      status: 403,
      error: "Capability restricts access to specific topics; specify an allowed ?topic=<slug>",
    };
  }

  const consumed = enforceAndConsumeCapabilityChain({
    store,
    token,
    check,
    nowSec,
    increment,
  });
  if (!consumed.ok) return consumed;
  return { ok: true, verification: check };
}

export function revokeCapabilityById(
  store: FtdpStore,
  params: { capId?: string; revHash?: string; exp?: number; nowSec: number }
): { ok: true; revHash: string } | { ok: false; status: number; error: string } {
  const ag = ensureAgenticState(store);
  const record =
    params.capId && ag.capabilityRecords && Object.hasOwn(ag.capabilityRecords, params.capId)
      ? ag.capabilityRecords[params.capId]
      : undefined;
  const revHash = (record?.revHash || params.revHash || "").trim().toLowerCase();
  if (!revHash) return { ok: false, status: 404, error: "Capability record not found" };

  if (!ag.revokedCapabilityHashes) ag.revokedCapabilityHashes = {};
  pruneExpiredRevocations(ag, params.nowSec);
  if (
    !Object.hasOwn(ag.revokedCapabilityHashes, revHash) &&
    Object.keys(ag.revokedCapabilityHashes).length >= MAX_REVOKED_CAPABILITY_HASHES
  ) {
    return {
      ok: false,
      status: 429,
      error: "Revocation registry capacity reached; wait for expired entries to clear",
    };
  }

  if (record) record.revokedAt = params.nowSec;
  ag.revokedCapabilityHashes[revHash] = params.nowSec;
  const exp = record?.exp ?? params.exp;
  if (typeof exp === "number" && Number.isFinite(exp)) {
    const expMap = getRevocationExpiryMap(ag);
    expMap[revHash] = Math.max(expMap[revHash] ?? 0, exp);
  }
  store.persist();
  return { ok: true, revHash };
}

export function revokeCapabilityFromApi(params: {
  store: FtdpStore;
  actorId: string;
  isOperator: boolean;
  capId: string;
  userSolanaPubkey?: string;
  nowSec: number;
}):
  | {
      ok: true;
      id: string;
      revHash: string;
      revokedAt: number;
      solanaForceRevokePrepared?: ReturnType<typeof prepareForceRevokePayload>;
    }
  | { ok: false; status: number; error: string } {
  const { store, actorId, isOperator, capId, userSolanaPubkey, nowSec } = params;
  const ag = ensureAgenticState(store);
  const record =
    ag.capabilityRecords && Object.hasOwn(ag.capabilityRecords, capId)
      ? ag.capabilityRecords[capId]
      : undefined;
  if (!record) return { ok: false, status: 404, error: "Capability record not found" };
  if (!isOperator && record.ownerActorId !== actorId && record.aud !== actorId && record.iss !== actorId) {
    return { ok: false, status: 403, error: "Forbidden: only the owner, issuer, holder, or operator can revoke" };
  }

  const revoked = revokeCapabilityById(store, {
    capId: record.id,
    revHash: record.revHash,
    exp: record.exp,
    nowSec,
  });
  if (!revoked.ok) return revoked;

  const solanaForceRevokePrepared =
    userSolanaPubkey && isValidSolanaPubkey(userSolanaPubkey)
      ? prepareForceRevokePayload({
          unionId: "*",
          userSolanaPubkey,
          consentHash: record.revHash,
          nowSec,
        })
      : undefined;

  return {
    ok: true,
    id: record.id,
    revHash: record.revHash,
    revokedAt: nowSec,
    ...(solanaForceRevokePrepared ? { solanaForceRevokePrepared } : {}),
  };
}

export function listCapabilitiesForCaller(store: FtdpStore, actorId: string, isOperator: boolean) {
  const ag = ensureAgenticState(store);
  return Object.values(ag.capabilityRecords || {})
    .filter((r) => isOperator || r.ownerActorId === actorId || r.aud === actorId)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 100);
}

// ==================== ZERO-OPERATOR X25519 SEALED ENVELOPES ====================

function hasForbiddenOrProtoKeyDeep(val: unknown, depth = 0, seen = new WeakSet<object>()): string | null {
  if (depth > 10) return "envelope nesting depth exceeded";
  if (!val || typeof val !== "object") return null;
  if (seen.has(val as object)) return "cyclic object in envelope";
  seen.add(val as object);
  if (Array.isArray(val)) {
    for (const item of val) {
      const hit = hasForbiddenOrProtoKeyDeep(item, depth + 1, seen);
      if (hit) return hit;
    }
    return null;
  }
  for (const key of Object.keys(val as Record<string, unknown>)) {
    if (DANGEROUS_PROTO_KEYS.has(key)) return `forbidden key "${key}"`;
    if (FORBIDDEN_ENVELOPE_KEYS.has(key)) return `forbidden secret/plaintext key "${key}"`;
    const hit = hasForbiddenOrProtoKeyDeep((val as Record<string, unknown>)[key], depth + 1, seen);
    if (hit) return hit;
  }
  return null;
}

function isValidRecipientId(rid: string): boolean {
  const trimmed = rid.trim();
  return Boolean(trimmed) && trimmed.length <= 128 && !DANGEROUS_PROTO_KEYS.has(trimmed);
}

function isValidX25519EphemeralPubHex(hex: string): boolean {
  const clean = hex.replace(/^0x/i, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(clean)) return false;
  return !LOW_ORDER_X25519_POINTS.has(clean);
}

function parseWrappedDek(raw: unknown): WrappedDekEnvelope | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (hasForbiddenOrProtoKeyDeep(raw)) return null;
  const w = raw as Record<string, unknown>;
  if (
    w.version !== "ftdp-x25519-wrap-v1" ||
    w.algorithm !== "x25519-hkdf-sha256-aes256gcm" ||
    typeof w.ephemeralPublicKeyHex !== "string" ||
    !HEX64_RE.test(w.ephemeralPublicKeyHex) ||
    !isValidX25519EphemeralPubHex(w.ephemeralPublicKeyHex) ||
    typeof w.ivHex !== "string" ||
    !HEX24_RE.test(w.ivHex) ||
    typeof w.authTagHex !== "string" ||
    !HEX32_RE.test(w.authTagHex) ||
    typeof w.wrappedKeyHex !== "string" ||
    !HEX64_RE.test(w.wrappedKeyHex)
  ) {
    return null;
  }
  // Reconstruct strict allowlisted object (strips any extraneous nested keys)
  return {
    version: "ftdp-x25519-wrap-v1",
    algorithm: "x25519-hkdf-sha256-aes256gcm",
    ephemeralPublicKeyHex: w.ephemeralPublicKeyHex.replace(/^0x/i, "").toLowerCase(),
    ivHex: w.ivHex.toLowerCase(),
    authTagHex: w.authTagHex.toLowerCase(),
    wrappedKeyHex: w.wrappedKeyHex.toLowerCase(),
  };
}

function validateSealedEnvelope(
  raw: unknown
): { ok: true; envelope: SealedMultiRecipientEnvelope } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "envelope object is required" };
  }
  const deepBad = hasForbiddenOrProtoKeyDeep(raw);
  if (deepBad) {
    return {
      ok: false,
      error: `zero_operator_enforced: rejected ${deepBad} inside sealed envelope`,
    };
  }
  const serialized = JSON.stringify(raw);
  if (serialized.length > MAX_ENVELOPE_JSON_BYTES) {
    return { ok: false, error: `envelope exceeds ${MAX_ENVELOPE_JSON_BYTES} byte cap` };
  }
  const env = raw as Partial<SealedMultiRecipientEnvelope>;
  if (env.version !== "ftdp-sealed-v1") {
    return { ok: false, error: "envelope.version must be 'ftdp-sealed-v1'" };
  }
  if (typeof env.context !== "string" || !env.context.trim() || env.context.length > 200) {
    return { ok: false, error: "envelope.context must be 1-200 characters" };
  }
  const ct = env.ciphertextEnvelope;
  if (
    !ct ||
    typeof ct !== "object" ||
    Array.isArray(ct) ||
    ct.version !== "ftdp-enc-v1" ||
    ct.algorithm !== "aes-256-gcm" ||
    ct.context !== env.context ||
    typeof ct.ivHex !== "string" ||
    !HEX24_RE.test(ct.ivHex) ||
    typeof ct.authTagHex !== "string" ||
    !HEX32_RE.test(ct.authTagHex) ||
    typeof ct.ciphertextHex !== "string" ||
    !EVEN_HEX_RE.test(ct.ciphertextHex)
  ) {
    return { ok: false, error: "Invalid AES-256-GCM ciphertextEnvelope inside sealed envelope" };
  }
  if (!env.wrappedKeys || typeof env.wrappedKeys !== "object" || Array.isArray(env.wrappedKeys)) {
    return { ok: false, error: "envelope.wrappedKeys map is required" };
  }
  const rawWrapped = env.wrappedKeys as Record<string, unknown>;
  const keys = Object.keys(rawWrapped);
  if (keys.length === 0 || keys.length > MAX_ENVELOPE_RECIPIENTS) {
    return { ok: false, error: `envelope.wrappedKeys must have 1-${MAX_ENVELOPE_RECIPIENTS} recipients` };
  }
  const cleanWrappedKeys: Record<string, WrappedDekEnvelope> = {};
  for (const rid of keys) {
    if (!isValidRecipientId(rid)) {
      return { ok: false, error: "Invalid recipientId in wrappedKeys" };
    }
    const parsedWrap = parseWrappedDek(Object.hasOwn(rawWrapped, rid) ? rawWrapped[rid] : undefined);
    if (!parsedWrap) {
      return { ok: false, error: `Invalid wrapped DEK entry for recipient '${rid}'` };
    }
    cleanWrappedKeys[rid] = parsedWrap;
  }
  return {
    ok: true,
    envelope: {
      version: "ftdp-sealed-v1",
      context: env.context,
      ciphertextEnvelope: {
        version: "ftdp-enc-v1",
        algorithm: "aes-256-gcm",
        context: ct.context,
        ivHex: ct.ivHex.toLowerCase(),
        authTagHex: ct.authTagHex.toLowerCase(),
        ciphertextHex: ct.ciphertextHex.toLowerCase(),
      },
      wrappedKeys: cleanWrappedKeys,
    },
  };
}

export function storeSealedEnvelopeFromApi(params: {
  store: FtdpStore;
  actorId: string;
  input: Record<string, unknown>;
  nowSec: number;
  callerIdentities?: Set<string>;
  isOperator?: boolean;
}): { ok: true; record: StoredSealedEnvelope } | { ok: false; status: number; error: string } {
  const { store, actorId, input, nowSec, callerIdentities, isOperator = false } = params;
  const identities = callerIdentities ?? new Set([actorId.toLowerCase()]);
  // Fail-closed: NEVER accept plaintext, unwrapped DEKs, or prototype-polluting keys anywhere inside input!
  const deepBad = hasForbiddenOrProtoKeyDeep(input);
  if (deepBad) {
    return {
      ok: false,
      status: 400,
      error: `zero_operator_enforced: never send plaintext, payload, dekHex, or forbidden keys (${deepBad}) — wrap client-side`,
    };
  }
  const label = typeof input.label === "string" ? input.label.trim() : "";
  if (!label || label.length > 120) {
    return { ok: false, status: 400, error: "label must be 1-120 characters" };
  }
  const resourceId = typeof input.resourceId === "string" ? input.resourceId.trim() : "";
  if (!resourceId || !RESOURCE_RE.test(resourceId)) {
    return { ok: false, status: 400, error: "resourceId must be a valid resource URI" };
  }
  if (scanForRawPii({ label, resourceId })) {
    return { ok: false, status: 400, error: "pii_forbidden: envelope metadata must not contain raw PII" };
  }

  const ag = ensureAgenticState(store);
  // Enforce resourceId ownership (prevents binding envelopes to another user's vault/room/union)
  if (resourceId === "*") {
    if (!isOperator) {
      return { ok: false, status: 403, error: "Forbidden: wildcard '*' resourceId requires operator auth" };
    }
  } else if (resourceId === "vault:living-history") {
    return { ok: false, status: 403, error: "Forbidden: specify your owner-scoped vault:living-history:<hash> resourceId" };
  } else if (resourceId.startsWith("vault:living-history:")) {
    if (!isOperator && resourceId !== ownerScopedVaultResource(actorId)) {
      return { ok: false, status: 403, error: "Forbidden: cannot bind envelope to another user's vault" };
    }
  } else if (resourceId.startsWith("private-union:")) {
    const uid = resourceId.slice("private-union:".length);
    const pu = ag.privateUnions && Object.hasOwn(ag.privateUnions, uid) ? ag.privateUnions[uid] : undefined;
    if (!pu) {
      return { ok: false, status: 404, error: "Private Data Union not found" };
    }
    if (!isOperator && !identities.has(pu.ownerId.toLowerCase())) {
      return { ok: false, status: 403, error: "Forbidden: caller does not own this Private Data Union" };
    }
  } else if (resourceId.startsWith("clean-room:")) {
    const rid = resourceId.slice("clean-room:".length);
    const room = ag.cleanRooms && Object.hasOwn(ag.cleanRooms, rid) ? ag.cleanRooms[rid] : undefined;
    if (!room) {
      return { ok: false, status: 404, error: "Data Clean Room not found" };
    }
    if (!isOperator && !identities.has(room.ownerId.toLowerCase())) {
      return { ok: false, status: 403, error: "Forbidden: caller does not own this Clean Room" };
    }
  } else if (resourceId.startsWith("envelope:")) {
    const eid = resourceId.slice("envelope:".length);
    const existingEnv = ag.sealedEnvelopes && Object.hasOwn(ag.sealedEnvelopes, eid) ? ag.sealedEnvelopes[eid] : undefined;
    if (!existingEnv) {
      return { ok: false, status: 404, error: "Referenced sealed envelope not found" };
    }
    if (!isOperator && existingEnv.ownerActorId !== actorId) {
      return { ok: false, status: 403, error: "Forbidden: caller does not own referenced envelope" };
    }
  } else if (resourceId.startsWith("union:")) {
    if (!isOperator) {
      return { ok: false, status: 403, error: "Forbidden: operator auth required to bind envelopes to public unions" };
    }
  } else if (!isOperator) {
    return { ok: false, status: 403, error: "Forbidden: unrecognized resourceId namespace" };
  }

  const checked = validateSealedEnvelope(input.envelope);
  if (!checked.ok) return { ok: false, status: 400, error: checked.error };

  if (!ag.sealedEnvelopes) ag.sealedEnvelopes = {};
  const id = `env_${crypto.randomBytes(8).toString("hex")}`;
  const record: StoredSealedEnvelope = {
    id,
    resourceId,
    label,
    ownerActorId: actorId,
    envelope: checked.envelope,
    recipientCount: Object.keys(checked.envelope.wrappedKeys).length,
    createdAt: nowSec,
    updatedAt: nowSec,
  };
  ag.sealedEnvelopes[id] = record;
  pruneAgenticMap(ag.sealedEnvelopes, MAX_SEALED_ENVELOPES, (e) => e.updatedAt);
  store.persist();
  return { ok: true, record };
}

export function listSealedEnvelopesForCaller(store: FtdpStore, actorId: string, isOperator: boolean) {
  const ag = ensureAgenticState(store);
  return Object.values(ag.sealedEnvelopes || {})
    .filter(
      (e) =>
        isOperator ||
        e.ownerActorId === actorId ||
        (Boolean(actorId) && !DANGEROUS_PROTO_KEYS.has(actorId) && Object.hasOwn(e.envelope.wrappedKeys, actorId))
    )
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((e) => {
      const isOwner = isOperator || e.ownerActorId === actorId;
      return {
        id: e.id,
        resourceId: e.resourceId,
        label: e.label,
        ownerActorId: e.ownerActorId,
        context: e.envelope.context,
        // Redact other recipients' identities for non-owners
        recipientIds: isOwner ? Object.keys(e.envelope.wrappedKeys) : [actorId],
        recipientCount: e.recipientCount,
        ciphertextBytes: Math.floor(e.envelope.ciphertextEnvelope.ciphertextHex.length / 2),
        createdAt: e.createdAt,
        updatedAt: e.updatedAt,
      };
    });
}

export function getSealedEnvelopeForCaller(params: {
  store: FtdpStore;
  signingSecret: string;
  envelopeId: string;
  actorId: string;
  recipientId?: string;
  isOperator: boolean;
  capabilityToken?: string;
  nowSec: number;
}): { ok: true; data: Record<string, unknown> } | { ok: false; status: number; error: string } {
  const { store, signingSecret, envelopeId, actorId, recipientId, isOperator, capabilityToken, nowSec } = params;
  const ag = ensureAgenticState(store);
  const record =
    ag.sealedEnvelopes && Object.hasOwn(ag.sealedEnvelopes, envelopeId)
      ? ag.sealedEnvelopes[envelopeId]
      : undefined;
  if (!record) return { ok: false, status: 404, error: "Sealed envelope not found" };

  const isOwner = isOperator || (Boolean(actorId) && record.ownerActorId === actorId);
  let capAuthorized = false;
  let capAud: string | undefined;
  let pendingCapCheck: CapabilityVerificationResult | null = null;

  if (!isOwner && capabilityToken) {
    const trustedRootIssuers = getTrustedCapabilityRootIssuers(signingSecret);
    const targetUnion = extractUnionIdFromResource(record.resourceId);
    const isRevoked = (revHash: string) => isCapabilityRevokedAnywhere(store, revHash, targetUnion);
    let capCheck = verifyCapabilityChain(capabilityToken, {
      nowSec,
      expectedResource: record.resourceId,
      requiredAction: "decrypt_envelope",
      trustedRootIssuers,
      isRevoked,
    });
    if (!capCheck.valid && (capCheck.reason || "").toLowerCase().includes("resource")) {
      capCheck = verifyCapabilityChain(capabilityToken, {
        nowSec,
        expectedResource: `envelope:${record.id}`,
        requiredAction: "decrypt_envelope",
        trustedRootIssuers,
        isRevoked,
      });
    }
    if (!capCheck.valid) {
      return { ok: false, status: 403, error: `Capability denied: ${capCheck.reason || "invalid"}` };
    }
    const quota = enforceAndConsumeCapabilityChain({
      store,
      token: capabilityToken,
      check: capCheck,
      nowSec,
      increment: false,
    });
    if (!quota.ok) return quota;
    pendingCapCheck = capCheck;
    capAuthorized = true;
    capAud = capCheck.payload?.aud;
  }

  if (!isOwner && !actorId && !capAuthorized) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }

  const targetRecipient = (
    capAuthorized ? recipientId || capAud || actorId || "" : recipientId || actorId || ""
  ).trim();

  if (targetRecipient && DANGEROUS_PROTO_KEYS.has(targetRecipient)) {
    return { ok: false, status: 400, error: "Invalid recipientId" };
  }

  if (!isOwner) {
    if (!capAuthorized && recipientId && targetRecipient !== actorId) {
      return { ok: false, status: 403, error: "Forbidden: recipientId does not match authenticated caller" };
    }
    if (capAuthorized && targetRecipient !== capAud && !(Boolean(actorId) && targetRecipient === actorId)) {
      return {
        ok: false,
        status: 403,
        error: "Forbidden: recipientId does not match capability audience or authenticated caller",
      };
    }
  }

  const wrappedForRecipient =
    targetRecipient && Object.hasOwn(record.envelope.wrappedKeys, targetRecipient)
      ? record.envelope.wrappedKeys[targetRecipient]
      : undefined;
  if (!isOwner && !wrappedForRecipient) {
    return { ok: false, status: 403, error: "Forbidden: no wrapped DEK for this recipient" };
  }

  if (pendingCapCheck && capabilityToken) {
    const consumed = enforceAndConsumeCapabilityChain({
      store,
      token: capabilityToken,
      check: pendingCapCheck,
      nowSec,
      increment: true,
    });
    if (!consumed.ok) return consumed;
  }

  return {
    ok: true,
    data: {
      id: record.id,
      resourceId: record.resourceId,
      label: record.label,
      ownerActorId: record.ownerActorId,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      zeroOperatorCustody: true,
      envelope: {
        version: record.envelope.version,
        context: record.envelope.context,
        ciphertextEnvelope: record.envelope.ciphertextEnvelope,
        wrappedKeys: isOwner
          ? record.envelope.wrappedKeys
          : { [targetRecipient]: wrappedForRecipient },
      },
    },
  };
}

export function grantEnvelopeRecipientFromApi(params: {
  store: FtdpStore;
  envelopeId: string;
  actorId: string;
  isOperator: boolean;
  recipientId: string;
  wrappedKey: unknown;
  nowSec: number;
}): { ok: true; envelopeId: string; recipientId: string; recipientCount: number } | { ok: false; status: number; error: string } {
  const { store, envelopeId, actorId, isOperator, recipientId, wrappedKey, nowSec } = params;
  const ag = ensureAgenticState(store);
  const record =
    ag.sealedEnvelopes && Object.hasOwn(ag.sealedEnvelopes, envelopeId)
      ? ag.sealedEnvelopes[envelopeId]
      : undefined;
  if (!record) return { ok: false, status: 404, error: "Sealed envelope not found" };
  if (!isOperator && record.ownerActorId !== actorId) {
    return { ok: false, status: 403, error: "Forbidden: only the envelope owner can add recipients" };
  }
  const rid = recipientId.trim();
  if (!isValidRecipientId(rid)) {
    return { ok: false, status: 400, error: "recipientId must be a valid 1-128 character identifier" };
  }
  const parsedWrap = parseWrappedDek(wrappedKey);
  if (!parsedWrap) {
    return { ok: false, status: 400, error: "wrappedKey must be a valid ftdp-x25519-wrap-v1 object" };
  }
  if (
    !Object.hasOwn(record.envelope.wrappedKeys, rid) &&
    Object.keys(record.envelope.wrappedKeys).length >= MAX_ENVELOPE_RECIPIENTS
  ) {
    return { ok: false, status: 400, error: `Maximum ${MAX_ENVELOPE_RECIPIENTS} recipients per sealed envelope` };
  }
  record.envelope.wrappedKeys[rid] = parsedWrap;
  record.recipientCount = Object.keys(record.envelope.wrappedKeys).length;
  record.updatedAt = nowSec;
  store.persist();
  return { ok: true, envelopeId, recipientId: rid, recipientCount: record.recipientCount };
}

export function revokeEnvelopeRecipientFromApi(params: {
  store: FtdpStore;
  envelopeId: string;
  actorId: string;
  isOperator: boolean;
  recipientId: string;
  nowSec: number;
}): { ok: true; envelopeId: string; removed: string; recipientCount: number } | { ok: false; status: number; error: string } {
  const { store, envelopeId, actorId, isOperator, recipientId, nowSec } = params;
  const ag = ensureAgenticState(store);
  const record =
    ag.sealedEnvelopes && Object.hasOwn(ag.sealedEnvelopes, envelopeId)
      ? ag.sealedEnvelopes[envelopeId]
      : undefined;
  if (!record) return { ok: false, status: 404, error: "Sealed envelope not found" };
  if (!isOperator && record.ownerActorId !== actorId) {
    return { ok: false, status: 403, error: "Forbidden: only the envelope owner can revoke recipients" };
  }
  const rid = recipientId.trim();
  if (!isValidRecipientId(rid) || !Object.hasOwn(record.envelope.wrappedKeys, rid)) {
    return { ok: false, status: 404, error: "Recipient not found on envelope" };
  }
  delete record.envelope.wrappedKeys[rid];
  record.recipientCount = Object.keys(record.envelope.wrappedKeys).length;
  record.updatedAt = nowSec;
  store.persist();
  return { ok: true, envelopeId, removed: rid, recipientCount: record.recipientCount };
}

// ==================== SOLANA ON-CHAIN ACCESS GRANT COMPANION PDA ====================

export async function lookupSolanaAccessGrant(params: {
  store: FtdpStore;
  unionId: string;
  buyerPubkey: string;
  verifyOnChain?: boolean;
  requiredScopeMask?: bigint;
  nowSec: number;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; status: number; error: string }> {
  const buyer = params.buyerPubkey.trim();
  if (!isValidSolanaPubkey(buyer)) {
    return { ok: false, status: 400, error: "buyerPubkey must be a valid 32-byte Base58 Solana public key" };
  }
  const unionId = resolveCanonicalUnionId(params.unionId);
  const ag = ensureAgenticState(params.store);
  const profile = ag.unionCatalog[unionId];
  const storedUnion = params.store.state.unions[unionId];
  if (!profile && !storedUnion) {
    return { ok: false, status: 404, error: "Data Union not found" };
  }

  const programId = (
    process.env.FTDP_SOLANA_ADMIN_UNION_PROGRAM_ID || SOLANA_MAINNET_PROGRAMS.adminUnion.programId
  ).trim();
  const envAdminPda = (process.env.FTDP_SOLANA_ADMIN_SPLITTER_PDA || "").trim();
  const isProdCluster =
    (process.env.NODE_ENV || "").toLowerCase() === "production" ||
    Boolean(process.env.RAILWAY_ENVIRONMENT);
  let configuredCluster = (process.env.FTDP_SOLANA_CLUSTER || "").trim().toLowerCase();
  if (configuredCluster === "mainnet") configuredCluster = "mainnet-beta";
  if (!configuredCluster && isProdCluster) configuredCluster = "mainnet-beta";
  const splitterPda = (
    storedUnion?.splitterAddress && isValidSolanaPubkey(storedUnion.splitterAddress)
      ? storedUnion.splitterAddress
      : envAdminPda ||
        (configuredCluster === "mainnet-beta"
          ? ""
          : "CRQJwDUwACWJLPNTn6aP14RyprA69jiEXUJuGxuUDQdH")
  ).trim();
  if (!splitterPda || !isValidSolanaPubkey(splitterPda)) {
    return {
      ok: false,
      status: 503,
      error: "FTDP_SOLANA_ADMIN_SPLITTER_PDA must be configured on mainnet-beta",
    };
  }

  const [accessGrantPda, bump] = deriveAccessGrantPda(splitterPda, buyer, programId);
  const defaultScopeMask = SOLANA_ACCESS_SCOPE.READ | SOLANA_ACCESS_SCOPE.QUERY;
  const ownerPubkey = (process.env.FTDP_SOLANA_OWNER_PUBKEY || SOLANA_MAINNET_PROGRAMS.upgradeAuthority).trim();
  const expiresAt = params.nowSec + 30 * 86_400;
  const paidBaseUnits = BigInt(Math.round((profile?.pricePerQueryUsdc ?? 0.25) * 1_000_000));

  const grantIx = buildGrantAccessInstruction({
    owner: ownerPubkey,
    splitterInfo: splitterPda,
    buyer,
    scopeMask: defaultScopeMask,
    expiresAt,
    paidUsdcBaseUnits: paidBaseUnits,
    programId,
  });
  const revokeIx = buildRevokeAccessInstruction({
    signer: buyer,
    splitterInfo: splitterPda,
    buyer,
    programId,
  });

  let onChain: Record<string, unknown> | undefined;
  if (params.verifyOnChain) {
    try {
      const rpcUrl = resolveSolanaRpcUrl(process.env);
      const checked = await verifySolanaAccessGrantOnChain({
        rpcUrl,
        splitterInfo: splitterPda,
        buyer,
        requiredScopeMask: params.requiredScopeMask ?? SOLANA_ACCESS_SCOPE.QUERY,
        programId,
        nowSec: params.nowSec,
        fetchImpl: params.fetchImpl,
      });
      onChain = {
        active: checked.active,
        status: checked.status,
        pda: checked.pda,
        ...(checked.grant
          ? {
              grant: {
                ...checked.grant,
                scopeMask: checked.grant.scopeMask.toString(),
                paidUsdcBaseUnits: checked.grant.paidUsdcBaseUnits.toString(),
                nonce: checked.grant.nonce.toString(),
              },
            }
          : {}),
      };
    } catch (err) {
      onChain = {
        active: false,
        status: "rpc_unavailable",
        error: redactUrlsInText(err instanceof Error ? err.message : String(err)),
      };
    }
  }

  return {
    ok: true,
    data: {
      unionId,
      cluster: process.env.FTDP_SOLANA_CLUSTER || "mainnet-beta",
      programId,
      splitterPda,
      buyerPubkey: buyer,
      accessGrantPda,
      bump,
      scopeFlags: {
        READ: SOLANA_ACCESS_SCOPE.READ.toString(),
        QUERY: SOLANA_ACCESS_SCOPE.QUERY.toString(),
        STREAM: SOLANA_ACCESS_SCOPE.STREAM.toString(),
        COMPUTE: SOLANA_ACCESS_SCOPE.COMPUTE.toString(),
        DECRYPT_ENVELOPE: SOLANA_ACCESS_SCOPE.DECRYPT_ENVELOPE.toString(),
        DELEGATE: SOLANA_ACCESS_SCOPE.DELEGATE.toString(),
      },
      grantInstructionPlan: {
        programId: grantIx.programId,
        keys: grantIx.keys,
        dataBase64: grantIx.data.toString("base64"),
      },
      revokeInstructionPlan: {
        programId: revokeIx.programId,
        keys: revokeIx.keys,
        dataBase64: revokeIx.data.toString("base64"),
      },
      ...(onChain ? { onChain } : {}),
    },
  };
}
