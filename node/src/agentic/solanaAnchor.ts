import crypto from "crypto";
import { FtdpStore } from "../store";
import { ensureAgenticState, getMainnetProgramsMetadata } from "./agenticStore";
import { Groth16VerifyingKey } from "./risc0Verifier";

export const SOLANA_MEMO_PROGRAM_ID = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
export const SOLANA_EPOCH_MEMO_PREFIX = "ftdp:zk-epoch:v1|";
export const DEFAULT_SOLANA_MAINNET_RPC = "https://api.mainnet-beta.solana.com";

export interface SolanaEpochAnchorRecord {
  txSignature: string;
  cluster: string;
  memoProgramId: string;
  memo: string;
  networkDigest: string;
  pinnedImageId: string;
  groth16VkDigest: string;
  unionCount: number;
  piiFields: 0;
  slot?: number;
  anchoredAt: number;
  explorerUrl: string;
}

export interface SolanaAnchorDescriptor {
  cluster: string;
  adminUnionProgramId: string;
  splUnionProgramId: string;
  splitterPda: string;
  usdcMint: string;
  memoProgramId: string;
  memoPrefix: string;
  autoAnchorConfigured: boolean;
  latestEpochAnchor: SolanaEpochAnchorRecord | null;
}

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_MAP = new Map<string, number>();
for (let i = 0; i < BASE58_ALPHABET.length; i++) {
  BASE58_MAP.set(BASE58_ALPHABET[i], i);
}

export function base58Decode(input: string): Buffer {
  const s = input.trim();
  if (!s) throw new Error("Empty Base58 input");
  let leadingZeros = 0;
  while (leadingZeros < s.length && s[leadingZeros] === "1") leadingZeros++;
  if (leadingZeros === s.length) return Buffer.alloc(leadingZeros, 0);
  const bytes: number[] = [];
  for (let i = leadingZeros; i < s.length; i++) {
    const val = BASE58_MAP.get(s[i]);
    if (val === undefined) throw new Error(`Invalid Base58 character "${s[i]}"`);
    let carry = val;
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  const out = Buffer.alloc(leadingZeros + bytes.length, 0);
  for (let i = 0; i < bytes.length; i++) {
    out[leadingZeros + i] = bytes[bytes.length - 1 - i];
  }
  return out;
}

export function base58Encode(buf: Uint8Array): string {
  let leadingZeros = 0;
  while (leadingZeros < buf.length && buf[leadingZeros] === 0) leadingZeros++;
  const digits: number[] = [0];
  for (let i = leadingZeros; i < buf.length; i++) {
    let carry = buf[i];
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }
  let res = "1".repeat(leadingZeros);
  for (let i = digits.length - 1; i >= 0; i--) {
    res += BASE58_ALPHABET[digits[i]];
  }
  return res;
}

function encodeCompactU16(val: number): Buffer {
  const out: number[] = [];
  let rem = val;
  while (true) {
    let elem = rem & 0x7f;
    rem >>= 7;
    if (rem === 0) {
      out.push(elem);
      break;
    }
    elem |= 0x80;
    out.push(elem);
  }
  return Buffer.from(out);
}

/**
 * Deterministic SHA-256 fingerprint of the canonical BLS12-381 Groth16 Verifying Key.
 * Pinned identically in both `ftdp-node` and the Living History App browser extension.
 */
export function computeVerifyingKeyDigest(vk: Groth16VerifyingKey): string {
  const canonical = JSON.stringify({
    curve: vk.curve || "bls12-381",
    alpha: [vk.alpha.x.toLowerCase(), vk.alpha.y.toLowerCase()],
    beta: [
      vk.beta.x.map((s) => s.toLowerCase()),
      vk.beta.y.map((s) => s.toLowerCase()),
    ],
    gamma: [
      vk.gamma.x.map((s) => s.toLowerCase()),
      vk.gamma.y.map((s) => s.toLowerCase()),
    ],
    delta: [
      vk.delta.x.map((s) => s.toLowerCase()),
      vk.delta.y.map((s) => s.toLowerCase()),
    ],
    ic: vk.ic.map((pt) => [pt.x.toLowerCase(), pt.y.toLowerCase()]),
  });
  return `0x${crypto.createHash("sha256").update(canonical, "utf8").digest("hex")}`;
}

export function formatSolanaEpochMemo(params: {
  networkDigest: string;
  pinnedImageId: string;
  groth16VkDigest: string;
  unionCount: number;
}): string {
  const netShort = params.networkDigest.toLowerCase();
  const imgShort = params.pinnedImageId.toLowerCase().slice(0, 18); // 0x + 16 hex
  const vkShort = params.groth16VkDigest.toLowerCase().slice(0, 18);
  return `${SOLANA_EPOCH_MEMO_PREFIX}${netShort}|img=${imgShort}|vk=${vkShort}|u=${params.unionCount}|pii=0`;
}

export function buildSolanaAnchorDescriptor(store: FtdpStore): SolanaAnchorDescriptor {
  const ag = ensureAgenticState(store);
  const progs = getMainnetProgramsMetadata();
  const cluster = (process.env.FTDP_SOLANA_CLUSTER || "mainnet-beta").trim();
  return {
    cluster,
    adminUnionProgramId: progs.adminUnionMainnet,
    splUnionProgramId: progs.splUnionMainnet,
    splitterPda: progs.panoramaSplitterPdaMainnet,
    usdcMint: progs.usdcMintMainnet,
    memoProgramId: SOLANA_MEMO_PROGRAM_ID,
    memoPrefix: SOLANA_EPOCH_MEMO_PREFIX,
    autoAnchorConfigured: Boolean((process.env.FTDP_SOLANA_ANCHOR_SECRET_KEY || "").trim()),
    latestEpochAnchor: ag.solanaEpochAnchor || null,
  };
}

/**
 * Parses a Solana Ed25519 keypair from JSON array (`[1,2,...,64]`), Base58, or 64-byte hex.
 */
function parseAnchorKeypair(rawSecret: string): { privateKey: crypto.KeyObject; pubkeyBytes: Buffer } {
  const trimmed = rawSecret.trim();
  let rawBytes: Buffer;
  if (trimmed.startsWith("[")) {
    const arr = JSON.parse(trimmed) as number[];
    if (!Array.isArray(arr) || (arr.length !== 64 && arr.length !== 32)) {
      throw new Error("FTDP_SOLANA_ANCHOR_SECRET_KEY JSON array must be 32 or 64 bytes");
    }
    rawBytes = Buffer.from(arr);
  } else if (/^(?:0x)?[0-9a-fA-F]{64,128}$/.test(trimmed)) {
    rawBytes = Buffer.from(trimmed.replace(/^0x/i, ""), "hex");
  } else {
    rawBytes = base58Decode(trimmed);
  }
  const seed32 = rawBytes.subarray(0, 32);
  if (seed32.length !== 32) {
    throw new Error("Solana Ed25519 seed must be 32 bytes");
  }
  // PKCS#8 DER prefix for raw 32-byte Ed25519 private key: 302e020100300506032b657004220420
  const pkcs8Prefix = Buffer.from("302e020100300506032b657004220420", "hex");
  const privateKey = crypto.createPrivateKey({
    key: Buffer.concat([pkcs8Prefix, seed32]),
    format: "der",
    type: "pkcs8",
  });
  const spki = crypto.createPublicKey(privateKey).export({ format: "der", type: "spki" }) as Buffer;
  const pubkeyBytes = spki.subarray(spki.length - 32);
  return { privateKey, pubkeyBytes };
}

/**
 * Builds and signs a legacy Solana SPL Memo transaction committing an FTDP ZK epoch digest on-chain.
 */
export function buildSignedSolanaMemoTx(params: {
  secretKeyRaw: string;
  recentBlockhash: string;
  memo: string;
}): { serializedBase64: string; signatureBase58: string; signerPubkeyBase58: string } {
  const { privateKey, pubkeyBytes } = parseAnchorKeypair(params.secretKeyRaw);
  const memoProgramBytes = base58Decode(SOLANA_MEMO_PROGRAM_ID);
  const blockhashBytes = base58Decode(params.recentBlockhash);
  if (memoProgramBytes.length !== 32 || blockhashBytes.length !== 32) {
    throw new Error("Invalid Solana Memo program ID or recent blockhash");
  }
  const memoBytes = Buffer.from(params.memo, "utf8");

  // Message: header [1,0,1] + accountKeys [payer, memoProgram] + blockhash + 1 instruction
  const message = Buffer.concat([
    Buffer.from([1, 0, 1]),
    encodeCompactU16(2),
    pubkeyBytes,
    memoProgramBytes,
    blockhashBytes,
    encodeCompactU16(1),
    Buffer.from([1]), // programIdIndex = 1 (Memo program)
    encodeCompactU16(1),
    Buffer.from([0]), // account index 0 = payer signer
    encodeCompactU16(memoBytes.length),
    memoBytes,
  ]);

  const sig = crypto.sign(null, message, privateKey);
  const wireTx = Buffer.concat([encodeCompactU16(1), sig, message]);
  return {
    serializedBase64: wireTx.toString("base64"),
    signatureBase58: base58Encode(sig),
    signerPubkeyBase58: base58Encode(pubkeyBytes),
  };
}

/**
 * Anchors the current proven Data Union `networkDigest` on Solana Mainnet-Beta via SPL Memo.
 * Uses `FTDP_SOLANA_ANCHOR_SECRET_KEY` (and optional `FTDP_SOLANA_RPC_URL`).
 */
export async function publishSolanaEpochAnchor(params: {
  store: FtdpStore;
  networkDigest: string;
  pinnedImageId: string;
  groth16VkDigest: string;
  unionCount: number;
  nowSec: number;
  fetchImpl?: typeof fetch;
}): Promise<
  | { ok: true; skipped?: boolean; anchor: SolanaEpochAnchorRecord }
  | { ok: false; status: number; error: string }
> {
  const secretKeyRaw = (process.env.FTDP_SOLANA_ANCHOR_SECRET_KEY || "").trim();
  if (!secretKeyRaw) {
    return {
      ok: false,
      status: 400,
      error: "FTDP_SOLANA_ANCHOR_SECRET_KEY is not configured on ftdp-node",
    };
  }

  const ag = ensureAgenticState(params.store);
  if (
    ag.solanaEpochAnchor &&
    ag.solanaEpochAnchor.networkDigest.toLowerCase() === params.networkDigest.toLowerCase()
  ) {
    return { ok: true, skipped: true, anchor: ag.solanaEpochAnchor };
  }

  const rpcUrl = (process.env.FTDP_SOLANA_RPC_URL || DEFAULT_SOLANA_MAINNET_RPC).trim();
  const cluster = (process.env.FTDP_SOLANA_CLUSTER || "mainnet-beta").trim();
  const doFetch = params.fetchImpl || fetch;

  const memo = formatSolanaEpochMemo({
    networkDigest: params.networkDigest,
    pinnedImageId: params.pinnedImageId,
    groth16VkDigest: params.groth16VkDigest,
    unionCount: params.unionCount,
  });

  try {
    const bhRes = await doFetch(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getLatestBlockhash",
        params: [{ commitment: "finalized" }],
      }),
    });
    const bhJson = (await bhRes.json()) as {
      result?: { context?: { slot?: number }; value?: { blockhash?: string } };
      error?: { message?: string };
    };
    const recentBlockhash = bhJson?.result?.value?.blockhash;
    if (!recentBlockhash) {
      return {
        ok: false,
        status: 502,
        error: `Solana getLatestBlockhash failed: ${bhJson?.error?.message || bhRes.status}`,
      };
    }

    const signed = buildSignedSolanaMemoTx({
      secretKeyRaw,
      recentBlockhash,
      memo,
    });

    const sendRes = await doFetch(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "sendTransaction",
        params: [signed.serializedBase64, { encoding: "base64", preflightCommitment: "confirmed" }],
      }),
    });
    const sendJson = (await sendRes.json()) as {
      result?: string;
      error?: { message?: string };
    };
    const txSignature = sendJson?.result;
    if (!txSignature) {
      return {
        ok: false,
        status: 502,
        error: `Solana sendTransaction failed: ${sendJson?.error?.message || sendRes.status}`,
      };
    }

    const explorerSuffix = cluster === "mainnet-beta" ? "" : `?cluster=${encodeURIComponent(cluster)}`;
    const anchor: SolanaEpochAnchorRecord = {
      txSignature,
      cluster,
      memoProgramId: SOLANA_MEMO_PROGRAM_ID,
      memo,
      networkDigest: params.networkDigest,
      pinnedImageId: params.pinnedImageId,
      groth16VkDigest: params.groth16VkDigest,
      unionCount: params.unionCount,
      piiFields: 0,
      slot: bhJson?.result?.context?.slot,
      anchoredAt: params.nowSec,
      explorerUrl: `https://solscan.io/tx/${txSignature}${explorerSuffix}`,
    };

    ag.solanaEpochAnchor = anchor;
    params.store.persist();
    return { ok: true, anchor };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      error: err instanceof Error ? err.message : "Solana epoch anchor failed",
    };
  }
}
