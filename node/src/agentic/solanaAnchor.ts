import crypto from "crypto";
import net from "net";
import {
  DEFAULT_SOLANA_MAINNET_RPC,
  SOLANA_CAIP2_BY_CLUSTER,
  SOLANA_MEMO_MAX_BYTES,
  SOLANA_MEMO_PROGRAM_ID,
  assertValidSolanaMemo,
  base58Decode,
  base58Encode,
  buildSolanaMemoMessage as buildSharedSolanaMemoMessage,
  buildSolscanTxUrl,
  encodeCompactU16,
  formatEpochMemo,
  isValidArweaveTxId,
  isValidSolanaSignature,
  parseSolanaEd25519Keypair,
  resolveSolanaCaip2,
} from "@ftdp/da-anchor";
import {
  buildAdminAddUserInstruction,
  DataUnionRecord,
  deriveAdminUnionPdas,
  SolanaDataUnionClient,
  SolanaShareUpdate,
  SolanaTransactionInstruction,
} from "@ftdp/sdk";
import { FtdpStore } from "../store";
import { ensureAgenticState, getMainnetProgramsMetadata } from "./agenticStore";
import { ArweaveAns104Signer, uploadPublicArtifactToArweave } from "./arweaveAnchor";
import { Groth16VerifyingKey } from "./risc0Verifier";
import { isPrivateOrReservedIp } from "./ssrfGuard";

export {
  DEFAULT_SOLANA_MAINNET_RPC,
  SOLANA_CAIP2_BY_CLUSTER,
  SOLANA_MEMO_MAX_BYTES,
  SOLANA_MEMO_PROGRAM_ID,
  base58Decode,
  base58Encode,
  resolveSolanaCaip2,
};

export const SOLANA_EPOCH_MEMO_PREFIX = "ftdp:zk-epoch:v1|";
export const PRIVY_API_BASE_URL = "https://api.privy.io/v1";
export const SOLANA_COMPUTE_BUDGET_PROGRAM_ID = "ComputeBudget111111111111111111111111111111";
export const SOLANA_LEGACY_TX_MAX_BYTES = 1232;
export const DEFAULT_MAX_PRIORITY_FEE_MICRO_LAMPORTS = 1_000_000;

export type HeliusPriorityLevel = "Min" | "Low" | "Medium" | "High" | "VeryHigh" | "UnsafeMax";

function redactUrlPathSecrets(pathname: string): string {
  return pathname
    .replace(/\/(api[-_]?key|apikey|key|token)\/[^/]+/gi, "/$1/[REDACTED]")
    .replace(/\/(v[23])\/[A-Za-z0-9_-]{12,}/gi, "/$1/[REDACTED]")
    .replace(/\/([A-Za-z0-9_-]{20,})(?=\/|$)/g, "/[REDACTED]");
}

export function redactRpcUrl(rawUrl: string): string {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    const safePath = redactUrlPathSecrets(parsed.pathname);
    return `${parsed.origin}${safePath}`;
  } catch {
    return trimmed
      .split("?")[0]
      .split("#")[0]
      .replace(/((?:https?|wss?):\/\/)[^/@\s]+@/gi, "$1[REDACTED]@")
      .replace(/\/(api[-_]?key|apikey|key|token)\/[^/]+/gi, "/$1/[REDACTED]")
      .replace(/\/(v[23])\/[A-Za-z0-9_-]{12,}/gi, "/$1/[REDACTED]")
      .replace(/\/([A-Za-z0-9_-]{20,})(?=\/|$)/g, "/[REDACTED]");
  }
}

export function redactUrlsInText(text: string): string {
  return String(text || "")
    .replace(/(?:https?|wss?):\/\/[^\s"'<>]+/gi, (match) => redactRpcUrl(match))
    .replace(/\/(api[-_]?key|apikey|key|token)\/[^\s/"'<>?&]+/gi, "/$1/[REDACTED]")
    .replace(/\b(x-api-key|api[-_]?key|apikey|token|secret)=([^\s&"'<>]+)/gi, "$1=[REDACTED]");
}

export function resolveSolanaRpcUrl(
  env: NodeJS.ProcessEnv = process.env,
  explicitUrl?: string
): string {
  const explicit = (explicitUrl || env.FTDP_SOLANA_RPC_URL || env.SOLANA_RPC_URL || "").trim();
  if (explicit) return explicit;
  let cluster = (env.FTDP_SOLANA_CLUSTER || "mainnet-beta").trim().toLowerCase();
  if (cluster === "mainnet") cluster = "mainnet-beta";
  if (cluster === "devnet") return "https://api.devnet.solana.com";
  if (cluster === "testnet") return "https://api.testnet.solana.com";
  if (cluster === "localnet" || cluster === "localhost") return "http://127.0.0.1:8899";
  if (cluster === "mainnet-beta") return DEFAULT_SOLANA_MAINNET_RPC;
  throw new Error(`Unsupported FTDP_SOLANA_CLUSTER: "${cluster}"`);
}

/** Compute safe CU limit for SPL Memo v3 (352-byte epoch memo consumed 138,633 CU on mainnet). */
export function computeSolanaEpochMemoCuLimit(memo: string): number {
  const bytes = Buffer.byteLength(memo || "", "utf8");
  return Math.min(400_000, Math.max(200_000, bytes * 500 + 25_000));
}

export function buildSetComputeUnitLimitInstruction(units: number): SolanaTransactionInstruction {
  if (typeof units !== "number" || !Number.isFinite(units)) {
    throw new Error("Compute unit limit must be a finite number");
  }
  const clamped = Math.max(1, Math.min(1_400_000, Math.floor(units)));
  const data = Buffer.alloc(5);
  data.writeUInt8(2, 0);
  data.writeUInt32LE(clamped, 1);
  return {
    programId: SOLANA_COMPUTE_BUDGET_PROGRAM_ID,
    keys: [],
    data,
  };
}

export function buildSetComputeUnitPriceInstruction(microLamports: number | bigint): SolanaTransactionInstruction {
  if (typeof microLamports !== "bigint" && (typeof microLamports !== "number" || !Number.isFinite(microLamports))) {
    throw new Error("Compute unit price must be a finite number or bigint");
  }
  const val = typeof microLamports === "bigint" ? microLamports : BigInt(Math.max(0, Math.floor(microLamports)));
  const clamped = val < 0n ? 0n : val > 0xffffffffffffffffn ? 0xffffffffffffffffn : val;
  const data = Buffer.alloc(9);
  data.writeUInt8(3, 0);
  data.writeBigUInt64LE(clamped, 1);
  return {
    programId: SOLANA_COMPUTE_BUDGET_PROGRAM_ID,
    keys: [],
    data,
  };
}

export function buildSolanaMemoInstruction(
  memo: string,
  signerPubkeyBase58: string
): SolanaTransactionInstruction {
  assertValidSolanaMemo(memo);
  return {
    programId: SOLANA_MEMO_PROGRAM_ID,
    keys: [{ pubkey: signerPubkeyBase58, isSigner: true, isWritable: true }],
    data: Buffer.from(memo, "utf8"),
  };
}

export async function fetchHeliusPriorityFeeMicroLamports(params: {
  rpcUrl: string;
  accountKeys: string[];
  priorityLevel?: HeliusPriorityLevel;
  maxMicroLamports?: number;
  fetchImpl?: typeof fetch;
}): Promise<number> {
  const doFetch = params.fetchImpl || fetch;
  const rawMaxCap = params.maxMicroLamports;
  const maxCap =
    typeof rawMaxCap === "number" && Number.isFinite(rawMaxCap) && rawMaxCap > 0
      ? Math.max(1, Math.floor(rawMaxCap))
      : DEFAULT_MAX_PRIORITY_FEE_MICRO_LAMPORTS;
  const priorityLevel = params.priorityLevel || "Medium";
  const accountKeys = Array.from(new Set(params.accountKeys.map((k) => k.trim()).filter(Boolean)));
  if (accountKeys.length === 0) return 0;

  try {
    const { res, json } = await fetchJsonWithCap<{
      result?: { priorityFeeEstimate?: unknown };
      error?: unknown;
    }>(
      doFetch,
      params.rpcUrl,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(6_000),
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getPriorityFeeEstimate",
          params: [
            {
              accountKeys,
              options: { priorityLevel },
            },
          ],
        }),
      },
      65_536,
      "Helius getPriorityFeeEstimate"
    );
    if (!res.ok || json?.error) return 0;
    const rawEstimate = json?.result?.priorityFeeEstimate;
    if (typeof rawEstimate !== "number" || !Number.isFinite(rawEstimate) || rawEstimate <= 0) {
      return 0;
    }
    return Math.min(maxCap, Math.max(1, Math.ceil(rawEstimate)));
  } catch {
    return 0;
  }
}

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

const cachedPrivyWalletAddresses = new Map<string, { address: string; expiresAtMs: number }>();
const pendingArweaveUploads = new Map<
  string,
  { arweaveTxId?: string; arweaveUrl?: string; revocationArweaveTxId?: string; revocationArweaveUrl?: string }
>();
const inFlightAnchorPromises = new Map<
  string,
  Promise<
    { ok: true; skipped?: boolean; reason?: string; anchor: SolanaEpochAnchorRecord } | { ok: false; status: number; error: string }
  >
>();
const inFlightModifySharesByUnion = new Map<string, Promise<SolanaModifySharesSyncResult>>();
let storeAnchorBudgets = new WeakMap<FtdpStore, { dayKey: string; count: number; lastBroadcastMs: number }>();

const HEX32_RE = /^0x[0-9a-f]{64}$/i;
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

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

export function assertSafeExternalUrl(rawUrl: string, label: string): string {
  const trimmed = String(rawUrl || "").trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid ${label}: ${redactRpcUrl(trimmed)}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`Unsafe ${label}: embedded credentials forbidden for ${redactRpcUrl(trimmed)}`);
  }
  const hostname = parsed.hostname.toLowerCase();
  const isLocal =
    hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
  const allowLocalHttp =
    process.env.NODE_ENV !== "production" && !process.env.RAILWAY_ENVIRONMENT;
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLocal && allowLocalHttp)) {
    throw new Error(`Unsafe ${label} protocol "${parsed.protocol}" for ${redactRpcUrl(trimmed)} (https required)`);
  }
  const rawHost = hostname.replace(/^\[|\]$/g, "");
  if (!isLocal && net.isIP(rawHost) !== 0 && isPrivateOrReservedIp(rawHost)) {
    throw new Error(`Unsafe ${label}: private or reserved IP host blocked for ${redactRpcUrl(trimmed)}`);
  }
  if (parsed.protocol === "https:" && parsed.port && parsed.port !== "443") {
    const allowedPorts = new Set(
      (process.env.FTDP_SSRF_ALLOWED_PORTS || "")
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean)
    );
    if (!allowedPorts.has(parsed.port)) {
      throw new Error(`Unsafe ${label}: non-443 port "${parsed.port}" blocked for ${redactRpcUrl(trimmed)}`);
    }
  }
  return trimmed;
}

export async function fetchJsonWithCap<T = unknown>(
  doFetch: typeof fetch,
  url: string,
  init: RequestInit,
  maxBytes = 262_144,
  label = "External URL"
): Promise<{ res: Response; json: T | null }> {
  const safeUrl = assertSafeExternalUrl(url, label);
  let res: Response;
  try {
    res = await doFetch(safeUrl, { ...init, redirect: "error" });
  } catch (err) {
    const msg = redactUrlsInText(err instanceof Error ? err.message : String(err));
    throw new Error(`${label} request failed (${redactRpcUrl(safeUrl)}): ${msg}`);
  }
  const declaredLen = Number(res.headers.get("content-length") || "0");
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`${label} response exceeded ${maxBytes} byte cap`);
  }
  let text = "";
  if (res.body) {
    const reader = res.body.getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => {});
            throw new Error(`${label} response exceeded ${maxBytes} byte cap`);
          }
          chunks.push(Buffer.from(value));
        }
      }
    } finally {
      reader.releaseLock();
    }
    text = Buffer.concat(chunks).toString("utf8");
  }
  let json: T | null = null;
  if (text) {
    try {
      json = JSON.parse(text) as T;
    } catch {
      json = null;
    }
  }
  return { res, json };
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
  let revDigest: string | undefined;
  if (params.consentRevocationRoot !== undefined) {
    revDigest = params.consentRevocationRoot.trim().toLowerCase();
    if (!HEX32_RE.test(revDigest)) {
      throw new Error("Invalid consentRevocationRoot for Solana Memo (expected 0x-prefixed 32-byte hex)");
    }
  }
  if (params.arweaveTxId !== undefined && !isValidArweaveTxId(params.arweaveTxId)) {
    throw new Error("Invalid arweaveTxId for Solana Memo (expected 43-char base64url)");
  }
  const memo = formatEpochMemo({
    prefix: SOLANA_EPOCH_MEMO_PREFIX,
    epochDigest: netDigest,
    imageId: imgDigest,
    vkDigest,
    ...(revDigest ? { revocationRoot: revDigest } : {}),
    unionCount: params.unionCount,
    piiFields: 0,
    ...(params.arweaveTxId !== undefined ? { arweaveTxId: params.arweaveTxId } : {}),
  });
  assertValidSolanaMemo(memo);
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
 * Builds the canonical legacy Solana SPL Memo message bytes for a payer public key (delegating to @ftdp/da-anchor).
 */
function buildSolanaMemoMessage(params: {
  payerPubkeyBytes: Buffer;
  recentBlockhash: string;
  memo: string;
}): Buffer {
  return buildSharedSolanaMemoMessage({
    signerPubkeyBytes: params.payerPubkeyBytes,
    recentBlockhash: params.recentBlockhash,
    memo: params.memo,
  });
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
  const normalized = /^(?:0x)?(?:[0-9a-fA-F]{64}|[0-9a-fA-F]{128})$/.test(trimmed)
    ? base58Encode(Buffer.from(trimmed.replace(/^0x/i, ""), "hex"))
    : trimmed;
  const parsed = parseSolanaEd25519Keypair(normalized);
  return { privateKey: parsed.privateKey, pubkeyBytes: parsed.pubkeyBytes };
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
  env?: NodeJS.ProcessEnv;
  doFetch: typeof fetch;
}): Promise<string> {
  const env = params.env || process.env;
  const explicitAddr = (env.FTDP_PRIVY_ANCHOR_WALLET_ADDRESS || "").trim();
  if (explicitAddr) {
    if (base58Decode(explicitAddr).length !== 32) {
      throw new Error("FTDP_PRIVY_ANCHOR_WALLET_ADDRESS is not a valid 32-byte Base58 Solana pubkey");
    }
    return explicitAddr;
  }

  const cached = cachedPrivyWalletAddresses.get(params.walletId);
  if (cached && cached.expiresAtMs > Date.now()) return cached.address;

  const { res, json } = await fetchJsonWithCap<{ address?: string; error?: string; message?: string }>(
    params.doFetch,
    `${PRIVY_API_BASE_URL}/wallets/${encodeURIComponent(params.walletId)}`,
    {
      method: "GET",
      headers: buildPrivyHeaders(params.appId, params.appSecret),
      signal: AbortSignal.timeout(12_000),
    },
    65_536,
    "Privy wallet lookup"
  );
  if (!res.ok || !json?.address) {
    throw new Error(
      redactUrlsInText(
        `Privy GET /v1/wallets/${params.walletId} failed (${res.status}): ${json?.error || json?.message || "missing address"}`
      )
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
  inFlightAnchorPromises.clear();
  inFlightModifySharesByUnion.clear();
  storeAnchorBudgets = new WeakMap();
}

/**
 * Anchors the current proven Data Union `networkDigest` on Solana via SPL Memo.
 * Includes single-flight coalescing keyed by `(networkDigest, consentRevocationRoot, persistGlobalAnchor)`,
 * cooldown/daily budget, preflight `getBalance`, `privy-idempotency-key`, pending Arweave upload caching,
 * and confirmation polling.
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
  idempotencyDayKey?: string;
  force?: boolean;
  /** Set false for scoped compliance epochs so they never clobber the Data Union network anchor. */
  persistGlobalAnchor?: boolean;
  /** Explicit operator override to bypass cooldown/daily anchor budget (never set for automated/scoped flows). */
  operatorBypassBudget?: boolean;
  /** Defaults true in production (or when FTDP_SOLANA_CONFIRM_ANCHOR=true). */
  requireConfirmation?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<
  | { ok: true; skipped?: boolean; reason?: string; anchor: SolanaEpochAnchorRecord }
  | { ok: false; status: number; error: string }
> {
  const persistGlobal = params.persistGlobalAnchor !== false;
  const singleFlightKey = `${params.networkDigest.toLowerCase()}:${(params.consentRevocationRoot || "").toLowerCase()}:${persistGlobal ? "global" : "scoped"}`;
  const existingInFlight = inFlightAnchorPromises.get(singleFlightKey);
  if (existingInFlight) {
    return existingInFlight;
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
    const persistGlobal = params.persistGlobalAnchor !== false;
    const existingAnchor = persistGlobal ? ag.solanaEpochAnchor : undefined;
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

    // Cooldown & daily budget guard persisted in store (survives restarts; protects Privy wallet SOL)
    const rawMinInterval = Number(process.env.FTDP_SOLANA_ANCHOR_MIN_INTERVAL_MS ?? "60000");
    const minIntervalMs = Number.isFinite(rawMinInterval) && rawMinInterval >= 0 ? rawMinInterval : 60_000;
    const rawDailyCap = Number(process.env.FTDP_SOLANA_ANCHOR_DAILY_CAP ?? "200");
    const dailyCap = Number.isFinite(rawDailyCap) && rawDailyCap >= 0 ? Math.floor(rawDailyCap) : 200;
    const nowMs = Date.now();
    const dayKey = new Date(params.nowSec * 1000).toISOString().slice(0, 10);
    const persistedBudget = ag.solanaAnchorBudget;
    let budget = storeAnchorBudgets.get(params.store);
    if (!budget || budget.dayKey !== dayKey) {
      budget = { dayKey, count: 0, lastBroadcastMs: 0 };
    }
    if (persistedBudget && persistedBudget.dayKey === dayKey) {
      budget.count = Math.max(budget.count, persistedBudget.count);
      budget.lastBroadcastMs = Math.max(budget.lastBroadcastMs, persistedBudget.lastBroadcastMs || 0);
    }
    storeAnchorBudgets.set(params.store, budget);
    const bypassBudget = Boolean(params.operatorBypassBudget) || (Boolean(params.force) && persistGlobal);
    if (!bypassBudget && budget.lastBroadcastMs > 0 && minIntervalMs > 0 && nowMs - budget.lastBroadcastMs < minIntervalMs) {
      if (existingAnchor) {
        return { ok: true, skipped: true, reason: "cooldown_active", anchor: existingAnchor };
      }
      return { ok: false, status: 429, error: "Solana anchor cooldown active; retry later" };
    }
    if (!bypassBudget && dailyCap > 0 && budget.count >= dailyCap) {
      if (existingAnchor) {
        return { ok: true, skipped: true, reason: "daily_budget_reached", anchor: existingAnchor };
      }
      return { ok: false, status: 429, error: "Solana anchor daily budget reached" };
    }

    const rpcUrl = assertSafeExternalUrl(
      resolveSolanaRpcUrl(process.env),
      "Solana RPC URL"
    );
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
              const { res: signRes, json: signJson } = await fetchJsonWithCap<{
                data?: { signature?: string };
                error?: string;
                message?: string;
              }>(
                doFetch,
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
                },
                65_536,
                "Privy signMessage"
              );
              if (!signRes.ok || !signJson?.data?.signature) {
                throw new Error(
                  redactUrlsInText(
                    `Privy signMessage failed (${signRes.status}): ${signJson?.error || signJson?.message || "missing signature"}`
                  )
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
            error: redactUrlsInText(err instanceof Error ? err.message : String(err)),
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
        signerAddress = await resolvePrivyAnchorWalletAddress({ appId, appSecret, walletId, env: process.env, doFetch });
      } else {
        localKeypairRaw = (process.env.FTDP_SOLANA_ANCHOR_SECRET_KEY || "").trim();
        signerAddress = base58Encode(parseAnchorKeypair(localKeypairRaw).pubkeyBytes);
      }

      const memoCuLimit = computeSolanaEpochMemoCuLimit(memo);

      // Preflight balance check (best-effort if RPC supports getBalance)
      const sponsorGas = (process.env.FTDP_PRIVY_SPONSOR_GAS || "").trim().toLowerCase() === "true";
      if (!sponsorGas) {
        try {
          const { res: balRes, json: balJson } = await fetchJsonWithCap<{ result?: { value?: number } }>(
            doFetch,
            rpcUrl,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              signal: AbortSignal.timeout(8_000),
              body: JSON.stringify({
                jsonrpc: "2.0",
                id: 0,
                method: "getBalance",
                params: [signerAddress, { commitment: "finalized" }],
              }),
            },
            65_536,
            "Solana getBalance"
          );
          if (balRes.ok) {
            const lamports = balJson?.result?.value;
            const minRequiredLamports =
              50_000 + Math.ceil((memoCuLimit * DEFAULT_MAX_PRIORITY_FEE_MICRO_LAMPORTS) / 1_000_000);
            if (typeof lamports === "number" && lamports < minRequiredLamports && existingAnchor) {
              return { ok: true, skipped: true, reason: "insufficient_sol_balance", anchor: existingAnchor };
            }
          }
        } catch {
          // Proceed if RPC balance query times out
        }
      }

      const { res: bhRes, json: bhJson } = await fetchJsonWithCap<{
        result?: { context?: { slot?: number }; value?: { blockhash?: string } };
        error?: { message?: string };
      }>(
        doFetch,
        rpcUrl,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.timeout(12_000),
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "getLatestBlockhash",
            params: [{ commitment: "finalized" }],
          }),
        },
        65_536,
        "Solana getLatestBlockhash"
      );
      const recentBlockhash = bhJson?.result?.value?.blockhash;
      if (!recentBlockhash) {
        return {
          ok: false,
          status: 502,
          error: redactUrlsInText(`Solana getLatestBlockhash failed: ${bhJson?.error?.message || bhRes.status}`),
        };
      }

      const priorityFeeMicroLamports = await fetchHeliusPriorityFeeMicroLamports({
        rpcUrl,
        accountKeys: [signerAddress, SOLANA_MEMO_PROGRAM_ID],
        priorityLevel: "Medium",
        fetchImpl: doFetch,
      });

      let txSignature = "";
      if (mode === "privy-server-wallet") {
        const appId = (process.env.PRIVY_APP_ID || "").trim();
        const appSecret = (process.env.PRIVY_APP_SECRET || "").trim();
        const walletId = (process.env.FTDP_PRIVY_ANCHOR_WALLET_ID || "").trim();
        let serializedBase64 = "";
        if (priorityFeeMicroLamports > 0) {
          const withBudget = buildUnsignedSolanaTxFromInstructions({
            payerPubkeyBase58: signerAddress,
            recentBlockhash,
            instructions: [
              buildSetComputeUnitLimitInstruction(memoCuLimit),
              buildSetComputeUnitPriceInstruction(priorityFeeMicroLamports),
              buildSolanaMemoInstruction(memo, signerAddress),
            ],
          });
          serializedBase64 =
            withBudget.byteLength <= SOLANA_LEGACY_TX_MAX_BYTES
              ? withBudget.serializedBase64
              : buildUnsignedSolanaMemoTx({ payerPubkeyBase58: signerAddress, recentBlockhash, memo }).serializedBase64;
        } else {
          serializedBase64 = buildUnsignedSolanaMemoTx({
            payerPubkeyBase58: signerAddress,
            recentBlockhash,
            memo,
          }).serializedBase64;
        }

        const rpcBody: Record<string, unknown> = {
          method: "signAndSendTransaction",
          caip2,
          params: {
            transaction: serializedBase64,
            encoding: "base64",
          },
        };
        if (sponsorGas) rpcBody.sponsor = true;

        const arTag = arweaveTxId ? arweaveTxId.slice(0, 16) : "noar";
        const forceDayTag = params.idempotencyDayKey
          ? `-d${params.idempotencyDayKey.replace(/[^0-9-]/g, "")}`
          : params.force
            ? `-f${dayKey}`
            : "";
        const idempotencyKey = `ftdp-anchor-${params.networkDigest.slice(2, 18)}-${(params.consentRevocationRoot || "000000000000").slice(2, 14)}-${arTag}${forceDayTag}`;
        const { res: privyRes, json: privyJson } = await fetchJsonWithCap<{
          data?: { hash?: string; signature?: string; transaction_id?: string };
          error?: string;
          message?: string;
        }>(
          doFetch,
          `${PRIVY_API_BASE_URL}/wallets/${encodeURIComponent(walletId)}/rpc`,
          {
            method: "POST",
            headers: {
              ...buildPrivyHeaders(appId, appSecret),
              "privy-idempotency-key": idempotencyKey,
            },
            signal: AbortSignal.timeout(15_000),
            body: JSON.stringify(rpcBody),
          },
          65_536,
          "Privy signAndSendTransaction"
        );

        txSignature = (privyJson?.data?.hash || privyJson?.data?.signature || "").trim();
        if (!privyRes.ok || !txSignature) {
          return {
            ok: false,
            status: 502,
            error: redactUrlsInText(
              `Privy signAndSendTransaction failed (${privyRes.status}): ${privyJson?.error || privyJson?.message || "no tx hash"}`
            ),
          };
        }
      } else {
        let serializedBase64 = "";
        if (priorityFeeMicroLamports > 0) {
          const withBudget = buildSignedSolanaTxFromInstructions({
            secretKeyRaw: localKeypairRaw,
            recentBlockhash,
            instructions: [
              buildSetComputeUnitLimitInstruction(memoCuLimit),
              buildSetComputeUnitPriceInstruction(priorityFeeMicroLamports),
              buildSolanaMemoInstruction(memo, signerAddress),
            ],
          });
          if (withBudget.byteLength <= SOLANA_LEGACY_TX_MAX_BYTES) {
            serializedBase64 = withBudget.serializedBase64;
            signerAddress = withBudget.signerPubkeyBase58;
          }
        }
        if (!serializedBase64) {
          const signed = buildSignedSolanaMemoTx({
            secretKeyRaw: localKeypairRaw,
            recentBlockhash,
            memo,
          });
          serializedBase64 = signed.serializedBase64;
          signerAddress = signed.signerPubkeyBase58;
        }

        const { res: sendRes, json: sendJson } = await fetchJsonWithCap<{
          result?: string;
          error?: { message?: string };
        }>(
          doFetch,
          rpcUrl,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: AbortSignal.timeout(12_000),
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 2,
              method: "sendTransaction",
              params: [serializedBase64, { encoding: "base64", preflightCommitment: "confirmed" }],
            }),
          },
          65_536,
          "Solana sendTransaction"
        );
        if (!sendRes.ok) {
          return { ok: false, status: 502, error: `Solana sendTransaction HTTP ${sendRes.status}` };
        }
        txSignature = (sendJson?.result || "").trim();
        if (!txSignature) {
          return {
            ok: false,
            status: 502,
            error: redactUrlsInText(`Solana sendTransaction failed: ${sendJson?.error?.message || sendRes.status}`),
          };
        }
      }
      if (!isValidSolanaSignature(txSignature)) {
        return { ok: false, status: 502, error: "Solana anchor returned invalid transaction signature" };
      }

      // Record accepted broadcast against cooldown & daily cap immediately (prevents 504 retry storms exceeding cap)
      const broadcastAtMs = Date.now();
      budget.lastBroadcastMs = broadcastAtMs;
      budget.count += 1;
      storeAnchorBudgets.set(params.store, budget);
      ag.solanaAnchorBudget = {
        dayKey,
        count: budget.count,
        lastBroadcastMs: budget.lastBroadcastMs,
      };
      params.store.persist();

      // Poll getSignatureStatuses with progressive backoff before persisting anchor or clearing pendingArweaveUploads
      const isProdRuntime =
        process.env.NODE_ENV === "production" || Boolean(process.env.RAILWAY_ENVIRONMENT);
      const requireConfirmation =
        params.requireConfirmation ??
        (process.env.FTDP_SOLANA_CONFIRM_ANCHOR !== undefined
          ? process.env.FTDP_SOLANA_CONFIRM_ANCHOR.trim().toLowerCase() !== "false"
          : isProdRuntime);
      const confirmBackoffMs = [1500, 2000, 2500, 3000, 4000, 5000, 5000, 5000, 5000, 5000, 5000];
      const maxAttempts = requireConfirmation ? confirmBackoffMs.length + 1 : 2;
      let confirmed = false;
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        try {
          const { res: statusRes, json: stJson } = await fetchJsonWithCap<{
            result?: { value?: Array<{ err?: unknown; confirmationStatus?: string | null } | null> };
          }>(
            doFetch,
            rpcUrl,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              signal: AbortSignal.timeout(8_000),
              body: JSON.stringify({
                jsonrpc: "2.0",
                id: 3,
                method: "getSignatureStatuses",
                params: [[txSignature], { searchTransactionHistory: true }],
              }),
            },
            65_536,
            "Solana getSignatureStatuses"
          );
          if (statusRes.ok) {
            const st = stJson?.result?.value?.[0];
            if (st && st.err !== null && st.err !== undefined) {
              return { ok: false, status: 502, error: "Solana anchor transaction failed on-chain" };
            }
            if (
              st &&
              st.err === null &&
              (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")
            ) {
              confirmed = true;
              break;
            }
          }
        } catch {
          // Retry transient RPC failures across polling attempts
        }
        if (attempt + 1 < maxAttempts) {
          const waitMs = requireConfirmation ? confirmBackoffMs[attempt] ?? 5000 : 10;
          await new Promise((r) => setTimeout(r, waitMs));
        }
      }
      if (!confirmed && requireConfirmation) {
        return {
          ok: false,
          status: 504,
          error: `Solana anchor transaction ${txSignature} not yet confirmed on-chain; keeping pending Arweave cache for retry`,
        };
      }

      pendingArweaveUploads.delete(cacheKey);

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
        explorerUrl: buildSolscanTxUrl(txSignature, cluster),
      };

      if (persistGlobal) {
        ag.solanaEpochAnchor = anchor;
      }
      params.store.persist();
      return { ok: true, anchor };
    } catch (err) {
      return {
        ok: false,
        status: 502,
        error: err instanceof Error ? redactUrlsInText(err.message) : "Solana epoch anchor failed",
      };
    }
  };

  const promise = run();
  inFlightAnchorPromises.set(singleFlightKey, promise);
  try {
    return await promise;
  } finally {
    inFlightAnchorPromises.delete(singleFlightKey);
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
  const numRequiredSignatures = messageBytes[0] || 1;
  const wireTx = Buffer.concat([
    encodeCompactU16(numRequiredSignatures),
    Buffer.alloc(64 * numRequiredSignatures, 0),
    messageBytes,
  ]);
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
  const numRequiredSignatures = messageBytes[0] || 1;
  if (numRequiredSignatures !== 1) {
    throw new Error(
      `buildSignedSolanaTxFromInstructions supports exactly 1 required signer (got ${numRequiredSignatures})`
    );
  }
  const sig = crypto.sign(null, messageBytes, privateKey);
  const wireTx = Buffer.concat([encodeCompactU16(1), sig, messageBytes]);
  return {
    serializedBase64: wireTx.toString("base64"),
    byteLength: wireTx.length,
    signatureBase58: base58Encode(sig),
    signerPubkeyBase58,
  };
}

const SPLITTER_INFO_DISCRIMINATOR = crypto
  .createHash("sha256")
  .update("account:SplitterInfo", "utf8")
  .digest()
  .subarray(0, 8);

export async function fetchSolanaSplitterOwner(params: {
  rpcUrl: string;
  splitterPda: string;
  expectedProgramId?: string;
  fetchImpl?: typeof fetch;
}): Promise<string | null> {
  const doFetch = params.fetchImpl || fetch;
  try {
    const { res, json } = await fetchJsonWithCap<{
      result?: { value?: { owner?: string; data?: [string, string] | string } | null };
    }>(
      doFetch,
      params.rpcUrl,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(10_000),
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getAccountInfo",
          params: [params.splitterPda, { encoding: "base64", commitment: "finalized" }],
        }),
      },
      262_144,
      "Solana getAccountInfo"
    );
    if (!res.ok) return null;
    const value = json?.result?.value;
    if (!value) return null;
    if (params.expectedProgramId && value.owner !== params.expectedProgramId) {
      return null;
    }
    const rawData = value.data;
    const b64 = Array.isArray(rawData) ? rawData[0] : typeof rawData === "string" ? rawData : "";
    if (!b64) return null;
    const buf = Buffer.from(b64, "base64");
    if (buf.length < 40) return null;
    if (!buf.subarray(0, 8).equals(SPLITTER_INFO_DISCRIMINATOR)) {
      return null;
    }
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
  const prior = inFlightModifySharesByUnion.get(params.union.id);
  const run = async (): Promise<SolanaModifySharesSyncResult> => {
    if (prior) {
      await prior.catch(() => {});
    }
    return broadcastSolanaModifySharesChunksUnlocked(params);
  };
  const promise = run();
  inFlightModifySharesByUnion.set(params.union.id, promise);
  try {
    return await promise;
  } finally {
    if (inFlightModifySharesByUnion.get(params.union.id) === promise) {
      inFlightModifySharesByUnion.delete(params.union.id);
    }
  }
}

async function broadcastSolanaModifySharesChunksUnlocked(params: {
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

  const rpcUrl = assertSafeExternalUrl(
    resolveSolanaRpcUrl(env),
    "Solana RPC URL"
  );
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
    signerAddress = await resolvePrivyAnchorWalletAddress({ appId, appSecret, walletId, env, doFetch });
  }

  // Preflight check: verify signer matches live SplitterInfo.owner AND program owner/discriminator
  const onChainOwner = await fetchSolanaSplitterOwner({
    rpcUrl,
    splitterPda: union.solana.splitterPda,
    expectedProgramId: union.solana.programId,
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

  // Preflight: detect which changed contributors already have an initialized UserInfo PDA on-chain
  // so new contributors execute `add_user` (initializing with target shares) instead of reverting on `modify_shares`.
  const existingUserSet = new Set<string>();
  let userPdaCheckAvailable = false;
  try {
    const derivedEntries = changedUpdates.map((u) => ({
      shareholder: u.shareholder,
      userInfo: deriveAdminUnionPdas({
        programId: union.solana!.programId,
        splitterInfo: union.solana!.splitterPda,
        user: u.shareholder,
      }).userInfo,
    }));
    const existingAll: boolean[] = [];
    let rpcOk = true;
    for (let i = 0; i < derivedEntries.length; i += 100) {
      const slice = derivedEntries.slice(i, i + 100);
      const { res: acctRes, json: acctJson } = await fetchJsonWithCap<{
        result?: { value?: Array<{ owner?: string } | null> };
        error?: unknown;
      }>(
        doFetch,
        rpcUrl,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.timeout(12_000),
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "getMultipleAccounts",
            params: [slice.map((e) => e.userInfo), { encoding: "base64", commitment: "confirmed" }],
          }),
        },
        524_288,
        "Solana getMultipleAccounts"
      );
      if (!acctRes.ok || acctJson?.error || !Array.isArray(acctJson?.result?.value)) {
        rpcOk = false;
        break;
      }
      for (const v of acctJson.result.value) {
        existingAll.push(Boolean(v && v.owner === union.solana!.programId));
      }
    }
    if (rpcOk && existingAll.length === derivedEntries.length) {
      userPdaCheckAvailable = true;
      for (let i = 0; i < derivedEntries.length; i += 1) {
        if (existingAll[i]) existingUserSet.add(derivedEntries[i].shareholder);
      }
    }
  } catch {
    // Graceful fallback when mock RPC / endpoint lacks getMultipleAccounts support
    userPdaCheckAvailable = false;
  }

  const priorityFeeMicroLamports = await fetchHeliusPriorityFeeMicroLamports({
    rpcUrl,
    accountKeys: [signerAddress, union.solana.splitterPda, union.solana.programId],
    priorityLevel: "Medium",
    fetchImpl: doFetch,
  });

  const pendingChunks: SolanaShareUpdate[][] = [...chunksOfUpdates];
  const sizeProbeBlockhash = base58Encode(Buffer.alloc(32, 1));
  try {
  while (pendingChunks.length > 0) {
    const updateChunk = pendingChunks.shift()!;
    const baseIxs: SolanaTransactionInstruction[] = userPdaCheckAvailable
      ? updateChunk.map((u) =>
          existingUserSet.has(u.shareholder)
            ? solClient.buildAdminModifySharesInstructions(signerAddress, [u])[0]
            : buildAdminAddUserInstruction({
                programId: union.solana!.programId,
                signer: signerAddress,
                splitterInfo: union.solana!.splitterPda,
                user: u.shareholder,
                shares: u.shares,
              })
        )
      : solClient.buildAdminModifySharesInstructions(signerAddress, updateChunk);
    const ixsWithBudget =
      priorityFeeMicroLamports > 0
        ? [
            buildSetComputeUnitLimitInstruction(Math.min(1_400_000, 50_000 + baseIxs.length * 45_000)),
            buildSetComputeUnitPriceInstruction(priorityFeeMicroLamports),
            ...baseIxs,
          ]
        : baseIxs;

    const probeTx = buildUnsignedSolanaTxFromInstructions({
      payerPubkeyBase58: signerAddress,
      recentBlockhash: sizeProbeBlockhash,
      instructions: ixsWithBudget,
    });
    let ixs = ixsWithBudget;
    if (probeTx.byteLength > SOLANA_LEGACY_TX_MAX_BYTES) {
      if (updateChunk.length > 1) {
        const mid = Math.ceil(updateChunk.length / 2);
        pendingChunks.unshift(updateChunk.slice(mid));
        pendingChunks.unshift(updateChunk.slice(0, mid));
        continue;
      }
      if (priorityFeeMicroLamports > 0) {
        const bareProbe = buildUnsignedSolanaTxFromInstructions({
          payerPubkeyBase58: signerAddress,
          recentBlockhash: sizeProbeBlockhash,
          instructions: baseIxs,
        });
        if (bareProbe.byteLength <= SOLANA_LEGACY_TX_MAX_BYTES) {
          ixs = baseIxs;
        } else {
          throw new Error(`Solana modify_shares tx chunk exceeded 1232B MTU (${bareProbe.byteLength}B)`);
        }
      } else {
        throw new Error(`Solana modify_shares tx chunk exceeded 1232B MTU (${probeTx.byteLength}B)`);
      }
    }

    const { res: bhRes, json: bhJson } = await fetchJsonWithCap<{
      result?: { value?: { blockhash?: string } };
    }>(
      doFetch,
      rpcUrl,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(12_000),
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getLatestBlockhash",
          params: [{ commitment: "finalized" }],
        }),
      },
      65_536,
      "Solana getLatestBlockhash"
    );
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
      const { res: sendRes, json: sendJson } = await fetchJsonWithCap<{
        result?: string;
        error?: { message?: string };
      }>(
        doFetch,
        rpcUrl,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.timeout(12_000),
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            method: "sendTransaction",
            params: [signed.serializedBase64, { encoding: "base64", preflightCommitment: "confirmed" }],
          }),
        },
        65_536,
        "Solana sendTransaction"
      );
      txSig = (sendJson?.result || "").trim();
      if (!sendRes.ok || !txSig) {
        throw new Error(
          redactUrlsInText(`Solana modify_shares sendTransaction failed: ${sendJson?.error?.message || sendRes.status}`)
        );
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
      const chunkDigest = crypto
        .createHash("sha256")
        .update(
          `${union.id}:${recentBlockhash}:${updateChunk.map((u) => `${u.shareholder}=${u.shares}`).join(",")}`,
          "utf8"
        )
        .digest("hex")
        .slice(0, 24);
      const { res: privyRes, json: privyJson } = await fetchJsonWithCap<{
        data?: { hash?: string; signature?: string };
        error?: string;
        message?: string;
      }>(
        doFetch,
        `${PRIVY_API_BASE_URL}/wallets/${encodeURIComponent(walletId)}/rpc`,
        {
          method: "POST",
          headers: {
            ...buildPrivyHeaders(appId, appSecret),
            "privy-idempotency-key": `ftdp-modshares-${union.id.slice(0, 16)}-${chunkDigest}`,
          },
          signal: AbortSignal.timeout(15_000),
          body: JSON.stringify({
            method: "signAndSendTransaction",
            caip2,
            params: {
              transaction: unsigned.serializedBase64,
              encoding: "base64",
            },
          }),
        },
        65_536,
        "Privy modify_shares"
      );
      txSig = (privyJson?.data?.hash || privyJson?.data?.signature || "").trim();
      if (!privyRes.ok || !txSig) {
        throw new Error(
          redactUrlsInText(`Privy modify_shares failed: ${privyJson?.error || privyJson?.message || privyRes.status}`)
        );
      }
    }
    if (!isValidSolanaSignature(txSig)) {
      throw new Error("Solana modify_shares returned invalid transaction signature");
    }

    // Confirm on-chain status with progressive backoff before updating ag.lastAppliedSolanaShares (prevents permanent drift on dropped/failed txs)
    const modConfirmBackoffMs = [1500, 2000, 2500, 3000, 4000, 5000, 5000, 5000, 5000, 5000, 5000];
    const modMaxAttempts = modConfirmBackoffMs.length + 1;
    let confirmed = false;
    for (let attempt = 0; attempt < modMaxAttempts; attempt += 1) {
      try {
        const { res: stRes, json: stJson } = await fetchJsonWithCap<{
          result?: {
            value?: Array<{ err?: unknown; confirmationStatus?: string | null } | null>;
          };
        }>(
          doFetch,
          rpcUrl,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: AbortSignal.timeout(8_000),
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 3,
              method: "getSignatureStatuses",
              params: [[txSig], { searchTransactionHistory: true }],
            }),
          },
          65_536,
          "Solana getSignatureStatuses"
        );
        if (stRes.ok) {
          const st = stJson?.result?.value?.[0];
          if (st && st.err !== null && st.err !== undefined) {
            throw new Error(`Solana modify_shares transaction failed on-chain: ${txSig}`);
          }
          if (
            st &&
            st.err === null &&
            (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")
          ) {
            confirmed = true;
            break;
          }
        }
      } catch (pollErr) {
        if (pollErr instanceof Error && pollErr.message.includes("failed on-chain")) {
          throw pollErr;
        }
        // Retry transient RPC failures during confirmation polling
      }
      if (attempt + 1 < modMaxAttempts) {
        await new Promise((r) => setTimeout(r, modConfirmBackoffMs[attempt] ?? 5000));
      }
    }
    if (!confirmed) {
      throw new Error(`Solana modify_shares transaction not yet confirmed: ${txSig}; local share state left unchanged for safe retry`);
    }

    txSignatures.push(txSig);
    for (const u of updateChunk) {
      ag.lastAppliedSolanaShares[union.id][u.shareholder] = u.shares;
      if (userPdaCheckAvailable) existingUserSet.add(u.shareholder);
    }
    store.persist();
  }
  } catch (err) {
    const wrapped =
      err instanceof Error ? new Error(redactUrlsInText(err.message)) : new Error(redactUrlsInText(String(err)));
    (wrapped as Error & { txSignatures?: string[] }).txSignatures = txSignatures;
    throw wrapped;
  }

  return {
    status: "broadcasted",
    changedCount: changedUpdates.length,
    totalContributors: solanaUpdates.length,
    chunkCount: txSignatures.length,
    txSignatures,
  };
}
