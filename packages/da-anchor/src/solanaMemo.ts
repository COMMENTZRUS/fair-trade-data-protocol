import crypto from "crypto";
import { base58Decode, base58Encode, encodeCompactU16, isHex32, isValidArweaveTxId } from "./encoding";

export const SOLANA_MEMO_PROGRAM_ID = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
export const SOLANA_MEMO_MAX_BYTES = 566;
export const DEFAULT_SOLANA_MAINNET_RPC = "https://api.mainnet-beta.solana.com";

export const SOLANA_CAIP2_BY_CLUSTER: Record<string, string> = {
  "mainnet-beta": "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
  mainnet: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
  devnet: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
  testnet: "solana:4uhcVJyU9pJkvQyS88uRDiswHXSCkY3z",
};

const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

export function resolveSolanaCaip2(cluster: string): string {
  const key = cluster.trim().toLowerCase();
  const normalized = key === "mainnet" ? "mainnet-beta" : key;
  const match = SOLANA_CAIP2_BY_CLUSTER[normalized];
  if (!match) {
    throw new Error(`Unsupported Solana cluster "${cluster}" (expected mainnet-beta, devnet, or testnet)`);
  }
  return match;
}

export function assertValidSolanaMemo(memo: string): Buffer {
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
  const norm = cluster.trim().toLowerCase();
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
    const arr = JSON.parse(trimmed) as number[];
    if (!Array.isArray(arr) || (arr.length !== 64 && arr.length !== 32)) {
      throw new Error("Solana JSON keypair must be a 32- or 64-byte array");
    }
    secretBytes = Buffer.from(arr);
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

/**
 * Formats a compact <=566-byte epoch commitment memo suitable for SPL Memo Program v2.
 */
export function formatEpochMemo(params: {
  prefix: string;
  epochDigest: string;
  fields?: Record<string, string | number | undefined>;
  arweaveTxId?: string;
}): string {
  const prefix = params.prefix.trim();
  if (!prefix) throw new Error("Memo prefix is required");
  const digest = params.epochDigest.trim().toLowerCase();
  if (!isHex32(digest, true)) throw new Error("epochDigest must be a 32-byte 0x-prefixed hex digest");

  const parts: string[] = [`${prefix}${digest}`];
  if (params.fields) {
    for (const [key, value] of Object.entries(params.fields)) {
      if (value === undefined) continue;
      parts.push(`${key}=${String(value)}`);
    }
  }
  if (params.arweaveTxId && isValidArweaveTxId(params.arweaveTxId)) {
    parts.push(`ar=${params.arweaveTxId.trim()}`);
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

  const accountKeys: Buffer[] = [params.signerPubkeyBytes];
  const ixKeyIndices: number[] = [0];

  for (const extra of params.extraReadOnlyPubkeys || []) {
    if (extra.length !== 32) throw new Error("extraReadOnlyPubkeys entries must be 32 bytes");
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

  return Buffer.concat([
    header,
    encodeCompactU16(accountKeys.length),
    ...accountKeys,
    blockhashBytes,
    encodeCompactU16(1),
    instruction,
  ]);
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

export async function fetchSolanaLatestBlockhash(params: {
  rpcUrl?: string;
  commitment?: "processed" | "confirmed" | "finalized";
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<string> {
  const rpcUrl = (params.rpcUrl || DEFAULT_SOLANA_MAINNET_RPC).trim();
  const doFetch = params.fetchImpl || fetch;
  const res = await doFetch(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(params.timeoutMs ?? 12_000),
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "getLatestBlockhash",
      params: [{ commitment: params.commitment || "confirmed" }],
    }),
  });
  const json = (await res.json().catch(() => null)) as {
    result?: { value?: { blockhash?: string } };
    error?: { message?: string };
  } | null;
  const blockhash = json?.result?.value?.blockhash;
  if (!res.ok || !blockhash) {
    throw new Error(json?.error?.message || `Failed to fetch Solana blockhash (HTTP ${res.status})`);
  }
  return blockhash;
}

export async function broadcastSolanaRawTransaction(params: {
  rpcUrl?: string;
  rawTx: Buffer;
  skipPreflight?: boolean;
  preflightCommitment?: "processed" | "confirmed" | "finalized";
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<string> {
  const rpcUrl = (params.rpcUrl || DEFAULT_SOLANA_MAINNET_RPC).trim();
  const doFetch = params.fetchImpl || fetch;
  const res = await doFetch(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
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
  const json = (await res.json().catch(() => null)) as {
    result?: string;
    error?: { message?: string };
  } | null;
  if (!res.ok || typeof json?.result !== "string" || !json.result) {
    throw new Error(json?.error?.message || `Solana sendTransaction failed (HTTP ${res.status})`);
  }
  return json.result;
}
