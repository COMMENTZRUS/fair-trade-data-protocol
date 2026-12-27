import crypto from "crypto";
import {
  base58Decode,
  base58Encode,
  encodeCompactU16,
  isHex32,
  isValidArweaveTxId,
  isValidSolanaSignature,
} from "./encoding";

export const SOLANA_MEMO_PROGRAM_ID = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
export const SOLANA_MEMO_MAX_BYTES = 566;
export const SOLANA_LEGACY_TX_MAX_BYTES = 1232;
export const MAX_MEMO_EXTRA_ACCOUNTS = 20;
export const DEFAULT_SOLANA_MAINNET_RPC = "https://api.mainnet-beta.solana.com";
const MAX_RPC_RESPONSE_BYTES = 65_536;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const BIDI_ZERO_WIDTH_RE = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/;
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const RESERVED_MEMO_KEYS = new Set(["ar", "img", "vk", "rev", "u", "pii"]);
const ALLOWED_CLUSTERS = new Set(["mainnet-beta", "mainnet", "devnet", "testnet"]);

export const SOLANA_CAIP2_BY_CLUSTER: Record<string, string> = {
  "mainnet-beta": "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
  mainnet: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
  devnet: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
  testnet: "solana:4uhcVJyU9pJkvQyS88uRDiswHXSCkY3z",
};

const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

function assertSafeRpcUrl(rawUrl: string, allowInsecureHttp = false): string {
  const trimmed = rawUrl.trim();
  const parsed = new URL(trimmed);
  if (parsed.protocol !== "https:" && !(allowInsecureHttp && parsed.protocol === "http:")) {
    throw new Error(`Unsafe Solana RPC protocol "${parsed.protocol}" (https required)`);
  }
  return trimmed;
}

async function readBoundedText(res: Response, maxBytes: number): Promise<string> {
  const contentLength = res.headers.get("content-length");
  if (contentLength) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`Solana RPC response exceeds ${maxBytes} bytes`);
    }
  }
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(`Solana RPC response exceeds ${maxBytes} bytes`);
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString("utf8");
}

export function resolveSolanaCaip2(cluster: string): string {
  const key = cluster.trim().toLowerCase();
  const normalized = key === "mainnet" ? "mainnet-beta" : key;
  if (!Object.hasOwn(SOLANA_CAIP2_BY_CLUSTER, normalized)) {
    throw new Error(`Unsupported Solana cluster "${cluster}" (expected mainnet-beta, devnet, or testnet)`);
  }
  return SOLANA_CAIP2_BY_CLUSTER[normalized];
}

export function assertValidSolanaMemo(memo: string): Buffer {
  if (typeof memo !== "string" || CONTROL_CHAR_RE.test(memo) || LONE_SURROGATE_RE.test(memo)) {
    throw new Error("Solana SPL Memo payload contains forbidden control characters or lone surrogates");
  }
  const buf = Buffer.from(memo, "utf8");
  if (buf.byteLength === 0) {
    throw new Error("Solana SPL Memo payload cannot be empty");
  }
  if (buf.byteLength > SOLANA_MEMO_MAX_BYTES) {
    throw new Error(`Solana SPL Memo payload exceeds ${SOLANA_MEMO_MAX_BYTES} bytes (${buf.byteLength})`);
  }
  return buf;
}

export function buildSolscanTxUrl(signature: string, cluster = "mainnet-beta"): string {
  if (!isValidSolanaSignature(signature)) {
    throw new Error("Invalid Solana transaction signature for Solscan URL");
  }
  const norm = cluster.trim().toLowerCase();
  if (!ALLOWED_CLUSTERS.has(norm)) {
    throw new Error(`Unsupported Solana cluster "${cluster}" for Solscan URL`);
  }
  const suffix = norm === "mainnet-beta" || norm === "mainnet" ? "" : `?cluster=${encodeURIComponent(norm)}`;
  return `https://solscan.io/tx/${encodeURIComponent(signature)}${suffix}`;
}

export interface ParsedSolanaKeypair {
  address: string;
  pubkeyBytes: Buffer;
  privateKey: crypto.KeyObject;
}

export function parseSolanaEd25519Keypair(rawSecret: string): ParsedSolanaKeypair {
  const trimmed = rawSecret.trim();
  let secretBytes: Buffer;
  if (trimmed.startsWith("[")) {
    const arr = JSON.parse(trimmed) as unknown[];
    if (!Array.isArray(arr) || (arr.length !== 64 && arr.length !== 32)) {
      throw new Error("Solana JSON keypair must be a 32- or 64-byte array");
    }
    for (let i = 0; i < arr.length; i++) {
      const b = arr[i];
      if (typeof b !== "number" || !Number.isInteger(b) || b < 0 || b > 255) {
        throw new Error(`Solana JSON keypair byte at index ${i} must be an integer 0..255`);
      }
    }
    secretBytes = Buffer.from(arr as number[]);
  } else {
    secretBytes = base58Decode(trimmed);
    if (secretBytes.length !== 64 && secretBytes.length !== 32) {
      throw new Error("Solana base58 secret key must decode to 32 or 64 bytes");
    }
  }
  const seed = secretBytes.subarray(0, 32);
  const privateKey = crypto.createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]),
    format: "der",
    type: "pkcs8",
  });
  const pubSpki = crypto.createPublicKey(privateKey).export({ format: "der", type: "spki" }) as Buffer;
  const pubkeyBytes = Buffer.from(pubSpki.subarray(pubSpki.length - 32));
  if (secretBytes.length === 64 && !pubkeyBytes.equals(secretBytes.subarray(32, 64))) {
    throw new Error("Solana keypair public key bytes do not match Ed25519 private seed");
  }
  return {
    address: base58Encode(pubkeyBytes),
    pubkeyBytes,
    privateKey,
  };
}

function assertMemoTokenSafe(token: string, label: string, rejectPipe: boolean): void {
  if (CONTROL_CHAR_RE.test(token) || BIDI_ZERO_WIDTH_RE.test(token) || LONE_SURROGATE_RE.test(token)) {
    throw new Error(`Memo ${label} contains forbidden control, bidi, zero-width, or lone surrogate characters`);
  }
  if (token.includes("=")) {
    throw new Error(`Memo ${label} must not contain "="`);
  }
  if (rejectPipe && token.includes("|")) {
    throw new Error(`Memo ${label} must not contain "|"`);
  }
}

/**
 * Formats a compact <=566-byte epoch commitment memo suitable for SPL Memo Program v2.
 * Strictly blocks delimiter/field injection (`|`, `=`, control/bidi chars, lone surrogates),
 * reserves canonical keys (`ar`, `img`, `vk`, `rev`, `u`, `pii`), and rejects invalid `arweaveTxId` values.
 */
export function formatEpochMemo(params: {
  prefix: string;
  epochDigest: string;
  fields?: Record<string, string | number | undefined>;
  unionCount?: number;
  piiFields?: 0;
  imageId?: string;
  vkDigest?: string;
  revocationRoot?: string;
  arweaveTxId?: string;
}): string {
  const rawPrefix = params.prefix.trim();
  if (!rawPrefix) throw new Error("Memo prefix is required");
  const basePrefix = rawPrefix.endsWith("|") ? rawPrefix.slice(0, -1) : rawPrefix;
  if (!basePrefix) throw new Error("Memo prefix is required");
  assertMemoTokenSafe(basePrefix, "prefix", true);
  const digest = params.epochDigest.trim().toLowerCase();
  if (!isHex32(digest, true)) throw new Error("epochDigest must be a 32-byte 0x-prefixed hex digest");

  const parts: string[] = [`${basePrefix}|${digest}`];
  if (params.imageId !== undefined) {
    assertMemoTokenSafe(params.imageId, "imageId", true);
    const img = params.imageId.trim().toLowerCase();
    if (!isHex32(img, true)) {
      throw new Error("imageId must be a 32-byte 0x-prefixed hex digest");
    }
    parts.push(`img=${img}`);
  }
  if (params.vkDigest !== undefined) {
    assertMemoTokenSafe(params.vkDigest, "vkDigest", true);
    const vk = params.vkDigest.trim().toLowerCase();
    if (!isHex32(vk, true)) {
      throw new Error("vkDigest must be a 32-byte 0x-prefixed hex digest");
    }
    parts.push(`vk=${vk}`);
  }
  if (params.revocationRoot !== undefined) {
    assertMemoTokenSafe(params.revocationRoot, "revocationRoot", true);
    const rev = params.revocationRoot.trim().toLowerCase();
    if (!isHex32(rev, true)) {
      throw new Error("revocationRoot must be a 32-byte 0x-prefixed hex digest");
    }
    parts.push(`rev=${rev}`);
  }
  if (params.unionCount !== undefined) {
    if (!Number.isInteger(params.unionCount) || params.unionCount < 0) {
      throw new Error("Memo unionCount must be a non-negative integer");
    }
    parts.push(`u=${params.unionCount}`);
  }
  if (params.piiFields !== undefined) {
    if (params.piiFields !== 0) {
      throw new Error("Memo piiFields must be 0");
    }
    parts.push(`pii=0`);
  }
  if (params.fields) {
    for (const [key, value] of Object.entries(params.fields)) {
      if (value === undefined) continue;
      if (!key) throw new Error("Memo field key cannot be empty");
      assertMemoTokenSafe(key, `field key "${key}"`, true);
      if (RESERVED_MEMO_KEYS.has(key)) {
        throw new Error(`Memo field key "${key}" is reserved for canonical typed parameter`);
      }
      const strVal = String(value);
      assertMemoTokenSafe(strVal, `field value for "${key}"`, true);
      parts.push(`${key}=${strVal}`);
    }
  }
  if (params.arweaveTxId !== undefined) {
    if (!isValidArweaveTxId(params.arweaveTxId)) {
      throw new Error("Invalid arweaveTxId for Solana Memo (expected 43-char base64url)");
    }
    parts.push(`ar=${params.arweaveTxId}`);
  }
  const memo = parts.join("|");
  assertValidSolanaMemo(memo);
  return memo;
}

/**
 * Builds a legacy Solana Memo v2 message (signed by `signerPubkeyBytes`, optionally referencing extra read-only keys).
 */
export function buildSolanaMemoMessage(params: {
  signerPubkeyBytes: Buffer;
  memo: string;
  recentBlockhash: string;
  extraReadOnlyPubkeys?: Buffer[];
}): Buffer {
  if (params.signerPubkeyBytes.length !== 32) {
    throw new Error("signerPubkeyBytes must be 32 bytes");
  }
  const memoBytes = assertValidSolanaMemo(params.memo);
  const blockhashBytes = base58Decode(params.recentBlockhash);
  if (blockhashBytes.length !== 32) {
    throw new Error("recentBlockhash must decode to 32 bytes");
  }
  const memoProgramBytes = base58Decode(SOLANA_MEMO_PROGRAM_ID);
  const extras = params.extraReadOnlyPubkeys || [];
  if (extras.length > MAX_MEMO_EXTRA_ACCOUNTS) {
    throw new Error(`extraReadOnlyPubkeys count (${extras.length}) exceeds cap (${MAX_MEMO_EXTRA_ACCOUNTS})`);
  }

  const accountKeys: Buffer[] = [params.signerPubkeyBytes];
  const ixKeyIndices: number[] = [0];

  for (const extra of extras) {
    if (extra.length !== 32) throw new Error("extraReadOnlyPubkeys entries must be 32 bytes");
    if (extra.equals(memoProgramBytes)) continue;
    const existingIdx = accountKeys.findIndex((k) => k.equals(extra));
    if (existingIdx >= 0) {
      if (!ixKeyIndices.includes(existingIdx)) ixKeyIndices.push(existingIdx);
    } else {
      ixKeyIndices.push(accountKeys.length);
      accountKeys.push(extra);
    }
  }

  const memoProgramIdx = accountKeys.length;
  accountKeys.push(memoProgramBytes);

  const header = Buffer.from([1, 0, accountKeys.length - 1]);
  const instruction = Buffer.concat([
    Buffer.from([memoProgramIdx]),
    encodeCompactU16(ixKeyIndices.length),
    Buffer.from(ixKeyIndices),
    encodeCompactU16(memoBytes.length),
    memoBytes,
  ]);

  const message = Buffer.concat([
    header,
    encodeCompactU16(accountKeys.length),
    ...accountKeys,
    blockhashBytes,
    encodeCompactU16(1),
    instruction,
  ]);
  const wireTxLen = 1 + 64 + message.length;
  if (wireTxLen > SOLANA_LEGACY_TX_MAX_BYTES) {
    throw new Error(
      `Solana legacy Memo transaction (${wireTxLen} bytes) exceeds ${SOLANA_LEGACY_TX_MAX_BYTES}-byte MTU`
    );
  }
  return message;
}

export function buildSignedSolanaMemoTx(params: {
  signer: ParsedSolanaKeypair;
  memo: string;
  recentBlockhash: string;
  extraReadOnlyPubkeys?: Buffer[];
}): { rawTx: Buffer; txSignature: string } {
  const message = buildSolanaMemoMessage({
    signerPubkeyBytes: params.signer.pubkeyBytes,
    memo: params.memo,
    recentBlockhash: params.recentBlockhash,
    extraReadOnlyPubkeys: params.extraReadOnlyPubkeys,
  });
  const sig64 = crypto.sign(null, message, params.signer.privateKey);
  const rawTx = Buffer.concat([encodeCompactU16(1), sig64, message]);
  return { rawTx, txSignature: base58Encode(sig64) };
}

function redactRpcUrlForError(rawUrl: string): string {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    const safePath = parsed.pathname.replace(
      /\/(api[-_]?key|apikey|key|token)\/[^/]+/gi,
      "/$1/[REDACTED]"
    );
    return `${parsed.origin}${safePath}`;
  } catch {
    return trimmed
      .split("?")[0]
      .split("#")[0]
      .replace(/\/(api[-_]?key|apikey|key|token)\/[^/]+/gi, "/$1/[REDACTED]");
  }
}

function redactUrlsInError(text: string): string {
  return String(text || "")
    .replace(/https?:\/\/[^\s"'<>]+/gi, (match) => redactRpcUrlForError(match))
    .replace(/(api[-_]?key|apikey|token)=([^\s&"'<>]+)/gi, "$1=[REDACTED]");
}

export async function fetchSolanaLatestBlockhash(params: {
  rpcUrl?: string;
  commitment?: "processed" | "confirmed" | "finalized";
  allowInsecureHttp?: boolean;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<string> {
  const rpcUrl = assertSafeRpcUrl(params.rpcUrl || DEFAULT_SOLANA_MAINNET_RPC, params.allowInsecureHttp);
  const doFetch = params.fetchImpl || fetch;
  let res: Response;
  try {
    res = await doFetch(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(params.timeoutMs ?? 12_000),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getLatestBlockhash",
        params: [{ commitment: params.commitment || "confirmed" }],
      }),
    });
  } catch (err) {
    const msg = err instanceof Error ? redactUrlsInError(err.message) : redactUrlsInError(String(err));
    throw new Error(`Failed to fetch Solana blockhash (${redactRpcUrlForError(rpcUrl)}): ${msg}`);
  }
  const text = await readBoundedText(res, MAX_RPC_RESPONSE_BYTES);
  const json = (text ? (() => { try { return JSON.parse(text); } catch { return null; } })() : null) as {
    result?: { value?: { blockhash?: string } };
    error?: { message?: string };
  } | null;
  const blockhash = json?.result?.value?.blockhash;
  if (!res.ok || json?.error || !blockhash) {
    throw new Error(
      redactUrlsInError(json?.error?.message || `Failed to fetch Solana blockhash (HTTP ${res.status})`)
    );
  }
  return blockhash;
}

export async function broadcastSolanaRawTransaction(params: {
  rpcUrl?: string;
  rawTx: Buffer;
  skipPreflight?: boolean;
  preflightCommitment?: "processed" | "confirmed" | "finalized";
  allowInsecureHttp?: boolean;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<string> {
  const rpcUrl = assertSafeRpcUrl(params.rpcUrl || DEFAULT_SOLANA_MAINNET_RPC, params.allowInsecureHttp);
  if (params.rawTx.length > SOLANA_LEGACY_TX_MAX_BYTES) {
    throw new Error(`Solana raw transaction (${params.rawTx.length} bytes) exceeds ${SOLANA_LEGACY_TX_MAX_BYTES}-byte MTU`);
  }
  const doFetch = params.fetchImpl || fetch;
  let res: Response;
  try {
    res = await doFetch(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(params.timeoutMs ?? 15_000),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "sendTransaction",
        params: [
          params.rawTx.toString("base64"),
          {
            encoding: "base64",
            skipPreflight: params.skipPreflight ?? false,
            preflightCommitment: params.preflightCommitment || "confirmed",
          },
        ],
      }),
    });
  } catch (err) {
    const msg = err instanceof Error ? redactUrlsInError(err.message) : redactUrlsInError(String(err));
    throw new Error(`Solana sendTransaction failed (${redactRpcUrlForError(rpcUrl)}): ${msg}`);
  }
  const text = await readBoundedText(res, MAX_RPC_RESPONSE_BYTES);
  const json = (text ? (() => { try { return JSON.parse(text); } catch { return null; } })() : null) as {
    result?: string;
    error?: { message?: string };
  } | null;
  if (!res.ok || json?.error || typeof json?.result !== "string" || !json.result) {
    throw new Error(
      redactUrlsInError(json?.error?.message || `Solana sendTransaction failed (HTTP ${res.status})`)
    );
  }
  if (!isValidSolanaSignature(json.result)) {
    throw new Error("Solana sendTransaction returned an invalid transaction signature");
  }
  return json.result;
}
