import crypto from "crypto";
import { FtdpStore } from "../store";
import { ensureAgenticState, getMainnetProgramsMetadata } from "./agenticStore";
import { ArweaveAns104Signer, uploadPublicArtifactToArweave } from "./arweaveAnchor";
import { Groth16VerifyingKey } from "./risc0Verifier";

export const SOLANA_MEMO_PROGRAM_ID = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
export const SOLANA_EPOCH_MEMO_PREFIX = "ftdp:zk-epoch:v1|";
export const SOLANA_MEMO_MAX_BYTES = 566;
export const DEFAULT_SOLANA_MAINNET_RPC = "https://api.mainnet-beta.solana.com";
export const PRIVY_API_BASE_URL = "https://api.privy.io/v1";

export const SOLANA_CAIP2_BY_CLUSTER: Record<string, string> = {
  "mainnet-beta": "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
  mainnet: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
  devnet: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
  testnet: "solana:4uhcVJyU9pJkvQyS88uRDiswHXSCkY3z",
};

export type SolanaAnchorSignerMode = "privy-server-wallet" | "local-keypair" | "unconfigured";

export interface SolanaEpochAnchorRecord {
  txSignature: string;
  cluster: string;
  signerMode?: "privy-server-wallet" | "local-keypair";
  signerAddress?: string;
  memoProgramId: string;
  memo: string;
  networkDigest: string;
  pinnedImageId: string;
  groth16VkDigest: string;
  unionCount: number;
  piiFields: 0;
  arweaveTxId?: string;
  arweaveUrl?: string;
  revocationArweaveTxId?: string;
  revocationArweaveUrl?: string;
  consentRevocationRoot?: string;
  revokedCount?: number;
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
  arweaveDaEnabled: boolean;
  anchorMode: SolanaAnchorSignerMode;
  latestEpochAnchor: SolanaEpochAnchorRecord | null;
}

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_MAP = new Map<string, number>();
for (let i = 0; i < BASE58_ALPHABET.length; i++) {
  BASE58_MAP.set(BASE58_ALPHABET[i], i);
}

const cachedPrivyWalletAddresses = new Map<string, string>();

export function resolveSolanaCaip2(cluster: string): string {
  const key = cluster.trim().toLowerCase();
  return SOLANA_CAIP2_BY_CLUSTER[key] || SOLANA_CAIP2_BY_CLUSTER["mainnet-beta"];
}

export function isPrivyAnchorConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(
    (env.PRIVY_APP_ID || "").trim() &&
      (env.PRIVY_APP_SECRET || "").trim() &&
      (env.FTDP_PRIVY_ANCHOR_WALLET_ID || "").trim()
  );
}

export function resolveSolanaAnchorMode(env: NodeJS.ProcessEnv = process.env): SolanaAnchorSignerMode {
  if (isPrivyAnchorConfigured(env)) return "privy-server-wallet";
  if ((env.FTDP_SOLANA_ANCHOR_SECRET_KEY || "").trim()) return "local-keypair";
  return "unconfigured";
}

export function isSolanaAnchorConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return resolveSolanaAnchorMode(env) !== "unconfigured";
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
  arweaveTxId?: string;
}): string {
  const netShort = params.networkDigest.toLowerCase();
  const imgShort = params.pinnedImageId.toLowerCase().slice(0, 18); // 0x + 16 hex
  const vkShort = params.groth16VkDigest.toLowerCase().slice(0, 18);
  const arPart =
    params.arweaveTxId && /^[A-Za-z0-9_-]{32,64}$/.test(params.arweaveTxId.trim())
      ? `|ar=${params.arweaveTxId.trim()}`
      : "";
  const memo = `${SOLANA_EPOCH_MEMO_PREFIX}${netShort}|img=${imgShort}|vk=${vkShort}|u=${params.unionCount}|pii=0${arPart}`;
  if (Buffer.byteLength(memo, "utf8") > SOLANA_MEMO_MAX_BYTES) {
    throw new Error(`Solana epoch Memo exceeds ${SOLANA_MEMO_MAX_BYTES} bytes`);
  }
  return memo;
}

export function buildSolanaAnchorDescriptor(store: FtdpStore): SolanaAnchorDescriptor {
  const ag = ensureAgenticState(store);
  const progs = getMainnetProgramsMetadata();
  const cluster = (process.env.FTDP_SOLANA_CLUSTER || "mainnet-beta").trim();
  const anchorMode = resolveSolanaAnchorMode(process.env);
  return {
    cluster,
    adminUnionProgramId: progs.adminUnionMainnet,
    splUnionProgramId: progs.splUnionMainnet,
    splitterPda: progs.panoramaSplitterPdaMainnet,
    usdcMint: progs.usdcMintMainnet,
    memoProgramId: SOLANA_MEMO_PROGRAM_ID,
    memoPrefix: SOLANA_EPOCH_MEMO_PREFIX,
    autoAnchorConfigured: anchorMode !== "unconfigured",
    arweaveDaEnabled: isArweaveDaEnabled(process.env),
    anchorMode,
    latestEpochAnchor: ag.solanaEpochAnchor || null,
  };
}

/**
 * Builds the canonical legacy Solana SPL Memo message bytes for a payer public key.
 */
function buildSolanaMemoMessage(params: {
  payerPubkeyBytes: Buffer;
  recentBlockhash: string;
  memo: string;
}): Buffer {
  const memoProgramBytes = base58Decode(SOLANA_MEMO_PROGRAM_ID);
  const blockhashBytes = base58Decode(params.recentBlockhash);
  if (params.payerPubkeyBytes.length !== 32) {
    throw new Error("Invalid Solana payer public key length (expected 32 bytes)");
  }
  if (memoProgramBytes.length !== 32 || blockhashBytes.length !== 32) {
    throw new Error("Invalid Solana Memo program ID or recent blockhash");
  }
  const memoBytes = Buffer.from(params.memo, "utf8");

  // Legacy Message: header [1,0,1] + accountKeys [payer, memoProgram] + blockhash + 1 Memo instruction
  return Buffer.concat([
    Buffer.from([1, 0, 1]),
    encodeCompactU16(2),
    params.payerPubkeyBytes,
    memoProgramBytes,
    blockhashBytes,
    encodeCompactU16(1),
    Buffer.from([1]), // programIdIndex = 1 (SPL Memo program)
    encodeCompactU16(1),
    Buffer.from([0]), // account index 0 = payer signer
    encodeCompactU16(memoBytes.length),
    memoBytes,
  ]);
}

/**
 * Builds an unsigned serialized legacy Solana SPL Memo transaction (Base64) for Privy Server Wallets.
 */
export function buildUnsignedSolanaMemoTx(params: {
  payerPubkeyBase58: string;
  recentBlockhash: string;
  memo: string;
}): { serializedBase64: string; messageBytes: Buffer } {
  const payerPubkeyBytes = base58Decode(params.payerPubkeyBase58);
  const messageBytes = buildSolanaMemoMessage({
    payerPubkeyBytes,
    recentBlockhash: params.recentBlockhash,
    memo: params.memo,
  });
  const emptySig = Buffer.alloc(64, 0);
  const wireTx = Buffer.concat([encodeCompactU16(1), emptySig, messageBytes]);
  return {
    serializedBase64: wireTx.toString("base64"),
    messageBytes,
  };
}

export function isArweaveDaEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if ((env.FTDP_ARWEAVE_DA_ENABLED || "").trim().toLowerCase() === "false") return false;
  if ((env.FTDP_ARWEAVE_SOLANA_KEYPAIR || "").trim()) return true;
  if (isPrivyAnchorConfigured(env)) return true;
  return (
    (env.FTDP_ARWEAVE_DA_ENABLED || "").trim().toLowerCase() === "true" &&
    Boolean((env.FTDP_SOLANA_ANCHOR_SECRET_KEY || "").trim())
  );
}

/**
 * Parses a Solana Ed25519 keypair from JSON array (`[1,2,...,64]`), Base58, or 64-byte hex.
 */
export function parseAnchorKeypair(rawSecret: string): { privateKey: crypto.KeyObject; pubkeyBytes: Buffer } {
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
 * Builds and signs a legacy Solana SPL Memo transaction locally via Ed25519 keypair.
 */
export function buildSignedSolanaMemoTx(params: {
  secretKeyRaw: string;
  recentBlockhash: string;
  memo: string;
}): { serializedBase64: string; signatureBase58: string; signerPubkeyBase58: string } {
  const { privateKey, pubkeyBytes } = parseAnchorKeypair(params.secretKeyRaw);
  const message = buildSolanaMemoMessage({
    payerPubkeyBytes: pubkeyBytes,
    recentBlockhash: params.recentBlockhash,
    memo: params.memo,
  });

  const sig = crypto.sign(null, message, privateKey);
  const wireTx = Buffer.concat([encodeCompactU16(1), sig, message]);
  return {
    serializedBase64: wireTx.toString("base64"),
    signatureBase58: base58Encode(sig),
    signerPubkeyBase58: base58Encode(pubkeyBytes),
  };
}

function buildPrivyHeaders(appId: string, appSecret: string): Record<string, string> {
  const basic = Buffer.from(`${appId}:${appSecret}`, "utf8").toString("base64");
  return {
    Authorization: `Basic ${basic}`,
    "privy-app-id": appId,
    "Content-Type": "application/json",
  };
}

async function resolvePrivyAnchorWalletAddress(params: {
  appId: string;
  appSecret: string;
  walletId: string;
  doFetch: typeof fetch;
}): Promise<string> {
  const explicitAddr = (process.env.FTDP_PRIVY_ANCHOR_WALLET_ADDRESS || "").trim();
  if (explicitAddr) return explicitAddr;

  const cached = cachedPrivyWalletAddresses.get(params.walletId);
  if (cached) return cached;

  const res = await params.doFetch(
    `${PRIVY_API_BASE_URL}/wallets/${encodeURIComponent(params.walletId)}`,
    {
      method: "GET",
      headers: buildPrivyHeaders(params.appId, params.appSecret),
    }
  );
  const json = (await res.json().catch(() => null)) as { address?: string; error?: string; message?: string } | null;
  if (!res.ok || !json?.address) {
    throw new Error(
      `Privy GET /v1/wallets/${params.walletId} failed (${res.status}): ${json?.error || json?.message || "missing address"}`
    );
  }
  const addr = json.address.trim();
  if (base58Decode(addr).length !== 32) {
    throw new Error(`Privy wallet ${params.walletId} address is not a valid 32-byte Solana pubkey`);
  }
  cachedPrivyWalletAddresses.set(params.walletId, addr);
  return addr;
}

/**
 * Anchors the current proven Data Union `networkDigest` on Solana via SPL Memo.
 *
 * Supports two signer modes (Privy Server Wallet preferred — zero raw private key on Railway):
 *   1. Privy Server Wallet: `PRIVY_APP_ID` + `PRIVY_APP_SECRET` + `FTDP_PRIVY_ANCHOR_WALLET_ID`
 *      (optional: `FTDP_PRIVY_ANCHOR_WALLET_ADDRESS`, `FTDP_PRIVY_SPONSOR_GAS=true`)
 *   2. Self-hosted fallback: `FTDP_SOLANA_ANCHOR_SECRET_KEY` (Base58 / JSON array / hex)
 */
export async function publishSolanaEpochAnchor(params: {
  store: FtdpStore;
  networkDigest: string;
  pinnedImageId: string;
  groth16VkDigest: string;
  unionCount: number;
  nowSec: number;
  epochReceiptPayload?: Record<string, unknown>;
  revocationRootPayload?: Record<string, unknown>;
  consentRevocationRoot?: string;
  revokedCount?: number;
  upgradeMissingArweave?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<
  | { ok: true; skipped?: boolean; anchor: SolanaEpochAnchorRecord }
  | { ok: false; status: number; error: string }
> {
  const mode = resolveSolanaAnchorMode(process.env);
  if (mode === "unconfigured") {
    return {
      ok: false,
      status: 400,
      error:
        "Configure Privy Server Wallet (PRIVY_APP_ID + PRIVY_APP_SECRET + FTDP_PRIVY_ANCHOR_WALLET_ID) or FTDP_SOLANA_ANCHOR_SECRET_KEY",
    };
  }

  const ag = ensureAgenticState(params.store);
  const existingAnchor = ag.solanaEpochAnchor;
  const sameDigest =
    Boolean(existingAnchor) &&
    existingAnchor!.networkDigest.toLowerCase() === params.networkDigest.toLowerCase();
  const shouldUpgradeArweave =
    Boolean(params.upgradeMissingArweave) && isArweaveDaEnabled(process.env) && !existingAnchor?.arweaveTxId;

  if (sameDigest && !shouldUpgradeArweave) {
    return { ok: true, skipped: true, anchor: existingAnchor! };
  }

  const rpcUrl = (process.env.FTDP_SOLANA_RPC_URL || DEFAULT_SOLANA_MAINNET_RPC).trim();
  const cluster = (process.env.FTDP_SOLANA_CLUSTER || "mainnet-beta").trim();
  const doFetch = params.fetchImpl || fetch;

  // Step 1: Optionally upload public zero-PII epoch receipt (& revocation root) to permanent Arweave DA via ArDrive Turbo
  let arweaveTxId: string | undefined;
  let arweaveUrl: string | undefined;
  let revocationArweaveTxId: string | undefined;
  let revocationArweaveUrl: string | undefined;

  if (isArweaveDaEnabled(process.env)) {
    try {
      let arSigner: ArweaveAns104Signer | null = null;
      const explicitArKey = (process.env.FTDP_ARWEAVE_SOLANA_KEYPAIR || "").trim();
      if (explicitArKey) {
        const kp = parseAnchorKeypair(explicitArKey);
        arSigner = { mode: "local-keypair", ownerPubkeyBytes: kp.pubkeyBytes, privateKey: kp.privateKey };
      } else if (isPrivyAnchorConfigured(process.env)) {
        const appId = (process.env.PRIVY_APP_ID || "").trim();
        const appSecret = (process.env.PRIVY_APP_SECRET || "").trim();
        const walletId = (process.env.FTDP_PRIVY_ANCHOR_WALLET_ID || "").trim();
        const addr = await resolvePrivyAnchorWalletAddress({ appId, appSecret, walletId, doFetch });
        arSigner = {
          mode: "privy-server-wallet",
          ownerPubkeyBytes: base58Decode(addr),
          signMessage: async (messageBytes: Buffer) => {
            const signRes = await doFetch(
              `${PRIVY_API_BASE_URL}/wallets/${encodeURIComponent(walletId)}/rpc`,
              {
                method: "POST",
                headers: buildPrivyHeaders(appId, appSecret),
                body: JSON.stringify({
                  method: "signMessage",
                  params: {
                    message: messageBytes.toString("base64"),
                    encoding: "base64",
                  },
                }),
              }
            );
            const signJson = (await signRes.json().catch(() => null)) as {
              data?: { signature?: string };
              error?: string;
              message?: string;
            } | null;
            if (!signRes.ok || !signJson?.data?.signature) {
              throw new Error(
                `Privy signMessage failed (${signRes.status}): ${signJson?.error || signJson?.message || "missing signature"}`
              );
            }
            return Buffer.from(signJson.data.signature, "base64");
          },
        };
      } else if ((process.env.FTDP_SOLANA_ANCHOR_SECRET_KEY || "").trim()) {
        const kp = parseAnchorKeypair((process.env.FTDP_SOLANA_ANCHOR_SECRET_KEY || "").trim());
        arSigner = { mode: "local-keypair", ownerPubkeyBytes: kp.pubkeyBytes, privateKey: kp.privateKey };
      }

      if (arSigner) {
        const epochPayload: Record<string, unknown> = params.epochReceiptPayload || {
          schema: "ftdp-union-epoch-receipt.v1",
          networkDigest: params.networkDigest,
          pinnedImageId: params.pinnedImageId,
          groth16VkDigest: params.groth16VkDigest,
          unionCount: params.unionCount,
          consentRevocationRoot: params.consentRevocationRoot,
          revokedCount: params.revokedCount ?? 0,
          piiFields: 0,
          timestamp: params.nowSec,
        };
        const uploadedEpoch = await uploadPublicArtifactToArweave({
          schema: "ftdp-union-epoch-receipt.v1",
          payload: epochPayload,
          networkDigest: params.networkDigest,
          signer: arSigner,
          nowSec: params.nowSec,
          fetchImpl: doFetch,
        });
        if (uploadedEpoch) {
          arweaveTxId = uploadedEpoch.txId;
          arweaveUrl = uploadedEpoch.arweaveUrl;
        }

        if (params.revocationRootPayload && (params.revokedCount || 0) > 0) {
          const uploadedRev = await uploadPublicArtifactToArweave({
            schema: "ftdp-consent-revocation-root.v1",
            payload: params.revocationRootPayload,
            networkDigest: params.networkDigest,
            signer: arSigner,
            nowSec: params.nowSec,
            fetchImpl: doFetch,
          });
          if (uploadedRev) {
            revocationArweaveTxId = uploadedRev.txId;
            revocationArweaveUrl = uploadedRev.arweaveUrl;
          }
        }
      }
    } catch (err) {
      console.warn(
        JSON.stringify({
          level: "warn",
          msg: "Arweave DA pre-upload skipped (continuing with Solana anchor)",
          error: err instanceof Error ? err.message : String(err),
        })
      );
    }
  }

  // Never spend SOL re-anchoring an unchanged digest if Arweave upgrade didn't yield a txId
  if (sameDigest && shouldUpgradeArweave && !arweaveTxId) {
    return { ok: true, skipped: true, anchor: existingAnchor! };
  }

  const memo = formatSolanaEpochMemo({
    networkDigest: params.networkDigest,
    pinnedImageId: params.pinnedImageId,
    groth16VkDigest: params.groth16VkDigest,
    unionCount: params.unionCount,
    arweaveTxId,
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

    let txSignature = "";
    let signerAddress = "";

    if (mode === "privy-server-wallet") {
      const appId = (process.env.PRIVY_APP_ID || "").trim();
      const appSecret = (process.env.PRIVY_APP_SECRET || "").trim();
      const walletId = (process.env.FTDP_PRIVY_ANCHOR_WALLET_ID || "").trim();
      const sponsorGas = (process.env.FTDP_PRIVY_SPONSOR_GAS || "").trim().toLowerCase() === "true";

      signerAddress = await resolvePrivyAnchorWalletAddress({
        appId,
        appSecret,
        walletId,
        doFetch,
      });

      const unsigned = buildUnsignedSolanaMemoTx({
        payerPubkeyBase58: signerAddress,
        recentBlockhash,
        memo,
      });

      const rpcBody: Record<string, unknown> = {
        method: "signAndSendTransaction",
        caip2: resolveSolanaCaip2(cluster),
        params: {
          transaction: unsigned.serializedBase64,
          encoding: "base64",
        },
      };
      if (sponsorGas) {
        rpcBody.sponsor = true;
      }

      const privyRes = await doFetch(
        `${PRIVY_API_BASE_URL}/wallets/${encodeURIComponent(walletId)}/rpc`,
        {
          method: "POST",
          headers: buildPrivyHeaders(appId, appSecret),
          body: JSON.stringify(rpcBody),
        }
      );
      const privyJson = (await privyRes.json().catch(() => null)) as {
        data?: { hash?: string; signature?: string; transaction_id?: string };
        error?: string;
        message?: string;
      } | null;

      txSignature = privyJson?.data?.hash || privyJson?.data?.signature || "";
      if (!privyRes.ok || !txSignature) {
        return {
          ok: false,
          status: 502,
          error: `Privy signAndSendTransaction failed (${privyRes.status}): ${privyJson?.error || privyJson?.message || "no tx hash"}`,
        };
      }
    } else {
      const secretKeyRaw = (process.env.FTDP_SOLANA_ANCHOR_SECRET_KEY || "").trim();
      const signed = buildSignedSolanaMemoTx({
        secretKeyRaw,
        recentBlockhash,
        memo,
      });
      signerAddress = signed.signerPubkeyBase58;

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
      txSignature = sendJson?.result || "";
      if (!txSignature) {
        return {
          ok: false,
          status: 502,
          error: `Solana sendTransaction failed: ${sendJson?.error?.message || sendRes.status}`,
        };
      }
    }

    const explorerSuffix = cluster === "mainnet-beta" ? "" : `?cluster=${encodeURIComponent(cluster)}`;
    const anchor: SolanaEpochAnchorRecord = {
      txSignature,
      cluster,
      signerMode: mode,
      signerAddress,
      memoProgramId: SOLANA_MEMO_PROGRAM_ID,
      memo,
      networkDigest: params.networkDigest,
      pinnedImageId: params.pinnedImageId,
      groth16VkDigest: params.groth16VkDigest,
      unionCount: params.unionCount,
      piiFields: 0,
      ...(arweaveTxId ? { arweaveTxId, arweaveUrl } : {}),
      ...(revocationArweaveTxId ? { revocationArweaveTxId, revocationArweaveUrl } : {}),
      ...(params.consentRevocationRoot ? { consentRevocationRoot: params.consentRevocationRoot } : {}),
      ...(params.revokedCount !== undefined ? { revokedCount: params.revokedCount } : {}),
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
