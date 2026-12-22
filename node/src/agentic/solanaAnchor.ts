import crypto from "crypto";
import { DataUnionRecord, SolanaDataUnionClient, SolanaShareUpdate, SolanaTransactionInstruction } from "@ftdp/sdk";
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

const cachedPrivyWalletAddresses = new Map<string, { address: string; expiresAtMs: number }>();
const pendingArweaveUploads = new Map<
  string,
  { arweaveTxId?: string; arweaveUrl?: string; revocationArweaveTxId?: string; revocationArweaveUrl?: string }
>();
let inFlightAnchorPromise: Promise<
  { ok: true; skipped?: boolean; anchor: SolanaEpochAnchorRecord } | { ok: false; status: number; error: string }
> | null = null;
let anchorDailyCounter = { dayKey: "", count: 0 };
let lastAnchorBroadcastMs = 0;

const HEX32_RE = /^0x[0-9a-f]{64}$/i;
const ARWEAVE_TX_ID_RE = /^[A-Za-z0-9_-]{43}$/;
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export function resolveSolanaCaip2(cluster: string): string {
  const key = cluster.trim().toLowerCase();
  const normalized = key === "mainnet" ? "mainnet-beta" : key;
  const match = SOLANA_CAIP2_BY_CLUSTER[normalized];
  if (!match) {
    throw new Error(`Unsupported Solana cluster "${cluster}" (expected mainnet-beta, devnet, or testnet)`);
  }
  return match;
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
  consentRevocationRoot?: string;
  unionCount: number;
  arweaveTxId?: string;
}): string {
  const netDigest = params.networkDigest.trim().toLowerCase();
  const imgDigest = params.pinnedImageId.trim().toLowerCase();
  const vkDigest = params.groth16VkDigest.trim().toLowerCase();
  if (!HEX32_RE.test(netDigest)) throw new Error("Invalid networkDigest for Solana Memo");
  if (!HEX32_RE.test(imgDigest)) throw new Error("Invalid pinnedImageId for Solana Memo");
  if (!HEX32_RE.test(vkDigest)) throw new Error("Invalid groth16VkDigest for Solana Memo");
  if (!Number.isInteger(params.unionCount) || params.unionCount < 0) {
    throw new Error("Invalid unionCount for Solana Memo");
  }
  const revDigest = params.consentRevocationRoot?.trim().toLowerCase();
  const revPart = revDigest && HEX32_RE.test(revDigest) ? `|rev=${revDigest}` : "";
  const arCandidate = params.arweaveTxId?.trim();
  const arPart = arCandidate && ARWEAVE_TX_ID_RE.test(arCandidate) ? `|ar=${arCandidate}` : "";
  const memo = `${SOLANA_EPOCH_MEMO_PREFIX}${netDigest}|img=${imgDigest}|vk=${vkDigest}${revPart}|u=${params.unionCount}|pii=0${arPart}`;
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
  } else if (/^(?:0x)?(?:[0-9a-fA-F]{64}|[0-9a-fA-F]{128})$/.test(trimmed)) {
    rawBytes = Buffer.from(trimmed.replace(/^0x/i, ""), "hex");
  } else {
    rawBytes = base58Decode(trimmed);
  }
  if (rawBytes.length !== 32 && rawBytes.length !== 64) {
    throw new Error(`Solana Ed25519 keypair must be exactly 32 or 64 bytes (got ${rawBytes.length})`);
  }
  const seed32 = rawBytes.subarray(0, 32);
  // PKCS#8 DER prefix for raw 32-byte Ed25519 private key: 302e020100300506032b657004220420
  const pkcs8Prefix = Buffer.from("302e020100300506032b657004220420", "hex");
  const privateKey = crypto.createPrivateKey({
    key: Buffer.concat([pkcs8Prefix, seed32]),
    format: "der",
    type: "pkcs8",
  });
  const spki = crypto.createPublicKey(privateKey).export({ format: "der", type: "spki" }) as Buffer;
  const pubkeyBytes = spki.subarray(spki.length - 32);
  if (rawBytes.length === 64 && !rawBytes.subarray(32, 64).equals(pubkeyBytes)) {
    throw new Error("Solana 64-byte Ed25519 keypair public key half does not match seed");
  }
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
  if (explicitAddr) {
    if (base58Decode(explicitAddr).length !== 32) {
      throw new Error("FTDP_PRIVY_ANCHOR_WALLET_ADDRESS is not a valid 32-byte Base58 Solana pubkey");
    }
    return explicitAddr;
  }

  const cached = cachedPrivyWalletAddresses.get(params.walletId);
  if (cached && cached.expiresAtMs > Date.now()) return cached.address;

  const res = await params.doFetch(
    `${PRIVY_API_BASE_URL}/wallets/${encodeURIComponent(params.walletId)}`,
    {
      method: "GET",
      headers: buildPrivyHeaders(params.appId, params.appSecret),
      signal: AbortSignal.timeout(12_000),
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
  cachedPrivyWalletAddresses.set(params.walletId, { address: addr, expiresAtMs: Date.now() + 10 * 60_000 });
  return addr;
}

/**
 * Clears in-memory Solana anchor mutex/budget/cache state (used by unit tests).
 */
export function resetSolanaAnchorGuardsForTests(): void {
  pendingArweaveUploads.clear();
  cachedPrivyWalletAddresses.clear();
  inFlightAnchorPromise = null;
  anchorDailyCounter = { dayKey: "", count: 0 };
  lastAnchorBroadcastMs = 0;
}

/**
 * Anchors the current proven Data Union `networkDigest` on Solana via SPL Memo.
 * Includes single-flight coalescing, cooldown/daily budget, preflight `getBalance`,
 * `privy-idempotency-key`, pending Arweave upload caching, and confirmation polling.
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
  force?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<
  | { ok: true; skipped?: boolean; reason?: string; anchor: SolanaEpochAnchorRecord }
  | { ok: false; status: number; error: string }
> {
  if (inFlightAnchorPromise) {
    return inFlightAnchorPromise;
  }

  const run = async (): Promise<
    | { ok: true; skipped?: boolean; reason?: string; anchor: SolanaEpochAnchorRecord }
    | { ok: false; status: number; error: string }
  > => {
    const mode = resolveSolanaAnchorMode(process.env);
    if (mode === "unconfigured") {
      return {
        ok: false,
        status: 400,
        error:
          "Configure Privy Server Wallet (PRIVY_APP_ID + PRIVY_APP_SECRET + FTDP_PRIVY_ANCHOR_WALLET_ID) or FTDP_SOLANA_ANCHOR_SECRET_KEY",
      };
    }

    let cluster = (process.env.FTDP_SOLANA_CLUSTER || "mainnet-beta").trim().toLowerCase();
    if (cluster === "mainnet") cluster = "mainnet-beta";
    let caip2: string;
    try {
      caip2 = resolveSolanaCaip2(cluster);
    } catch (err) {
      return { ok: false, status: 400, error: err instanceof Error ? err.message : "Invalid cluster" };
    }

    const ag = ensureAgenticState(params.store);
    const existingAnchor = ag.solanaEpochAnchor;
    const sameDigest =
      Boolean(existingAnchor) &&
      existingAnchor!.networkDigest.toLowerCase() === params.networkDigest.toLowerCase();
    const sameRevRoot =
      !params.consentRevocationRoot ||
      (existingAnchor?.consentRevocationRoot || "").toLowerCase() ===
        params.consentRevocationRoot.toLowerCase();
    const shouldUpgradeArweave =
      Boolean(params.upgradeMissingArweave) &&
      isArweaveDaEnabled(process.env) &&
      !existingAnchor?.arweaveTxId;

    if (sameDigest && sameRevRoot && !shouldUpgradeArweave && !params.force) {
      return { ok: true, skipped: true, anchor: existingAnchor! };
    }

    // Cooldown & daily budget guard (protects Privy wallet SOL from signal spam)
    const minIntervalMs = Number(process.env.FTDP_SOLANA_ANCHOR_MIN_INTERVAL_MS || "60000");
    const dailyCap = Number(process.env.FTDP_SOLANA_ANCHOR_DAILY_CAP || "200");
    const nowMs = Date.now();
    const dayKey = new Date(params.nowSec * 1000).toISOString().slice(0, 10);
    if (anchorDailyCounter.dayKey !== dayKey) {
      anchorDailyCounter = { dayKey, count: 0 };
    }
    if (!params.force && existingAnchor && minIntervalMs > 0 && nowMs - lastAnchorBroadcastMs < minIntervalMs) {
      return { ok: true, skipped: true, reason: "cooldown_active", anchor: existingAnchor };
    }
    if (!params.force && dailyCap > 0 && anchorDailyCounter.count >= dailyCap && existingAnchor) {
      return { ok: true, skipped: true, reason: "daily_budget_reached", anchor: existingAnchor };
    }

    const rpcUrl = (process.env.FTDP_SOLANA_RPC_URL || DEFAULT_SOLANA_MAINNET_RPC).trim();
    const doFetch = params.fetchImpl || fetch;

    // Cache pending Arweave uploads by (networkDigest + consentRevocationRoot) so retries don't duplicate
    const cacheKey = `${params.networkDigest.toLowerCase()}:${(params.consentRevocationRoot || "").toLowerCase()}`;
    const cachedAr = pendingArweaveUploads.get(cacheKey);
    let arweaveTxId = cachedAr?.arweaveTxId;
    let arweaveUrl = cachedAr?.arweaveUrl;
    let revocationArweaveTxId = cachedAr?.revocationArweaveTxId;
    let revocationArweaveUrl = cachedAr?.revocationArweaveUrl;

    if (isArweaveDaEnabled(process.env) && (!arweaveTxId || ((params.revokedCount || 0) > 0 && !revocationArweaveTxId))) {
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
          const ownerPubkeyBytes = base58Decode(addr);
          const ownerPubKeyObj = crypto.createPublicKey({
            key: Buffer.concat([ED25519_SPKI_PREFIX, ownerPubkeyBytes]),
            format: "der",
            type: "spki",
          });
          arSigner = {
            mode: "privy-server-wallet",
            ownerPubkeyBytes,
            signMessage: async (messageBytes: Buffer) => {
              const signRes = await doFetch(
                `${PRIVY_API_BASE_URL}/wallets/${encodeURIComponent(walletId)}/rpc`,
                {
                  method: "POST",
                  headers: buildPrivyHeaders(appId, appSecret),
                  signal: AbortSignal.timeout(12_000),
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
              const sigBuf = Buffer.from(signJson.data.signature, "base64");
              if (sigBuf.length !== 64 || !crypto.verify(null, messageBytes, ownerPubKeyObj, sigBuf)) {
                throw new Error("Privy signMessage returned invalid Ed25519 signature");
              }
              return sigBuf;
            },
          };
        } else if ((process.env.FTDP_SOLANA_ANCHOR_SECRET_KEY || "").trim()) {
          const kp = parseAnchorKeypair((process.env.FTDP_SOLANA_ANCHOR_SECRET_KEY || "").trim());
          arSigner = { mode: "local-keypair", ownerPubkeyBytes: kp.pubkeyBytes, privateKey: kp.privateKey };
        }

        if (arSigner) {
          if (!arweaveTxId) {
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
          }

          if (params.revocationRootPayload && (params.revokedCount || 0) > 0 && !revocationArweaveTxId) {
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

          if (arweaveTxId || revocationArweaveTxId) {
            if (pendingArweaveUploads.size > 32) {
              const firstKey = pendingArweaveUploads.keys().next().value;
              if (firstKey) pendingArweaveUploads.delete(firstKey);
            }
            pendingArweaveUploads.set(cacheKey, {
              arweaveTxId,
              arweaveUrl,
              revocationArweaveTxId,
              revocationArweaveUrl,
            });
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

    if (sameDigest && sameRevRoot && shouldUpgradeArweave && !arweaveTxId && !params.force) {
      return { ok: true, skipped: true, anchor: existingAnchor! };
    }

    const memo = formatSolanaEpochMemo({
      networkDigest: params.networkDigest,
      pinnedImageId: params.pinnedImageId,
      groth16VkDigest: params.groth16VkDigest,
      consentRevocationRoot: params.consentRevocationRoot,
      unionCount: params.unionCount,
      arweaveTxId,
    });

    try {
      // Resolve signer pubkey upfront for preflight balance guard
      let signerAddress = "";
      let localKeypairRaw = "";
      if (mode === "privy-server-wallet") {
        const appId = (process.env.PRIVY_APP_ID || "").trim();
        const appSecret = (process.env.PRIVY_APP_SECRET || "").trim();
        const walletId = (process.env.FTDP_PRIVY_ANCHOR_WALLET_ID || "").trim();
        signerAddress = await resolvePrivyAnchorWalletAddress({ appId, appSecret, walletId, doFetch });
      } else {
        localKeypairRaw = (process.env.FTDP_SOLANA_ANCHOR_SECRET_KEY || "").trim();
        signerAddress = base58Encode(parseAnchorKeypair(localKeypairRaw).pubkeyBytes);
      }

      // Preflight balance check (best-effort if RPC supports getBalance)
      const sponsorGas = (process.env.FTDP_PRIVY_SPONSOR_GAS || "").trim().toLowerCase() === "true";
      if (!sponsorGas) {
        try {
          const balRes = await doFetch(rpcUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: AbortSignal.timeout(8_000),
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 0,
              method: "getBalance",
              params: [signerAddress, { commitment: "finalized" }],
            }),
          });
          if (balRes.ok) {
            const balJson = (await balRes.json().catch(() => null)) as {
              result?: { value?: number };
            } | null;
            const lamports = balJson?.result?.value;
            if (typeof lamports === "number" && lamports < 50_000 && existingAnchor) {
              return { ok: true, skipped: true, reason: "insufficient_sol_balance", anchor: existingAnchor };
            }
          }
        } catch {
          // Proceed if RPC balance query times out
        }
      }

      const bhRes = await doFetch(rpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(12_000),
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getLatestBlockhash",
          params: [{ commitment: "finalized" }],
        }),
      });
      if (!bhRes.ok) {
        return { ok: false, status: 502, error: `Solana getLatestBlockhash HTTP ${bhRes.status}` };
      }
      const bhJson = (await bhRes.json().catch(() => null)) as {
        result?: { context?: { slot?: number }; value?: { blockhash?: string } };
        error?: { message?: string };
      } | null;
      const recentBlockhash = bhJson?.result?.value?.blockhash;
      if (!recentBlockhash) {
        return {
          ok: false,
          status: 502,
          error: `Solana getLatestBlockhash failed: ${bhJson?.error?.message || bhRes.status}`,
        };
      }

      let txSignature = "";
      if (mode === "privy-server-wallet") {
        const appId = (process.env.PRIVY_APP_ID || "").trim();
        const appSecret = (process.env.PRIVY_APP_SECRET || "").trim();
        const walletId = (process.env.FTDP_PRIVY_ANCHOR_WALLET_ID || "").trim();
        const unsigned = buildUnsignedSolanaMemoTx({
          payerPubkeyBase58: signerAddress,
          recentBlockhash,
          memo,
        });

        const rpcBody: Record<string, unknown> = {
          method: "signAndSendTransaction",
          caip2,
          params: {
            transaction: unsigned.serializedBase64,
            encoding: "base64",
          },
        };
        if (sponsorGas) rpcBody.sponsor = true;

        const idempotencyKey = `ftdp-anchor-${params.networkDigest.slice(2, 18)}-${(params.consentRevocationRoot || "000000000000").slice(2, 14)}`;
        const privyRes = await doFetch(
          `${PRIVY_API_BASE_URL}/wallets/${encodeURIComponent(walletId)}/rpc`,
          {
            method: "POST",
            headers: {
              ...buildPrivyHeaders(appId, appSecret),
              "privy-idempotency-key": idempotencyKey,
            },
            signal: AbortSignal.timeout(15_000),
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
        const signed = buildSignedSolanaMemoTx({
          secretKeyRaw: localKeypairRaw,
          recentBlockhash,
          memo,
        });
        signerAddress = signed.signerPubkeyBase58;

        const sendRes = await doFetch(rpcUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.timeout(12_000),
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            method: "sendTransaction",
            params: [signed.serializedBase64, { encoding: "base64", preflightCommitment: "confirmed" }],
          }),
        });
        if (!sendRes.ok) {
          return { ok: false, status: 502, error: `Solana sendTransaction HTTP ${sendRes.status}` };
        }
        const sendJson = (await sendRes.json().catch(() => null)) as {
          result?: string;
          error?: { message?: string };
        } | null;
        txSignature = sendJson?.result || "";
        if (!txSignature) {
          return {
            ok: false,
            status: 502,
            error: `Solana sendTransaction failed: ${sendJson?.error?.message || sendRes.status}`,
          };
        }
      }

      // Brief status check to catch immediate on-chain execution errors before persisting
      try {
        const statusRes = await doFetch(rpcUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.timeout(8_000),
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 3,
            method: "getSignatureStatuses",
            params: [[txSignature], { searchTransactionHistory: false }],
          }),
        });
        if (statusRes.ok) {
          const stJson = (await statusRes.json().catch(() => null)) as {
            result?: { value?: Array<{ err?: unknown } | null> };
          } | null;
          const st = stJson?.result?.value?.[0];
          if (st && st.err !== null && st.err !== undefined) {
            return { ok: false, status: 502, error: "Solana anchor transaction failed on-chain" };
          }
        }
      } catch {
        // Non-fatal: RPC mock/node may not answer getSignatureStatuses immediately
      }

      lastAnchorBroadcastMs = Date.now();
      anchorDailyCounter.count += 1;
      pendingArweaveUploads.delete(cacheKey);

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
  };

  inFlightAnchorPromise = run();
  try {
    return await inFlightAnchorPromise;
  } finally {
    inFlightAnchorPromise = null;
  }
}

export function chunkSolanaInstructions<T>(items: T[], maxPerTx = 4): T[][] {
  const size = Math.max(1, Math.min(8, Math.floor(maxPerTx)));
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

/**
 * Serializes arbitrary Solana instructions into a canonical legacy Transaction Message
 * (payer guaranteed at index 0 as writable signer). Zero external dependencies.
 */
export function buildLegacySolanaMessageFromInstructions(params: {
  payerPubkeyBase58: string;
  recentBlockhash: string;
  instructions: SolanaTransactionInstruction[];
}): Buffer {
  if (!params.instructions.length) {
    throw new Error("At least one Solana instruction is required");
  }
  const blockhashBytes = base58Decode(params.recentBlockhash);
  if (blockhashBytes.length !== 32) {
    throw new Error("Invalid recentBlockhash (expected 32 decoded bytes)");
  }
  const payerBytes = base58Decode(params.payerPubkeyBase58);
  if (payerBytes.length !== 32) {
    throw new Error("Invalid payerPubkeyBase58 (expected 32 decoded bytes)");
  }

  const metaByKey = new Map<string, { pubkey: string; isSigner: boolean; isWritable: boolean }>();
  metaByKey.set(params.payerPubkeyBase58, {
    pubkey: params.payerPubkeyBase58,
    isSigner: true,
    isWritable: true,
  });

  const mergeMeta = (pubkey: string, isSigner: boolean, isWritable: boolean) => {
    const existing = metaByKey.get(pubkey);
    if (!existing) {
      metaByKey.set(pubkey, { pubkey, isSigner, isWritable });
      return;
    }
    existing.isSigner = existing.isSigner || isSigner;
    existing.isWritable = existing.isWritable || isWritable;
  };

  for (const ix of params.instructions) {
    for (const k of ix.keys) {
      mergeMeta(k.pubkey, Boolean(k.isSigner), Boolean(k.isWritable));
    }
    mergeMeta(ix.programId, false, false);
  }

  const writableSigners: string[] = [params.payerPubkeyBase58];
  const readonlySigners: string[] = [];
  const writableNonSigners: string[] = [];
  const readonlyNonSigners: string[] = [];

  for (const m of metaByKey.values()) {
    if (m.pubkey === params.payerPubkeyBase58) continue;
    if (m.isSigner && m.isWritable) writableSigners.push(m.pubkey);
    else if (m.isSigner && !m.isWritable) readonlySigners.push(m.pubkey);
    else if (!m.isSigner && m.isWritable) writableNonSigners.push(m.pubkey);
    else readonlyNonSigners.push(m.pubkey);
  }

  const orderedKeys = [
    ...writableSigners,
    ...readonlySigners,
    ...writableNonSigners,
    ...readonlyNonSigners,
  ];
  const keyIndex = new Map<string, number>();
  orderedKeys.forEach((k, idx) => keyIndex.set(k, idx));

  const keyBytesList = orderedKeys.map((k) => {
    const decoded = base58Decode(k);
    if (decoded.length !== 32) {
      throw new Error(`Invalid Solana account key length for "${k}"`);
    }
    return decoded;
  });

  const numRequiredSignatures = writableSigners.length + readonlySigners.length;
  const numReadonlySignedAccounts = readonlySigners.length;
  const numReadonlyUnsignedAccounts = readonlyNonSigners.length;

  const compiledIxs: Buffer[] = params.instructions.map((ix) => {
    const progIdx = keyIndex.get(ix.programId);
    if (progIdx === undefined) throw new Error(`Missing programId index for "${ix.programId}"`);
    const acctIndices = ix.keys.map((k) => {
      const idx = keyIndex.get(k.pubkey);
      if (idx === undefined) throw new Error(`Missing account index for "${k.pubkey}"`);
      return idx;
    });
    const dataBuf = Buffer.isBuffer(ix.data) ? ix.data : Buffer.from(ix.data);
    return Buffer.concat([
      Buffer.from([progIdx]),
      encodeCompactU16(acctIndices.length),
      Buffer.from(acctIndices),
      encodeCompactU16(dataBuf.length),
      dataBuf,
    ]);
  });

  return Buffer.concat([
    Buffer.from([numRequiredSignatures, numReadonlySignedAccounts, numReadonlyUnsignedAccounts]),
    encodeCompactU16(orderedKeys.length),
    ...keyBytesList,
    blockhashBytes,
    encodeCompactU16(compiledIxs.length),
    ...compiledIxs,
  ]);
}

export function buildUnsignedSolanaTxFromInstructions(params: {
  payerPubkeyBase58: string;
  recentBlockhash: string;
  instructions: SolanaTransactionInstruction[];
}): { serializedBase64: string; byteLength: number; messageBytes: Buffer } {
  const messageBytes = buildLegacySolanaMessageFromInstructions(params);
  const wireTx = Buffer.concat([encodeCompactU16(1), Buffer.alloc(64, 0), messageBytes]);
  return {
    serializedBase64: wireTx.toString("base64"),
    byteLength: wireTx.length,
    messageBytes,
  };
}

export function buildSignedSolanaTxFromInstructions(params: {
  secretKeyRaw: string;
  recentBlockhash: string;
  instructions: SolanaTransactionInstruction[];
}): { serializedBase64: string; byteLength: number; signatureBase58: string; signerPubkeyBase58: string } {
  const { privateKey, pubkeyBytes } = parseAnchorKeypair(params.secretKeyRaw);
  const signerPubkeyBase58 = base58Encode(pubkeyBytes);
  const messageBytes = buildLegacySolanaMessageFromInstructions({
    payerPubkeyBase58: signerPubkeyBase58,
    recentBlockhash: params.recentBlockhash,
    instructions: params.instructions,
  });
  const sig = crypto.sign(null, messageBytes, privateKey);
  const wireTx = Buffer.concat([encodeCompactU16(1), sig, messageBytes]);
  return {
    serializedBase64: wireTx.toString("base64"),
    byteLength: wireTx.length,
    signatureBase58: base58Encode(sig),
    signerPubkeyBase58,
  };
}

export async function fetchSolanaSplitterOwner(params: {
  rpcUrl: string;
  splitterPda: string;
  fetchImpl?: typeof fetch;
}): Promise<string | null> {
  const doFetch = params.fetchImpl || fetch;
  try {
    const res = await doFetch(params.rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getAccountInfo",
        params: [params.splitterPda, { encoding: "base64", commitment: "finalized" }],
      }),
    });
    if (!res.ok) return null;
    const json = (await res.json().catch(() => null)) as {
      result?: { value?: { data?: [string, string] | string } | null };
    } | null;
    const rawData = json?.result?.value?.data;
    const b64 = Array.isArray(rawData) ? rawData[0] : typeof rawData === "string" ? rawData : "";
    if (!b64) return null;
    const buf = Buffer.from(b64, "base64");
    if (buf.length < 40) return null;
    // Anchor SplitterInfo layout: 8-byte discriminator + 32-byte owner Pubkey
    return base58Encode(buf.subarray(8, 40));
  } catch {
    return null;
  }
}

export interface SolanaModifySharesSyncResult {
  status: "broadcasted" | "planned" | "owner-mismatch" | "unchanged" | "skipped";
  changedCount: number;
  totalContributors: number;
  chunkCount: number;
  txSignatures: string[];
  reason?: string;
}

/**
 * Delta-only chunked Solana `modify_shares` broadcaster (`<= 4` instructions per tx, `< 1,232 B`).
 * Safety-gated behind `FTDP_SOLANA_AUTO_MODIFY_SHARES=true` AND preflight `onChainOwner === signerAddress`.
 */
export async function broadcastSolanaModifySharesChunks(params: {
  store: FtdpStore;
  union: DataUnionRecord;
  solanaUpdates: SolanaShareUpdate[];
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  maxInstructionsPerTx?: number;
}): Promise<SolanaModifySharesSyncResult> {
  const { store, union, solanaUpdates, env = process.env } = params;
  const doFetch = params.fetchImpl || fetch;
  if (!union.solana || union.solana.variant === "spl-transfer-hook") {
    return {
      status: "skipped",
      changedCount: 0,
      totalContributors: solanaUpdates.length,
      chunkCount: 0,
      txSignatures: [],
      reason: "union does not use Solana admin modify_shares",
    };
  }

  const ag = ensureAgenticState(store);
  if (!ag.lastAppliedSolanaShares) ag.lastAppliedSolanaShares = {};
  const appliedMap = ag.lastAppliedSolanaShares[union.id] || {};
  const changedUpdates = solanaUpdates.filter((u) => appliedMap[u.shareholder] !== u.shares);

  if (changedUpdates.length === 0) {
    return {
      status: "unchanged",
      changedCount: 0,
      totalContributors: solanaUpdates.length,
      chunkCount: 0,
      txSignatures: [],
    };
  }

  const maxPerTx = params.maxInstructionsPerTx ?? 4;
  const chunksOfUpdates = chunkSolanaInstructions(changedUpdates, maxPerTx);
  const autoBroadcast = (env.FTDP_SOLANA_AUTO_MODIFY_SHARES || "").trim().toLowerCase() === "true";

  const localOwnerKey = (env.FTDP_SOLANA_OWNER_SECRET_KEY || env.FTDP_SOLANA_ANCHOR_SECRET_KEY || "").trim();
  const privyReady = isPrivyAnchorConfigured(env);
  if (!autoBroadcast) {
    return {
      status: "planned",
      changedCount: changedUpdates.length,
      totalContributors: solanaUpdates.length,
      chunkCount: chunksOfUpdates.length,
      txSignatures: [],
      reason: "Dry-run plan ready (set FTDP_SOLANA_AUTO_MODIFY_SHARES=true to auto-broadcast)",
    };
  }
  if (!localOwnerKey && !privyReady) {
    return {
      status: "planned",
      changedCount: changedUpdates.length,
      totalContributors: solanaUpdates.length,
      chunkCount: chunksOfUpdates.length,
      txSignatures: [],
      reason: "No Solana owner signer configured",
    };
  }

  const rpcUrl = (env.FTDP_SOLANA_RPC_URL || DEFAULT_SOLANA_MAINNET_RPC).trim();
  let cluster = (env.FTDP_SOLANA_CLUSTER || union.solana.cluster || "mainnet-beta").trim().toLowerCase();
  if (cluster === "mainnet") cluster = "mainnet-beta";
  const caip2 = resolveSolanaCaip2(cluster);

  let signerAddress = "";
  if (localOwnerKey) {
    signerAddress = base58Encode(parseAnchorKeypair(localOwnerKey).pubkeyBytes);
  } else {
    const appId = (env.PRIVY_APP_ID || "").trim();
    const appSecret = (env.PRIVY_APP_SECRET || "").trim();
    const walletId = (env.FTDP_PRIVY_ANCHOR_WALLET_ID || "").trim();
    signerAddress = await resolvePrivyAnchorWalletAddress({ appId, appSecret, walletId, doFetch });
  }

  // Preflight check: verify signer matches live SplitterInfo.owner so we never burn SOL on rejected txs
  const onChainOwner = await fetchSolanaSplitterOwner({
    rpcUrl,
    splitterPda: union.solana.splitterPda,
    fetchImpl: doFetch,
  });
  if (!onChainOwner || onChainOwner !== signerAddress) {
    return {
      status: "owner-mismatch",
      changedCount: changedUpdates.length,
      totalContributors: solanaUpdates.length,
      chunkCount: chunksOfUpdates.length,
      txSignatures: [],
      reason: onChainOwner
        ? `On-chain SplitterInfo.owner (${onChainOwner}) does not match configured signer (${signerAddress})`
        : "Could not read on-chain SplitterInfo.owner for preflight verification",
    };
  }

  const solClient = new SolanaDataUnionClient(union.solana);
  const txSignatures: string[] = [];
  if (!ag.lastAppliedSolanaShares[union.id]) ag.lastAppliedSolanaShares[union.id] = {};

  for (const updateChunk of chunksOfUpdates) {
    const ixs = solClient.buildAdminModifySharesInstructions(signerAddress, updateChunk);
    const bhRes = await doFetch(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(12_000),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getLatestBlockhash",
        params: [{ commitment: "finalized" }],
      }),
    });
    const bhJson = (await bhRes.json().catch(() => null)) as {
      result?: { value?: { blockhash?: string } };
    } | null;
    const recentBlockhash = bhJson?.result?.value?.blockhash;
    if (!bhRes.ok || !recentBlockhash) {
      throw new Error(`Failed to fetch Solana blockhash for modify_shares chunk`);
    }

    let txSig = "";
    if (localOwnerKey) {
      const signed = buildSignedSolanaTxFromInstructions({
        secretKeyRaw: localOwnerKey,
        recentBlockhash,
        instructions: ixs,
      });
      if (signed.byteLength > 1232) {
        throw new Error(`Solana modify_shares tx chunk exceeded 1232B MTU (${signed.byteLength}B)`);
      }
      const sendRes = await doFetch(rpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(12_000),
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "sendTransaction",
          params: [signed.serializedBase64, { encoding: "base64", preflightCommitment: "confirmed" }],
        }),
      });
      const sendJson = (await sendRes.json().catch(() => null)) as { result?: string; error?: { message?: string } } | null;
      txSig = sendJson?.result || "";
      if (!sendRes.ok || !txSig) {
        throw new Error(`Solana modify_shares sendTransaction failed: ${sendJson?.error?.message || sendRes.status}`);
      }
    } else {
      const appId = (env.PRIVY_APP_ID || "").trim();
      const appSecret = (env.PRIVY_APP_SECRET || "").trim();
      const walletId = (env.FTDP_PRIVY_ANCHOR_WALLET_ID || "").trim();
      const unsigned = buildUnsignedSolanaTxFromInstructions({
        payerPubkeyBase58: signerAddress,
        recentBlockhash,
        instructions: ixs,
      });
      if (unsigned.byteLength > 1232) {
        throw new Error(`Solana modify_shares tx chunk exceeded 1232B MTU (${unsigned.byteLength}B)`);
      }
      const privyRes = await doFetch(
        `${PRIVY_API_BASE_URL}/wallets/${encodeURIComponent(walletId)}/rpc`,
        {
          method: "POST",
          headers: buildPrivyHeaders(appId, appSecret),
          signal: AbortSignal.timeout(15_000),
          body: JSON.stringify({
            method: "signAndSendTransaction",
            caip2,
            params: {
              transaction: unsigned.serializedBase64,
              encoding: "base64",
            },
          }),
        }
      );
      const privyJson = (await privyRes.json().catch(() => null)) as {
        data?: { hash?: string; signature?: string };
        error?: string;
        message?: string;
      } | null;
      txSig = privyJson?.data?.hash || privyJson?.data?.signature || "";
      if (!privyRes.ok || !txSig) {
        throw new Error(`Privy modify_shares failed: ${privyJson?.error || privyJson?.message || privyRes.status}`);
      }
    }

    txSignatures.push(txSig);
    for (const u of updateChunk) {
      ag.lastAppliedSolanaShares[union.id][u.shareholder] = u.shares;
    }
    store.persist();
  }

  return {
    status: "broadcasted",
    changedCount: changedUpdates.length,
    totalContributors: solanaUpdates.length,
    chunkCount: chunksOfUpdates.length,
    txSignatures,
  };
}
