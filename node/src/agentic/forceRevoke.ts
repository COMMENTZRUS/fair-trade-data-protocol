import crypto from "crypto";
import { FtdpStore } from "../store";
import { ensureAgenticState } from "./agenticStore";
import { base58Decode, DEFAULT_SOLANA_MAINNET_RPC, SOLANA_MEMO_PROGRAM_ID } from "./solanaAnchor";

export const FORCE_REVOKE_MEMO_MAX_BYTES = 566;
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export interface ForceRevokeMemoPayload {
  p: "ftdp";
  v: 1;
  t: "revoke";
  u: string; // unionId or "*" for global revoke
  w: string; // user Solana public key (Base58)
  ch: string; // consent hash (0x + 64 hex)
  ts: string; // ISO timestamp
  n: string; // unique nonce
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

export function formatForceRevokeSigningMessage(params: {
  u: string;
  w: string;
  ch: string;
  ts: string;
  n: string;
}): string {
  return `ftdp:revoke:v1|u=${params.u}|w=${params.w}|ch=${params.ch}|ts=${params.ts}|n=${params.n}`;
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
  const sorted = [...revocations]
    .map((r) => `${r.unionId}:${r.userPubkeyHash.toLowerCase()}:${r.consentHash.toLowerCase()}`)
    .sort();
  return sha256HexPrefixed(`ftdp:consent-revocation-root:v1:${sorted.join("|")}`);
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
  const u = (params.unionId || "*").trim().slice(0, 64) || "*";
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
  const ch = /^0x[0-9a-f]{64}$/.test(chRaw)
    ? chRaw
    : sha256HexPrefixed(`ftdp:consent:${u}:${w}`);
  const ts = new Date(params.nowSec * 1000).toISOString();
  const n = crypto.randomBytes(8).toString("hex");

  const memoTemplate = {
    p: "ftdp" as const,
    v: 1 as const,
    t: "revoke" as const,
    u,
    w,
    ch,
    ts,
    n,
    s: "" as const,
  };
  const signingMessage = formatForceRevokeSigningMessage({ u, w, ch, ts, n });
  // Base58-encoded 64-byte Ed25519 signature is at most 88 chars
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

function extractMemoJsonFromSolanaTx(txResult: Record<string, unknown>): ForceRevokeMemoPayload | null {
  const candidates: string[] = [];
  const meta = txResult.meta as { logMessages?: unknown } | undefined;
  if (Array.isArray(meta?.logMessages)) {
    for (const line of meta.logMessages) {
      if (typeof line === "string" && line.includes('"t":"revoke"')) {
        const start = line.indexOf("{");
        const end = line.lastIndexOf("}");
        if (start >= 0 && end > start) {
          candidates.push(line.slice(start, end + 1));
        }
      }
    }
  }
  const tx = txResult.transaction as { message?: { instructions?: unknown[] } } | undefined;
  if (Array.isArray(tx?.message?.instructions)) {
    for (const rawIx of tx.message.instructions) {
      const ix = rawIx as { program?: string; programId?: string; parsed?: unknown };
      if (
        (ix.program === "spl-memo" || ix.programId === SOLANA_MEMO_PROGRAM_ID) &&
        typeof ix.parsed === "string"
      ) {
        candidates.push(ix.parsed);
      }
    }
  }

  for (const raw of candidates) {
    try {
      const parsed = JSON.parse(raw) as Partial<ForceRevokeMemoPayload>;
      if (parsed && parsed.p === "ftdp" && parsed.v === 1 && parsed.t === "revoke") {
        return parsed as ForceRevokeMemoPayload;
      }
    } catch {
      // continue scanning other memo strings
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
  const txSignature = typeof params.txSignature === "string" ? params.txSignature.trim() : "";

  let rawMemo: unknown = params.memoPayload;
  if (!rawMemo && txSignature) {
    const rpcUrl = (params.rpcUrl || process.env.FTDP_SOLANA_RPC_URL || DEFAULT_SOLANA_MAINNET_RPC).trim();
    try {
      const res = await doFetch(rpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getTransaction",
          params: [
            txSignature,
            { encoding: "jsonParsed", commitment: "finalized", maxSupportedTransactionVersion: 0 },
          ],
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        result?: Record<string, unknown> | null;
      } | null;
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
      if (meta && meta.err !== null) {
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
          error: "Solana transaction does not contain a valid FTDP force-revoke SPL Memo payload",
        };
      }
    } catch (err) {
      return {
        ok: false,
        status: 502,
        error: err instanceof Error ? err.message : "Failed querying Solana RPC",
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
  const n = typeof p.n === "string" ? p.n.trim() : "";
  const s = typeof p.s === "string" ? p.s.trim() : "";

  if (!u || !w || !ch || !ts || !n || !s) {
    return { ok: false, status: 400, code: "missing_fields", error: "All fields (u, w, ch, ts, n, s) are required" };
  }
  if (!/^0x[0-9a-f]{64}$/.test(ch)) {
    return { ok: false, status: 400, code: "invalid_consent_hash", error: "ch must be a 32-byte 0x-prefixed hex hash" };
  }
  if (Number.isNaN(Date.parse(ts))) {
    return { ok: false, status: 400, code: "invalid_timestamp", error: "ts must be a valid ISO-8601 timestamp" };
  }

  const ag = ensureAgenticState(store);
  if (u !== "*" && !ag.unionCatalog[u] && !store.state.unions[u]) {
    return { ok: false, status: 404, code: "union_not_found", error: `Unknown Data Union "${u}"` };
  }

  const signingMessage = formatForceRevokeSigningMessage({ u, w, ch, ts, n });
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

  // Replay guard on (userPubkeyHash, nonce)
  const existing = ag.forcedRevocations.find(
    (r) => r.userPubkeyHash === userPubkeyHash && r.nonce === n
  );
  if (existing) {
    if (params.source === "solana_l1_scanner") {
      return {
        ok: true,
        accepted: true,
        duplicate: true,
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

  const revocation: StoredForceRevocation = {
    id: `rev_${crypto.randomBytes(8).toString("hex")}`,
    unionId: u,
    userPubkeyHash,
    consentHash: ch,
    timestampIso: ts,
    nonce: n,
    ...(txSignature ? { txSignature } : {}),
    source: params.source || "api",
    ingestedAt: nowSec,
  };

  ag.forcedRevocations.push(revocation);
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
  nowSec: number;
  fetchImpl?: typeof fetch;
}): Promise<{ scanned: number; ingested: number; skipped: number }> {
  const inbox = params.inboxAddress.trim();
  if (!inbox) return { scanned: 0, ingested: 0, skipped: 0 };
  const rpcUrl = (params.rpcUrl || process.env.FTDP_SOLANA_RPC_URL || DEFAULT_SOLANA_MAINNET_RPC).trim();
  const doFetch = params.fetchImpl || fetch;

  const sigRes = await doFetch(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "getSignaturesForAddress",
      params: [inbox, { limit: Math.min(50, Math.max(1, params.limit || 20)), commitment: "finalized" }],
    }),
  });
  const sigJson = (await sigRes.json().catch(() => null)) as {
    result?: Array<{ signature?: string; err?: unknown }>;
  } | null;
  const sigs = Array.isArray(sigJson?.result) ? sigJson.result : [];

  const ag = ensureAgenticState(params.store);
  const knownTxs = new Set(
    (ag.forcedRevocations || []).map((r) => r.txSignature).filter(Boolean) as string[]
  );

  let scanned = 0;
  let ingested = 0;
  let skipped = 0;

  for (const item of sigs) {
    if (!item?.signature || item.err !== null || knownTxs.has(item.signature)) {
      skipped += 1;
      continue;
    }
    scanned += 1;
    const res = await ingestForceRevoke({
      store: params.store,
      txSignature: item.signature,
      source: "solana_l1_scanner",
      rpcUrl,
      nowSec: params.nowSec,
      fetchImpl: doFetch,
    });
    if (res.ok && !res.duplicate) {
      ingested += 1;
    } else {
      skipped += 1;
    }
  }

  return { scanned, ingested, skipped };
}

export class SolanaForceRevokeWorker {
  private timer: NodeJS.Timeout | null = null;
  constructor(private readonly store: FtdpStore, private readonly inboxAddress: string) {}

  start(intervalMs = 300_000): void {
    this.stop();
    const tick = () => {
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
        .catch(() => {});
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
