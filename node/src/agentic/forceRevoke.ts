import crypto from "crypto";
import { FtdpStore } from "../store";
import { ensureAgenticState } from "./agenticStore";
import {
  base58Decode,
  fetchJsonWithCap,
  resolveSolanaRpcUrl,
  SOLANA_MEMO_PROGRAM_ID,
} from "./solanaAnchor";

export const FORCE_REVOKE_MEMO_MAX_BYTES = 566;
export const MAX_STORED_FORCE_REVOCATIONS = 5_000;
export const MAX_TOTAL_FORCE_REVOCATIONS = 50_000;
const MAX_REVOCATION_ARTIFACT_BYTES = 90_000;
const MAX_SEEN_NON_REVOKE_TXS = 10_000;
const MAX_SOLANA_RPC_BYTES = 512_000;

function resolveConfiguredSolanaCluster(): "mainnet-beta" | "devnet" | "testnet" {
  const raw = (process.env.FTDP_SOLANA_CLUSTER || "mainnet-beta").trim().toLowerCase();
  if (raw === "devnet") return "devnet";
  if (raw === "testnet") return "testnet";
  return "mainnet-beta";
}
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const HEX32_RE = /^0x[0-9a-f]{64}$/i;
const UNION_ID_RE = /^(\*|[a-zA-Z0-9._-]{1,64})$/;
const NONCE_RE = /^[0-9a-f]{16,64}$/i;
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const BASE58_SIG_RE = /^[1-9A-HJ-NP-Za-km-z]{64,96}$/;

const seenNonRevokeTxs = new Map<string, number>();

interface RevocationIndex {
  length: number;
  lastId: string;
  generation: number;
  byUnionConsent: Set<string>;
  byUnionPubHash: Set<string>;
  globalConsents: Set<string>;
  globalPubHashes: Set<string>;
  l1KnownTxs: Set<string>;
}
let revocationIndexGeneration = 0;
const revocationIndexCache = new WeakMap<StoredForceRevocation[], RevocationIndex>();

function getRevocationIndex(revocations: StoredForceRevocation[]): RevocationIndex {
  const lastId = revocations.length > 0 ? revocations[revocations.length - 1].id : "";
  const cached = revocationIndexCache.get(revocations);
  if (
    cached &&
    cached.length === revocations.length &&
    cached.lastId === lastId &&
    cached.generation === revocationIndexGeneration
  ) {
    return cached;
  }
  const idx: RevocationIndex = {
    length: revocations.length,
    lastId,
    generation: revocationIndexGeneration,
    byUnionConsent: new Set(),
    byUnionPubHash: new Set(),
    globalConsents: new Set(),
    globalPubHashes: new Set(),
    l1KnownTxs: new Set(),
  };
  for (const r of revocations) {
    const revUnion = r.unionId.toLowerCase();
    const revCh = r.consentHash.toLowerCase();
    const revPubHash = r.userPubkeyHash.toLowerCase();
    if (revUnion === "*") {
      idx.globalConsents.add(revCh);
      idx.globalPubHashes.add(revPubHash);
    } else {
      idx.byUnionConsent.add(`${revUnion}\0${revCh}`);
      idx.byUnionPubHash.add(`${revUnion}\0${revPubHash}`);
    }
    if (r.source === "solana_l1_scanner" && r.txSignature) {
      idx.l1KnownTxs.add(r.txSignature);
    }
  }
  revocationIndexCache.set(revocations, idx);
  return idx;
}

export function rememberNonRevokeTx(sig: string): void {
  if (seenNonRevokeTxs.size >= MAX_SEEN_NON_REVOKE_TXS) {
    const oldestKey = seenNonRevokeTxs.keys().next().value;
    if (oldestKey) seenNonRevokeTxs.delete(oldestKey);
  }
  seenNonRevokeTxs.set(sig, Date.now());
}

export function hasKnownOrSeenForceRevokeTx(store: FtdpStore, sig: string): boolean {
  if (seenNonRevokeTxs.has(sig)) return true;
  const ag = ensureAgenticState(store);
  const revocations = ag.forcedRevocations;
  if (!revocations || revocations.length === 0) return false;
  return getRevocationIndex(revocations).l1KnownTxs.has(sig);
}

function isValidBase58TxSignature(sig: string): boolean {
  if (!BASE58_SIG_RE.test(sig)) return false;
  try {
    return base58Decode(sig).length === 64;
  } catch {
    return false;
  }
}

export interface ForceRevokeMemoPayload {
  p: "ftdp";
  v: 1;
  t: "revoke";
  u: string; // unionId or "*" for global revoke
  w: string; // user Solana public key (Base58)
  ch: string; // consent hash (0x + 64 hex)
  ts: string; // UTC ISO timestamp
  n: string; // unique hex nonce (16..64 hex chars)
  c?: string; // optional Solana cluster binding
  s: string; // Base58 Ed25519 signature over canonical signing message
}

export interface StoredForceRevocation {
  id: string;
  unionId: string;
  /** One-way SHA-256 hash of user Solana pubkey (zero raw wallet/PII retained) */
  userPubkeyHash: string;
  consentHash: string;
  timestampIso: string;
  nonce: string;
  txSignature?: string;
  source: "api" | "solana_l1_scanner";
  ingestedAt: number;
}

export function sha256HexPrefixed(input: string): string {
  return `0x${crypto.createHash("sha256").update(input, "utf8").digest("hex")}`;
}

/**
 * Canonical length-prefixed SHA-256 root over sorted unique lowercase identifiers.
 * Matches `zk/risc0-union-prover/core/src/lib.rs` byte-for-byte.
 */
export function computeCanonicalRevocationSetRoot(entries: string[]): string {
  const unique = Array.from(
    new Set(
      entries
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean)
    )
  ).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const h = crypto.createHash("sha256");
  h.update(Buffer.from("ftdp:revocations:v2\0", "utf8"));
  if (unique.length === 0) {
    h.update(Buffer.from("EMPTY", "utf8"));
  } else {
    const lenBuf = Buffer.alloc(4);
    for (const item of unique) {
      const b = Buffer.from(item, "utf8");
      lenBuf.writeUInt32BE(b.length, 0);
      h.update(lenBuf);
      h.update(b);
    }
  }
  return `0x${h.digest("hex")}`;
}

/**
 * Canonical length-prefixed SHA-256 root over sorted `(contributorId, weight)` pairs.
 * Matches `zk/risc0-union-prover/core/src/lib.rs` byte-for-byte.
 */
export function computeCanonicalShareWeightsRoot(entries: Array<[string, bigint | number]>): string {
  const sorted = [...entries]
    .map(([id, w]) => [id.trim(), BigInt(Math.max(0, Number(w)))] as const)
    .filter(([id]) => id.length > 0)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

  const h = crypto.createHash("sha256");
  h.update(Buffer.from("ftdp:shares:v2\0", "utf8"));
  if (sorted.length === 0) {
    h.update(Buffer.from("EMPTY", "utf8"));
  } else {
    const lenBuf = Buffer.alloc(4);
    const weightBuf = Buffer.alloc(8);
    for (const [id, w] of sorted) {
      const idBytes = Buffer.from(id, "utf8");
      lenBuf.writeUInt32BE(idBytes.length, 0);
      weightBuf.writeBigUInt64BE(w, 0);
      h.update(lenBuf);
      h.update(idBytes);
      h.update(weightBuf);
    }
  }
  return `0x${h.digest("hex")}`;
}

export function formatForceRevokeSigningMessage(params: {
  u: string;
  w: string;
  ch: string;
  ts: string;
  n: string;
  c?: string;
}): string {
  const base = `ftdp:revoke:v1|u=${params.u}|w=${params.w}|ch=${params.ch}|ts=${params.ts}|n=${params.n}`;
  return params.c ? `${base}|c=${params.c}` : base;
}

export function verifySolanaEd25519Signature(params: {
  pubkeyBase58: string;
  message: string;
  signatureBase58: string;
}): boolean {
  try {
    const pubBytes = base58Decode(params.pubkeyBase58);
    const sigBytes = base58Decode(params.signatureBase58);
    if (pubBytes.length !== 32 || sigBytes.length !== 64) return false;
    const keyObj = crypto.createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, pubBytes]),
      format: "der",
      type: "spki",
    });
    return crypto.verify(null, Buffer.from(params.message, "utf8"), keyObj, sigBytes);
  } catch {
    return false;
  }
}

export function computeConsentRevocationRoot(revocations: StoredForceRevocation[]): string {
  return computeCanonicalRevocationSetRoot(
    revocations.map((r) => `${r.unionId.toLowerCase()}:${r.userPubkeyHash.toLowerCase()}:${r.consentHash.toLowerCase()}`)
  );
}

/**
 * Checks whether a user identity (`uidHash`, `consentHash`, or Solana `wallet`) has been
 * revoked for a given Data Union (or globally via `unionId === "*"`).
 */
export function isConsentRevoked(
  store: FtdpStore,
  params: { unionId?: string; consentHash?: string; wallet?: string; uidHash?: string }
): boolean {
  const ag = ensureAgenticState(store);
  const revocations = ag.forcedRevocations;
  if (!revocations || revocations.length === 0) return false;

  const targetUnion = (params.unionId || "").trim().toLowerCase();
  const consentNorm = (params.consentHash || "").trim().toLowerCase();
  const uidNorm = (params.uidHash || "").trim().toLowerCase();
  const walletHash = params.wallet ? sha256HexPrefixed(`ftdp:revoke-pubkey:${params.wallet.trim()}`).toLowerCase() : "";
  const walletConsentHash =
    params.wallet && params.unionId
      ? sha256HexPrefixed(`ftdp:consent:${params.unionId}:${params.wallet.trim()}`).toLowerCase()
      : "";
  const globalWalletConsentHash = params.wallet
    ? sha256HexPrefixed(`ftdp:consent:*:${params.wallet.trim()}`).toLowerCase()
    : "";

  const idx = getRevocationIndex(revocations);
  const checkConsent = (c: string) =>
    Boolean(c) && (idx.globalConsents.has(c) || (targetUnion ? idx.byUnionConsent.has(`${targetUnion}\0${c}`) : false));
  const checkPub = (p: string) =>
    Boolean(p) && (idx.globalPubHashes.has(p) || (targetUnion ? idx.byUnionPubHash.has(`${targetUnion}\0${p}`) : false));

  if (targetUnion) {
    if (checkConsent(consentNorm)) return true;
    if (uidNorm && (checkConsent(uidNorm) || checkPub(uidNorm))) return true;
    if (checkPub(walletHash)) return true;
    if (checkConsent(walletConsentHash)) return true;
    if (checkConsent(globalWalletConsentHash)) return true;
    return false;
  }

  for (const r of revocations) {
    const revCh = r.consentHash.toLowerCase();
    const revPubHash = r.userPubkeyHash.toLowerCase();
    if (consentNorm && revCh === consentNorm) return true;
    if (uidNorm && (revCh === uidNorm || revPubHash === uidNorm)) return true;
    if (walletHash && revPubHash === walletHash) return true;
    if (walletConsentHash && revCh === walletConsentHash) return true;
    if (globalWalletConsentHash && revCh === globalWalletConsentHash) return true;
  }
  return false;
}

export function getConsentRevocationSummary(store: FtdpStore): {
  consentRevocationRoot: string;
  revokedCount: number;
  revocations: StoredForceRevocation[];
} {
  const ag = ensureAgenticState(store);
  const revocations = ag.forcedRevocations || [];
  return {
    consentRevocationRoot: computeConsentRevocationRoot(revocations),
    revokedCount: revocations.length,
    revocations,
  };
}

/**
 * Shared public Arweave revocation snapshot builder (omits raw `nonce` and caps strictly <90 KB
 * while preserving the complete `consentRevocationRoot` and exact `revokedCount`).
 */
export function buildPublicRevocationRootArtifact(
  store: FtdpStore,
  networkDigest: string,
  nowSec: number
): Record<string, unknown> | undefined {
  const summary = getConsentRevocationSummary(store);
  if (summary.revokedCount === 0) return undefined;

  // Keep most recent entries first if truncation is required to stay under Turbo's <100 KB subsidized limit
  const sanitizedAll = summary.revocations.map((r) => ({
    id: r.id,
    unionId: r.unionId,
    userPubkeyHash: r.userPubkeyHash,
    consentHash: r.consentHash,
    timestampIso: r.timestampIso,
    source: r.source,
    ingestedAt: r.ingestedAt,
  }));

  let sliceCount = sanitizedAll.length;
  let truncated = false;
  while (sliceCount >= 0) {
    const revocations = sliceCount === sanitizedAll.length ? sanitizedAll : sanitizedAll.slice(-sliceCount);
    const artifact: Record<string, unknown> = {
      schema: "ftdp-consent-revocation-root.v1",
      version: "1.0.0",
      piiFields: 0,
      networkDigest,
      consentRevocationRoot: summary.consentRevocationRoot,
      revokedCount: summary.revokedCount,
      ...(truncated ? { truncated: true } : {}),
      revocations,
      timestamp: nowSec,
    };
    if (Buffer.byteLength(JSON.stringify(artifact), "utf8") <= MAX_REVOCATION_ARTIFACT_BYTES) {
      return artifact;
    }
    truncated = true;
    sliceCount = sliceCount > 200 ? Math.floor(sliceCount * 0.6) : sliceCount > 20 ? sliceCount - 20 : Math.floor(sliceCount / 2);
    if (sliceCount === 0) {
      return {
        schema: "ftdp-consent-revocation-root.v1",
        version: "1.0.0",
        piiFields: 0,
        networkDigest,
        consentRevocationRoot: summary.consentRevocationRoot,
        revokedCount: summary.revokedCount,
        truncated: true,
        revocations: [],
        timestamp: nowSec,
      };
    }
  }
  return undefined;
}

export function prepareForceRevokePayload(params: {
  unionId?: string;
  userSolanaPubkey: string;
  consentHash?: string;
  nowSec: number;
}):
  | {
      ok: true;
      memoTemplate: Omit<ForceRevokeMemoPayload, "s"> & { s: "" };
      signingMessage: string;
      memoProgramId: string;
      maxBytes: number;
      estimatedSignedBytes: number;
    }
  | { ok: false; status: number; error: string } {
  const u = (params.unionId || "*").trim() || "*";
  if (!UNION_ID_RE.test(u)) {
    return { ok: false, status: 400, error: "unionId must be '*' or a valid alphanumeric slug (max 64 chars)" };
  }
  const w = (params.userSolanaPubkey || "").trim();
  if (!w) {
    return { ok: false, status: 400, error: "userSolanaPubkey is required" };
  }
  try {
    if (base58Decode(w).length !== 32) {
      return { ok: false, status: 400, error: "userSolanaPubkey must be a valid 32-byte Base58 Solana address" };
    }
  } catch {
    return { ok: false, status: 400, error: "userSolanaPubkey must be a valid Base58 Solana address" };
  }

  const chRaw = (params.consentHash || "").trim().toLowerCase();
  const ch = HEX32_RE.test(chRaw) ? chRaw : sha256HexPrefixed(`ftdp:consent:${u}:${w}`);
  const ts = new Date(params.nowSec * 1000).toISOString();
  const n = crypto.randomBytes(8).toString("hex");

  const c = resolveConfiguredSolanaCluster();
  const memoTemplate = {
    p: "ftdp" as const,
    v: 1 as const,
    t: "revoke" as const,
    u,
    w,
    ch,
    ts,
    n,
    c,
    s: "" as const,
  };
  const signingMessage = formatForceRevokeSigningMessage({ u, w, ch, ts, n, c });
  const estimatedSignedBytes = Buffer.byteLength(JSON.stringify(memoTemplate), "utf8") + 88;
  if (estimatedSignedBytes > FORCE_REVOKE_MEMO_MAX_BYTES) {
    return {
      ok: false,
      status: 400,
      error: `Prepared SPL Memo exceeds ${FORCE_REVOKE_MEMO_MAX_BYTES}-byte Solana limit (${estimatedSignedBytes}B)`,
    };
  }

  return {
    ok: true,
    memoTemplate,
    signingMessage,
    memoProgramId: SOLANA_MEMO_PROGRAM_ID,
    maxBytes: FORCE_REVOKE_MEMO_MAX_BYTES,
    estimatedSignedBytes,
  };
}

/**
 * Extracts Memo JSON strictly from SPL Memo program instructions (never spoofable `meta.logMessages`).
 */
function extractMemoJsonFromSolanaTx(txResult: Record<string, unknown>): ForceRevokeMemoPayload | null {
  const candidates: string[] = [];
  const meta = txResult.meta as { err?: unknown; innerInstructions?: unknown[] } | undefined;
  if (!meta || meta.err !== null) return null;

  const tx = txResult.transaction as { message?: { instructions?: unknown[] } } | undefined;
  const checkIx = (rawIx: unknown) => {
    const ix = rawIx as { program?: string; programId?: string; parsed?: unknown; data?: unknown };
    const isMemo = ix.programId === SOLANA_MEMO_PROGRAM_ID || (ix.program === "spl-memo" && !ix.programId);
    if (!isMemo) return;
    if (typeof ix.parsed === "string") {
      candidates.push(ix.parsed);
      return;
    }
    if (typeof ix.data === "string" && ix.data.trim()) {
      try {
        candidates.push(base58Decode(ix.data.trim()).toString("utf8"));
      } catch {
        // ignore non-base58 data
      }
    }
  };
  if (Array.isArray(tx?.message?.instructions)) {
    for (const rawIx of tx.message.instructions) checkIx(rawIx);
  }
  if (Array.isArray(meta.innerInstructions)) {
    for (const group of meta.innerInstructions) {
      const inner = (group as { instructions?: unknown[] })?.instructions;
      if (Array.isArray(inner)) {
        for (const rawIx of inner) checkIx(rawIx);
      }
    }
  }

  for (const raw of candidates) {
    if (Buffer.byteLength(raw, "utf8") > FORCE_REVOKE_MEMO_MAX_BYTES) continue;
    try {
      const parsed = JSON.parse(raw) as Partial<ForceRevokeMemoPayload>;
      if (parsed && parsed.p === "ftdp" && parsed.v === 1 && parsed.t === "revoke") {
        return parsed as ForceRevokeMemoPayload;
      }
    } catch {
      // continue scanning other memo instructions
    }
  }
  return null;
}

export async function ingestForceRevoke(params: {
  store: FtdpStore;
  memoPayload?: unknown;
  txSignature?: string;
  source?: "api" | "solana_l1_scanner";
  rpcUrl?: string;
  nowSec: number;
  fetchImpl?: typeof fetch;
}): Promise<
  | {
      ok: true;
      accepted: true;
      duplicate?: boolean;
      revocation: StoredForceRevocation;
      consentRevocationRoot: string;
      revokedCount: number;
    }
  | { ok: false; status: number; code?: string; error: string }
> {
  const { store, nowSec } = params;
  const doFetch = params.fetchImpl || fetch;
  const rawTxSig = typeof params.txSignature === "string" ? params.txSignature.trim() : "";
  const isScanner = params.source === "solana_l1_scanner";

  // Ignore client-supplied txSignature when memoPayload is passed directly to prevent L1 scanner censorship
  const verifiedTxSig = !params.memoPayload && rawTxSig ? rawTxSig : isScanner && rawTxSig ? rawTxSig : "";

  if (!params.memoPayload && rawTxSig && !isValidBase58TxSignature(rawTxSig)) {
    return {
      ok: false,
      status: 400,
      code: "invalid_tx_signature",
      error: "txSignature must be a valid 64-byte Base58 Solana transaction signature",
    };
  }

  let rawMemo: unknown = params.memoPayload;
  if (!rawMemo && verifiedTxSig) {
    try {
      const rpcUrl = resolveSolanaRpcUrl(process.env, params.rpcUrl);
      const { res, json } = await fetchJsonWithCap<{
        result?: Record<string, unknown> | null;
        error?: { code?: number; message?: string };
      }>(
        doFetch,
        rpcUrl,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.timeout(10_000),
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "getTransaction",
            params: [
              verifiedTxSig,
              { encoding: "jsonParsed", commitment: "finalized", maxSupportedTransactionVersion: 0 },
            ],
          }),
        },
        MAX_SOLANA_RPC_BYTES,
        "Solana Force-Revoke RPC"
      );
      if (!res.ok || json?.error) {
        return {
          ok: false,
          status: 502,
          code: "solana_rpc_unavailable",
          error: "Solana RPC is temporarily unavailable",
        };
      }
      const txResult = json?.result;
      if (!txResult) {
        return {
          ok: false,
          status: 404,
          code: "tx_not_found",
          error: "Finalized Solana transaction not found",
        };
      }
      const meta = txResult.meta as { err?: unknown } | undefined;
      if (!meta || meta.err !== null) {
        return {
          ok: false,
          status: 400,
          code: "tx_failed",
          error: "Solana revocation transaction did not succeed on-chain",
        };
      }
      rawMemo = extractMemoJsonFromSolanaTx(txResult);
      if (!rawMemo) {
        return {
          ok: false,
          status: 400,
          code: "missing_revoke_memo",
          error: "Solana transaction does not contain a valid FTDP force-revoke SPL Memo instruction",
        };
      }
    } catch {
      return {
        ok: false,
        status: 502,
        code: "solana_rpc_unavailable",
        error: "Failed querying Solana RPC",
      };
    }
  }

  if (!rawMemo || typeof rawMemo !== "object" || Array.isArray(rawMemo)) {
    return { ok: false, status: 400, error: "memoPayload object or txSignature is required" };
  }

  const serializedLen = Buffer.byteLength(JSON.stringify(rawMemo), "utf8");
  if (serializedLen > FORCE_REVOKE_MEMO_MAX_BYTES) {
    return {
      ok: false,
      status: 400,
      code: "memo_too_large",
      error: `Force-revoke memo exceeds ${FORCE_REVOKE_MEMO_MAX_BYTES} bytes (${serializedLen}B)`,
    };
  }

  const p = rawMemo as Partial<ForceRevokeMemoPayload>;
  if (p.p !== "ftdp" || p.v !== 1 || p.t !== "revoke") {
    return {
      ok: false,
      status: 400,
      code: "invalid_memo_format",
      error: 'Invalid memo envelope: expected p="ftdp", v=1, t="revoke"',
    };
  }

  const u = typeof p.u === "string" ? p.u.trim() : "";
  const w = typeof p.w === "string" ? p.w.trim() : "";
  const ch = typeof p.ch === "string" ? p.ch.trim().toLowerCase() : "";
  const ts = typeof p.ts === "string" ? p.ts.trim() : "";
  const n = typeof p.n === "string" ? p.n.trim().toLowerCase() : "";
  const s = typeof p.s === "string" ? p.s.trim() : "";
  const c = typeof p.c === "string" && p.c.trim() ? p.c.trim().toLowerCase() : undefined;

  if (!u || !w || !ch || !ts || !n || !s) {
    return { ok: false, status: 400, code: "missing_fields", error: "All fields (u, w, ch, ts, n, s) are required" };
  }
  if (!UNION_ID_RE.test(u)) {
    return { ok: false, status: 400, code: "invalid_union_id", error: "u must be '*' or a valid alphanumeric unionId" };
  }
  if (!NONCE_RE.test(n)) {
    return { ok: false, status: 400, code: "invalid_nonce", error: "n must be 16-64 hex characters" };
  }
  if (!HEX32_RE.test(ch)) {
    return { ok: false, status: 400, code: "invalid_consent_hash", error: "ch must be a 32-byte 0x-prefixed hex hash" };
  }
  if (!ISO_UTC_RE.test(ts)) {
    return { ok: false, status: 400, code: "invalid_timestamp", error: "ts must be a valid UTC ISO-8601 timestamp" };
  }
  const tsMs = Date.parse(ts);
  const nowMs = nowSec * 1000;
  if (
    Number.isNaN(tsMs) ||
    new Date(tsMs).toISOString().slice(0, 19) !== ts.slice(0, 19) ||
    tsMs > nowMs + 5 * 60_000 ||
    tsMs < nowMs - 365 * 86_400_000
  ) {
    return { ok: false, status: 400, code: "invalid_timestamp", error: "ts is out of allowed time bounds" };
  }
  if (c) {
    if (c !== "mainnet-beta" && c !== "devnet" && c !== "testnet") {
      return { ok: false, status: 400, code: "invalid_cluster", error: "c must be mainnet-beta, devnet, or testnet" };
    }
    const configuredCluster = resolveConfiguredSolanaCluster();
    if (c !== configuredCluster) {
      return {
        ok: false,
        status: 400,
        code: "cluster_mismatch",
        error: `Force-revoke memo cluster "${c}" does not match configured cluster "${configuredCluster}"`,
      };
    }
  } else if (
    !isScanner &&
    ((process.env.NODE_ENV || "").toLowerCase() === "production" || Boolean(process.env.RAILWAY_ENVIRONMENT)) &&
    process.env.FTDP_REQUIRE_REVOKE_CLUSTER === "true"
  ) {
    return {
      ok: false,
      status: 400,
      code: "cluster_required",
      error: "Force-revoke memo field c (cluster) is required in production when FTDP_REQUIRE_REVOKE_CLUSTER=true",
    };
  }

  const ag = ensureAgenticState(store);
  if (u !== "*" && u !== "living-history-vault" && !ag.unionCatalog[u] && !store.state.unions[u]) {
    return { ok: false, status: 404, code: "union_not_found", error: `Unknown Data Union "${u}"` };
  }

  const signingMessage = formatForceRevokeSigningMessage({ u, w, ch, ts, n, c });
  const sigOk = verifySolanaEd25519Signature({
    pubkeyBase58: w,
    message: signingMessage,
    signatureBase58: s,
  });
  if (!sigOk) {
    return {
      ok: false,
      status: 401,
      code: "invalid_signature",
      error: "Invalid Solana Ed25519 signature on force-revoke memo payload",
    };
  }

  const userPubkeyHash = sha256HexPrefixed(`ftdp:revoke-pubkey:${w}`);
  if (!ag.forcedRevocations) ag.forcedRevocations = [];

  const existing = ag.forcedRevocations.find(
    (r) => r.userPubkeyHash === userPubkeyHash && r.nonce === n
  );
  if (existing) {
    if (isScanner) {
      let upgraded = false;
      if (existing.source !== "solana_l1_scanner") {
        existing.source = "solana_l1_scanner";
        upgraded = true;
      }
      if (verifiedTxSig && isValidBase58TxSignature(verifiedTxSig) && !existing.txSignature) {
        existing.txSignature = verifiedTxSig;
        upgraded = true;
      }
      if (upgraded) {
        revocationIndexGeneration += 1;
        store.persist();
      }
      return {
        ok: true,
        accepted: true,
        duplicate: !upgraded,
        revocation: existing,
        consentRevocationRoot: computeConsentRevocationRoot(ag.forcedRevocations),
        revokedCount: ag.forcedRevocations.length,
      };
    }
    return {
      ok: false,
      status: 409,
      code: "nonce_replayed",
      error: "Force-revoke nonce has already been ingested for this wallet",
    };
  }

  // Never silently evict finalized Solana L1 revocations or prior (userPubkeyHash, nonce) entries!
  // Cap API-ingested revocations tightly (per-wallet and global) and apply a high heap-protection ceiling for L1 scanner records.
  if (!isScanner) {
    let apiCount = 0;
    let walletApiCount = 0;
    for (const r of ag.forcedRevocations) {
      if (r.source === "api") {
        apiCount += 1;
        if (r.userPubkeyHash === userPubkeyHash) walletApiCount += 1;
      }
    }
    const maxPerWallet = 25;
    if (walletApiCount >= maxPerWallet) {
      return {
        ok: false,
        status: 429,
        code: "wallet_revocation_quota_exceeded",
        error: `Per-wallet API revocation quota (${maxPerWallet}) reached; broadcast directly on Solana L1`,
      };
    }
    if (apiCount >= MAX_STORED_FORCE_REVOCATIONS) {
      return {
        ok: false,
        status: 429,
        code: "revocation_capacity_reached",
        error: "API revocation buffer full; broadcast directly on Solana L1",
      };
    }
  } else if (ag.forcedRevocations.length >= MAX_TOTAL_FORCE_REVOCATIONS) {
    return {
      ok: false,
      status: 429,
      code: "revocation_capacity_reached",
      error: "Total force-revocation buffer reached heap protection limit",
    };
  }

  const revocation: StoredForceRevocation = {
    id: `rev_${crypto.randomBytes(8).toString("hex")}`,
    unionId: u,
    userPubkeyHash,
    consentHash: ch,
    timestampIso: ts,
    nonce: n,
    ...(verifiedTxSig && isValidBase58TxSignature(verifiedTxSig) ? { txSignature: verifiedTxSig } : {}),
    source: isScanner ? "solana_l1_scanner" : "api",
    ingestedAt: nowSec,
  };

  ag.forcedRevocations.push(revocation);
  revocationIndexGeneration += 1;
  store.persist();

  return {
    ok: true,
    accepted: true,
    revocation,
    consentRevocationRoot: computeConsentRevocationRoot(ag.forcedRevocations),
    revokedCount: ag.forcedRevocations.length,
  };
}

/**
 * Scans a public Solana inbox address for finalized SPL Memo v2 force-revoke transactions
 * so users can escape-hatch consent directly on Solana L1 even if a node operator ignores them.
 */
export async function scanSolanaForceRevokeInbox(params: {
  store: FtdpStore;
  inboxAddress: string;
  rpcUrl?: string;
  limit?: number;
  maxPages?: number;
  nowSec: number;
  fetchImpl?: typeof fetch;
}): Promise<{ scanned: number; ingested: number; skipped: number }> {
  const inbox = params.inboxAddress.trim();
  if (!inbox) return { scanned: 0, ingested: 0, skipped: 0 };
  const rpcUrl = resolveSolanaRpcUrl(process.env, params.rpcUrl);
  const doFetch = params.fetchImpl || fetch;
  const pageSize = Math.min(100, Math.max(1, params.limit || 50));
  const maxPages = Math.min(200, Math.max(1, params.maxPages || 100));

  const ag = ensureAgenticState(params.store);
  // Only count txs genuinely verified by the L1 scanner — never allow API payloads to censor pending L1 txs
  const knownTxs = new Set(
    (ag.forcedRevocations || [])
      .filter((r) => r.source === "solana_l1_scanner" && r.txSignature)
      .map((r) => r.txSignature as string)
  );
  const priorCursor =
    ag.forceRevokeInboxCursor?.inboxAddress === inbox
      ? ag.forceRevokeInboxCursor.lastProcessedSignature
      : "";

  let scanned = 0;
  let ingested = 0;
  let skipped = 0;
  let before: string | undefined;
  let newestSeenSig = "";
  let reachedDurableBoundary = false;
  let hadRpcFailure = false;

  for (let page = 0; page < maxPages; page++) {
    const queryOpts: Record<string, unknown> = { limit: pageSize, commitment: "finalized" };
    if (before) queryOpts.before = before;

    let sigRes: Response;
    let sigJson: {
      result?: Array<{ signature?: string; err?: unknown }>;
      error?: { code?: number; message?: string };
    } | null;
    try {
      const fetched = await fetchJsonWithCap<{
        result?: Array<{ signature?: string; err?: unknown }>;
        error?: { code?: number; message?: string };
      }>(
        doFetch,
        rpcUrl,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.timeout(10_000),
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "getSignaturesForAddress",
            params: [inbox, queryOpts],
          }),
        },
        MAX_SOLANA_RPC_BYTES,
        "Solana Force-Revoke inbox scan"
      );
      sigRes = fetched.res;
      sigJson = fetched.json;
    } catch {
      hadRpcFailure = true;
      break;
    }
    if (!sigRes.ok || sigJson?.error || !Array.isArray(sigJson?.result)) {
      hadRpcFailure = true;
      break;
    }
    const sigs = sigJson.result;
    if (sigs.length === 0) {
      reachedDurableBoundary = true;
      break;
    }
    if (!newestSeenSig && typeof sigs[0]?.signature === "string" && sigs[0].signature.trim()) {
      newestSeenSig = sigs[0].signature.trim();
    }

    for (const item of sigs) {
      const sig = typeof item?.signature === "string" ? item.signature.trim() : "";
      if (!sig) {
        skipped += 1;
        continue;
      }
      if (priorCursor && sig === priorCursor) {
        reachedDurableBoundary = true;
        break;
      }
      if (item.err !== null || knownTxs.has(sig) || seenNonRevokeTxs.has(sig)) {
        skipped += 1;
        continue;
      }
      scanned += 1;
      const res = await ingestForceRevoke({
        store: params.store,
        txSignature: sig,
        source: "solana_l1_scanner",
        rpcUrl,
        nowSec: params.nowSec,
        fetchImpl: doFetch,
      });
      if (res.ok && !res.duplicate) {
        ingested += 1;
        knownTxs.add(sig);
      } else {
        if (!res.ok && (res.code === "solana_rpc_unavailable" || res.code === "tx_not_found")) {
          hadRpcFailure = true;
          break;
        }
        if (!res.ok && res.code === "missing_revoke_memo") {
          rememberNonRevokeTx(sig);
        }
        skipped += 1;
      }
    }

    if (reachedDurableBoundary || hadRpcFailure) break;
    if (sigs.length < pageSize) {
      reachedDurableBoundary = true;
      break;
    }
    const lastSig = sigs[sigs.length - 1]?.signature;
    if (!lastSig || (priorCursor && lastSig === priorCursor)) {
      reachedDurableBoundary = true;
      break;
    }
    before = lastSig;
  }

  // Advance durable inbox cursor ONLY when every transaction down to the previous cursor/end was scanned without RPC gaps
  if (reachedDurableBoundary && !hadRpcFailure && newestSeenSig) {
    ag.forceRevokeInboxCursor = {
      inboxAddress: inbox,
      lastProcessedSignature: newestSeenSig,
      lastScannedAt: params.nowSec,
    };
    params.store.persist();
  }

  return { scanned, ingested, skipped };
}

export function extractHeliusWebhookSignatures(payload: unknown, maxSignatures = 100): string[] {
  const items = Array.isArray(payload)
    ? payload
    : payload && typeof payload === "object"
    ? [payload]
    : [];
  const unique = new Set<string>();
  const addIfValid = (raw: unknown) => {
    if (unique.size >= maxSignatures) return;
    if (typeof raw !== "string") return;
    const sig = raw.trim();
    if (isValidBase58TxSignature(sig)) unique.add(sig);
  };

  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    // Skip failed transactions from Enhanced or Raw Helius payloads
    if (rec.transactionError !== undefined && rec.transactionError !== null) continue;
    const meta = rec.meta && typeof rec.meta === "object" ? (rec.meta as Record<string, unknown>) : null;
    if (meta && meta.err !== undefined && meta.err !== null) continue;

    // Enhanced webhook shape: { signature: "..." }
    addIfValid(rec.signature);

    // Raw webhook shape: { transaction: { signatures: ["..."] } }
    const txObj = rec.transaction && typeof rec.transaction === "object" ? (rec.transaction as Record<string, unknown>) : null;
    if (Array.isArray(txObj?.signatures) && txObj.signatures.length > 0) {
      addIfValid(txObj.signatures[0]);
    }
    if (Array.isArray(rec.signatures) && rec.signatures.length > 0) {
      addIfValid(rec.signatures[0]);
    }
  }

  return Array.from(unique);
}

export class SolanaForceRevokeWorker {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  constructor(private readonly store: FtdpStore, private readonly inboxAddress: string) {}

  start(intervalMs = 300_000): void {
    this.stop();
    const tick = () => {
      if (this.running) return;
      this.running = true;
      void scanSolanaForceRevokeInbox({
        store: this.store,
        inboxAddress: this.inboxAddress,
        nowSec: Math.floor(Date.now() / 1000),
      })
        .then((res) => {
          if (res.ingested > 0) {
            console.log(
              JSON.stringify({
                level: "info",
                msg: "SolanaForceRevokeWorker ingested L1 consent revocations",
                ...res,
              })
            );
          }
        })
        .catch(() => {})
        .finally(() => {
          this.running = false;
        });
    };
    tick();
    this.timer = setInterval(tick, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
