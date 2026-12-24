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
  isValidSolanaPubkey,
  issueCapabilityToken,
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
import { DEFAULT_SOLANA_MAINNET_RPC } from "./solanaAnchor";

export const MAX_CAPABILITY_RECORDS = 5_000;
export const MAX_REVOKED_CAPABILITY_HASHES = 10_000;
export const MAX_SEALED_ENVELOPES = 1_000;
export const MAX_ENVELOPE_RECIPIENTS = 50;
export const MAX_ENVELOPE_JSON_BYTES = 262_144;

const HEX24_RE = /^[0-9a-f]{24}$/i;
const HEX32_RE = /^[0-9a-f]{32}$/i;
const HEX64_RE = /^(?:0x)?[0-9a-f]{64}$/i;
const EVEN_HEX_RE = /^(?:[0-9a-f]{2})+$/i;
const RESOURCE_RE = /^(\*|[a-z0-9][a-z0-9_:*./-]{1,127})$/;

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

/**
 * Deterministic Ed25519 issuer keypair for this `ftdp-node`.
 * Federated nodes trust this node's public key via `FTDP_TRUSTED_CAPABILITY_ISSUERS`
 * with zero central auth server or extra blockchain.
 */
export function getNodeCapabilityIssuer(signingSecret: string): Ed25519CapabilityKeyPair {
  const seed = (process.env.FTDP_CAPABILITY_SIGNING_SEED || signingSecret || "ftdp-node-default-cap-seed").trim();
  return deriveEd25519CapabilityKeyPairFromSeed(seed);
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

export function isCapabilityRevokedAnywhere(store: FtdpStore, revHash: string): boolean {
  const ag = ensureAgenticState(store);
  const norm = revHash.trim().toLowerCase();
  if (ag.revokedCapabilityHashes?.[norm]) return true;
  // Also honor Solana L1 SPL Memo v2 Force-Revoke inbox
  return isConsentRevoked(store, { unionId: "*", consentHash: norm });
}

function recordCapabilityMetadata(params: {
  store: FtdpStore;
  token: string;
  payload: CapabilityPayload;
  ownerActorId: string;
  parentId?: string;
  nowSec: number;
}): StoredCapabilityRecord {
  const ag = ensureAgenticState(params.store);
  if (!ag.capabilityRecords) ag.capabilityRecords = {};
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
    ownerActorId: params.ownerActorId,
    createdAt: params.nowSec,
  };
  ag.capabilityRecords[record.id] = record;
  pruneAgenticMap(ag.capabilityRecords, MAX_CAPABILITY_RECORDS, (r) => r.createdAt);
  return record;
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
}): { token: string; payload: CapabilityPayload; record: StoredCapabilityRecord } {
  const issuer = getNodeCapabilityIssuer(params.signingSecret);
  const aud =
    params.aud?.trim() ||
    deriveEd25519CapabilityKeyPairFromSeed(`holder:${params.ownerActorId}:${params.res}`).publicKeyBase58;
  const issued = issueCapabilityToken(
    {
      id: params.id,
      aud,
      res: params.res,
      act: params.act,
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
    });
    store.persist();
    return { ok: true, ...minted };
  } catch (err) {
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

  // Mode A: Caller already signed the child delegation token client-side (pure zero-trust UCAN!)
  if (typeof input.delegatedToken === "string" && input.delegatedToken.trim()) {
    const token = input.delegatedToken.trim();
    const check = verifyCapabilityChain(token, {
      nowSec,
      trustedRootIssuers: trusted,
      isRevoked: (revHash) => isCapabilityRevokedAnywhere(store, revHash),
    });
    if (!check.valid || !check.payload) {
      return { ok: false, status: 400, error: check.reason || "Invalid delegatedToken" };
    }
    const parentId = check.chainIds && check.chainIds.length > 1 ? check.chainIds[1] : undefined;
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
  }

  // Mode B: Server-assisted delegation using a provided `delegatorSecretKeyHex` (only if caller wants convenience)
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

  const parentCheck = verifyCapabilityChain(parentToken, {
    nowSec,
    trustedRootIssuers: trusted,
    isRevoked: (revHash) => isCapabilityRevokedAnywhere(store, revHash),
  });
  if (!parentCheck.valid || !parentCheck.payload) {
    return { ok: false, status: 400, error: parentCheck.reason || "Invalid parent capability" };
  }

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
  const ag = ensureAgenticState(store);
  const res = verifyCapabilityChain(token, {
    nowSec,
    expectedResource,
    requiredAction,
    requestedTopic,
    trustedRootIssuers: getTrustedCapabilityRootIssuers(signingSecret),
    isRevoked: (revHash) => isCapabilityRevokedAnywhere(store, revHash),
  });
  if (!res.valid || !res.payload) return res;

  const chainIds = Array.from(new Set(res.chainIds && res.chainIds.length > 0 ? res.chainIds : [res.payload.id]));
  for (const cid of chainIds) {
    const rec = ag.capabilityRecords?.[cid];
    if (rec && rec.maxReads !== undefined && rec.readsUsed >= rec.maxReads) {
      return { valid: false, reason: "Capability read quota exhausted", readsUsed: rec.readsUsed, quotaRemaining: 0 };
    }
  }

  const stored = ag.capabilityRecords?.[res.payload.id];
  const readsUsed = stored?.readsUsed ?? 0;
  const quotaRemaining =
    res.payload.maxReads !== undefined ? Math.max(0, res.payload.maxReads - readsUsed) : null;
  if (quotaRemaining !== null && quotaRemaining <= 0) {
    return { valid: false, reason: "Capability read quota exhausted", readsUsed, quotaRemaining: 0 };
  }
  return { ...res, readsUsed, quotaRemaining };
}

export function authenticateUnionCapabilityHeader(params: {
  store: FtdpStore;
  signingSecret: string;
  token: string;
  unionId: string;
  topicFilter?: string;
  nowSec: number;
}): { ok: true; verification: CapabilityVerificationResult } | { ok: false; status: number; error: string } {
  const { store, signingSecret, token, unionId, topicFilter, nowSec } = params;
  const ag = ensureAgenticState(store);
  const check = verifyCapabilityChain(token, {
    nowSec,
    expectedResource: `union:${unionId}`,
    requiredAction: "query",
    requestedTopic: topicFilter,
    trustedRootIssuers: getTrustedCapabilityRootIssuers(signingSecret),
    isRevoked: (revHash) => isCapabilityRevokedAnywhere(store, revHash),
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

  // Enforce topic-scoped capabilities even when ?topic= is omitted
  if (check.payload.topics && check.payload.topics.length > 0 && !topicFilter?.trim()) {
    return {
      ok: false,
      status: 403,
      error: "Capability restricts access to specific topics; specify an allowed ?topic=<slug>",
    };
  }

  if (!ag.capabilityRecords) ag.capabilityRecords = {};
  const chainIds = Array.from(new Set(check.chainIds && check.chainIds.length > 0 ? check.chainIds : [check.payload.id]));
  for (const cid of chainIds) {
    const rec = ag.capabilityRecords[cid];
    if (rec && rec.maxReads !== undefined && rec.readsUsed >= rec.maxReads) {
      return { ok: false, status: 429, error: "Capability read quota exhausted" };
    }
  }

  let stored = ag.capabilityRecords[check.payload.id];
  if (!stored) {
    // Valid federated capability minted by another trusted node — track usage lazily (no plaintext stored)
    stored = recordCapabilityMetadata({
      store,
      token,
      payload: check.payload,
      ownerActorId: check.payload.iss,
      parentId: check.chainIds && check.chainIds.length > 1 ? check.chainIds[1] : undefined,
      nowSec,
    });
  }

  if (check.payload.maxReads !== undefined && stored.readsUsed >= check.payload.maxReads) {
    return { ok: false, status: 429, error: "Capability read quota exhausted" };
  }
  for (const cid of chainIds) {
    const rec = ag.capabilityRecords[cid];
    if (rec) {
      rec.readsUsed += 1;
    }
  }
  store.persist();
  return { ok: true, verification: check };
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
  const record = ag.capabilityRecords?.[capId];
  if (!record) return { ok: false, status: 404, error: "Capability record not found" };
  if (!isOperator && record.ownerActorId !== actorId && record.aud !== actorId && record.iss !== actorId) {
    return { ok: false, status: 403, error: "Forbidden: only the owner, issuer, holder, or operator can revoke" };
  }

  record.revokedAt = nowSec;
  if (!ag.revokedCapabilityHashes) ag.revokedCapabilityHashes = {};
  ag.revokedCapabilityHashes[record.revHash.toLowerCase()] = nowSec;
  pruneAgenticMap(ag.revokedCapabilityHashes, MAX_REVOKED_CAPABILITY_HASHES, (ts) => ts);
  store.persist();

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

function validateWrappedDek(raw: unknown): raw is WrappedDekEnvelope {
  if (!raw || typeof raw !== "object") return false;
  const w = raw as Record<string, unknown>;
  return (
    w.version === "ftdp-x25519-wrap-v1" &&
    w.algorithm === "x25519-hkdf-sha256-aes256gcm" &&
    typeof w.ephemeralPublicKeyHex === "string" &&
    HEX64_RE.test(w.ephemeralPublicKeyHex) &&
    typeof w.ivHex === "string" &&
    HEX24_RE.test(w.ivHex) &&
    typeof w.authTagHex === "string" &&
    HEX32_RE.test(w.authTagHex) &&
    typeof w.wrappedKeyHex === "string" &&
    HEX64_RE.test(w.wrappedKeyHex)
  );
}

function validateSealedEnvelope(raw: unknown): { ok: true; envelope: SealedMultiRecipientEnvelope } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") return { ok: false, error: "envelope object is required" };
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
  const keys = Object.keys(env.wrappedKeys);
  if (keys.length === 0 || keys.length > MAX_ENVELOPE_RECIPIENTS) {
    return { ok: false, error: `envelope.wrappedKeys must have 1-${MAX_ENVELOPE_RECIPIENTS} recipients` };
  }
  for (const rid of keys) {
    if (!rid.trim() || rid.length > 128) {
      return { ok: false, error: "Invalid recipientId in wrappedKeys" };
    }
    if (!validateWrappedDek(env.wrappedKeys[rid])) {
      return { ok: false, error: `Invalid wrapped DEK entry for recipient '${rid}'` };
    }
  }
  return { ok: true, envelope: env as SealedMultiRecipientEnvelope };
}

export function storeSealedEnvelopeFromApi(params: {
  store: FtdpStore;
  actorId: string;
  input: Record<string, unknown>;
  nowSec: number;
}): { ok: true; record: StoredSealedEnvelope } | { ok: false; status: number; error: string } {
  const { store, actorId, input, nowSec } = params;
  // Fail-closed: NEVER accept plaintext or unwrapped DEKs!
  if ("dekHex" in input || "plaintext" in input || "payload" in input) {
    return {
      ok: false,
      status: 400,
      error: "zero_operator_enforced: never send plaintext, payload, or dekHex to the server — wrap client-side",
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

  const checked = validateSealedEnvelope(input.envelope);
  if (!checked.ok) return { ok: false, status: 400, error: checked.error };

  const ag = ensureAgenticState(store);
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
    .filter((e) => isOperator || e.ownerActorId === actorId || Boolean(e.envelope.wrappedKeys[actorId]))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((e) => ({
      id: e.id,
      resourceId: e.resourceId,
      label: e.label,
      ownerActorId: e.ownerActorId,
      context: e.envelope.context,
      recipientIds: Object.keys(e.envelope.wrappedKeys),
      recipientCount: e.recipientCount,
      ciphertextBytes: Math.floor(e.envelope.ciphertextEnvelope.ciphertextHex.length / 2),
      createdAt: e.createdAt,
      updatedAt: e.updatedAt,
    }));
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
  const record = ag.sealedEnvelopes?.[envelopeId];
  if (!record) return { ok: false, status: 404, error: "Sealed envelope not found" };

  const isOwner = isOperator || (Boolean(actorId) && record.ownerActorId === actorId);
  let capAuthorized = false;
  let capAud: string | undefined;

  if (!isOwner && capabilityToken) {
    const trustedRootIssuers = getTrustedCapabilityRootIssuers(signingSecret);
    const isRevoked = (revHash: string) => isCapabilityRevokedAnywhere(store, revHash);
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
    capAuthorized = true;
    capAud = capCheck.payload?.aud;
  }

  if (!isOwner && !actorId && !capAuthorized) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }

  const targetRecipient = (
    capAuthorized ? recipientId || capAud || actorId || "" : recipientId || actorId || ""
  ).trim();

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

  const wrappedForRecipient = record.envelope.wrappedKeys[targetRecipient];
  if (!isOwner && !wrappedForRecipient) {
    return { ok: false, status: 403, error: "Forbidden: no wrapped DEK for this recipient" };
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
  const record = ag.sealedEnvelopes?.[envelopeId];
  if (!record) return { ok: false, status: 404, error: "Sealed envelope not found" };
  if (!isOperator && record.ownerActorId !== actorId) {
    return { ok: false, status: 403, error: "Forbidden: only the envelope owner can add recipients" };
  }
  const rid = recipientId.trim();
  if (!rid || rid.length > 128) {
    return { ok: false, status: 400, error: "recipientId must be 1-128 characters" };
  }
  if (!validateWrappedDek(wrappedKey)) {
    return { ok: false, status: 400, error: "wrappedKey must be a valid ftdp-x25519-wrap-v1 object" };
  }
  if (!record.envelope.wrappedKeys[rid] && Object.keys(record.envelope.wrappedKeys).length >= MAX_ENVELOPE_RECIPIENTS) {
    return { ok: false, status: 400, error: `Maximum ${MAX_ENVELOPE_RECIPIENTS} recipients per sealed envelope` };
  }
  record.envelope.wrappedKeys[rid] = wrappedKey;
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
  const record = ag.sealedEnvelopes?.[envelopeId];
  if (!record) return { ok: false, status: 404, error: "Sealed envelope not found" };
  if (!isOperator && record.ownerActorId !== actorId) {
    return { ok: false, status: 403, error: "Forbidden: only the envelope owner can revoke recipients" };
  }
  const rid = recipientId.trim();
  if (!record.envelope.wrappedKeys[rid]) {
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
  const splitterPda = (
    storedUnion?.splitterAddress && isValidSolanaPubkey(storedUnion.splitterAddress)
      ? storedUnion.splitterAddress
      : process.env.FTDP_SOLANA_ADMIN_SPLITTER_PDA || "CRQJwDUwACWJLPNTn6aP14RyprA69jiEXUJuGxuUDQdH"
  ).trim();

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
    const rpcUrl = (process.env.FTDP_SOLANA_RPC_URL || DEFAULT_SOLANA_MAINNET_RPC).trim();
    try {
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
        error: err instanceof Error ? err.message : String(err),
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
