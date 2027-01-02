import crypto from "crypto";
import fs from "fs";
import path from "path";
import http, { IncomingMessage, ServerResponse } from "http";
import { ethers } from "ethers";
import {
  ACCESS_PERMISSIONS_ABI,
  ConsentMerkleTree,
  DataUnionRecord,
  DeploymentConfig,
  ETH_MAINNET_USDC_ADDRESS,
  FtdpRecord,
  isValidBytes32,
  isValidPayoutWallet,
  isValidSolanaPubkey,
  MarketOfferSummary,
  MeteringResult,
  normalizeOptInFlags,
  SOLANA_MAINNET_USDC_MINT,
  UsdcPayoutRail,
} from "@ftdp/sdk";
import { FtdpStore, type DefraOutboxPayload } from "./store";
import { validateFtdpRecord } from "./validation";
import { DefraClient } from "./defraClient";
import { isEncryptedPiiEnvelope, isHighEntropyClientVaultKey, PiiEnvelopeCrypto } from "./piiCrypto";
import { ChainBridge } from "./chainBridge";
import { GrantExpirationReaper } from "./reaper";
import {
  buildMetaVerificationTag,
  createDomainChallenge,
  isOriginAllowedForDeployment,
  isVerifiedOriginAcrossDeployments,
  normalizeDomain,
  TxtResolver,
  verifyDomainHtmlMeta,
  verifyDomainTxtRecord,
} from "./domains";
import { verifySolanaEd25519Signature } from "./solanaAuth";
import { verifyPrivyAccessToken } from "./privyAuth";
import {
  canManageDeployment,
  getAuthSession,
  isDeploymentOwned,
  signJwt,
  walletsEqual,
} from "./auth";
import { meterUnionContributionsAsync } from "./metering";
import {
  ensureAgenticState,
  getOrInitEpochNoiseSecret,
  pruneAgenticMap,
  resolveCanonicalUnionId,
} from "./agentic/agenticStore";
import {
  CANONICAL_OPEN_B2B_UNIONS,
  enrollDeploymentInRelevantUnions,
} from "./agentic/unionRouting";
import {
  createDeterministicByteStream,
  DEFAULT_DP_DELTA,
  deriveRegionCohortFromHeaders,
  describeSubregionCohort,
  epsilonDeltaToRho,
  getRegionParentCountry,
  isAntiReconstructionStrict,
  resolveEnrichedRegionCohort,
  rhoToSigmaSquared,
  sampleDiscreteGaussian,
} from "./agentic/privacyMath";
import {
  ensureDeploymentPrivateUnion,
  extractCallerIdentities,
  pruneAllExpiredCleanRoomDatasets,
  sanitizePrivateUnionForCaller,
} from "./agentic/enterpriseRooms";
import { PublisherSybilLimiter, scanForRawPii } from "./agentic/piiGuard";
import { tryHandleAgenticRoute } from "./agentic/router";
import {
  extractHeliusWebhookSignatures,
  hasKnownOrSeenForceRevokeTx,
  ingestForceRevoke,
  rememberNonRevokeTx,
} from "./agentic/forceRevoke";
import { fetchJsonWithCap, redactUrlsInText, resolveSolanaRpcUrl } from "./agentic/solanaAnchor";
import { SafeFetchOptions } from "./agentic/ssrfGuard";
import {
  buildDeploymentOwnerContextPack,
  handleDeploymentTalk,
} from "./agentic/deploymentTalk";
import {
  applyHistoricalImportBatchAsync,
  computeActiveFlagsMask,
  validateHistoricalImportBatch,
} from "./agentic/historicalImport";
import { runAnalyticsConnectorBackfill } from "./agentic/connectors";
import { getCompliancePlanStatus } from "./agentic/complianceBilling";
import { upsertDomainConsentManifest } from "./agentic/postSsl";
import { UnionChatRateLimiter, UnionChatTurn } from "./agentic/unionChat";
import { X402PaymentVerifier } from "./agentic/x402";

export { SOLANA_MAINNET_USDC_MINT, ETH_MAINNET_USDC_ADDRESS };

export type CanReadVerifier = (params: {
  grantee: string;
  grantorDeploymentId: string;
  uidHash: string;
  dataId: string;
  merkleFlags: bigint;
  merkleProof: string[];
}) => Promise<boolean>;

export interface FtdpServerOptions {
  store: FtdpStore;
  apiKey?: string;
  jwtSecret?: string;
  corsOrigin?: string;
  rpcUrl?: string;
  accessPermissionsAddress?: string;
  canReadVerifier?: CanReadVerifier;
  rateLimitPerMinute?: number;
  authedRateLimitPerMinute?: number;
  defraClient?: DefraClient;
  x402PaymentVerifier?: X402PaymentVerifier;
  outboundFetchOpts?: Pick<SafeFetchOptions, "lookupAll" | "fetchImpl" | "timeoutMs">;
  sybilMaxPerWindow?: number;
  chatMaxPerWindow?: number;
  chatEnv?: NodeJS.ProcessEnv;
  publicApiBaseUrl?: string;
  piiCrypto?: PiiEnvelopeCrypto;
  chainBridge?: ChainBridge;
  reaper?: GrantExpirationReaper;
  requireWriterSignature?: boolean;
  txtResolver?: TxtResolver;
  privyAppId?: string;
  privyVerificationKey?: string;
  /** Optional server-side clock override (seconds) for deterministic testing */
  nowSec?: () => number;
  /** Optional override for strict anti-reconstruction enforcement (auto-on in production) */
  antiReconstructionStrict?: boolean;
}

const MAX_BODY_BYTES = 1024 * 1024; // 1 MiB

class HttpError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

function safeDecodeParam(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new HttpError(400, "Malformed URL path parameter");
  }
}

function safeParseBigInt(raw: unknown, fieldName: string, fallback: bigint): bigint {
  if (raw === undefined || raw === null || raw === "") return fallback;
  if (typeof raw !== "string" && typeof raw !== "number" && typeof raw !== "bigint") {
    throw new HttpError(400, `${fieldName} must be an integer string`);
  }
  try {
    const val = BigInt(raw);
    if (val < 0n) throw new Error("negative");
    return val;
  } catch {
    throw new HttpError(400, `Invalid ${fieldName}: must be a non-negative integer`);
  }
}

function safeVerifyEip191(message: string, signature: string): string | null {
  try {
    return ethers.verifyMessage(message, signature);
  } catch {
    return null;
  }
}

function timingSafeStringEqual(a: string, b: string): boolean {
  // Compare fixed-length SHA-256 digests so byte length of secrets is never leaked
  const digestA = crypto.createHash("sha256").update(a, "utf8").digest();
  const digestB = crypto.createHash("sha256").update(b, "utf8").digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

function normalizeClientIpBucket(rawIp: string): string {
  const cleaned = (rawIp || "unknown").trim().toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  if (cleaned.startsWith("::ffff:")) {
    const v4 = cleaned.slice(7);
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(v4)) return v4;
  }
  if (!cleaned.includes(":")) return cleaned;
  // Mask IPv6 clients to their /64 prefix to prevent rotating interface IDs from bypassing rate limits
  const halves = cleaned.split("::");
  if (halves.length > 2) return cleaned;
  const expand = (part: string) => (part ? part.split(":").filter(Boolean) : []);
  const left = expand(halves[0]);
  const right = halves.length === 2 ? expand(halves[1]) : [];
  const missing = 8 - (left.length + right.length);
  const full = halves.length === 2 && missing >= 0
    ? [...left, ...new Array<string>(missing).fill("0"), ...right]
    : left;
  if (full.length >= 4) {
    return `${full.slice(0, 4).map((h) => h.padStart(4, "0")).join(":")}::/64`;
  }
  return cleaned;
}

function setBoundedMap<K, V>(
  map: Map<K, V>,
  key: K,
  value: V,
  maxSize: number,
  isExpired?: (val: V) => boolean
): void {
  if (!map.has(key) && map.size >= maxSize) {
    if (isExpired) {
      for (const [k, v] of map.entries()) {
        if (isExpired(v)) map.delete(k);
      }
    }
    if (map.size >= maxSize) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
  }
  map.set(key, value);
}

function parseStructuredEip191(message: string): {
  structured: boolean;
  host?: string;
  deploymentId?: string;
  action?: string;
  issuedAt?: number;
  expiresAt?: number;
  nonce?: string;
} {
  const trimmed = message.trim();
  if (trimmed.startsWith("{")) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        const parseTs = (v: unknown): number | undefined => {
          if (typeof v === "number" && Number.isFinite(v)) return v > 1e12 ? Math.floor(v / 1000) : Math.floor(v);
          if (typeof v === "string" && v.trim()) {
            const num = Number(v.trim());
            if (Number.isFinite(num)) return num > 1e12 ? Math.floor(num / 1000) : Math.floor(num);
            const ms = Date.parse(v.trim());
            if (Number.isFinite(ms)) return Math.floor(ms / 1000);
          }
          return undefined;
        };
        return {
          structured: true,
          host: typeof obj.domain === "string" ? obj.domain : typeof obj.host === "string" ? obj.host : undefined,
          deploymentId: typeof obj.deploymentId === "string" ? obj.deploymentId : undefined,
          action: typeof obj.action === "string" ? obj.action : undefined,
          issuedAt: parseTs(obj.issuedAt),
          expiresAt: parseTs(obj.expiresAt),
          nonce: typeof obj.nonce === "string" ? obj.nonce.trim() : undefined,
        };
      }
    } catch {
      return { structured: false };
    }
  }
  const hasKeyedLines = /^(?:Domain|Host|Deployment|Nonce|IssuedAt|ExpiresAt|Issued At|Expiration Time):/im.test(trimmed);
  if (!hasKeyedLines) return { structured: false };
  const field = (names: string[]): string | undefined => {
    for (const name of names) {
      const m = trimmed.match(new RegExp(`^${name}\\s*:\\s*(.+)$`, "im"));
      if (m) return m[1].trim();
    }
    return undefined;
  };
  const parseTsStr = (s?: string): number | undefined => {
    if (!s) return undefined;
    const num = Number(s);
    if (Number.isFinite(num)) return num > 1e12 ? Math.floor(num / 1000) : Math.floor(num);
    const ms = Date.parse(s);
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : undefined;
  };
  return {
    structured: true,
    host: field(["Domain", "Host"]),
    deploymentId: field(["Deployment", "DeploymentId"]),
    action: field(["Action"]),
    issuedAt: parseTsStr(field(["IssuedAt", "Issued At"])),
    expiresAt: parseTsStr(field(["ExpiresAt", "Expiration Time"])),
    nonce: field(["Nonce"]),
  };
}

function generateDeploymentWriteToken(): { writeToken: string; writeTokenHash: string } {
  const writeToken = `ftdp_wt_${crypto.randomBytes(24).toString("hex")}`;
  const writeTokenHash = crypto.createHash("sha256").update(writeToken, "utf8").digest("hex");
  return { writeToken, writeTokenHash };
}

function sanitizeErrorOrigin(origin: string | undefined): string {
  if (!origin) return "(missing)";
  return origin.replace(/[\r\n\t\x00-\x1f\x7f]/g, "").slice(0, 120);
}

function isZeroPiiWebSdkPayload(raw: unknown): boolean {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const obj = raw as Record<string, unknown>;
  const meta = obj.meta;
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return false;
  if ((meta as Record<string, unknown>).source !== "webSdk") return false;
  const pii = obj.pii;
  if (pii === undefined || pii === null) return true;
  return typeof pii === "object" && !Array.isArray(pii) && Object.keys(pii as Record<string, unknown>).length === 0;
}

const MAX_NONCE_WALLETS = 10_000;
const MAX_NONCES_PER_WALLET = 5;
const MAX_RATE_BUCKETS = 10_000;
const MAX_VAULT_CACHE_ENTRIES = 2_000;
const MAX_EIP191_NONCES = 10_000;
const MAX_DOMAINS_PER_DEPLOYMENT = 20;
const MAX_DEPLOYMENTS_PER_OWNER = 50;

function sanitizeDeploymentForCaller(
  dep: DeploymentConfig,
  canViewPrivate: boolean,
  strictPublicCatalog = false
): Partial<DeploymentConfig> {
  if (canViewPrivate) return dep;
  if (strictPublicCatalog) {
    return {
      id: dep.id,
      name: dep.name,
      flags: dep.flags,
      createdAt: dep.createdAt,
    };
  }
  const { ownerEmail: _e, ownerPrivyId: _p, ...publicDep } = dep;
  return publicDep;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0
  );
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

async function readRawBody(req: IncomingMessage): Promise<string> {
  const timeoutMs = Math.max(1_000, Number(process.env.FTDP_BODY_TIMEOUT_MS || 15_000));
  return new Promise<string>((resolve, reject) => {
    let total = 0;
    let settled = false;
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new HttpError(408, "Request body timeout"));
      req.destroy();
    }, timeoutMs);
    timer.unref?.();
    const finish = (err: Error | null, body = "") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(body);
    };
    req.on("data", (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        finish(new HttpError(413, "Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => finish(null, Buffer.concat(chunks).toString("utf8")));
    req.on("error", (err) => finish(err instanceof Error ? err : new Error(String(err))));
  });
}

export function createFtdpServer(options: FtdpServerOptions) {
  const store = options.store;
  const jwtSecret = options.jwtSecret || crypto.randomBytes(32).toString("hex");
  const corsOrigin = options.corsOrigin || "*";
  const rateLimitPerMinute = options.rateLimitPerMinute ?? 600;
  const authedRateLimitPerMinute =
    options.authedRateLimitPerMinute ??
    Math.max(600, Number(process.env.FTDP_AUTHED_RATE_LIMIT_PER_MIN || 60_000));
  const publicWebSdkRateLimitPerMinute = Math.max(
    10,
    Number(process.env.FTDP_PUBLIC_WEBSDK_RATE_LIMIT_PER_MIN || 120)
  );
  const currentNowSec = options.nowSec ?? (() => Math.floor(Date.now() / 1000));

  let draining = false;
  const setDraining = (next: boolean) => {
    draining = next;
  };
  const nonces = new Map<string, Array<{ nonce: string; expiresAt: number }>>();
  const rateBuckets = new Map<string, { count: number; resetAt: number }>();
  const authedRateBuckets = new Map<string, { count: number; resetAt: number }>();
  const publicWebSdkRateBuckets = new Map<string, { count: number; resetAt: number }>();
  const domainVerifyBuckets = new Map<string, { count: number; resetAt: number }>();
  const usedEip191Nonces = new Map<string, number>();
  const vaultBalanceCache = new Map<string, { balanceUsdc: number; verified: boolean; checkedAt: number }>();
  const meterCache = new Map<string, { expiresAtMs: number; result: unknown }>();
  const sybilLimiter = new PublisherSybilLimiter(options.sybilMaxPerWindow ?? 120, 60_000);
  const chatLimiter = new UnionChatRateLimiter(options.chatMaxPerWindow ?? 25, 5 * 60_000);
  const receiptSigningSecret = process.env.FTDP_RECEIPT_SIGNING_SECRET || jwtSecret;
  const csvExportPepper = Buffer.from(
    crypto.hkdfSync(
      "sha256",
      Buffer.from((process.env.FTDP_CSV_EXPORT_PEPPER || receiptSigningSecret).trim(), "utf8"),
      Buffer.from("ftdp-csv-export-pepper-salt-v1", "utf8"),
      Buffer.from("pii-hash-hmac-v1", "utf8"),
      32
    )
  );
  if (!process.env.FTDP_RECEIPT_SIGNING_SECRET && (process.env.NODE_ENV === "production" || process.env.RAILWAY_ENVIRONMENT)) {
    console.warn("[ftdp-node] FTDP_RECEIPT_SIGNING_SECRET is not set; falling back to jwtSecret. Persisted receipts may fail verification across restarts.");
  }
  let lastPruneMs = Date.now();
  let warnedMissingPublicApiUrl = false;

  const issueWalletNonce = (walletKey: string, nonce: string, expiresAt: number) => {
    const nowMs = Date.now();
    const existing = (nonces.get(walletKey) || []).filter((n) => nowMs < n.expiresAt);
    existing.push({ nonce, expiresAt });
    const bounded = existing.length > MAX_NONCES_PER_WALLET
      ? existing.slice(existing.length - MAX_NONCES_PER_WALLET)
      : existing;
    setBoundedMap(
      nonces,
      walletKey,
      bounded,
      MAX_NONCE_WALLETS,
      (entries) => entries.every((e) => nowMs >= e.expiresAt)
    );
  };

  const findMatchingWalletNonce = (
    walletKey: string,
    verifier: (nonce: string) => boolean
  ): string | null => {
    const nowMs = Date.now();
    const active = (nonces.get(walletKey) || []).filter((n) => nowMs < n.expiresAt);
    if (active.length === 0) {
      nonces.delete(walletKey);
      return null;
    }
    const idx = active.findIndex((n) => verifier(n.nonce));
    if (idx < 0) {
      nonces.set(walletKey, active);
      return null;
    }
    const [matched] = active.splice(idx, 1);
    if (active.length === 0) nonces.delete(walletKey);
    else nonces.set(walletKey, active);
    return matched.nonce;
  };

  const verifyEip191WithReplayProtection = (params: {
    message: string;
    signature: string;
    expectedDeploymentId?: string;
    expectedAction: string;
    expectedHost: string;
    requireStructured: boolean;
  }): { ok: true; signer: string } | { ok: false; status: 401 | 403; error: string } => {
    const signer = safeVerifyEip191(params.message, params.signature);
    if (!signer) return { ok: false, status: 401, error: "Invalid EIP-191 signature" };

    const parsed = parseStructuredEip191(params.message);
    if (!parsed.structured) {
      if (params.requireStructured || process.env.FTDP_REQUIRE_STRUCTURED_EIP191 === "true") {
        return {
          ok: false,
          status: 401,
          error: "Structured domain-bound EIP-191 message with deploymentId, issuedAt, expiresAt, and nonce is required",
        };
      }
      return { ok: true, signer };
    }

    const nowSec = currentNowSec();
    if (!parsed.nonce || parsed.nonce.length < 8 || parsed.nonce.length > 128) {
      return { ok: false, status: 401, error: "EIP-191 message missing valid nonce (8-128 chars)" };
    }
    if (parsed.issuedAt === undefined || parsed.expiresAt === undefined) {
      return { ok: false, status: 401, error: "EIP-191 message must include issuedAt and expiresAt" };
    }
    if (parsed.issuedAt > nowSec + 30 || parsed.expiresAt <= nowSec || parsed.expiresAt - parsed.issuedAt > 300) {
      return { ok: false, status: 401, error: "EIP-191 signature expired or TTL exceeds 300 seconds" };
    }
    if (
      params.expectedDeploymentId &&
      parsed.deploymentId &&
      parsed.deploymentId.toLowerCase() !== params.expectedDeploymentId.toLowerCase()
    ) {
      return { ok: false, status: 403, error: "EIP-191 signature deploymentId mismatch" };
    }
    if (params.expectedDeploymentId && params.requireStructured && !parsed.deploymentId) {
      return { ok: false, status: 401, error: "EIP-191 message must bind deploymentId" };
    }
    if (params.requireStructured && !parsed.action) {
      return { ok: false, status: 401, error: "EIP-191 message must bind action" };
    }
    if (parsed.action && parsed.action.toLowerCase() !== params.expectedAction.toLowerCase()) {
      return { ok: false, status: 403, error: "EIP-191 signature action mismatch" };
    }
    if (params.requireStructured && !parsed.host) {
      return { ok: false, status: 401, error: "EIP-191 message must bind domain/host" };
    }
    if (parsed.host) {
      const signedHost = parsed.host.toLowerCase().replace(/^https?:\/\//, "").split("/")[0];
      if (signedHost !== params.expectedHost.toLowerCase()) {
        return { ok: false, status: 403, error: "EIP-191 signature domain/host mismatch" };
      }
    }
    const replayKey = `${signer.toLowerCase()}:${parsed.nonce}`;
    const existingExp = usedEip191Nonces.get(replayKey);
    const nowWallMs = Date.now();
    if (existingExp && existingExp > nowWallMs) {
      return { ok: false, status: 401, error: "EIP-191 signature nonce already used (replay rejected)" };
    }
    setBoundedMap(
      usedEip191Nonces,
      replayKey,
      parsed.expiresAt * 1000,
      MAX_EIP191_NONCES,
      (expMs) => nowWallMs >= expMs
    );
    return { ok: true, signer };
  };

  async function fetchSolanaUsdcVaultBalance(
    ownerPda: string,
    usdcMint: string,
    cluster: string
  ): Promise<{ balanceUsdc: number; verified: boolean }> {
    if (!ownerPda || !usdcMint || !isValidSolanaPubkey(ownerPda) || !isValidSolanaPubkey(usdcMint)) {
      return { balanceUsdc: 0, verified: false };
    }
    if (cluster === "localnet" || process.env.FTDP_DISABLE_ONCHAIN_RPC === "true" || process.env.NODE_ENV === "test") {
      return { balanceUsdc: 0, verified: false };
    }
    const cacheKey = `${cluster}:${ownerPda}:${usdcMint}`;
    const cached = vaultBalanceCache.get(cacheKey);
    if (cached && Date.now() - cached.checkedAt < 30_000) {
      return { balanceUsdc: cached.balanceUsdc, verified: cached.verified };
    }
    let rpcUrl = "";
    try {
      rpcUrl = resolveSolanaRpcUrl(
        { ...process.env, FTDP_SOLANA_CLUSTER: cluster || process.env.FTDP_SOLANA_CLUSTER }
      );
    } catch {
      return { balanceUsdc: 0, verified: false };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      const { res, json } = await fetchJsonWithCap<{
        result?: {
          value?: Array<{
            account?: { data?: { parsed?: { info?: { tokenAmount?: { uiAmount?: number } } } } };
          }>;
        };
      }>(
        fetch,
        rpcUrl,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "getTokenAccountsByOwner",
            params: [ownerPda, { mint: usdcMint }, { encoding: "jsonParsed" }],
          }),
        },
        262_144,
        "Solana USDC vault balance RPC"
      );
      if (!res.ok) {
        return { balanceUsdc: 0, verified: false };
      }
      const accounts = json?.result?.value || [];
      let total = 0;
      for (const acc of accounts) {
        const amt = acc?.account?.data?.parsed?.info?.tokenAmount?.uiAmount;
        if (typeof amt === "number" && Number.isFinite(amt) && amt > 0) {
          total += amt;
        }
      }
      const rounded = Number(total.toFixed(6));
      setBoundedMap(
        vaultBalanceCache,
        cacheKey,
        { balanceUsdc: rounded, verified: true, checkedAt: Date.now() },
        MAX_VAULT_CACHE_ENTRIES
      );
      return { balanceUsdc: rounded, verified: true };
    } catch {
      return { balanceUsdc: 0, verified: false };
    } finally {
      clearTimeout(timer);
    }
  }

  const metrics = {
    startedAt: currentNowSec(),
    totalRequests: 0,
    ingestedRecords: 0,
    readsServed: 0,
    meteringRuns: 0,
  };

  function pruneExpiredMaps(nowMs: number) {
    // Strictly time-gated cleanup (never run O(N) scans per request)
    if (nowMs - lastPruneMs < 60_000) return;
    lastPruneMs = nowMs;
    for (const [k, list] of nonces.entries()) {
      const alive = list.filter((entry) => nowMs < entry.expiresAt);
      if (alive.length === 0) nonces.delete(k);
      else if (alive.length !== list.length) nonces.set(k, alive);
    }
    for (const [k, v] of rateBuckets.entries()) {
      if (nowMs >= v.resetAt) rateBuckets.delete(k);
    }
    for (const [k, v] of authedRateBuckets.entries()) {
      if (nowMs >= v.resetAt) authedRateBuckets.delete(k);
    }
    for (const [k, v] of publicWebSdkRateBuckets.entries()) {
      if (nowMs >= v.resetAt) publicWebSdkRateBuckets.delete(k);
    }
    for (const [k, v] of domainVerifyBuckets.entries()) {
      if (nowMs >= v.resetAt) domainVerifyBuckets.delete(k);
    }
    for (const [k, expMs] of usedEip191Nonces.entries()) {
      if (nowMs >= expMs) usedEip191Nonces.delete(k);
    }
    for (const [k, v] of vaultBalanceCache.entries()) {
      if (nowMs - v.checkedAt >= 30_000) vaultBalanceCache.delete(k);
    }
    for (const [k, v] of meterCache.entries()) {
      if (nowMs >= v.expiresAtMs) meterCache.delete(k);
    }
  }

  // Optional live EVM verifier if RPC + AccessPermissions contract address are configured
  let rpcAccessContract: ethers.Contract | undefined;
  if (options.rpcUrl && options.accessPermissionsAddress) {
    const provider = new ethers.JsonRpcProvider(options.rpcUrl);
    rpcAccessContract = new ethers.Contract(options.accessPermissionsAddress, ACCESS_PERMISSIONS_ABI, provider);
  }

  const piiCrypto = options.piiCrypto ?? new PiiEnvelopeCrypto(process.env.FTDP_PII_MASTER_KEY);
  const defraClient = options.defraClient;
  const defraSyncMode: "inline" | "outbox" =
    (process.env.FTDP_DEFRADB_SYNC_MODE || "inline").trim().toLowerCase() === "outbox" ? "outbox" : "inline";
  const keepLocalPiiCache = process.env.FTDP_LOCAL_PII_CACHE === "true";
  const chainBridge = options.chainBridge;
  const reaper = options.reaper ?? new GrantExpirationReaper(defraClient, store);

  async function syncDefraRecord(
    rec: { meta: FtdpRecord["meta"]; flags: string; anon: Record<string, unknown> },
    encryptedPiiEnvelope?: { piiCiphertext: string; kmsKeyVersion: string }
  ): Promise<{ docId: string; cid?: string; piiDocId?: string }> {
    if (!defraClient) throw new Error("DefraDB client not configured");
    const created = await defraClient.createAnonRecord({
      meta: rec.meta,
      flags: rec.flags,
      anon: rec.anon,
    });
    let defraPiiDocId: string | undefined;
    try {
      if (encryptedPiiEnvelope) {
        const piiCreated = await defraClient.createPiiVaultRecord({
          recordId: rec.meta.recordId,
          deploymentId: rec.meta.deploymentId,
          uidHash: rec.meta.uidHash,
          piiCiphertext: encryptedPiiEnvelope.piiCiphertext,
          kmsKeyVersion: encryptedPiiEnvelope.kmsKeyVersion,
          timestamp: rec.meta.timestamp,
        });
        defraPiiDocId = piiCreated.docId;
      }
      await defraClient.upsertConsentState({
        deploymentId: rec.meta.deploymentId,
        uidHash: rec.meta.uidHash,
        flags: rec.flags,
        updatedAt: rec.meta.timestamp,
      });
    } catch (dualWriteErr) {
      // Best-effort compensating rollback of BOTH FtdpPiiVault and FtdpAnonRecord if secondary write fails
      if (defraPiiDocId) {
        await defraClient.deleteDocument("FtdpPiiVault", defraPiiDocId).catch(() => {});
      }
      await defraClient.deleteDocument("FtdpAnonRecord", created.docId).catch(() => {});
      throw dualWriteErr;
    }
    return defraPiiDocId ? { ...created, piiDocId: defraPiiDocId } : created;
  }

  let outboxDraining: Promise<{ drained: number; failed: number }> | null = null;
  let outboxClosed = false;
  let outboxTimer: ReturnType<typeof setInterval> | null = null;

  const defraOutboxMaxAttempts = Math.max(
    1,
    Math.min(100, Math.floor(Number(process.env.FTDP_DEFRA_OUTBOX_MAX_ATTEMPTS || 10)))
  );
  const defraOutboxLeaseSec = Math.max(
    5,
    Math.min(300, Math.floor(Number(process.env.FTDP_DEFRA_OUTBOX_LEASE_SEC || 30)))
  );
  const defraOutboxHealthyDepth = Math.max(
    100,
    Math.floor(Number(process.env.FTDP_DEFRA_OUTBOX_HEALTHY_DEPTH || 10_000))
  );

  const drainDefraOutboxOnce = async (): Promise<{ drained: number; failed: number }> => {
    if (!defraClient || outboxClosed) return { drained: 0, failed: 0 };
    if (outboxDraining) return outboxDraining;
    outboxDraining = (async () => {
      let drained = 0;
      let failed = 0;
      const nowSec = Math.floor(Date.now() / 1000);
      const due = await store.claimDueDefraOutboxAsync(nowSec, 50, defraOutboxLeaseSec);
      const ackIds: string[] = [];
      for (const item of due) {
        if (outboxClosed) break;
        // Guard against delete race: if deployment was deleted after claim, drop instead of re-inserting into DefraDB
        if (!store.state.deployments[item.deploymentId]) {
          ackIds.push(item.id);
          continue;
        }
        try {
          await syncDefraRecord(item.payload.record, item.payload.encryptedPiiEnvelope);
          if (!store.state.deployments[item.deploymentId]) {
            await defraClient.deleteDeploymentDocuments(item.deploymentId).catch(() => {});
          }
          ackIds.push(item.id);
          drained += 1;
        } catch (err) {
          failed += 1;
          const backoffSec = Math.min(60, Math.pow(2, Math.min(item.attempts, 6)));
          const errMsg = err instanceof Error ? err.message : String(err);
          await store.nackDefraOutboxAsync(
            item.id,
            Math.floor(Date.now() / 1000) + backoffSec,
            errMsg,
            defraOutboxMaxAttempts
          );
        }
      }
      if (ackIds.length > 0) {
        await store.ackDefraOutboxAsync(ackIds);
      }
      return { drained, failed };
    })().finally(() => {
      outboxDraining = null;
    });
    return outboxDraining;
  };

  const scheduleDefraOutboxDrain = () => {
    if (!defraClient || defraSyncMode !== "outbox" || outboxClosed) return;
    setImmediate(() => {
      void drainDefraOutboxOnce().catch(() => {});
    });
  };

  if (defraClient && defraSyncMode === "outbox") {
    outboxTimer = setInterval(() => {
      void drainDefraOutboxOnce().catch(() => {});
    }, 250);
    outboxTimer.unref?.();
  }

  const buildDeploymentTree = (deploymentId: string): ConsentMerkleTree =>
    store.getConsentTree(deploymentId).tree;

  const verifyCanRead: CanReadVerifier =
    options.canReadVerifier ??
    (async (params) => {
      if (chainBridge) {
        return chainBridge.canRead(params);
      }
      if (!rpcAccessContract) {
        // Standalone / local node mode without chain RPC: verify Merkle root membership locally
        const tree = buildDeploymentTree(params.grantorDeploymentId);
        return ConsentMerkleTree.verify(params.merkleProof, tree.root, params.uidHash, params.merkleFlags);
      }
      return Boolean(
        await rpcAccessContract.canRead(
          params.grantee,
          params.grantorDeploymentId,
          params.uidHash,
          params.dataId,
          params.merkleFlags,
          params.merkleProof
        )
      );
    });

  function isAnonPiiClean(anon: Record<string, unknown>): boolean {
    const anonForPiiScan: Record<string, unknown> = { ...anon };
    if (typeof anonForPiiScan.contributorWallet === "string" && ethers.isAddress(anonForPiiScan.contributorWallet)) {
      delete anonForPiiScan.contributorWallet;
    }
    if (
      typeof anonForPiiScan.contributorSolanaWallet === "string" &&
      isValidSolanaPubkey(anonForPiiScan.contributorSolanaWallet)
    ) {
      delete anonForPiiScan.contributorSolanaWallet;
    }
    return !scanForRawPii(anonForPiiScan, "ingest.anon");
  }

  /**
   * Shared permissioned anon-record filter & verifier used across
   * `/api/v1/deployments/:id/records/read`, `/v1/query/anon`, and `/v1/compute/jobs`.
   */
  async function collectPermittedAnonRecords(params: {
    deploymentId: string;
    grantee: string;
    dataId?: string;
    requiredFlags?: bigint;
    sinceTimestamp?: number;
    useDefra?: boolean;
    limit?: number;
    cursor?: string;
  }): Promise<{
    tree: ConsentMerkleTree;
    records: Array<{
      meta: FtdpRecord["meta"];
      flags: string;
      anon: Record<string, unknown>;
      proof: string[];
      defraDocId?: string;
      defraCid?: string;
    }>;
  }> {
    const tree = buildDeploymentTree(params.deploymentId);
    const dataIdForCheck = params.dataId || ethers.ZeroHash;
    const reqFlags = params.requiredFlags ?? 0n;

    const candidates: Array<{
      meta: FtdpRecord["meta"];
      anon: Record<string, unknown>;
      defraDocId?: string;
      defraCid?: string;
    }> = [];

    if (params.useDefra && defraClient) {
      const rows = await defraClient.queryAnonRecords({
        deploymentId: params.deploymentId,
        dataId: params.dataId,
        sinceTimestamp: params.sinceTimestamp,
        limit: params.limit,
      });
      for (const row of rows) {
        candidates.push({
          meta: {
            recordId: row.recordId,
            deploymentId: row.deploymentId,
            uidHash: row.uidHash,
            dataId: row.dataId || undefined,
            schemaVersion: "1.0.0",
            timestamp: row.timestamp,
            source: (row.source as FtdpRecord["meta"]["source"]) || "serverApi",
          },
          anon: JSON.parse(row.anonJson) as Record<string, unknown>,
          defraDocId: row._docID,
          defraCid: row._cid,
        });
      }
    } else {
      const matched = await store.queryAnonCandidatesAsync({
        deploymentId: params.deploymentId,
        dataId: params.dataId,
        sinceTimestamp: params.sinceTimestamp,
        limit: params.limit,
        cursor: params.cursor,
      });
      for (const rec of matched) {
        candidates.push({ meta: rec.meta, anon: rec.anon });
      }
    }

    const permitted: Array<{
      meta: FtdpRecord["meta"];
      flags: string;
      anon: Record<string, unknown>;
      proof: string[];
      defraDocId?: string;
      defraCid?: string;
    }> = [];

    const isStandaloneLocal = !options.canReadVerifier && !chainBridge && !rpcAccessContract;
    const proofCache = new Map<string, ReturnType<ConsentMerkleTree["getProof"]>>();
    const canReadCache = new Map<string, boolean>();
    const granteeLower = params.grantee.toLowerCase();
    const dataIdLower = dataIdForCheck.toLowerCase();

    for (const item of candidates) {
      const uidLower = item.meta.uidHash.toLowerCase();
      let proofObj = proofCache.get(uidLower);
      if (proofObj === undefined) {
        proofObj = tree.getProof(uidLower);
        proofCache.set(uidLower, proofObj);
      }
      if (!proofObj) continue;
      if ((proofObj.flags & reqFlags) !== reqFlags) continue;

      const cacheKey = `${granteeLower}|${params.deploymentId}|${uidLower}|${dataIdLower}|${proofObj.flags.toString()}`;
      let allowed = canReadCache.get(cacheKey);
      if (allowed === undefined) {
        if (isStandaloneLocal) {
          // `proofObj` was derived directly from the active local `tree`, so membership in `tree.root` is already established.
          // Callers with external/on-chain verifiers still invoke `verifyCanRead` once per unique `(grantee, dep, uid, dataId, flags)`.
          allowed = true;
        } else {
          allowed = await verifyCanRead({
            grantee: params.grantee,
            grantorDeploymentId: params.deploymentId,
            uidHash: item.meta.uidHash,
            dataId: dataIdForCheck,
            merkleFlags: proofObj.flags,
            merkleProof: proofObj.proof,
          });
        }
        canReadCache.set(cacheKey, allowed);
      }
      if (allowed) {
        permitted.push({
          meta: item.meta,
          flags: proofObj.flags.toString(),
          anon: item.anon,
          proof: proofObj.proof,
          ...(item.defraDocId ? { defraDocId: item.defraDocId } : {}),
          ...(item.defraCid ? { defraCid: item.defraCid } : {}),
        });
      }
    }

    return { tree, records: permitted };
  }

  async function handleRequest(
    method: string,
    rawUrl: string,
    headers: Record<string, string | string[] | undefined>,
    rawBody: string,
    remoteAddress: string,
    streamRes?: ServerResponse
  ): Promise<{ status: number; headers: Record<string, string>; body: string; streamed?: boolean }> {
    metrics.totalRequests += 1;

    const rawHostHeader = typeof headers.host === "string" && headers.host.trim() ? headers.host.trim() : "localhost";
    const hostHeader = /^[a-z0-9.-]+(?::\d{1,5})?$/i.test(rawHostHeader) ? rawHostHeader : "localhost";
    const isProductionRuntime =
      process.env.NODE_ENV === "production" ||
      Boolean(process.env.RAILWAY_ENVIRONMENT) ||
      process.env.FTDP_REQUIRE_AUTH === "true";

    let url: URL;
    try {
      url = new URL(rawUrl || "/", `http://${hostHeader}`);
    } catch {
      return {
        status: 400,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
          "X-Content-Type-Options": "nosniff",
          ...(isProductionRuntime
            ? { "Strict-Transport-Security": "max-age=31536000; includeSubDomains" }
            : {}),
        },
        body: JSON.stringify({ error: "Invalid request URL" }),
      };
    }
    const pathname = url.pathname;

    const reqOrigin = typeof headers.origin === "string" ? headers.origin : undefined;
    const pinnedExtensionOrigins = new Set(
      (process.env.FTDP_ALLOWED_EXTENSION_ORIGINS || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    );
    // In production, require explicit FTDP_ALLOWED_EXTENSION_ORIGINS for chrome-extension:// and all
    // user/private extension routes. Allow moz-extension:// (random per-install UUID in Firefox) ONLY
    // on strictly public, unauthenticated read-only union catalog GET routes.
    const isPublicReadOnlyUnionCatalog =
      method === "GET" && (pathname === "/v1/x402/unions" || pathname === "/v1/x402/data-unions");
    const isFirefoxPublicCatalogOrigin = Boolean(
      reqOrigin && reqOrigin.startsWith("moz-extension://") && isPublicReadOnlyUnionCatalog
    );
    const extensionOriginAllowed = isProductionRuntime
      ? isFirefoxPublicCatalogOrigin ||
        (pinnedExtensionOrigins.size > 0 && Boolean(reqOrigin && pinnedExtensionOrigins.has(reqOrigin)))
      : pinnedExtensionOrigins.size === 0 || Boolean(reqOrigin && pinnedExtensionOrigins.has(reqOrigin));
    const isPassportExtensionOrigin = Boolean(
      reqOrigin &&
        (reqOrigin.startsWith("chrome-extension://") || reqOrigin.startsWith("moz-extension://")) &&
        extensionOriginAllowed &&
        (pathname.startsWith("/v1/passport/") ||
          pathname.startsWith("/v1/living-history/") ||
          pathname.startsWith("/v1/consent/") ||
          pathname === "/v1/compliance/my-opt-ins" ||
          pathname === "/v1/compliance/offerbox" ||
          pathname.startsWith("/v1/compliance/offerbox/") ||
          pathname === "/v1/compliance/manifest/verify" ||
          pathname === "/v1/compliance/tiers" ||
          pathname.startsWith("/v1/retargeting/") ||
          pathname === "/v1/x402/unions" ||
          pathname === "/v1/x402/data-unions")
    );
    const allowedOrigins = corsOrigin
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const isWildcardCors = allowedOrigins.includes("*");
    const builtInAllowedOrigins = new Set([
      "https://fairtradedata.org",
      "https://www.fairtradedata.org",
      "https://api.fairtradedata.org",
      "https://fairtradedata.xyz",
      "https://www.fairtradedata.xyz",
      "https://panoramaprotocol.com",
      "https://www.panoramaprotocol.com",
    ]);
    const isVerifiedDomainCorsRoute =
      pathname === "/health" ||
      pathname === "/v1/records" ||
      pathname === "/v1/records/batch" ||
      pathname === "/sdk/ftdp-snippet.js" ||
      pathname.startsWith("/v1/compliance/") ||
      pathname.startsWith("/api/v1/comments/") ||
      pathname === "/v1/x402/unions" ||
      pathname === "/v1/x402/data-unions" ||
      /^\/api\/v1\/deployments\/[^/]+\/records(?:\/batch)?$/.test(pathname);
    const resolvedCorsOrigin = isWildcardCors
      ? "*"
      : isPassportExtensionOrigin && reqOrigin
      ? reqOrigin
      : reqOrigin &&
        (allowedOrigins.includes(reqOrigin) ||
          builtInAllowedOrigins.has(reqOrigin) ||
          (isVerifiedDomainCorsRoute && isVerifiedOriginAcrossDeployments(reqOrigin, store.state.domains)))
      ? reqOrigin
      : allowedOrigins[0] || "https://fairtradedata.org";

    const baseHeaders: Record<string, string> = {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": resolvedCorsOrigin,
      ...(isWildcardCors ? {} : { Vary: "Origin" }),
      "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
      "Access-Control-Allow-Headers":
        "Content-Type, Authorization, Idempotency-Key, x-ftdp-api-key, x-ftdp-write-token, x-ftdp-agent-key, x-ftdp-actor-id, x-ftdp-capability, x-ftdp-context-token, x-ftdp-signature, x-ftdp-message, x-ftdp-user-vault-key, x-ftdp-subscription-pass, x-living-history-key, x-payment, x-payment-proof, x-x402-payment",
      "Access-Control-Expose-Headers":
        "X-Payment-Requirements, X-FTDP-Consent-Proof, X-FTDP-Receipt, X-FTDP-Manifest",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      ...(isProductionRuntime
        ? { "Strict-Transport-Security": "max-age=31536000; includeSubDomains" }
        : {}),
    };

    const reply = (status: number, payload: unknown) => ({
      status,
      headers: baseHeaders,
      body: JSON.stringify(payload),
    });

    if (method === "OPTIONS") {
      return { status: 204, headers: baseHeaders, body: "" };
    }

    // Federated read-only replica enforcement (centralized exact route allowlist matching router.ts)
    const isReplicaAllowedPost = (): boolean => {
      if (
        pathname === "/v1/living-history/local-chat" ||
        pathname === "/v1/living-history/chat" ||
        pathname === "/v1/clean-rooms/simulate" ||
        pathname === "/v1/compliance/simulate" ||
        /^\/v1\/unions\/[^/]+\/chat$/.test(pathname)
      ) {
        return true;
      }
      if (/^\/v1\/compute\/algorithms\/[^/]+\/run$/.test(pathname)) {
        try {
          const parsed = JSON.parse(rawBody.trim() || "{}") as { dryRun?: boolean };
          return parsed?.dryRun === true;
        } catch {
          return false;
        }
      }
      return false;
    };
    if (
      (process.env.FTDP_FEDERATED_MODE || "").trim().toLowerCase() === "replica" &&
      method !== "GET" &&
      method !== "HEAD" &&
      !(method === "POST" && isReplicaAllowedPost())
    ) {
      return reply(403, {
        error: "replica_read_only",
        message: "This federated replica node is read-only.",
      });
    }

    // Derive client IP safely: when running behind Railway/trusted reverse proxy, take the Nth hop from the right
    // (default 1 = rightmost proxy-appended hop; never attacker-spoofable leftmost hop); otherwise socket remoteAddress.
    const trustProxy =
      process.env.FTDP_TRUST_PROXY === "true" ||
      (process.env.FTDP_TRUST_PROXY !== "false" && Boolean(process.env.RAILWAY_ENVIRONMENT));
    const rawProxyHops = Number(process.env.FTDP_TRUST_PROXY_HOPS || 1);
    const trustProxyHops = Number.isFinite(rawProxyHops) ? Math.max(1, Math.min(10, Math.floor(rawProxyHops))) : 1;
    const xffParts =
      trustProxy && typeof headers["x-forwarded-for"] === "string"
        ? headers["x-forwarded-for"]
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
    const clientIp = normalizeClientIpBucket(
      (xffParts.length > 0 ? xffParts[Math.max(0, xffParts.length - trustProxyHops)] : "") ||
        remoteAddress ||
        "unknown"
    );

    const explicitApiKeyConfigured = Boolean(options.apiKey);
    const apiKeyConfigured = explicitApiKeyConfigured || isProductionRuntime;
    const providedApiKey = typeof headers["x-ftdp-api-key"] === "string" ? headers["x-ftdp-api-key"] : "";
    const hasValidApiKey = Boolean(options.apiKey && providedApiKey && timingSafeStringEqual(providedApiKey, options.apiKey));
    const requireKey = () => !apiKeyConfigured || hasValidApiKey;
    const session = getAuthSession(headers, jwtSecret, currentNowSec());

    const nowMs = Date.now();
    pruneExpiredMaps(nowMs);
    const hasValidWriteToken = (deploymentId: string): boolean => {
      const rawWt = headers["x-ftdp-write-token"];
      if (typeof rawWt !== "string" || !rawWt.trim()) return false;
      return store.verifyDeploymentWriteToken(deploymentId, rawWt);
    };

    // Exempt authenticated server-to-server callers (valid API key or per-deployment write token on record routes)
    // from the anonymous shared-IP 600 req/min ceiling using a dedicated higher bucket.
    let s2sBucketKey: string | null = null;
    if (hasValidApiKey) {
      s2sBucketKey = `api:${crypto.createHash("sha256").update(providedApiKey, "utf8").digest("hex").slice(0, 16)}`;
    } else if (method === "POST" && typeof headers["x-ftdp-write-token"] === "string" && headers["x-ftdp-write-token"].trim()) {
      const depRouteMatch = pathname.match(/^\/api\/v1\/deployments\/([^/]+)\/records(?:\/batch)?$/);
      if (depRouteMatch) {
        const depCandidate = safeDecodeParam(depRouteMatch[1]);
        if (hasValidWriteToken(depCandidate)) {
          s2sBucketKey = `wt:${depCandidate}`;
        }
      } else if (pathname === "/v1/records" || pathname === "/v1/records/batch") {
        // Defer exact deploymentId write-token verification cleanly after parseBody below, avoiding false 429s
        s2sBucketKey = "wt:pending";
      }
    }

    if (s2sBucketKey && s2sBucketKey !== "wt:pending") {
      let ab = authedRateBuckets.get(s2sBucketKey);
      if (!ab || nowMs >= ab.resetAt) {
        ab = { count: 0, resetAt: nowMs + 60_000 };
        setBoundedMap(authedRateBuckets, s2sBucketKey, ab, MAX_RATE_BUCKETS, (v) => nowMs >= v.resetAt);
      }
      ab.count += 1;
      if (ab.count > authedRateLimitPerMinute) {
        return reply(429, { error: "Authenticated rate limit exceeded" });
      }
    } else if (s2sBucketKey !== "wt:pending") {
      let bucket = rateBuckets.get(clientIp);
      if (!bucket || nowMs >= bucket.resetAt) {
        bucket = { count: 0, resetAt: nowMs + 60_000 };
        setBoundedMap(rateBuckets, clientIp, bucket, MAX_RATE_BUCKETS, (v) => nowMs >= v.resetAt);
      }
      bucket.count += 1;
      if (bucket.count > rateLimitPerMinute) {
        return reply(429, { error: "Rate limit exceeded" });
      }
    }

    const enforceDeferredRateLimit = (depIdForWriteToken?: string): boolean => {
      if (s2sBucketKey !== "wt:pending") return true;
      if (depIdForWriteToken && hasValidWriteToken(depIdForWriteToken)) {
        const key = `wt:${depIdForWriteToken}`;
        let ab = authedRateBuckets.get(key);
        if (!ab || nowMs >= ab.resetAt) {
          ab = { count: 0, resetAt: nowMs + 60_000 };
          setBoundedMap(authedRateBuckets, key, ab, MAX_RATE_BUCKETS, (v) => nowMs >= v.resetAt);
        }
        ab.count += 1;
        return ab.count <= authedRateLimitPerMinute;
      }
      let bucket = rateBuckets.get(clientIp);
      if (!bucket || nowMs >= bucket.resetAt) {
        bucket = { count: 0, resetAt: nowMs + 60_000 };
        setBoundedMap(rateBuckets, clientIp, bucket, MAX_RATE_BUCKETS, (v) => nowMs >= v.resetAt);
      }
      bucket.count += 1;
      return bucket.count <= rateLimitPerMinute;
    };

    const parseBody = (): unknown => {
      const trimmed = rawBody.trim();
      if (!trimmed) return {};
      try {
        return JSON.parse(trimmed);
      } catch {
        throw new HttpError(400, "Invalid JSON body");
      }
    };

    const parseDeferredRecordBody = (): { ok: true; value: unknown } | { ok: false; status: 400 | 429; error: string } => {
      try {
        return { ok: true, value: parseBody() };
      } catch (err) {
        if (!enforceDeferredRateLimit()) {
          return { ok: false, status: 429, error: "Rate limit exceeded" };
        }
        return { ok: false, status: 400, error: err instanceof Error ? err.message : "Invalid JSON body" };
      }
    };

    const enforcePublicWebSdkRateLimit = (deploymentId: string): boolean => {
      const key = `${deploymentId}:${clientIp}`;
      let wb = publicWebSdkRateBuckets.get(key);
      if (!wb || nowMs >= wb.resetAt) {
        wb = { count: 0, resetAt: nowMs + 60_000 };
        setBoundedMap(publicWebSdkRateBuckets, key, wb, MAX_RATE_BUCKETS, (v) => nowMs >= v.resetAt);
      }
      wb.count += 1;
      return wb.count <= publicWebSdkRateLimitPerMinute;
    };

    const ensureDeploymentEnrolledInRelevantUnions = async (deploymentId: string): Promise<void> => {
      const dep = store.state.deployments[deploymentId];
      if (!dep) return;
      const depDomains = store.state.domains?.[deploymentId] || [];
      const primaryDomain = depDomains.find((d) => d.verified)?.domain;
      const enrolled = enrollDeploymentInRelevantUnions(store, deploymentId, {
        name: dep.name,
        domain: primaryDomain,
        autoEnrollUnions: dep.autoEnrollUnions,
      });
      if (enrolled.changed) {
        for (const uid of enrolled.enrolledUnionIds) {
          const union = store.state.unions[uid];
          if (union) {
            store.saveUnion(union);
            await store.flushIfAsync();
          }
        }
      }
    };

    const ingestValidatedRecord = async (expectedDeploymentId: string, rawPayload: unknown) => {
      const origin = typeof headers.origin === "string" ? headers.origin : undefined;
      const dep = store.state.deployments[expectedDeploymentId];
      const depDomains = store.state.domains?.[expectedDeploymentId] || [];
      const writeTokenValid = hasValidWriteToken(expectedDeploymentId);
      const allowLegacyOriginIngest = process.env.FTDP_ALLOW_LEGACY_ORIGIN_INGEST === "true";

      const hasVerifiedDomainMatch = Boolean(
        dep &&
          origin &&
          depDomains.some((d) => d.verified) &&
          isOriginAllowedForDeployment(origin, depDomains, {
            excludeLocalhost: isProductionRuntime,
            requireOrigin: true,
            requireVerifiedDomain: true,
          })
      );
      const publicWebSdkAllowed = Boolean(hasVerifiedDomainMatch && isZeroPiiWebSdkPayload(rawPayload));

      const ownerBypassesOrigin = Boolean(
        hasValidApiKey ||
          writeTokenValid ||
          (dep && session && canManageDeployment(dep, session, hasValidApiKey, true).allowed)
      );
      let usedPublicWebSdkPath = false;
      if (!ownerBypassesOrigin) {
        if (publicWebSdkAllowed && !allowLegacyOriginIngest) {
          if (!enforcePublicWebSdkRateLimit(expectedDeploymentId)) {
            return reply(429, { error: "Public webSdk telemetry rate limit exceeded" });
          }
          usedPublicWebSdkPath = true;
        } else if (isProductionRuntime && !allowLegacyOriginIngest) {
          return reply(401, {
            error: "Authentication required: provide per-deployment x-ftdp-write-token, owner Bearer JWT, or API key",
          });
        } else if (
          !isOriginAllowedForDeployment(origin, depDomains, {
            excludeLocalhost: isProductionRuntime,
            requireOrigin: isProductionRuntime,
            requireVerifiedDomain: isProductionRuntime,
          })
        ) {
          return reply(403, {
            error: `Origin ${sanitizeErrorOrigin(origin)} is not a verified domain for deployment ${expectedDeploymentId}`,
          });
        }
      }

      const validated = validateFtdpRecord(rawPayload, expectedDeploymentId);
      if (!validated.ok) return reply(400, { error: validated.error });
      const rec = validated.record;
      const edgeRegion = deriveRegionCohortFromHeaders(headers);
      if (edgeRegion) {
        const enriched = resolveEnrichedRegionCohort(rec.anon.region, edgeRegion);
        if (enriched && enriched !== rec.anon.region) {
          rec.anon.region = enriched;
          rec.anon.regionSource = "edge_cdn";
        }
      }

      // Extra defense-in-depth on unauthenticated public webSdk telemetry:
      // ensure zero PII and prevent redirecting payout credit away from dep.payoutWallet.
      if (usedPublicWebSdkPath) {
        if (rec.meta.source !== "webSdk" || (rec.pii && Object.keys(rec.pii).length > 0)) {
          return reply(401, {
            error: "Authentication required: unauthenticated webSdk ingest only permits zero-PII webSdk telemetry",
          });
        }
        const evmWallet = rec.anon.contributorWallet;
        const solWallet = rec.anon.contributorSolanaWallet;
        if (!dep?.payoutWallet) {
          if (evmWallet !== undefined || solWallet !== undefined) {
            return reply(403, { error: "Unauthenticated webSdk cannot set contributor wallet when deployment payoutWallet is unset" });
          }
        } else {
          if (evmWallet !== undefined && (typeof evmWallet !== "string" || !walletsEqual(evmWallet, dep.payoutWallet))) {
            return reply(403, { error: "contributorWallet does not match verified deployment payoutWallet" });
          }
          if (solWallet !== undefined && (typeof solWallet !== "string" || !walletsEqual(solWallet, dep.payoutWallet))) {
            return reply(403, { error: "contributorSolanaWallet does not match verified deployment payoutWallet" });
          }
        }
      }

      // Optional / enforced EIP-191 writer role check against ClientConfigManager (with replay protection)
      const sig = typeof headers["x-ftdp-signature"] === "string" ? headers["x-ftdp-signature"] : undefined;
      const msg = typeof headers["x-ftdp-message"] === "string" ? headers["x-ftdp-message"] : undefined;
      if (options.requireWriterSignature || (sig && msg && chainBridge)) {
        if (!sig || !msg) return reply(401, { error: "Missing x-ftdp-signature or x-ftdp-message header" });
        const sigCheck = verifyEip191WithReplayProtection({
          message: msg,
          signature: sig,
          expectedDeploymentId: rec.meta.deploymentId,
          expectedAction: "write_record",
          expectedHost: hostHeader,
          requireStructured: isProductionRuntime,
        });
        if (!sigCheck.ok) return reply(sigCheck.status, { error: sigCheck.error });
        const recoveredWriter = sigCheck.signer;
        if (chainBridge) {
          const hasWrite = await chainBridge.hasWriteRole(rec.meta.deploymentId, recoveredWriter);
          if (!hasWrite) return reply(403, { error: "Writer lacks ROLE_WRITE on deployment" });
        }
      }

      if (await store.hasRecordIdAsync(rec.meta.deploymentId, rec.meta.recordId)) {
        return reply(409, { error: "Duplicate recordId", recordId: rec.meta.recordId });
      }

      // Defense-in-depth: ALWAYS encrypt PII with AES-256-GCM envelope.
      // If caller supplies `x-ftdp-user-vault-key`, encrypt strictly with the user's derived key (zero-knowledge to node operator).
      const vaultHeaderVal = headers["x-ftdp-user-vault-key"];
      if (Array.isArray(vaultHeaderVal)) {
        return reply(400, { error: "Invalid x-ftdp-user-vault-key: multiple header values prohibited" });
      }
      const userVaultKeyRaw = typeof vaultHeaderVal === "string" ? vaultHeaderVal.trim() : "";
      if (userVaultKeyRaw && !isHighEntropyClientVaultKey(userVaultKeyRaw)) {
        return reply(400, {
          error: "Invalid x-ftdp-user-vault-key: must be a high-entropy single token of at least 32 characters (256-bit random recommended)",
        });
      }
      const piiAadBinding = { recordId: rec.meta.recordId, uidHash: rec.meta.uidHash };
      let encryptedPiiEnvelope: { piiCiphertext: string; kmsKeyVersion: string } | undefined;
      if (rec.pii && Object.keys(rec.pii).length > 0) {
        encryptedPiiEnvelope = userVaultKeyRaw
          ? piiCrypto.encryptWithClientKey(rec.meta.deploymentId, rec.pii, userVaultKeyRaw, undefined, piiAadBinding)
          : piiCrypto.encrypt(rec.meta.deploymentId, rec.pii, undefined, piiAadBinding);
      }

      let defraDocId: string | undefined;
      let defraCid: string | undefined;
      let defraOutboxPayload: DefraOutboxPayload | undefined;
      if (defraClient) {
        if (defraSyncMode === "inline") {
          const created = await syncDefraRecord(rec, encryptedPiiEnvelope);
          defraDocId = created.docId;
          defraCid = created.cid;
        } else {
          // Outbox stores ONLY zero-PII anon payload + already-encrypted AES-256-GCM envelope
          defraOutboxPayload = {
            record: { meta: rec.meta, flags: rec.flags, anon: rec.anon },
            ...(encryptedPiiEnvelope ? { encryptedPiiEnvelope } : {}),
          };
        }
      }

      const writeOutcome = await store.addRecordAsync(
        rec.meta.deploymentId,
        {
          ...rec,
          ...(encryptedPiiEnvelope ? { pii: encryptedPiiEnvelope as unknown as Record<string, unknown> } : {}),
        },
        {
          skipLocalPii: Boolean(defraClient && !keepLocalPiiCache),
          piiClean: isAnonPiiClean(rec.anon),
          ...(defraOutboxPayload ? { defraOutboxPayload } : {}),
        }
      );
      if (writeOutcome.duplicate) {
        return reply(409, { error: "Duplicate recordId", recordId: rec.meta.recordId });
      }
      if (defraOutboxPayload) scheduleDefraOutboxDrain();
      await ensureDeploymentEnrolledInRelevantUnions(rec.meta.deploymentId);
      metrics.ingestedRecords += 1;
      const merkle = store.getMerkleSummary(rec.meta.deploymentId);
      return reply(201, {
        accepted: true,
        recordId: rec.meta.recordId,
        merkleRoot: merkle.root,
        leafCount: merkle.leafCount,
        ...(merkle.stale ? { merklePendingRebuild: true } : {}),
        ...(encryptedPiiEnvelope ? { piiVaultMode: encryptedPiiEnvelope.kmsKeyVersion } : {}),
        ...(defraDocId ? { defraDocId } : {}),
        ...(defraCid ? { defraCid } : {}),
        ...(defraOutboxPayload ? { defradbSyncQueued: true } : {}),
      });
    };

    const ingestValidatedRecordsBatch = async (expectedDeploymentId: string, rawBodyVal: unknown) => {
      const MAX_BATCH_RECORDS = 500;
      const rawList = Array.isArray(rawBodyVal)
        ? rawBodyVal
        : rawBodyVal && typeof rawBodyVal === "object" && Array.isArray((rawBodyVal as { records?: unknown }).records)
          ? (rawBodyVal as { records: unknown[] }).records
          : null;
      if (!rawList || rawList.length === 0) {
        return reply(400, { error: "records must be a non-empty array (max 500)" });
      }
      if (rawList.length > MAX_BATCH_RECORDS) {
        return reply(400, { error: `Batch exceeds maximum of ${MAX_BATCH_RECORDS} records` });
      }

      const bodyDepId =
        expectedDeploymentId ||
        (!Array.isArray(rawBodyVal) &&
        rawBodyVal &&
        typeof rawBodyVal === "object" &&
        typeof (rawBodyVal as { deploymentId?: unknown }).deploymentId === "string"
          ? (rawBodyVal as { deploymentId: string }).deploymentId
          : "") ||
        (typeof (rawList[0] as { meta?: { deploymentId?: unknown } })?.meta?.deploymentId === "string"
          ? (rawList[0] as { meta: { deploymentId: string } }).meta.deploymentId
          : "");
      if (!bodyDepId) {
        return reply(400, { error: "deploymentId is required for batch record ingestion" });
      }

      const origin = typeof headers.origin === "string" ? headers.origin : undefined;
      const dep = store.state.deployments[bodyDepId];
      const depDomains = store.state.domains?.[bodyDepId] || [];
      const writeTokenValid = hasValidWriteToken(bodyDepId);
      const allowLegacyOriginIngest = process.env.FTDP_ALLOW_LEGACY_ORIGIN_INGEST === "true";

      const ownerBypassesOrigin = Boolean(
        hasValidApiKey ||
          writeTokenValid ||
          (dep && session && canManageDeployment(dep, session, hasValidApiKey, true).allowed)
      );
      if (!ownerBypassesOrigin) {
        if (isProductionRuntime && !allowLegacyOriginIngest) {
          return reply(401, {
            error: "Authentication required: provide per-deployment x-ftdp-write-token, owner Bearer JWT, or API key",
          });
        }
        if (
          !isOriginAllowedForDeployment(origin, depDomains, {
            excludeLocalhost: isProductionRuntime,
            requireOrigin: isProductionRuntime,
            requireVerifiedDomain: isProductionRuntime,
          })
        ) {
          return reply(403, {
            error: `Origin ${sanitizeErrorOrigin(origin)} is not a verified domain for deployment ${bodyDepId}`,
          });
        }
      }

      const sig = typeof headers["x-ftdp-signature"] === "string" ? headers["x-ftdp-signature"] : undefined;
      const msg = typeof headers["x-ftdp-message"] === "string" ? headers["x-ftdp-message"] : undefined;
      if (options.requireWriterSignature || (sig && msg && chainBridge)) {
        if (!sig || !msg) return reply(401, { error: "Missing x-ftdp-signature or x-ftdp-message header" });
        const sigCheck = verifyEip191WithReplayProtection({
          message: msg,
          signature: sig,
          expectedDeploymentId: bodyDepId,
          expectedAction: "write_record",
          expectedHost: hostHeader,
          requireStructured: isProductionRuntime,
        });
        if (!sigCheck.ok) return reply(sigCheck.status, { error: sigCheck.error });
        if (chainBridge) {
          const hasWrite = await chainBridge.hasWriteRole(bodyDepId, sigCheck.signer);
          if (!hasWrite) return reply(403, { error: "Writer lacks ROLE_WRITE on deployment" });
        }
      }

      const vaultHeaderVal = headers["x-ftdp-user-vault-key"];
      if (Array.isArray(vaultHeaderVal)) {
        return reply(400, { error: "Invalid x-ftdp-user-vault-key: multiple header values prohibited" });
      }
      const userVaultKeyRaw = typeof vaultHeaderVal === "string" ? vaultHeaderVal.trim() : "";
      if (userVaultKeyRaw && !isHighEntropyClientVaultKey(userVaultKeyRaw)) {
        return reply(400, {
          error: "Invalid x-ftdp-user-vault-key: must be a high-entropy single token of at least 32 characters (256-bit random recommended)",
        });
      }

      const toInsert: FtdpRecord[] = [];
      const seenBatchIds = new Set<string>();
      const piiCleanByRecordId = new Map<string, boolean>();
      const syncedDefraDocs: Array<{ docId: string; piiDocId?: string }> = [];
      const defraOutboxPayloads = defraClient && defraSyncMode === "outbox" ? new Map<string, DefraOutboxPayload>() : undefined;
      const results: Array<{ index: number; recordId?: string; status: "accepted" | "duplicate" | "invalid"; error?: string }> = [];
      let invalidCount = 0;

      const batchEdgeRegion = deriveRegionCohortFromHeaders(headers);
      for (let i = 0; i < rawList.length; i += 1) {
        const validated = validateFtdpRecord(rawList[i], bodyDepId);
        if (!validated.ok) {
          invalidCount += 1;
          results.push({ index: i, status: "invalid", error: validated.error });
          continue;
        }
        const rec = validated.record;
        if (batchEdgeRegion) {
          const enriched = resolveEnrichedRegionCohort(rec.anon.region, batchEdgeRegion);
          if (enriched && enriched !== rec.anon.region) {
            rec.anon.region = enriched;
            rec.anon.regionSource = "edge_cdn";
          }
        }
        if (
          seenBatchIds.has(rec.meta.recordId) ||
          (await store.hasRecordIdAsync(rec.meta.deploymentId, rec.meta.recordId))
        ) {
          results.push({ index: i, recordId: rec.meta.recordId, status: "duplicate" });
          continue;
        }
        seenBatchIds.add(rec.meta.recordId);
        piiCleanByRecordId.set(rec.meta.recordId, isAnonPiiClean(rec.anon));
        const piiAadBinding = { recordId: rec.meta.recordId, uidHash: rec.meta.uidHash };
        let encryptedPiiEnvelope: { piiCiphertext: string; kmsKeyVersion: string } | undefined;
        if (rec.pii && Object.keys(rec.pii).length > 0) {
          encryptedPiiEnvelope = userVaultKeyRaw
            ? piiCrypto.encryptWithClientKey(rec.meta.deploymentId, rec.pii, userVaultKeyRaw, undefined, piiAadBinding)
            : piiCrypto.encrypt(rec.meta.deploymentId, rec.pii, undefined, piiAadBinding);
        }
        if (defraClient) {
          if (defraSyncMode === "inline") {
            try {
              const synced = await syncDefraRecord(rec, encryptedPiiEnvelope);
              syncedDefraDocs.push({ docId: synced.docId, piiDocId: synced.piiDocId });
            } catch (inlineErr) {
              // Best-effort compensating rollback of previously synced inline DefraDB records in this batch
              for (const prev of syncedDefraDocs) {
                if (prev.piiDocId) await defraClient.deleteDocument("FtdpPiiVault", prev.piiDocId).catch(() => {});
                await defraClient.deleteDocument("FtdpAnonRecord", prev.docId).catch(() => {});
              }
              throw inlineErr;
            }
          } else if (defraOutboxPayloads) {
            defraOutboxPayloads.set(rec.meta.recordId, {
              record: { meta: rec.meta, flags: rec.flags, anon: rec.anon },
              ...(encryptedPiiEnvelope ? { encryptedPiiEnvelope } : {}),
            });
          }
        }
        toInsert.push({
          ...rec,
          ...(encryptedPiiEnvelope ? { pii: encryptedPiiEnvelope as unknown as Record<string, unknown> } : {}),
        });
        results.push({ index: i, recordId: rec.meta.recordId, status: "accepted" });
      }

      const batchOutcome = await store.addRecordsBatchAsync(bodyDepId, toInsert, {
        skipLocalPii: Boolean(defraClient && !keepLocalPiiCache),
        piiCleanByRecordId,
        ...(defraOutboxPayloads && defraOutboxPayloads.size > 0 ? { defraOutboxPayloads } : {}),
      });
      if (batchOutcome.added > 0) {
        if (defraOutboxPayloads && defraOutboxPayloads.size > 0) scheduleDefraOutboxDrain();
        await ensureDeploymentEnrolledInRelevantUnions(bodyDepId);
      }
      // Reconcile intra-batch duplicates detected atomically by addRecordsBatchAsync
      const acceptedById = new Map(batchOutcome.results.map((r) => [r.recordId, r.status]));
      for (const r of results) {
        if (r.status === "accepted" && r.recordId && acceptedById.get(r.recordId) === "duplicate") {
          r.status = "duplicate";
        }
      }
      metrics.ingestedRecords += batchOutcome.added;
      const merkle = store.getMerkleSummary(bodyDepId);
      const duplicateCount = results.filter((r) => r.status === "duplicate").length;
      return reply(201, {
        accepted: true,
        deploymentId: bodyDepId,
        total: rawList.length,
        importedCount: batchOutcome.added,
        duplicateCount,
        invalidCount,
        results,
        merkleRoot: merkle.root,
        leafCount: merkle.leafCount,
        ...(merkle.stale ? { merklePendingRebuild: true } : {}),
      });
    };

    try {
      // Instant Helius Enhanced/Raw webhook for L1 consent force-revocations (fail-closed if unconfigured)
      if (method === "POST" && pathname === "/api/webhooks/helius/force-revoke") {
        const expectedSecret = (process.env.HELIUS_WEBHOOK_SECRET || "").trim();
        if (!expectedSecret) {
          return reply(503, { error: "helius_webhook_not_configured" });
        }
        const rawAuth = typeof headers["authorization"] === "string" ? headers["authorization"].trim() : "";
        const providedToken = /^bearer\s+/i.test(rawAuth) ? rawAuth.replace(/^bearer\s+/i, "").trim() : "";
        const expectedDigest = crypto.createHash("sha256").update(expectedSecret, "utf8").digest();
        const providedDigest = crypto.createHash("sha256").update(providedToken, "utf8").digest();
        if (!providedToken || !crypto.timingSafeEqual(expectedDigest, providedDigest)) {
          return reply(401, { error: "unauthorized" });
        }
        let payload: unknown;
        try {
          payload = parseBody();
        } catch {
          return reply(400, { error: "invalid_json" });
        }
        const signatures = extractHeliusWebhookSignatures(payload, 100);
        let ingested = 0;
        let duplicates = 0;
        let skipped = 0;
        const errors: string[] = [];
        const now = currentNowSec();
        const toFetch: string[] = [];
        for (const txSignature of signatures) {
          if (hasKnownOrSeenForceRevokeTx(store, txSignature)) {
            duplicates += 1;
          } else {
            toFetch.push(txSignature);
          }
        }
        // Bounded concurrency (5 in flight) prevents sequential 100*10s RPC stalls
        const concurrency = 5;
        let cursor = 0;
        const worker = async () => {
          while (cursor < toFetch.length) {
            const txSignature = toFetch[cursor++];
            const res = await ingestForceRevoke({
              store,
              txSignature,
              source: "solana_l1_scanner",
              nowSec: now,
              fetchImpl: options.outboundFetchOpts?.fetchImpl,
            });
            if (res.ok) {
              if (res.duplicate) duplicates += 1;
              else ingested += 1;
            } else {
              skipped += 1;
              if (res.code === "missing_revoke_memo") {
                rememberNonRevokeTx(txSignature);
              }
              if (
                res.code === "solana_rpc_unavailable" ||
                res.code === "tx_not_found" ||
                res.status === 429
              ) {
                errors.push(redactUrlsInText(res.error));
              }
            }
          }
        };
        await Promise.all(Array.from({ length: Math.min(concurrency, toFetch.length) }, () => worker()));
        if (errors.length > 0) {
          return reply(503, {
            received: false,
            retryable: true,
            signatures: signatures.length,
            ingested,
            duplicates,
            skipped,
            errors,
          });
        }
        return reply(200, {
          received: true,
          signatures: signatures.length,
          ingested,
          duplicates,
          skipped,
        });
      }

      // Agentic Data Economy routes (Discovery, x402, MCP, Zero-PII Signal Bridge, Receipts, Steward Agents, KYA, A2A RFDs, Webhooks)
      const rawFwdProto =
        typeof headers["x-forwarded-proto"] === "string"
          ? headers["x-forwarded-proto"].split(",")[0].trim().toLowerCase()
          : "";
      const proto =
        rawFwdProto === "https" || rawFwdProto === "http"
          ? rawFwdProto
          : hostHeader.includes("localhost") || hostHeader.startsWith("127.0.0.1")
          ? "http"
          : "https";
      const explicitPublicApiUrl = (options.publicApiBaseUrl || process.env.FTDP_PUBLIC_API_URL || "")
        .trim()
        .replace(/\/+$/, "");
      if (!explicitPublicApiUrl && isProductionRuntime && !warnedMissingPublicApiUrl) {
        warnedMissingPublicApiUrl = true;
        console.warn("[ftdp-node] FTDP_PUBLIC_API_URL is not set in production; falling back to sanitized Host header.");
      }
      const apiBaseUrl = explicitPublicApiUrl || `${proto}://${hostHeader}`;
      const agenticResponse = await tryHandleAgenticRoute(
        {
          store,
          piiCrypto,
          defraClient,
          signingSecret: receiptSigningSecret,
          sybilLimiter,
          chatLimiter,
          chatEnv: options.chatEnv,
          paymentVerifier: options.x402PaymentVerifier,
          outboundFetchOpts: options.outboundFetchOpts,
          antiReconstructionStrict: options.antiReconstructionStrict,
        },
        {
          method,
          pathname,
          url,
          headers,
          parseBody,
          rawBody,
          baseHeaders,
          session,
          hasValidApiKey,
          apiKeyConfigured,
          nowSec: currentNowSec(),
          apiBaseUrl,
          clientIp,
        }
      );
      if (agenticResponse) return agenticResponse;

      // Health, readiness, metrics, and hosted browser snippet
      if (method === "GET" && pathname === "/sdk/ftdp-snippet.js") {
        const snippetCandidates = [
          path.resolve(__dirname, "..", "..", "sdk", "dist", "ftdp-snippet.js"),
          path.resolve(__dirname, "..", "node_modules", "@ftdp", "sdk", "dist", "ftdp-snippet.js"),
        ];
        for (const p of snippetCandidates) {
          if (fs.existsSync(p)) {
            return {
              status: 200,
              headers: {
                ...baseHeaders,
                "Content-Type": "application/javascript; charset=utf-8",
                "Cache-Control": "public, max-age=300",
              },
              body: fs.readFileSync(p, "utf8"),
            };
          }
        }
        return reply(404, { error: "ftdp-snippet.js not built yet" });
      }
      if (method === "GET" && pathname === "/health") {
        const defradbConnected = defraClient ? await defraClient.healthCheck() : false;
        const storageHealthy = store.isStorageHealthy();
        const defradbOutboxDepth = defraClient && defraSyncMode === "outbox" ? await store.getDefraOutboxDepthAsync() : 0;
        const defradbOutboxDeadLetterDepth =
          defraClient && defraSyncMode === "outbox" ? await store.getDefraOutboxDeadLetterDepthAsync() : 0;
        const defraHealthy =
          !defraClient ||
          defradbConnected ||
          (defraSyncMode === "outbox" && defradbOutboxDepth < defraOutboxHealthyDepth);
        const isOk = !draining && storageHealthy && defraHealthy;
        const solanaUsdcMint = process.env.FTDP_SOLANA_USDC_MINT || SOLANA_MAINNET_USDC_MINT;
        return reply(isOk ? 200 : 503, {
          status: isOk ? "ok" : draining ? "draining" : "degraded",
          service: "ftdp-node",
          version: "1.0.0",
          storageDriver: defraClient ? "defradb" : store.getStorageDriver(),
          storageHealthy,
          defradbConnected,
          ...(defraClient
            ? {
                defradbSyncMode: defraSyncMode,
                defradbOutboxDepth,
                defradbOutboxDeadLetterDepth,
              }
            : {}),
          settlementCurrency: "USDC",
          settlementMint: solanaUsdcMint,
          settlementRails: {
            primary: "solana-usdc",
            supported: ["solana-usdc", "ethereum-usdc"],
            solanaUsdcMint,
            ethereumUsdcAddress: ETH_MAINNET_USDC_ADDRESS,
          },
          privyEnabled: Boolean(options.privyAppId),
        });
      }
      if (method === "GET" && pathname === "/ready") {
        const storageOk = !draining && (await store.pingStorage());
        const defraOk = defraClient ? await defraClient.healthCheck() : true;
        const ready = !draining && storageOk && defraOk;
        return reply(ready ? 200 : 503, {
          ready,
          draining,
          storageOk,
          ...(defraClient ? { defradbConnected: defraOk } : {}),
          deployments: Object.keys(store.state.deployments).length,
        });
      }
      if (method === "GET" && pathname === "/metrics") {
        if (!requireKey()) return reply(401, { error: "Unauthorized" });
        return reply(200, {
          ...metrics,
          organizations: Object.keys(store.state.organizations).length,
          deployments: Object.keys(store.state.deployments).length,
          unions: Object.keys(store.state.unions).length,
        });
      }

      // Organizations
      if (method === "GET" && pathname === "/api/v1/organizations") {
        if (apiKeyConfigured && !hasValidApiKey && !session) {
          return reply(401, { error: "Unauthorized" });
        }
        const allOrgs = Object.values(store.state.organizations);
        const visibleOrgs =
          apiKeyConfigured && !hasValidApiKey && session
            ? allOrgs.filter((o) => Boolean(session.verifiedWallet && walletsEqual(o.adminAddress, session.verifiedWallet)))
            : allOrgs;
        return reply(200, { data: visibleOrgs });
      }
      if (method === "POST" && pathname === "/api/v1/organizations") {
        if (!requireKey()) return reply(401, { error: "Unauthorized" });
        const body = parseBody() as Record<string, unknown>;
        if (typeof body.id !== "string" || typeof body.name !== "string" || typeof body.adminAddress !== "string") {
          return reply(400, { error: "id, name, and adminAddress are required" });
        }
        if (body.id === "__proto__" || body.id === "constructor" || body.id === "prototype") {
          return reply(400, { error: "Invalid organization id" });
        }
        const org = {
          id: body.id,
          name: body.name,
          adminAddress: body.adminAddress,
          createdAt: currentNowSec(),
        };
        store.state.organizations[org.id] = org;
        store.persist();
        await store.flushIfAsync();
        return reply(201, { data: org });
      }

      // Deployments (supports ?owner=<single> or ?owners=<comma-separated email,solWallet,evmWallet,privyDid>)
      if (method === "GET" && pathname === "/api/v1/deployments") {
        const ownersRaw = url.searchParams.get("owners") || url.searchParams.get("owner") || "";
        const rawOwnerKeys = ownersRaw
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        const ownerKeys = rawOwnerKeys.map((s) => s.toLowerCase());
        if (apiKeyConfigured && !hasValidApiKey && !session && ownerKeys.length > 0) {
          return reply(401, { error: "Authentication required for owner-filtered deployment queries" });
        }
        const all = Object.values(store.state.deployments);
        const canViewDepPrivate = (d: DeploymentConfig): boolean =>
          hasValidApiKey || Boolean(session && canManageDeployment(d, session, hasValidApiKey, true).allowed);

        const filtered =
          ownerKeys.length > 0
            ? all.filter((d) => {
                const privAllowed = canViewDepPrivate(d);
                if (apiKeyConfigured && !hasValidApiKey && !privAllowed) return false;
                const email = privAllowed ? (d.ownerEmail || "").toLowerCase() : "";
                const privy = privAllowed ? (d.ownerPrivyId || "").toLowerCase() : "";
                if (
                  session?.privyUserId &&
                  d.ownerPrivyId &&
                  session.privyUserId === d.ownerPrivyId
                ) {
                  return true;
                }
                return rawOwnerKeys.some((rawKey, idx) => {
                  const k = ownerKeys[idx];
                  const walletMatch =
                    walletsEqual(rawKey, d.adminAddress) ||
                    walletsEqual(rawKey, d.payoutWallet) ||
                    (d.ownerVerifiedWallet ? walletsEqual(rawKey, d.ownerVerifiedWallet) : false);
                  if (privAllowed && (walletMatch || (email && k === email) || (privy && k === privy))) return true;
                  return !apiKeyConfigured && walletMatch;
                });
              })
            : apiKeyConfigured && !hasValidApiKey && session
            ? all.filter((d) => canViewDepPrivate(d))
            : all;
        return reply(200, {
          data: filtered.map((d) =>
            sanitizeDeploymentForCaller(d, canViewDepPrivate(d), apiKeyConfigured && !hasValidApiKey)
          ),
        });
      }
      if (method === "POST" && pathname === "/api/v1/deployments") {
        if (apiKeyConfigured && !hasValidApiKey && !session) {
          return reply(401, { error: "Unauthorized" });
        }
        const body = parseBody() as Record<string, unknown>;
        if (typeof body.id !== "string" || typeof body.organizationId !== "string" || typeof body.name !== "string") {
          return reply(400, { error: "id, organizationId, and name are required" });
        }
        if (!isValidBytes32(body.id)) {
          return reply(400, { error: "id must be a valid bytes32 hex string (0x + 64 hex chars)" });
        }
        if (store.state.deployments[body.id]) {
          return reply(409, { error: "Deployment ID already exists" });
        }

        const existingOrg = Object.hasOwn(store.state.organizations, body.organizationId)
          ? store.state.organizations[body.organizationId]
          : undefined;
        if (
          existingOrg &&
          !hasValidApiKey &&
          apiKeyConfigured &&
          existingOrg.adminAddress &&
          existingOrg.adminAddress.toLowerCase() !== ethers.ZeroAddress.toLowerCase() &&
          (!session?.verifiedWallet || !walletsEqual(existingOrg.adminAddress, session.verifiedWallet))
        ) {
          return reply(403, { error: "Forbidden: caller does not own target organizationId" });
        }

        const rawFlags = Array.isArray(body.flags) ? body.flags : [];
        let flags;
        try {
          flags = normalizeOptInFlags(
            rawFlags as Array<{ bit: unknown; name?: unknown; description?: unknown }>
          );
        } catch (err) {
          return reply(400, { error: err instanceof Error ? err.message : "Invalid flags" });
        }

        const payoutRail: UsdcPayoutRail =
          body.payoutRail === "ethereum-usdc" || body.payoutRail === "solana-usdc"
            ? body.payoutRail
            : "solana-usdc";
        const rawPayoutWallet = typeof body.payoutWallet === "string" ? body.payoutWallet.trim() : "";
        let validPayoutWallet: string | undefined;
        if (rawPayoutWallet) {
          if (!isValidPayoutWallet(payoutRail, rawPayoutWallet)) {
            return reply(400, {
              error:
                payoutRail === "ethereum-usdc"
                  ? "Valid Ethereum 0x wallet address is required for ethereum-usdc"
                  : "Valid Solana Base58 wallet address is required for solana-usdc",
            });
          }
          validPayoutWallet = rawPayoutWallet;
        }

        if (session && !hasValidApiKey) {
          const ownedCount = Object.values(store.state.deployments).filter((d) => {
            if (session.privyUserId && d.ownerPrivyId === session.privyUserId) return true;
            if (
              session.verifiedWallet &&
              d.ownerVerifiedWallet &&
              walletsEqual(d.ownerVerifiedWallet, session.verifiedWallet)
            ) {
              return true;
            }
            return false;
          }).length;
          if (ownedCount >= MAX_DEPLOYMENTS_PER_OWNER) {
            return reply(429, { error: `Maximum ${MAX_DEPLOYMENTS_PER_OWNER} deployments per account reached` });
          }
          const suppliedAdmin = typeof body.adminAddress === "string" ? body.adminAddress.trim() : "";
          if (
            suppliedAdmin &&
            suppliedAdmin.toLowerCase() !== ethers.ZeroAddress.toLowerCase() &&
            session.verifiedWallet &&
            !walletsEqual(suppliedAdmin, session.verifiedWallet)
          ) {
            return reply(403, { error: "adminAddress must match authenticated wallet session" });
          }
        }

        const explicitOptOutUnions =
          body.autoEnrollUnions === false ||
          (Array.isArray(body.unionIds) && body.unionIds.length === 0 && !body.unionId);
        const ownerEmail =
          typeof body.ownerEmail === "string" && body.ownerEmail.includes("@")
            ? body.ownerEmail.trim().toLowerCase()
            : undefined;
        const resolvedAdminAddress =
          session && !hasValidApiKey
            ? session.verifiedWallet || ethers.ZeroAddress
            : typeof body.adminAddress === "string" && body.adminAddress.trim()
            ? body.adminAddress.trim()
            : session?.verifiedWallet || ethers.ZeroAddress;
        const { writeToken, writeTokenHash } = generateDeploymentWriteToken();
        const dep = {
          id: body.id,
          organizationId: body.organizationId,
          name: body.name.trim(),
          adminAddress: resolvedAdminAddress,
          ...(ownerEmail ? { ownerEmail } : {}),
          ...(ownerEmail && !hasValidApiKey ? { ownerEmailVerified: false } : {}),
          ...(session?.privyUserId ? { ownerPrivyId: session.privyUserId } : {}),
          ...(session?.verifiedWallet ? { ownerVerifiedWallet: session.verifiedWallet } : {}),
          ...(explicitOptOutUnions ? { autoEnrollUnions: false } : {}),
          ...(!hasValidApiKey && apiKeyConfigured ? { payoutRequiresDomainVerification: true } : {}),
          payoutRail,
          ...(validPayoutWallet ? { payoutWallet: validPayoutWallet } : {}),
          flags,
          createdAt: currentNowSec(),
        } as DeploymentConfig & {
          autoEnrollUnions?: boolean;
          ownerEmailVerified?: boolean;
          payoutRequiresDomainVerification?: boolean;
        };
        store.state.deployments[dep.id] = dep;
        store.setDeploymentWriteToken(dep.id, writeTokenHash);

        // B2B union enrollment: honor explicit unionId/unionIds when provided, otherwise auto-enroll into relevant canonical open B2B unions
        const hasExplicitUnions =
          (typeof body.unionId === "string" && body.unionId.trim().length > 0) ||
          Array.isArray(body.unionIds);
        const requestedUnions: string[] = [];
        if (typeof body.unionId === "string" && body.unionId.trim()) {
          requestedUnions.push(body.unionId.trim());
        }
        if (Array.isArray(body.unionIds)) {
          for (const u of body.unionIds) {
            if (typeof u === "string" && u.trim()) requestedUnions.push(u.trim());
          }
        }
        const enrolledUnionIds: string[] = [];
        if (hasExplicitUnions) {
          for (const uid of requestedUnions) {
            if (!Object.hasOwn(store.state.unions, uid)) continue;
            const union = store.state.unions[uid];
            if (union) {
              const isRestrictedAdminUnion =
                union.kind === "ADMIN_CONTROLLED" && !CANONICAL_OPEN_B2B_UNIONS.has(union.id);
              if (isRestrictedAdminUnion && apiKeyConfigured && !hasValidApiKey) {
                continue;
              }
              if (!union.deploymentIds.includes(dep.id)) {
                union.deploymentIds.push(dep.id);
              }
              enrolledUnionIds.push(uid);
            }
          }
        } else if (body.autoEnrollUnions !== false) {
          const auto = enrollDeploymentInRelevantUnions(store, dep.id, {
            name: dep.name,
            domain: typeof body.domain === "string" ? body.domain : undefined,
            namespace: typeof body.namespace === "string" ? body.namespace : undefined,
            category: typeof body.category === "string" ? body.category : undefined,
          });
          enrolledUnionIds.push(...auto.enrolledUnionIds);
        }

        // Every website signup (including Free Community Tier) gets its own Private Data Union
        const pduRes = ensureDeploymentPrivateUnion(store, dep, {
          domain: typeof body.domain === "string" ? body.domain : undefined,
          category: typeof body.category === "string" ? body.category : undefined,
          session,
          nowSec: currentNowSec(),
        });
        const privateUnion = pduRes
          ? sanitizePrivateUnionForCaller(
              pduRes.union,
              extractCallerIdentities(session, hasValidApiKey, null, apiKeyConfigured)
            )
          : undefined;

        store.persist();
        await store.flushIfAsync();
        return {
          status: 201,
          headers: { ...baseHeaders, "Cache-Control": "no-store" },
          body: JSON.stringify({
            data: dep,
            enrolledUnionIds,
            ...(privateUnion ? { privateUnion } : {}),
            writeToken,
          }),
        };
      }

      // Rotate per-deployment ingestion write token (`x-ftdp-write-token`)
      const rotateWtMatch = pathname.match(/^\/api\/v1\/deployments\/([^/]+)\/rotate-write-token$/);
      if (rotateWtMatch && method === "POST") {
        const deploymentId = safeDecodeParam(rotateWtMatch[1]);
        const dep = store.state.deployments[deploymentId];
        if (!dep) return reply(404, { error: "Deployment not found" });
        const authz = canManageDeployment(dep, session, hasValidApiKey, apiKeyConfigured);
        if (!authz.allowed) return reply(authz.status, { error: authz.error });
        const { writeToken, writeTokenHash } = generateDeploymentWriteToken();
        store.setDeploymentWriteToken(deploymentId, writeTokenHash);
        store.persist();
        await store.flushIfAsync();
        return {
          status: 200,
          headers: { ...baseHeaders, "Cache-Control": "no-store" },
          body: JSON.stringify({ deploymentId, writeToken }),
        };
      }

      // Single Deployment Management (GET, PUT update payout rail/wallet/name, DELETE remove website + PII)
      const singleDepMatch = pathname.match(/^\/api\/v1\/deployments\/([^/]+)$/);
      if (singleDepMatch) {
        const deploymentId = safeDecodeParam(singleDepMatch[1]);
        const dep = store.state.deployments[deploymentId];
        if (!dep) return reply(404, { error: "Deployment not found" });

        if (method === "GET") {
          const canViewPrivate =
            hasValidApiKey || Boolean(session && canManageDeployment(dep, session, hasValidApiKey, true).allowed);
          return reply(200, {
            data: sanitizeDeploymentForCaller(dep, canViewPrivate, apiKeyConfigured && !hasValidApiKey),
          });
        }

        if (method === "PUT") {
          const authz = canManageDeployment(dep, session, hasValidApiKey, apiKeyConfigured);
          if (!authz.allowed) return reply(authz.status, { error: authz.error });
          const body = parseBody() as Record<string, unknown>;
          if (typeof body.name === "string" && body.name.trim()) {
            dep.name = body.name.trim();
          }
          if (body.payoutRail !== undefined) {
            if (body.payoutRail !== "solana-usdc" && body.payoutRail !== "ethereum-usdc") {
              return reply(400, { error: 'payoutRail must be "solana-usdc" or "ethereum-usdc"' });
            }
            dep.payoutRail = body.payoutRail;
          }
          const targetRail: UsdcPayoutRail = dep.payoutRail || "solana-usdc";
          if (typeof body.payoutWallet === "string") {
            const w = body.payoutWallet.trim();
            if (!w) {
              dep.payoutWallet = undefined;
            } else if (isValidPayoutWallet(targetRail, w)) {
              dep.payoutWallet = w;
            } else {
              return reply(400, {
                error:
                  targetRail === "ethereum-usdc"
                    ? "Valid Ethereum 0x wallet address is required for ethereum-usdc"
                    : "Valid Solana Base58 wallet address is required for solana-usdc",
              });
            }
          } else if (dep.payoutWallet && !isValidPayoutWallet(targetRail, dep.payoutWallet)) {
            // Clear incompatible wallet when switching rails without supplying a new wallet
            dep.payoutWallet = undefined;
          }
          store.persist();
          await store.flushIfAsync();
          return reply(200, { data: dep });
        }

        if (method === "DELETE") {
          const authz = canManageDeployment(dep, session, hasValidApiKey, apiKeyConfigured);
          if (!authz.allowed) return reply(authz.status, { error: authz.error });
          store.deleteDeploymentData(deploymentId);
          await store.flushIfAsync();
          let defraPurgeStatus: {
            status: "completed" | "partial" | "not_configured";
            anonDeleted: number;
            piiDeleted: number;
            consentDeleted?: number;
            errors?: string[];
          } = { status: "not_configured", anonDeleted: 0, piiDeleted: 0 };
          if (defraClient) {
            const purge = await defraClient.deleteDeploymentDocuments(deploymentId);
            const redactedErrors = purge.errors?.map((e) => redactUrlsInText(e).slice(0, 200));
            defraPurgeStatus = {
              status: redactedErrors && redactedErrors.length > 0 ? "partial" : "completed",
              anonDeleted: purge.anonDeleted,
              piiDeleted: purge.piiDeleted,
              consentDeleted: purge.consentDeleted,
              ...(redactedErrors && redactedErrors.length > 0 ? { errors: redactedErrors } : {}),
            };
          }
          const delStatus = defraPurgeStatus.status === "partial" ? 207 : 200;
          return reply(delStatus, { deleted: true, id: deploymentId, defraPurgeStatus });
        }
      }

      // Owner-Authenticated Private Context Pack ("Talk to Your Data" knowledge export)
      const ownerPackMatch = pathname.match(/^\/api\/v1\/deployments\/([^/]+)\/context-pack$/);
      if (ownerPackMatch && method === "GET") {
        const deploymentId = safeDecodeParam(ownerPackMatch[1]);
        const dep = store.state.deployments[deploymentId];
        if (!dep) return reply(404, { error: "Deployment not found" });
        const authz = canManageDeployment(dep, session, hasValidApiKey, apiKeyConfigured);
        if (!authz.allowed) return reply(authz.status, { error: authz.error });

        const pack = buildDeploymentOwnerContextPack(store, deploymentId, apiBaseUrl, currentNowSec());
        if (!pack) return reply(404, { error: "Deployment not found" });
        const format = (url.searchParams.get("format") || "all").trim().toLowerCase();
        if (format === "markdown" || format === "md") {
          return {
            status: 200,
            headers: {
              ...baseHeaders,
              "Content-Type": "text/markdown; charset=utf-8",
              "Cache-Control": "private, no-store",
            },
            body: pack.formats.ownerMarkdown,
          };
        }
        return reply(200, pack);
      }

      // Owner-Authenticated "Talk to Your Data" endpoint (rich site + Data Union + portfolio intelligence)
      const ownerTalkMatch = pathname.match(/^\/api\/v1\/deployments\/([^/]+)\/talk$/);
      if (ownerTalkMatch && method === "POST") {
        const deploymentId = safeDecodeParam(ownerTalkMatch[1]);
        const dep = store.state.deployments[deploymentId];
        if (!dep) return reply(404, { error: "Deployment not found" });
        const authz = canManageDeployment(dep, session, hasValidApiKey, apiKeyConfigured);
        if (!authz.allowed) return reply(authz.status, { error: authz.error });

        const rateKey = `owner:${session?.privyUserId || session?.verifiedWallet || deploymentId}`;
        const cap = chatLimiter.consume(rateKey, currentNowSec() * 1000);
        if (!cap.allowed) {
          return reply(429, {
            error: "chat_rate_limit_exceeded",
            message: "Too many Talk-to-Your-Data requests. Please wait a moment and try again.",
            resetAt: new Date(cap.resetAtMs).toISOString(),
          });
        }

        const body = parseBody() as { message?: string; history?: UnionChatTurn[] };
        const result = await handleDeploymentTalk({
          store,
          deploymentId,
          message: body?.message || "",
          history: body?.history,
          apiBaseUrl,
          nowSec: currentNowSec(),
          env: options.chatEnv,
          outboundFetchOpts: options.outboundFetchOpts,
        });
        if (!result.ok) return reply(result.status, { error: result.error });
        return reply(200, result.data);
      }

      // Live Deployment Analytics (zero PII — powers logged-in Publisher Dashboard visualizations)
      const analyticsMatch = pathname.match(/^\/api\/v1\/deployments\/([^/]+)\/analytics$/);
      if (analyticsMatch && method === "GET") {
        const deploymentId = safeDecodeParam(analyticsMatch[1]);
        const dep = store.state.deployments[deploymentId];
        if (!dep) return reply(404, { error: "Deployment not found" });
        const authz = canManageDeployment(dep, session, hasValidApiKey, apiKeyConfigured);
        if (!authz.allowed) return reply(authz.status, { error: authz.error });

        const analyticsSampleLimit = 10_000;
        const totalEvents = await store.getRecordCountAsync(deploymentId);
        const recs = await store.getRecentAnonRecordsAsync(deploymentId, { limit: analyticsSampleLimit });
        const truncated = totalEvents > recs.length;
        const domains = store.state.domains?.[deploymentId] || [];
        const tree = buildDeploymentTree(deploymentId);
        const enrolledUnions = Object.values(store.state.unions)
          .filter((u) => u.deploymentIds.includes(deploymentId))
          .map((u) => ({
            id: u.id,
            name: u.name,
            programId: u.solana?.programId || u.splitterAddress || "",
            payoutMint: u.solana?.payoutMint || SOLANA_MAINNET_USDC_MINT,
            payoutSymbol: u.solana?.payoutSymbol || "USDC",
          }));

        const uniqueUids = new Set<string>();
        const returningUids = new Set<string>();
        const eventCounts = new Map<string, number>();
        const topicCounts = new Map<string, number>();
        const topicReadSums = new Map<string, { sumSec: number; count: number; completes: number }>();
        const channelCounts = new Map<string, number>();
        const deviceCounts = new Map<string, number>();
        const timeOfDayCounts: Record<"morning" | "afternoon" | "evening" | "night", number> = {
          morning: 0,
          afternoon: 0,
          evening: 0,
          night: 0,
        };
        const regionCounts = new Map<string, { code: string; label: string; count: number; sessions: Set<string> }>();
        const subregionCounts = new Map<
          string,
          {
            code: string;
            parentCountry: string;
            label: string;
            kind: "state" | "province" | "timezone" | "subregion";
            count: number;
            sessions: Set<string>;
          }
        >();
        const outboundHostCounts = new Map<string, number>();
        const searchTermCounts = new Map<string, number>();

        let readSecSum = 0;
        let readSecCount = 0;
        let scrollPctSum = 0;
        let scrollPctCount = 0;
        let completedReads = 0;
        let outboundClicks = 0;
        let searchQueriesCount = 0;

        const LOCALE_TO_REGION: Record<string, { code: string; label: string }> = {
          US: { code: "US", label: "United States" },
          CA: { code: "CA", label: "Canada" },
          MX: { code: "MX", label: "Mexico" },
          BR: { code: "BR", label: "Brazil" },
          AR: { code: "AR", label: "Argentina" },
          GB: { code: "GB", label: "United Kingdom" },
          IE: { code: "GB", label: "United Kingdom" },
          DE: { code: "DE", label: "Germany" },
          AT: { code: "DE", label: "Germany" },
          CH: { code: "DE", label: "Germany" },
          FR: { code: "FR", label: "France" },
          BE: { code: "FR", label: "France" },
          ES: { code: "ES", label: "Spain" },
          IT: { code: "IT", label: "Italy" },
          NL: { code: "NL", label: "Netherlands" },
          SE: { code: "SE", label: "Nordics" },
          NO: { code: "SE", label: "Nordics" },
          DK: { code: "SE", label: "Nordics" },
          FI: { code: "SE", label: "Nordics" },
          PL: { code: "PL", label: "Central Europe" },
          TR: { code: "TR", label: "Turkey" },
          AE: { code: "AE", label: "Middle East" },
          SA: { code: "AE", label: "Middle East" },
          NG: { code: "NG", label: "West Africa" },
          ZA: { code: "ZA", label: "South Africa" },
          IN: { code: "IN", label: "India" },
          SG: { code: "SG", label: "Southeast Asia" },
          ID: { code: "SG", label: "Southeast Asia" },
          PH: { code: "SG", label: "Southeast Asia" },
          JP: { code: "JP", label: "Japan" },
          KR: { code: "KR", label: "South Korea" },
          CN: { code: "CN", label: "East Asia" },
          TW: { code: "CN", label: "East Asia" },
          HK: { code: "CN", label: "East Asia" },
          AU: { code: "AU", label: "Australia & NZ" },
          NZ: { code: "AU", label: "Australia & NZ" },
        };
        const LANG_FALLBACK: Record<string, string> = {
          en: "US",
          es: "ES",
          fr: "FR",
          de: "DE",
          pt: "BR",
          ja: "JP",
          ko: "KR",
          zh: "CN",
          hi: "IN",
          it: "IT",
          nl: "NL",
          sv: "SE",
          pl: "PL",
          tr: "TR",
          ar: "AE",
        };
        const resolvePrivacySafeRegion = (anon: Record<string, unknown>): { code: string; label: string } | null => {
          const explicit = typeof anon.region === "string" ? anon.region.trim().toUpperCase() : "";
          if (explicit) {
            if (LOCALE_TO_REGION[explicit]) return LOCALE_TO_REGION[explicit];
            const parent = getRegionParentCountry(explicit);
            if (parent && LOCALE_TO_REGION[parent]) return LOCALE_TO_REGION[parent];
          }
          const langRaw = typeof anon.language === "string" ? anon.language.trim() : "";
          if (!langRaw) return null;
          const parts = langRaw.replace("_", "-").split("-");
          if (parts.length >= 2) {
            const cc = parts[1].toUpperCase();
            if (LOCALE_TO_REGION[cc]) return LOCALE_TO_REGION[cc];
          }
          const base = parts[0].toLowerCase();
          const fb = LANG_FALLBACK[base];
          return fb ? LOCALE_TO_REGION[fb] : null;
        };

        for (const r of recs) {
          uniqueUids.add(r.meta.uidHash);
          const ev = typeof r.anon.event === "string" && r.anon.event.trim() ? r.anon.event.trim() : "behavioral_signal";
          eventCounts.set(ev, (eventCounts.get(ev) || 0) + 1);
          const tp = typeof r.anon.topic === "string" && r.anon.topic.trim() ? r.anon.topic.trim() : "general";
          topicCounts.set(tp, (topicCounts.get(tp) || 0) + 1);

          const topicStat = topicReadSums.get(tp) || { sumSec: 0, count: 0, completes: 0 };
          if (typeof r.anon.activeReadSeconds === "number" && Number.isFinite(r.anon.activeReadSeconds) && r.anon.activeReadSeconds >= 0) {
            readSecSum += r.anon.activeReadSeconds;
            readSecCount += 1;
            topicStat.sumSec += r.anon.activeReadSeconds;
            topicStat.count += 1;
          }
          if (typeof r.anon.maxScrollPct === "number" && Number.isFinite(r.anon.maxScrollPct) && r.anon.maxScrollPct >= 0) {
            scrollPctSum += Math.min(100, r.anon.maxScrollPct);
            scrollPctCount += 1;
          }
          if (ev === "article_read_complete") {
            completedReads += 1;
            topicStat.completes += 1;
          }
          topicReadSums.set(tp, topicStat);

          if (r.anon.isReturningReader === true || (typeof r.anon.visitCount === "number" && r.anon.visitCount > 1)) {
            returningUids.add(r.meta.uidHash);
          }

          if (typeof r.anon.trafficChannel === "string" && r.anon.trafficChannel.trim()) {
            const ch = r.anon.trafficChannel.trim().toLowerCase();
            channelCounts.set(ch, (channelCounts.get(ch) || 0) + 1);
          }
          if (typeof r.anon.deviceClass === "string" && r.anon.deviceClass.trim() && r.anon.deviceClass !== "unknown") {
            const dev = r.anon.deviceClass.trim().toLowerCase();
            deviceCounts.set(dev, (deviceCounts.get(dev) || 0) + 1);
          }
          if (
            r.anon.timeOfDayBucket === "morning" ||
            r.anon.timeOfDayBucket === "afternoon" ||
            r.anon.timeOfDayBucket === "evening" ||
            r.anon.timeOfDayBucket === "night"
          ) {
            timeOfDayCounts[r.anon.timeOfDayBucket] += 1;
          }

          const reg = resolvePrivacySafeRegion(r.anon);
          if (reg) {
            const entry = regionCounts.get(reg.code) || {
              code: reg.code,
              label: reg.label,
              count: 0,
              sessions: new Set<string>(),
            };
            entry.count += 1;
            entry.sessions.add(r.meta.uidHash);
            regionCounts.set(reg.code, entry);
          }

          if (typeof r.anon.region === "string" && r.anon.region.includes("-")) {
            const subMeta = describeSubregionCohort(
              r.anon.region,
              typeof r.anon.regionSource === "string" ? r.anon.regionSource : undefined
            );
            if (subMeta) {
              const sEntry = subregionCounts.get(subMeta.code) || {
                ...subMeta,
                count: 0,
                sessions: new Set<string>(),
              };
              sEntry.count += 1;
              sEntry.sessions.add(r.meta.uidHash);
              subregionCounts.set(subMeta.code, sEntry);
            }
          }

          if (ev === "outbound_click") {
            outboundClicks += 1;
            if (typeof r.anon.destinationHost === "string" && r.anon.destinationHost.trim()) {
              const dh = r.anon.destinationHost.trim().toLowerCase();
              outboundHostCounts.set(dh, (outboundHostCounts.get(dh) || 0) + 1);
            }
          }
          if (ev === "search_query") {
            searchQueriesCount += 1;
            if (typeof r.anon.query === "string" && r.anon.query.trim()) {
              const sq = r.anon.query.trim().toLowerCase().slice(0, 80);
              searchTermCounts.set(sq, (searchTermCounts.get(sq) || 0) + 1);
            }
          }
        }

        const byEventType = Array.from(eventCounts.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, 8)
          .map(([event, count]) => ({
            event,
            count,
            pct: recs.length > 0 ? Math.round((count / recs.length) * 100) : 0,
          }));

        const byTopic = Array.from(topicCounts.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, 8)
          .map(([topic, count]) => {
            const st = topicReadSums.get(topic);
            return {
              topic,
              count,
              avgReadSeconds: st && st.count > 0 ? Math.round(st.sumSec / st.count) : 0,
              completedReads: st ? st.completes : 0,
            };
          });

        const totalChannels = Array.from(channelCounts.values()).reduce((a, b) => a + b, 0);
        const byTrafficChannel = Array.from(channelCounts.entries())
          .sort((a, b) => b[1] - a[1])
          .map(([channel, count]) => ({
            channel,
            count,
            pct: totalChannels > 0 ? Math.round((count / totalChannels) * 100) : 0,
          }));

        const totalDevices = Array.from(deviceCounts.values()).reduce((a, b) => a + b, 0);
        const byDeviceClass = Array.from(deviceCounts.entries())
          .sort((a, b) => b[1] - a[1])
          .map(([device, count]) => ({
            device,
            count,
            pct: totalDevices > 0 ? Math.round((count / totalDevices) * 100) : 0,
          }));

        const byTimeOfDay: Array<{ bucket: "morning" | "afternoon" | "evening" | "night"; count: number }> = [
          { bucket: "morning", count: timeOfDayCounts.morning },
          { bucket: "afternoon", count: timeOfDayCounts.afternoon },
          { bucket: "evening", count: timeOfDayCounts.evening },
          { bucket: "night", count: timeOfDayCounts.night },
        ];

        const totalRegionEvents = Array.from(regionCounts.values()).reduce((a, b) => a + b.count, 0);
        const byRegion = Array.from(regionCounts.values())
          .sort((a, b) => b.count - a.count)
          .slice(0, 14)
          .map((reg) => ({
            code: reg.code,
            label: reg.label,
            events: reg.count,
            sessions: reg.sessions.size,
            pct: totalRegionEvents > 0 ? Math.round((reg.count / totalRegionEvents) * 100) : 0,
          }));

        const totalSubregionEvents = Array.from(subregionCounts.values()).reduce((a, b) => a + b.count, 0);
        const bySubregion = Array.from(subregionCounts.values())
          .sort((a, b) => b.count - a.count)
          .slice(0, 60)
          .map((s) => ({
            code: s.code,
            parentCountry: s.parentCountry,
            label: s.label,
            kind: s.kind,
            events: s.count,
            sessions: s.sessions.size,
            pct: totalSubregionEvents > 0 ? Math.round((s.count / totalSubregionEvents) * 100) : 0,
          }));

        const topOutboundHosts = Array.from(outboundHostCounts.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, 6)
          .map(([host, count]) => ({ host, count }));

        const topSearchTerms = Array.from(searchTermCounts.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, 6)
          .map(([query, count]) => ({ query, count }));

        const uniqueSessionsCount = uniqueUids.size;
        const returningReadersCount = returningUids.size;
        const engagement = {
          avgActiveReadSeconds: readSecCount > 0 ? Math.round(readSecSum / readSecCount) : 0,
          avgScrollDepthPct: scrollPctCount > 0 ? Math.round(scrollPctSum / scrollPctCount) : 0,
          completedReads,
          returningReaders: returningReadersCount,
          newReaders: Math.max(0, uniqueSessionsCount - returningReadersCount),
          returningReaderPct:
            uniqueSessionsCount > 0 ? Math.round((returningReadersCount / uniqueSessionsCount) * 100) : 0,
          outboundClicks,
          searchQueriesCount,
        };

        // Build 8 non-overlapping chronological time buckets across the last 24 hours (3h each)
        const nowSec = currentNowSec();
        const bucketSec = 3 * 3600;
        const timeline: Array<{ label: string; events: number; uniqueSessions: number; usdcEstimate: number }> = [];
        for (let i = 7; i >= 0; i--) {
          const end = nowSec - i * bucketSec;
          const start = end - bucketSec;
          const bucketRecs = recs.filter((r) =>
            i === 0
              ? r.meta.timestamp >= start && r.meta.timestamp <= end
              : r.meta.timestamp >= start && r.meta.timestamp < end
          );
          const bucketUids = new Set(bucketRecs.map((r) => r.meta.uidHash));
          const hoursAgo = i * 3;
          timeline.push({
            label: hoursAgo === 0 ? "Now" : `-${hoursAgo}h`,
            events: bucketRecs.length,
            uniqueSessions: bucketUids.size,
            usdcEstimate: 0,
          });
        }

        const recentEvents = recs
          .slice(0, 14)
          .map((r) => {
            const evName =
              typeof r.anon.event === "string" && r.anon.event.trim() ? r.anon.event.trim() : "behavioral_signal";
            let detail = "";
            if (evName === "outbound_click" && typeof r.anon.destinationHost === "string") {
              detail = `→ ${r.anon.destinationHost}`;
            } else if (evName === "search_query" && typeof r.anon.query === "string") {
              detail = `“${r.anon.query}”`;
            } else if (typeof r.anon.activeReadSeconds === "number" || typeof r.anon.maxScrollPct === "number") {
              const parts: string[] = [];
              if (typeof r.anon.maxScrollPct === "number") parts.push(`${r.anon.maxScrollPct}% scroll`);
              if (typeof r.anon.activeReadSeconds === "number") parts.push(`${r.anon.activeReadSeconds}s read`);
              detail = parts.join(" · ");
            } else if (typeof r.anon.trafficChannel === "string" || typeof r.anon.deviceClass === "string") {
              const parts: string[] = [];
              if (typeof r.anon.deviceClass === "string") parts.push(r.anon.deviceClass);
              if (typeof r.anon.trafficChannel === "string") parts.push(r.anon.trafficChannel);
              detail = parts.join(" · ");
            }
            return {
              recordId: r.meta.recordId,
              timestamp: r.meta.timestamp,
              event: evName,
              topic: typeof r.anon.topic === "string" && r.anon.topic.trim() ? r.anon.topic.trim() : "general",
              flags: r.flags,
              source: r.meta.source || "webSdk",
              piiIsolated: true,
              ...(detail ? { detail } : {}),
            };
          });

        const piiVaultCount = await store.getPiiCountAsync(deploymentId);
        const unionShareUnits = totalEvents * 100;

        // Read REAL on-chain USDC balance from the enrolled Solana Mainnet splitter PDA (zero synthetic/dummy estimates)
        const primarySolanaUnion = Object.values(store.state.unions).find(
          (u) => u.deploymentIds.includes(deploymentId) && u.solana?.splitterPda
        );
        let vaultBalanceUsdc = 0;
        let onChainVerified = false;
        let claimableUsdc = 0;
        if (primarySolanaUnion?.solana) {
          const liveVault = await fetchSolanaUsdcVaultBalance(
            primarySolanaUnion.solana.splitterPda,
            primarySolanaUnion.solana.payoutMint || SOLANA_MAINNET_USDC_MINT,
            primarySolanaUnion.solana.cluster || "mainnet-beta"
          );
          vaultBalanceUsdc = liveVault.balanceUsdc;
          onChainVerified = liveVault.verified;
          if (vaultBalanceUsdc > 0 && unionShareUnits > 0) {
            // Sum total metered units across all deployments in this union to compute exact real 96.5% proportional share
            let totalUnionEvents = 0;
            for (const did of primarySolanaUnion.deploymentIds) {
              totalUnionEvents += await store.getRecordCountAsync(did);
            }
            const totalUnionUnits = totalUnionEvents * 100;
            if (totalUnionUnits > 0) {
              claimableUsdc = Number(((vaultBalanceUsdc * 0.965 * unionShareUnits) / totalUnionUnits).toFixed(2));
            }
          }
        }

        return reply(200, {
          deployment: {
            id: dep.id,
            name: dep.name,
            payoutRail: dep.payoutRail || "solana-usdc",
            payoutWallet: dep.payoutWallet || dep.adminAddress,
            ownerEmail: dep.ownerEmail || null,
            createdAt: dep.createdAt,
          },
          domains,
          enrolledUnions,
          totals: {
            totalEvents,
            sampled: truncated,
            truncated,
            sampleSize: recs.length,
            uniqueSessions: uniqueSessionsCount,
            merkleLeaves: tree.leaves.length,
            merkleRoot: tree.root,
            unionShareUnits,
            claimableUsdc,
            vaultBalanceUsdc,
            onChainVerified,
            estimatedUsdcAccrued: claimableUsdc,
            piiVaultEncryptedCount: piiVaultCount,
            rawPiiShared: 0,
          },
          engagement,
          timeline,
          byEventType,
          byTopic,
          byTrafficChannel,
          byDeviceClass,
          byTimeOfDay,
          byRegion,
          bySubregion,
          topOutboundHosts,
          topSearchTerms,
          recentEvents,
        });
      }

      // Behavioral Data CSV Export with Deterministic SHA-256 Hashed PII (zero raw PII ever exported)
      const csvExportMatch = pathname.match(/^\/api\/v1\/deployments\/([^/]+)\/export\/csv$/);
      if (csvExportMatch && method === "GET") {
        const deploymentId = safeDecodeParam(csvExportMatch[1]);
        const dep = store.state.deployments[deploymentId];
        if (!dep) return reply(404, { error: "Deployment not found" });
        const authz = canManageDeployment(dep, session, hasValidApiKey, apiKeyConfigured);
        if (!authz.allowed) return reply(authz.status, { error: authz.error });

        const csvEscape = (val: unknown): string => {
          let s = val === null || val === undefined ? "" : String(val);
          // Neutralize Excel / Sheets CSV formula injection
          if (/^[=+\-@\t\r]/.test(s)) {
            s = `'${s}`;
          }
          if (/[",\n\r]/.test(s)) {
            return `"${s.replace(/"/g, '""')}"`;
          }
          return s;
        };

        const header = [
          "record_id",
          "timestamp_iso",
          "unix_timestamp",
          "deployment_id",
          "uid_hash",
          "pii_hash_sha256",
          "pii_status",
          "consent_flags",
          "source",
          "event",
          "topic",
          "payout_rail",
          "payout_wallet",
          "anon_payload_json",
        ].join(",");

        const slug =
          dep.name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-|-$/g, "") || "ftdp";
        const filename = `ftdp-${slug}-behavioral-hashed-pii.csv`;
        const csvHeaders = {
          ...baseHeaders,
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="${filename}"`,
          "Cache-Control": "no-store",
        };
        const writeStreamChunk = async (chunkStr: string) => {
          if (!streamRes) return;
          if (!streamRes.write(chunkStr)) {
            await new Promise<void>((resolve) => {
              streamRes.once("drain", resolve);
            });
          }
        };
        const rows: string[] = [];
        if (streamRes) {
          streamRes.writeHead(200, csvHeaders);
          await writeStreamChunk(header + "\r\n");
        }
        for await (const chunk of store.iterateAnonRecordsAsync(deploymentId, { batchSize: 1000 })) {
          const piiMap = await store.getPiiByRecordIdsAsync(
            deploymentId,
            chunk.map((r) => r.meta.recordId)
          );
          const batchLines: string[] = [];
          for (const r of chunk) {
            const piiObj = piiMap.get(r.meta.recordId)?.pii;
            // Decrypt AES-256-GCM envelope in memory and hash canonical plaintext deterministically — NEVER export raw PII
            let deterministicPiiInput: string | null = null;
            let isClientWrapped = false;
            let decryptFailed = false;
            if (piiObj) {
              if (isEncryptedPiiEnvelope(piiObj)) {
                if (piiObj.piiCiphertext.startsWith("v1-client:") || piiObj.kmsKeyVersion === "client-wrapped-v1") {
                  isClientWrapped = true;
                } else {
                  try {
                    const decrypted = piiCrypto.decrypt(
                      deploymentId,
                      piiObj.piiCiphertext,
                      piiObj.kmsKeyVersion,
                      undefined,
                      { recordId: r.meta.recordId, uidHash: r.meta.uidHash }
                    );
                    deterministicPiiInput = canonicalJson(decrypted);
                  } catch {
                    decryptFailed = true;
                  }
                }
              } else {
                deterministicPiiInput = canonicalJson(piiObj);
              }
            }
            const piiHash = isClientWrapped
              ? "client_wrapped_unreadable"
              : decryptFailed
              ? "decrypt_failed"
              : deterministicPiiInput
              ? `sha256:${crypto
                  .createHmac("sha256", csvExportPepper)
                  .update(`${deploymentId}:${r.meta.uidHash}:${deterministicPiiInput}`)
                  .digest("hex")}`
              : `sha256:${crypto
                  .createHmac("sha256", csvExportPepper)
                  .update(`${deploymentId}:${r.meta.uidHash}:no-pii`)
                  .digest("hex")}`;
            const piiStatus = isClientWrapped
              ? "client_wrapped_unreadable"
              : decryptFailed
              ? "decrypt_failed"
              : piiObj
              ? "hashed_from_aes256_vault"
              : "none_collected";
            const payoutRail =
              typeof r.anon.payoutRail === "string"
                ? r.anon.payoutRail
                : dep.payoutRail || "solana-usdc";
            const payoutWallet =
              typeof r.anon.contributorSolanaWallet === "string"
                ? r.anon.contributorSolanaWallet
                : typeof r.anon.contributorWallet === "string"
                ? r.anon.contributorWallet
                : dep.payoutWallet || dep.adminAddress;

            const line = [
              r.meta.recordId,
              new Date(r.meta.timestamp * 1000).toISOString(),
              r.meta.timestamp,
              deploymentId,
              r.meta.uidHash,
              piiHash,
              piiStatus,
              r.flags,
              r.meta.source || "webSdk",
              typeof r.anon.event === "string" && r.anon.event.trim() ? r.anon.event.trim() : "behavioral_signal",
              typeof r.anon.topic === "string" && r.anon.topic.trim() ? r.anon.topic.trim() : "general",
              payoutRail,
              payoutWallet,
              JSON.stringify(r.anon),
            ]
              .map(csvEscape)
              .join(",");
            if (streamRes) batchLines.push(line);
            else rows.push(line);
          }
          if (streamRes && batchLines.length > 0) {
            await writeStreamChunk(batchLines.join("\r\n") + "\r\n");
          }
        }
        if (streamRes) {
          streamRes.end();
          return { status: 200, headers: csvHeaders, body: "", streamed: true };
        }
        return {
          status: 200,
          headers: csvHeaders,
          body: [header, ...rows].join("\r\n") + "\r\n",
        };
      }

      // Historical Zero-PII Batch Import (GA4, Plausible, Shopify, or generic CSV pre-shredded client-side)
      const historicalImportMatch = pathname.match(/^\/api\/v1\/deployments\/([^/]+)\/import\/historical$/);
      if (historicalImportMatch && method === "POST") {
        const deploymentId = safeDecodeParam(historicalImportMatch[1]);
        const dep = store.state.deployments[deploymentId];
        if (!dep) return reply(404, { error: "Deployment not found" });
        const authz = canManageDeployment(dep, session, hasValidApiKey, apiKeyConfigured);
        if (!authz.allowed) return reply(authz.status, { error: authz.error });

        const activeFlagsMask = computeActiveFlagsMask(dep.flags);
        const validation = validateHistoricalImportBatch(
          parseBody(),
          deploymentId,
          activeFlagsMask,
          currentNowSec()
        );
        if (!validation.ok) {
          return reply(400, {
            error: validation.error,
            code: validation.code,
            ...(validation.rowIndex !== undefined ? { rowIndex: validation.rowIndex } : {}),
            ...(validation.field ? { field: validation.field } : {}),
          });
        }

        const summary = await applyHistoricalImportBatchAsync(
          store,
          deploymentId,
          validation.records,
          validation.sourceFormat
        );
        metrics.ingestedRecords += summary.importedCount;
        return reply(201, summary);
      }

      // Automated Zero-PII Historical API Connectors (Plausible / GA4 Data API / Shopify Read-Only API)
      const connectorBackfillMatch = pathname.match(/^\/api\/v1\/deployments\/([^/]+)\/import\/connector$/);
      if (connectorBackfillMatch && method === "POST") {
        const deploymentId = safeDecodeParam(connectorBackfillMatch[1]);
        const dep = store.state.deployments[deploymentId];
        if (!dep) return reply(404, { error: "Deployment not found" });
        const authz = canManageDeployment(dep, session, hasValidApiKey, apiKeyConfigured);
        if (!authz.allowed) return reply(authz.status, { error: authz.error });

        const result = await runAnalyticsConnectorBackfill({
          store,
          deploymentId,
          rawBody: parseBody(),
          nowSec: currentNowSec(),
          fetchOpts: options.outboundFetchOpts,
        });
        if (!result.ok) {
          return reply(result.status, {
            error: result.error,
            ...(result.code ? { code: result.code } : {}),
          });
        }
        metrics.ingestedRecords += result.summary.importedCount;
        return reply(201, {
          ...result.summary,
          connector: result.connector,
          rowsFetched: result.rowsFetched,
          piiFieldsShredded: result.piiFieldsShredded,
          credentialsStored: false,
        });
      }

      // Deployment Flags
      const flagsMatch = pathname.match(/^\/api\/v1\/deployments\/([^/]+)\/flags$/);
      if (flagsMatch) {
        const deploymentId = safeDecodeParam(flagsMatch[1]);
        const dep = store.state.deployments[deploymentId];
        if (!dep) return reply(404, { error: "Deployment not found" });
        if (method === "GET") {
          return reply(200, { deploymentId, flags: dep.flags });
        }
        if (method === "PUT") {
          const authz = canManageDeployment(dep, session, hasValidApiKey, apiKeyConfigured);
          if (!authz.allowed) return reply(authz.status, { error: authz.error });
          const body = parseBody() as { flags?: Array<{ bit: unknown; name?: unknown; description?: unknown }> };
          try {
            dep.flags = normalizeOptInFlags(body.flags || []);
          } catch (err) {
            return reply(400, { error: err instanceof Error ? err.message : "Invalid flags" });
          }
          store.persist();
          await store.flushIfAsync();
          return reply(200, { deploymentId, flags: dep.flags, data: dep });
        }
      }

      // Record Ingestion (single & batch — delegates to unified pipeline with PII encryption & DefraDB sync)
      const ingestBatchMatch = pathname.match(/^\/api\/v1\/deployments\/([^/]+)\/records\/batch$/);
      if (ingestBatchMatch && method === "POST") {
        const deploymentId = safeDecodeParam(ingestBatchMatch[1]);
        const dep = store.state.deployments[deploymentId];
        const ownerAllowed = Boolean(dep && session && canManageDeployment(dep, session, hasValidApiKey, true).allowed);
        if (!hasValidApiKey && !hasValidWriteToken(deploymentId) && !ownerAllowed && apiKeyConfigured) {
          return reply(401, { error: "Unauthorized" });
        }
        return await ingestValidatedRecordsBatch(deploymentId, parseBody());
      }

      const ingestMatch = pathname.match(/^\/api\/v1\/deployments\/([^/]+)\/records$/);
      if (ingestMatch && method === "POST") {
        const deploymentId = safeDecodeParam(ingestMatch[1]);
        const dep = store.state.deployments[deploymentId];
        const ownerAllowed = Boolean(dep && session && canManageDeployment(dep, session, hasValidApiKey, true).allowed);
        if (!hasValidApiKey && !hasValidWriteToken(deploymentId) && !ownerAllowed && !requireKey()) {
          return reply(401, { error: "Unauthorized" });
        }
        return await ingestValidatedRecord(deploymentId, parseBody());
      }

      // Merkle Root
      const merkleRootMatch = pathname.match(/^\/api\/v1\/deployments\/([^/]+)\/merkle\/root$/);
      if (merkleRootMatch && method === "GET") {
        const deploymentId = safeDecodeParam(merkleRootMatch[1]);
        const summary = store.getMerkleSummary(deploymentId);
        return reply(200, { deploymentId, merkleRoot: summary.root, leafCount: summary.leafCount });
      }

      // Merkle Proof
      const merkleProofMatch = pathname.match(/^\/api\/v1\/deployments\/([^/]+)\/merkle\/proof\/([^/]+)$/);
      if (merkleProofMatch && method === "GET") {
        const deploymentId = safeDecodeParam(merkleProofMatch[1]);
        const dep = store.state.deployments[deploymentId];
        if (apiKeyConfigured) {
          const authz = dep
            ? canManageDeployment(dep, session, hasValidApiKey, apiKeyConfigured)
            : hasValidApiKey
            ? ({ allowed: true } as const)
            : ({ allowed: false, status: 401 as const, error: "Authentication required for Merkle proof lookup" });
          if (!authz.allowed) return reply(authz.status, { error: authz.error });
        }
        const uidHash = safeDecodeParam(merkleProofMatch[2]);
        let { tree, stale } = store.getConsentTree(deploymentId);
        let proofData = tree.getProof(uidHash);
        if (!proofData && stale) {
          ({ tree } = store.getConsentTree(deploymentId, { forceFresh: true }));
          proofData = tree.getProof(uidHash);
        }
        if (!proofData) return reply(404, { error: "User consent leaf not found" });
        return reply(200, {
          deploymentId,
          uidHash,
          flags: proofData.flags.toString(),
          leaf: proofData.leaf,
          merkleRoot: tree.root,
          proof: proofData.proof,
        });
      }

      // Permissioned Access Gate (anon records ONLY; strictly strips PII and verifies consent + on-chain AccessPermissions)
      const readMatch = pathname.match(/^\/api\/v1\/deployments\/([^/]+)\/records\/read$/);
      if (readMatch && method === "POST") {
        const deploymentId = safeDecodeParam(readMatch[1]);
        const dep = store.state.deployments[deploymentId];
        const body = parseBody() as {
          granteeAddress?: string;
          dataId?: string;
          requiredFlags?: string;
          limit?: number;
          cursor?: string;
        };
        const sig = typeof headers["x-ftdp-signature"] === "string" ? headers["x-ftdp-signature"] : undefined;
        const msg = typeof headers["x-ftdp-message"] === "string" ? headers["x-ftdp-message"] : undefined;
        let recoveredBuyer: string | null = null;
        if (sig && msg) {
          const sigCheck = verifyEip191WithReplayProtection({
            message: msg,
            signature: sig,
            expectedDeploymentId: deploymentId,
            expectedAction: "read_records",
            expectedHost: hostHeader,
            requireStructured: isProductionRuntime,
          });
          if (!sigCheck.ok) return reply(sigCheck.status, { error: sigCheck.error });
          recoveredBuyer = sigCheck.signer;
        }
        const grantee = recoveredBuyer || body.granteeAddress;
        if (!grantee || !ethers.isAddress(grantee)) {
          return reply(400, { error: "Valid granteeAddress is required" });
        }
        if (recoveredBuyer && body.granteeAddress && recoveredBuyer.toLowerCase() !== body.granteeAddress.toLowerCase()) {
          return reply(403, { error: "granteeAddress does not match EIP-191 signer" });
        }

        const isOwnerOrOperator = Boolean(
          hasValidApiKey || (dep && session && canManageDeployment(dep, session, hasValidApiKey, true).allowed)
        );
        const hasExternalAccessVerifier = Boolean(chainBridge || rpcAccessContract || options.canReadVerifier);
        if (!isOwnerOrOperator) {
          if (apiKeyConfigured || (dep && isDeploymentOwned(dep))) {
            if (!recoveredBuyer) {
              return reply(401, { error: "Authentication required: provide EIP-191 buyer signature, owner Bearer JWT, or API key" });
            }
            if (!hasExternalAccessVerifier) {
              return reply(403, {
                error: "Forbidden: on-chain AccessPermissions verifier not configured on standalone node",
              });
            }
          }
        }

        const requiredFlags = safeParseBigInt(body.requiredFlags, "requiredFlags", 0n);
        const readLimit =
          typeof body.limit === "number" && Number.isFinite(body.limit) && body.limit > 0
            ? Math.min(10_000, Math.floor(body.limit))
            : undefined;
        const readCursor = typeof body.cursor === "string" && body.cursor.trim() ? body.cursor.trim() : undefined;
        const { tree, records } = await collectPermittedAnonRecords({
          deploymentId,
          grantee,
          dataId: body.dataId,
          requiredFlags,
          limit: readLimit,
          cursor: readCursor,
        });

        metrics.readsServed += 1;
        return reply(200, {
          deploymentId,
          merkleRoot: tree.root,
          records: records.map(({ meta, flags, anon, proof }) => ({ meta, flags, anon, proof })),
        });
      }

      // Data Unions (supports single-chain EVM, single-chain Solana, and dual-chain EVM + Solana)
      if (method === "GET" && pathname === "/api/v1/unions") {
        return reply(200, { data: Object.values(store.state.unions) });
      }
      if (method === "POST" && pathname === "/api/v1/unions") {
        if (!requireKey()) return reply(401, { error: "Unauthorized" });
        const body = parseBody() as Partial<DataUnionRecord>;
        const evmSplitter = body.evm?.splitterAddress || body.splitterAddress;
        const hasValidEvm = Boolean(evmSplitter && ethers.isAddress(evmSplitter));
        const hasValidSolana = Boolean(
          body.solana &&
            isValidSolanaPubkey(body.solana.programId) &&
            isValidSolanaPubkey(body.solana.splitterPda)
        );
        if (!body.id || !body.name || (!hasValidEvm && !hasValidSolana)) {
          return reply(400, {
            error: "id, name, and at least one valid EVM splitterAddress or Solana binding are required",
          });
        }
        const inferredMode =
          body.chainMode || (hasValidEvm && hasValidSolana ? "dual" : hasValidSolana ? "solana" : "evm");

        const union: DataUnionRecord = {
          id: body.id,
          name: body.name,
          splitterAddress: evmSplitter,
          sharesTokenAddress: body.sharesTokenAddress || body.evm?.sharesTokenAddress,
          upstreamSplitterAddress: body.upstreamSplitterAddress || body.evm?.upstreamSplitterAddress,
          chainMode: inferredMode,
          evm: hasValidEvm
            ? {
                chainId: body.evm?.chainId ?? 100,
                splitterAddress: evmSplitter!,
                sharesTokenAddress: body.evm?.sharesTokenAddress || body.sharesTokenAddress,
                upstreamSplitterAddress: body.evm?.upstreamSplitterAddress || body.upstreamSplitterAddress,
                marketAddress: body.evm?.marketAddress,
              }
            : undefined,
          solana: hasValidSolana ? body.solana : undefined,
          kind: body.kind || "ADMIN_CONTROLLED",
          deploymentIds: Array.isArray(body.deploymentIds) ? body.deploymentIds : [],
          createdAt: currentNowSec(),
        };
        store.state.unions[union.id] = union;
        store.persist();
        await store.flushIfAsync();
        return reply(201, { data: union });
      }

      // Enroll Deployment in Data Union
      const unionEnrollMatch = pathname.match(/^\/api\/v1\/unions\/([^/]+)\/deployments$/);
      if (unionEnrollMatch && method === "POST") {
        const unionId = resolveCanonicalUnionId(safeDecodeParam(unionEnrollMatch[1]));
        const union = Object.hasOwn(store.state.unions, unionId) ? store.state.unions[unionId] : undefined;
        if (!union) return reply(404, { error: "Union not found" });
        const body = parseBody() as { deploymentId?: string };
        const dep = typeof body.deploymentId === "string" ? store.state.deployments[body.deploymentId] : undefined;
        if (!dep) {
          return reply(400, { error: "Valid existing deploymentId is required" });
        }
        const authz = canManageDeployment(dep, session, hasValidApiKey, apiKeyConfigured);
        if (!authz.allowed) return reply(authz.status, { error: authz.error });
        const isRestrictedAdminUnion =
          union.kind === "ADMIN_CONTROLLED" && !CANONICAL_OPEN_B2B_UNIONS.has(union.id);
        if (isRestrictedAdminUnion && apiKeyConfigured && !hasValidApiKey) {
          return reply(403, { error: "Forbidden: ADMIN_CONTROLLED union enrollment requires union operator approval" });
        }
        if (!union.deploymentIds.includes(dep.id)) {
          union.deploymentIds.push(dep.id);
          store.persist();
          await store.flushIfAsync();
        }
        return reply(200, { data: union });
      }

      // Dual-Chain Data Union Metering -> produces EVM HolderAndShares[] AND Solana share updates
      const meterMatch = pathname.match(/^\/api\/v1\/unions\/([^/]+)\/meter$/);
      if (meterMatch && method === "POST") {
        if (apiKeyConfigured && !hasValidApiKey && !session) {
          return reply(401, { error: "Authentication required for Data Union metering" });
        }
        const unionId = resolveCanonicalUnionId(safeDecodeParam(meterMatch[1]));
        const union = Object.hasOwn(store.state.unions, unionId) ? store.state.unions[unionId] : undefined;
        if (!union) return reply(404, { error: "Data Union not found" });
        const body = parseBody() as { requiredFlags?: string; weightPerRecord?: string };
        const requiredFlags = safeParseBigInt(body.requiredFlags, "requiredFlags", 0n);
        const weightPerRecord = safeParseBigInt(body.weightPerRecord, "weightPerRecord", 100n);
        if (weightPerRecord > 1_000_000_000n) {
          return reply(400, { error: "weightPerRecord exceeds maximum allowed value (1000000000)" });
        }

        const cacheKey = `${union.id}:${requiredFlags.toString()}:${weightPerRecord.toString()}`;
        const nowMeterMs = Date.now();
        const cachedMeter = meterCache.get(cacheKey);
        if (cachedMeter && nowMeterMs < cachedMeter.expiresAtMs) {
          return reply(200, cachedMeter.result);
        }

        const { totalConsentedRecords, totalShares, contributorCount, shareTable, evmUpdates, solanaUpdates } =
          await meterUnionContributionsAsync(store, union, {
            requiredFlags,
            weightPerRecord,
          });

        metrics.meteringRuns += 1;
        const result: MeteringResult & {
          totalShares: string;
          contributorCount: number;
          shareTable: typeof shareTable;
        } = {
          unionId: union.id,
          chainMode:
            union.chainMode || (union.solana && union.splitterAddress ? "dual" : union.solana ? "solana" : "evm"),
          splitterAddress: union.evm?.splitterAddress || union.splitterAddress,
          solanaSplitterPda: union.solana?.splitterPda,
          totalConsentedRecords,
          totalShares,
          contributorCount,
          shareTable,
          updates: evmUpdates.map((u) => ({ shareholder: u.shareholder, shares: u.shares.toString() })),
          solanaUpdates,
          generatedAt: currentNowSec(),
        };
        setBoundedMap(
          meterCache,
          cacheKey,
          { expiresAtMs: nowMeterMs + 15_000, result },
          256,
          (v) => nowMeterMs >= v.expiresAtMs
        );
        return reply(200, result);
      }

      // Marketplace Auth (compatible with sls-protocol-market/waev-market-develop)
      if (method === "POST" && pathname === "/market_public/accounts/nonce") {
        const body = parseBody() as { address?: string };
        if (!body.address || !ethers.isAddress(body.address)) {
          return reply(400, { error: "Valid EVM address is required" });
        }
        const normalized = ethers.getAddress(body.address).toLowerCase();
        const nonce = `FTDP Market Sign-In Nonce: ${crypto.randomBytes(16).toString("hex")}`;
        issueWalletNonce(normalized, nonce, Date.now() + 5 * 60_000);
        return reply(200, { address: normalized, nonce });
      }

      if (method === "POST" && pathname === "/market_public/accounts/verify") {
        const body = parseBody() as { address?: string; signature?: string };
        if (!body.address || !ethers.isAddress(body.address) || typeof body.signature !== "string") {
          return reply(400, { error: "address and signature are required" });
        }
        const normalized = ethers.getAddress(body.address).toLowerCase();
        if (!nonces.has(normalized)) {
          return reply(401, { error: "Nonce missing or expired" });
        }
        const matchedNonce = findMatchingWalletNonce(normalized, (candidate) => {
          const recovered = safeVerifyEip191(candidate, body.signature!);
          return Boolean(recovered && recovered.toLowerCase() === normalized);
        });
        if (!matchedNonce) {
          return reply(401, { error: "Invalid or expired wallet signature" });
        }
        const nowSec = currentNowSec();
        const checksumAddr = ethers.getAddress(body.address);
        const token = signJwt(
          { wallet: checksumAddr, authProvider: "evm", iat: nowSec, exp: nowSec + 86400 },
          jwtSecret
        );
        return reply(200, { token, wallet: checksumAddr });
      }

      // Solana Native Ed25519 Wallet Auth (Phantom / Solflare signMessage -> JWT)
      if (method === "POST" && pathname === "/api/v1/auth/solana/nonce") {
        const body = parseBody() as { publicKey?: string };
        if (!body.publicKey || !isValidSolanaPubkey(body.publicKey)) {
          return reply(400, { error: "Valid Solana publicKey is required" });
        }
        const nonce = `Fair Trade Data Protocol Sign-In\nWallet: ${body.publicKey}\nNonce: ${crypto.randomBytes(16).toString("hex")}`;
        issueWalletNonce(`sol:${body.publicKey}`, nonce, Date.now() + 5 * 60_000);
        return reply(200, { publicKey: body.publicKey, nonce });
      }

      if (method === "POST" && pathname === "/api/v1/auth/solana/verify") {
        const body = parseBody() as { publicKey?: string; signature?: string };
        if (!body.publicKey || !isValidSolanaPubkey(body.publicKey) || typeof body.signature !== "string") {
          return reply(400, { error: "publicKey and signature are required" });
        }
        const key = `sol:${body.publicKey}`;
        if (!nonces.has(key)) {
          return reply(401, { error: "Nonce missing or expired" });
        }
        const matchedNonce = findMatchingWalletNonce(key, (candidate) =>
          verifySolanaEd25519Signature(body.publicKey!, candidate, body.signature!)
        );
        if (!matchedNonce) {
          return reply(401, { error: "Invalid or expired Solana Ed25519 signature" });
        }
        const nowSec = currentNowSec();
        const token = signJwt(
          {
            publicKey: body.publicKey,
            authProvider: "solana",
            chain: "solana",
            iat: nowSec,
            exp: nowSec + 86400,
          },
          jwtSecret
        );
        return reply(200, { token, publicKey: body.publicKey, chain: "solana" });
      }

      // Privy Auth Verification (ES256 verified claims.sub -> 24h FTDP Bearer JWT; never embeds spoofable client claims in JWT)
      if (method === "POST" && pathname === "/api/v1/auth/privy/verify") {
        if (!options.privyAppId) {
          return reply(503, { error: "Privy authentication is not configured on this node (missing PRIVY_APP_ID)" });
        }
        const body = parseBody() as {
          accessToken?: string;
          walletAddress?: string;
          evmWalletAddress?: string;
          email?: string;
        };
        if (typeof body.accessToken !== "string" || !body.accessToken.trim()) {
          return reply(400, { error: "accessToken is required" });
        }
        const claims = await verifyPrivyAccessToken(body.accessToken.trim(), {
          appId: options.privyAppId,
          verificationKeyPem: options.privyVerificationKey,
        });
        if (!claims) {
          return reply(401, { error: "Invalid or expired Privy access token" });
        }
        const walletAddress =
          typeof body.walletAddress === "string" && isValidSolanaPubkey(body.walletAddress.trim())
            ? body.walletAddress.trim()
            : undefined;
        const evmWalletAddress =
          typeof body.evmWalletAddress === "string" && ethers.isAddress(body.evmWalletAddress.trim())
            ? ethers.getAddress(body.evmWalletAddress.trim())
            : undefined;
        const email =
          typeof body.email === "string" && body.email.includes("@")
            ? body.email.trim().toLowerCase()
            : undefined;
        const nowSec = currentNowSec();
        // SECURITY: Only sign cryptographically verified `claims.sub` into the FTDP JWT!
        // Client-supplied walletAddress/evmWalletAddress/email are echoed for UI convenience only, never trusted for authz.
        const token = signJwt(
          {
            sub: claims.sub,
            privyUserId: claims.sub,
            authProvider: "privy",
            chain: "solana",
            iat: nowSec,
            exp: nowSec + 86400,
          },
          jwtSecret
        );
        return reply(200, {
          token,
          privyUserId: claims.sub,
          publicKey: walletAddress || null,
          evmWallet: evmWalletAddress || null,
          email: email || null,
          authProvider: "privy",
          chain: "solana",
          settlementRails: ["solana-usdc", "ethereum-usdc"],
        });
      }

      // Marketplace Public Catalog
      const publicOffersMatch = pathname.match(/^\/market_public\/([^/]+)\/offers$/);
      if (publicOffersMatch && method === "GET") {
        const marketAddr = safeDecodeParam(publicOffersMatch[1]).toLowerCase();
        const offers = (store.state.marketOffers[marketAddr] || []).filter((o) => o.active);
        return reply(200, { data: offers });
      }

      // Marketplace Authenticated Offer Posting
      const authOffersMatch = pathname.match(/^\/market\/([^/]+)\/offers$/);
      if (authOffersMatch && method === "POST") {
        if (!session && !hasValidApiKey) return reply(401, { error: "Valid Bearer token required" });
        const marketAddr = safeDecodeParam(authOffersMatch[1]).toLowerCase();
        const body = parseBody() as Partial<MarketOfferSummary>;
        if (!body.id || !body.deploymentId || !body.title || !body.beneficiary) {
          return reply(400, { error: "id, deploymentId, title, and beneficiary are required" });
        }
        if (typeof body.beneficiary !== "string" || (!ethers.isAddress(body.beneficiary) && !isValidSolanaPubkey(body.beneficiary))) {
          return reply(400, { error: "beneficiary must be a valid EVM address or Solana public key" });
        }
        const pricePerSecond = body.pricePerSecond === undefined ? "0" : String(body.pricePerSecond);
        if (!/^\d+$/.test(pricePerSecond)) {
          return reply(400, { error: "pricePerSecond must be a non-negative integer string" });
        }
        const minDuration = body.minDuration === undefined ? 86400 : Number(body.minDuration);
        const maxDuration = body.maxDuration === undefined ? 31536000 : Number(body.maxDuration);
        if (!Number.isFinite(minDuration) || !Number.isFinite(maxDuration) || minDuration < 0 || maxDuration < minDuration) {
          return reply(400, { error: "Invalid minDuration / maxDuration range" });
        }
        const targetDep = store.state.deployments[body.deploymentId];
        if (!targetDep) {
          return reply(404, { error: "Target deploymentId not found" });
        }
        const depAuthz = canManageDeployment(targetDep, session, hasValidApiKey, apiKeyConfigured);
        if (!depAuthz.allowed) {
          return reply(depAuthz.status, { error: depAuthz.error });
        }
        const offer: MarketOfferSummary = {
          id: String(body.id),
          deploymentId: body.deploymentId,
          dataId: body.dataId || ethers.ZeroHash,
          title: body.title,
          description: body.description || "",
          paymentToken: body.paymentToken || ethers.ZeroAddress,
          pricePerSecond,
          minDuration: Math.floor(minDuration),
          maxDuration: Math.floor(maxDuration),
          beneficiary: body.beneficiary,
          requiredFlags: String(body.requiredFlags || "0"),
          active: true,
        };
        if (!store.state.marketOffers[marketAddr]) store.state.marketOffers[marketAddr] = [];
        store.state.marketOffers[marketAddr].push(offer);
        store.persist();
        await store.flushIfAsync();
        return reply(201, { data: offer, postedBy: session?.subject || "operator" });
      }

      // Domain Ownership Verification (DNS TXT) for Client <head> Snippet Onboarding
      const domainsMatch = pathname.match(/^\/api\/v1\/deployments\/([^/]+)\/domains$/);
      if (domainsMatch) {
        const deploymentId = safeDecodeParam(domainsMatch[1]);
        if (!store.state.domains) store.state.domains = {};
        if (method === "GET") {
          const dep = store.state.deployments[deploymentId];
          if (!dep) return reply(404, { error: "Deployment not found" });
          const authz = canManageDeployment(dep, session, hasValidApiKey, apiKeyConfigured);
          if (!authz.allowed) return reply(authz.status, { error: authz.error });
          return reply(200, { deploymentId, data: store.state.domains[deploymentId] || [] });
        }
        if (method === "POST") {
          const dep = store.state.deployments[deploymentId];
          if (!dep) return reply(404, { error: "Deployment not found" });
          const authz = canManageDeployment(dep, session, hasValidApiKey, apiKeyConfigured);
          if (!authz.allowed) return reply(authz.status, { error: authz.error });
          const body = parseBody() as { domain?: string };
          if (typeof body.domain !== "string" || !body.domain.trim()) {
            return reply(400, { error: "domain is required" });
          }
          const normalized = normalizeDomain(body.domain);
          const list = store.state.domains[deploymentId] || [];
          const existing = list.find((d) => d.domain === normalized);
          if (existing) {
            return reply(200, { data: existing });
          }
          if (list.length >= MAX_DOMAINS_PER_DEPLOYMENT) {
            return reply(429, { error: `Maximum ${MAX_DOMAINS_PER_DEPLOYMENT} domains per deployment reached` });
          }
          const challenge = createDomainChallenge(deploymentId, normalized);
          list.push(challenge);
          store.state.domains[deploymentId] = list;
          const pduDomainRes = ensureDeploymentPrivateUnion(store, dep, {
            domain: normalized,
            session,
            nowSec: currentNowSec(),
          });
          store.persist();
          await store.flushIfAsync();
          const metaTag = buildMetaVerificationTag(challenge);
          return reply(201, {
            data: challenge,
            metaTag,
            ...(pduDomainRes ? { privateUnionId: pduDomainRes.union.id } : {}),
            instructions: `Add a DNS TXT record at ${challenge.txtHost} (or ${challenge.domain}) with value: ${challenge.txtValue} — OR paste ${metaTag} into your homepage <head>.`,
          });
        }
      }

      const verifyDomainMatch = pathname.match(/^\/api\/v1\/deployments\/([^/]+)\/domains\/verify$/);
      if (verifyDomainMatch && method === "POST") {
        const deploymentId = safeDecodeParam(verifyDomainMatch[1]);
        const dep = store.state.deployments[deploymentId];
        if (!dep) return reply(404, { error: "Deployment not found" });
        const authz = canManageDeployment(dep, session, hasValidApiKey, apiKeyConfigured);
        if (!authz.allowed) return reply(authz.status, { error: authz.error });
        const body = parseBody() as { domain?: string; method?: string };
        if (typeof body.domain !== "string" || !body.domain.trim()) {
          return reply(400, { error: "domain is required" });
        }
        const verifyMethod =
          body.method === "dns" || body.method === "meta" ? body.method : "auto";
        const domRateKey = `${deploymentId}:${clientIp}`;
        const domBucket = domainVerifyBuckets.get(domRateKey);
        const verifyNowMs = Date.now();
        if (!domBucket || verifyNowMs >= domBucket.resetAt) {
          setBoundedMap(
            domainVerifyBuckets,
            domRateKey,
            { count: 1, resetAt: verifyNowMs + 60_000 },
            MAX_RATE_BUCKETS,
            (v) => verifyNowMs >= v.resetAt
          );
        } else {
          domBucket.count += 1;
          if (domBucket.count > 10) {
            return reply(429, { error: "Rate limit exceeded for domain DNS verification" });
          }
        }
        const normalized = normalizeDomain(body.domain);
        const list = store.state.domains?.[deploymentId] || [];
        const record = list.find((d) => d.domain === normalized);
        if (!record) return reply(404, { error: "Domain challenge not found; register domain first" });

        let verified = false;
        let matchedHost: string | undefined;
        let matchedUrl: string | undefined;
        let verifiedVia: "dns-txt" | "html-meta" | undefined;

        if (verifyMethod === "auto" || verifyMethod === "dns") {
          const txtCheck = await verifyDomainTxtRecord(record, options.txtResolver);
          if (txtCheck.verified) {
            verified = true;
            matchedHost = txtCheck.matchedHost;
            verifiedVia = "dns-txt";
          }
        }
        if (!verified && (verifyMethod === "auto" || verifyMethod === "meta")) {
          const metaCheck = await verifyDomainHtmlMeta(record, options.outboundFetchOpts);
          if (metaCheck.verified) {
            verified = true;
            matchedHost = metaCheck.matchedHost;
            matchedUrl = metaCheck.matchedUrl;
            verifiedVia = "html-meta";
          }
        }

        if (!verified || !verifiedVia) {
          return reply(400, {
            verified: false,
            domain: record.domain,
            expectedTxtHost: record.txtHost,
            expectedTxtValue: record.txtValue,
            expectedMetaTag: buildMetaVerificationTag(record),
            error: "Matching DNS TXT record or HTML <meta name=\"ftdp-verify\"> tag not found yet",
          });
        }
        record.verified = true;
        record.verifiedVia = verifiedVia;
        record.verifiedAt = currentNowSec();
        // Auto-enroll DNS- or HTML-meta-verified websites into the Community Free Compliance Suite manifest if not yet customized
        const verifyNowSec = currentNowSec();
        const ag = ensureAgenticState(store);
        const apiBaseForManifest = apiBaseUrl;
        if (!ag.complianceManifests || !Object.hasOwn(ag.complianceManifests, deploymentId)) {
          upsertDomainConsentManifest({
            store,
            deploymentId,
            rawBody: { domain: record.domain },
            nowSec: verifyNowSec,
            apiBaseUrl: apiBaseForManifest,
          });
        }
        const autoUnions = enrollDeploymentInRelevantUnions(store, deploymentId, {
          name: store.state.deployments[deploymentId]?.name,
          domain: record.domain,
        });
        const verifyPduRes = ensureDeploymentPrivateUnion(store, dep, {
          domain: record.domain,
          session,
          nowSec: verifyNowSec,
        });
        const planStatus = getCompliancePlanStatus(store, deploymentId, verifyNowSec);
        store.persist();
        await store.flushIfAsync();
        return reply(200, {
          verified: true,
          method: verifiedVia,
          verifiedVia,
          matchedHost,
          ...(matchedUrl ? { matchedUrl } : {}),
          data: record,
          enrolledUnionIds: autoUnions.enrolledUnionIds,
          ...(verifyPduRes ? { privateUnionId: verifyPduRes.union.id } : {}),
          complianceSuite: {
            enrolled: true,
            planId: planStatus.activePlan.id,
            planName: planStatus.activePlan.name,
            receiptsLimit: planStatus.usage.receiptsLimit,
            quotaPeriod: planStatus.quotaPeriod,
            manifestUrl: `https://${record.domain}/.well-known/ftdp-consent.json`,
            apiManifestEndpoint: `/v1/compliance/deployments/${encodeURIComponent(deploymentId)}/manifest`,
          },
        });
      }

      // =========================================================================
      // DefraDB + EVM Bridge Gateway Endpoints (/v1/records, /v1/merkle/commit, /v1/query/anon, /v1/reaper/run)
      // =========================================================================
      if (method === "POST" && pathname === "/v1/records/batch") {
        const parsedRes = parseDeferredRecordBody();
        if (!parsedRes.ok) return reply(parsedRes.status, { error: parsedRes.error });
        const raw = parsedRes.value;
        const rawArr = Array.isArray(raw)
          ? raw
          : raw && typeof raw === "object" && Array.isArray((raw as { records?: unknown }).records)
            ? (raw as { records: unknown[] }).records
            : [];
        const depId =
          (!Array.isArray(raw) &&
          raw &&
          typeof raw === "object" &&
          typeof (raw as { deploymentId?: unknown }).deploymentId === "string"
            ? (raw as { deploymentId: string }).deploymentId
            : "") ||
          (typeof (rawArr[0] as { meta?: { deploymentId?: unknown } })?.meta?.deploymentId === "string"
            ? (rawArr[0] as { meta: { deploymentId: string } }).meta.deploymentId
            : "");
        if (!enforceDeferredRateLimit(depId)) {
          return reply(429, { error: "Rate limit exceeded" });
        }
        return await ingestValidatedRecordsBatch(depId, raw);
      }

      if (method === "POST" && pathname === "/v1/records") {
        const parsedRes = parseDeferredRecordBody();
        if (!parsedRes.ok) return reply(parsedRes.status, { error: parsedRes.error });
        const raw = parsedRes.value as { meta?: { deploymentId?: string } };
        const depId = typeof raw?.meta?.deploymentId === "string" ? raw.meta.deploymentId : "";
        if (!enforceDeferredRateLimit(depId)) {
          return reply(429, { error: "Rate limit exceeded" });
        }
        const dep = depId ? store.state.deployments[depId] : undefined;
        const origin = typeof headers.origin === "string" ? headers.origin : undefined;
        const depDomains = depId ? store.state.domains?.[depId] || [] : [];
        const writeTokenAllowed = Boolean(dep && hasValidWriteToken(depId));
        const hasVerifiedDomainMatch = Boolean(
          dep &&
            origin &&
            depDomains.some((d) => d.verified) &&
            isOriginAllowedForDeployment(origin, depDomains, {
              excludeLocalhost: isProductionRuntime,
              requireOrigin: true,
              requireVerifiedDomain: true,
            })
        );
        const legacyOriginAllowed = Boolean(
          process.env.FTDP_ALLOW_LEGACY_ORIGIN_INGEST === "true" && hasVerifiedDomainMatch
        );
        const publicWebSdkAllowed = Boolean(hasVerifiedDomainMatch && isZeroPiiWebSdkPayload(raw));
        // Allow operator API key, per-deployment x-ftdp-write-token, authenticated deployment owner JWT,
        // or strictly zero-PII `webSdk` telemetry originating from a DNS-verified HTTPS domain (rate-limited).
        // PII-bearing writes, non-webSdk sources, unverified origins, and batch ingest still require auth in production.
        const ownerAllowed = Boolean(dep && session && canManageDeployment(dep, session, hasValidApiKey, true).allowed);
        const nonProdBrowserAllowed = Boolean(
          !isProductionRuntime &&
            dep &&
            (hasVerifiedDomainMatch || (!explicitApiKeyConfigured && isOriginAllowedForDeployment(origin, depDomains)))
        );
        if (
          !hasValidApiKey &&
          !writeTokenAllowed &&
          !ownerAllowed &&
          !legacyOriginAllowed &&
          !publicWebSdkAllowed &&
          !nonProdBrowserAllowed &&
          apiKeyConfigured
        ) {
          return reply(401, {
            error: "Unauthorized: provide per-deployment x-ftdp-write-token, owner Bearer JWT, or API key",
          });
        }
        return await ingestValidatedRecord(depId, raw);
      }

      if (method === "POST" && pathname === "/v1/merkle/commit") {
        if (!requireKey()) return reply(401, { error: "Unauthorized" });
        const body = parseBody() as { deploymentId?: string };
        if (!body.deploymentId) return reply(400, { error: "deploymentId is required" });
        const tree = buildDeploymentTree(body.deploymentId);
        let txHash: string | undefined;
        if (chainBridge) {
          const res = await chainBridge.commitOptInMerkleRoot(body.deploymentId, tree.root);
          txHash = res.txHash;
        }
        return reply(200, {
          deploymentId: body.deploymentId,
          merkleRoot: tree.root,
          leafCount: tree.leaves.length,
          ...(txHash ? { txHash } : {}),
        });
      }

      if (method === "POST" && pathname === "/v1/query/anon") {
        const body = parseBody() as {
          deploymentId?: string;
          dataId?: string;
          sinceTimestamp?: number;
          granteeAddress?: string;
          limit?: number;
          cursor?: string;
        };

        // Authenticate buyer strictly via EIP-191 signature, valid API key, or deployment owner session
        const dep = typeof body.deploymentId === "string" ? store.state.deployments[body.deploymentId] : undefined;
        const sig = typeof headers["x-ftdp-signature"] === "string" ? headers["x-ftdp-signature"] : undefined;
        const msg = typeof headers["x-ftdp-message"] === "string" ? headers["x-ftdp-message"] : undefined;
        let recoveredBuyer: string | null = null;
        if (sig && msg) {
          const sigCheck = verifyEip191WithReplayProtection({
            message: msg,
            signature: sig,
            expectedDeploymentId: body.deploymentId,
            expectedAction: "query_anon",
            expectedHost: hostHeader,
            requireStructured: isProductionRuntime,
          });
          if (!sigCheck.ok) return reply(sigCheck.status, { error: sigCheck.error });
          recoveredBuyer = sigCheck.signer;
        }
        const isOwnerOrOperator = Boolean(
          hasValidApiKey || (dep && session && canManageDeployment(dep, session, hasValidApiKey, true).allowed)
        );
        if (!recoveredBuyer && !isOwnerOrOperator) {
          return reply(401, {
            error: "Valid buyer EIP-191 signature (x-ftdp-signature + x-ftdp-message), owner session, or API key is required",
          });
        }
        if (!body.deploymentId) return reply(400, { error: "deploymentId is required" });
        if (recoveredBuyer && body.granteeAddress && recoveredBuyer.toLowerCase() !== body.granteeAddress.toLowerCase()) {
          return reply(403, { error: "granteeAddress does not match EIP-191 signer" });
        }
        const grantee = recoveredBuyer || body.granteeAddress;
        if (!grantee || !ethers.isAddress(grantee)) {
          return reply(401, { error: "Valid buyer EIP-191 signature or granteeAddress is required" });
        }
        const hasExternalAccessVerifier = Boolean(chainBridge || rpcAccessContract || options.canReadVerifier);
        if (!isOwnerOrOperator && !hasExternalAccessVerifier) {
          return reply(403, {
            error: "Forbidden: on-chain AccessPermissions verifier not configured on standalone node",
          });
        }

        const dataId = body.dataId || ethers.ZeroHash;
        // SECURITY: Always use server clock — never trust client-supplied nowSec!
        const nowSec = BigInt(currentNowSec());

        // On-chain pre-check via AccessPermissions.getPermissions()
        if (chainBridge) {
          const granteeDepId = await chainBridge.getDeploymentIdForKey(grantee);
          if (!granteeDepId || granteeDepId === ethers.ZeroHash) {
            return reply(403, { error: "Buyer key is not registered in ClientConfigManager" });
          }
          let grant = await chainBridge.getPermissions(body.deploymentId, granteeDepId, dataId);
          if (grant.expires === 0n && dataId !== ethers.ZeroHash) {
            grant = await chainBridge.getPermissions(body.deploymentId, granteeDepId, ethers.ZeroHash);
          }
          if (grant.expires === 0n || nowSec >= grant.expires) {
            return reply(403, { error: "Access grant missing or expired" });
          }
        }

        const queryLimit =
          typeof body.limit === "number" && Number.isFinite(body.limit) && body.limit > 0
            ? Math.min(5000, Math.floor(body.limit))
            : 1000;
        const { tree, records } = await collectPermittedAnonRecords({
          deploymentId: body.deploymentId,
          grantee,
          dataId: body.dataId,
          sinceTimestamp: body.sinceTimestamp,
          limit: queryLimit,
          cursor: typeof body.cursor === "string" ? body.cursor : undefined,
          useDefra: true,
        });

        metrics.readsServed += 1;
        return reply(200, {
          deploymentId: body.deploymentId,
          merkleRoot: tree.root,
          records: records.map(({ meta, flags, anon, proof, defraDocId, defraCid }) => ({
            meta,
            flags,
            anon,
            merkleProof: proof,
            ...(defraDocId ? { defraDocId } : {}),
            ...(defraCid ? { defraCid } : {}),
          })),
        });
      }

      if (method === "POST" && pathname === "/v1/reaper/run") {
        if (!requireKey()) return reply(401, { error: "Unauthorized" });
        const body = parseBody() as { nowSec?: number };
        // Only honor caller-supplied nowSec outside production (deterministic testing)
        const effectiveNowSec =
          !isProductionRuntime && typeof body.nowSec === "number" && Number.isFinite(body.nowSec) && body.nowSec >= 0
            ? Math.floor(body.nowSec)
            : currentNowSec();
        const summary = await reaper.reapExpiredGrants(effectiveNowSec);
        return reply(200, summary);
      }

      // =========================================================================
      // Comment Protocol v1 Aggregation & Portable Karma (Top News, RateMyVideo, Streamy)
      // =========================================================================
      if (method === "GET" && pathname === "/api/v1/comments/thread") {
        const targetUri = url.searchParams.get("targetUri");
        if (!targetUri) return reply(400, { error: "targetUri query parameter is required" });
        const limitRaw = url.searchParams.get("limit");
        const limit =
          limitRaw !== null && limitRaw !== "" && Number.isFinite(Number(limitRaw))
            ? Number(limitRaw)
            : undefined;
        const cursor = url.searchParams.get("cursor") || undefined;
        const thread = await store.queryCommentThreadAsync(targetUri, { limit, cursor });
        return reply(200, thread);
      }

      const karmaMatch = pathname.match(/^\/api\/v1\/comments\/karma\/([^/]+)$/);
      if (karmaMatch && method === "GET") {
        const uidHash = safeDecodeParam(karmaMatch[1]).toLowerCase();
        return reply(200, await store.queryKarmaByUidAsync(uidHash));
      }

      // =========================================================================
      // Modular v2 Compute-to-Data Worker Endpoint (Returns Aggregates Only — Zero Raw Records / Zero PII)
      // =========================================================================
      if (method === "POST" && pathname === "/v1/compute/jobs") {
        const body = parseBody() as {
          deploymentId?: string;
          dataId?: string;
          granteeAddress?: string;
          requiredFlags?: string;
          algorithm?: "topic_counts" | "avg_rating" | "engagement_summary";
        };
        const sig = typeof headers["x-ftdp-signature"] === "string" ? headers["x-ftdp-signature"] : undefined;
        const msg = typeof headers["x-ftdp-message"] === "string" ? headers["x-ftdp-message"] : undefined;
        let recoveredBuyer: string | null = null;
        if (sig && msg) {
          const sigCheck = verifyEip191WithReplayProtection({
            message: msg,
            signature: sig,
            expectedDeploymentId: body.deploymentId,
            expectedAction: "compute_job",
            expectedHost: hostHeader,
            requireStructured: isProductionRuntime,
          });
          if (!sigCheck.ok) return reply(sigCheck.status, { error: sigCheck.error });
          recoveredBuyer = sigCheck.signer;
        }
        const grantee = recoveredBuyer || body.granteeAddress;
        if (!body.deploymentId || !grantee || !ethers.isAddress(grantee)) {
          return reply(400, { error: "deploymentId and valid granteeAddress are required" });
        }
        if (recoveredBuyer && body.granteeAddress && recoveredBuyer.toLowerCase() !== body.granteeAddress.toLowerCase()) {
          return reply(403, { error: "granteeAddress does not match EIP-191 signer" });
        }
        const dep = store.state.deployments[body.deploymentId];
        const isOwnerOrOperator = Boolean(
          hasValidApiKey || (dep && session && canManageDeployment(dep, session, hasValidApiKey, true).allowed)
        );
        const hasExternalAccessVerifier = Boolean(chainBridge || rpcAccessContract || options.canReadVerifier);
        if (!isOwnerOrOperator) {
          if (apiKeyConfigured || (dep && isDeploymentOwned(dep))) {
            if (!recoveredBuyer) {
              return reply(401, {
                error: "Authentication required: provide EIP-191 buyer signature, owner Bearer JWT, or API key",
              });
            }
            if (!hasExternalAccessVerifier) {
              return reply(403, {
                error: "Forbidden: on-chain AccessPermissions verifier not configured on standalone node",
              });
            }
          }
        }
        const algorithm = body.algorithm || "engagement_summary";
        const requiredFlags = safeParseBigInt(body.requiredFlags, "requiredFlags", 0n);
        const strictCompute =
          isAntiReconstructionStrict(options.antiReconstructionStrict) ||
          (!isOwnerOrOperator && Boolean(recoveredBuyer));

        const { tree, records } = await collectPermittedAnonRecords({
          deploymentId: body.deploymentId,
          grantee,
          dataId: body.dataId,
          requiredFlags,
        });

        let aggregateResult: Record<string, unknown>;
        if (!strictCompute) {
          const topicCounts: Record<string, number> = Object.create(null);
          let ratingSum = 0;
          let ratingCount = 0;

          for (const rec of records) {
            const topic = typeof rec.anon.topic === "string" ? rec.anon.topic : "unclassified";
            topicCounts[topic] = (topicCounts[topic] || 0) + 1;
            if (typeof rec.anon.score === "number") {
              ratingSum += rec.anon.score;
              ratingCount += 1;
            }
          }

          const eligibleCount = records.length;
          aggregateResult =
            algorithm === "topic_counts"
              ? { algorithm, eligibleRecords: eligibleCount, topicCounts }
              : algorithm === "avg_rating"
              ? {
                  algorithm,
                  eligibleRecords: eligibleCount,
                  ratingCount,
                  averageRating: ratingCount > 0 ? Number((ratingSum / ratingCount).toFixed(3)) : null,
                }
              : {
                  algorithm,
                  eligibleRecords: eligibleCount,
                  distinctTopics: Object.keys(topicCounts).length,
                  topicCounts,
                };
        } else {
          const COMPUTE_K_THRESHOLD = 20;
          const COMPUTE_JOB_EPSILON = 0.5;
          const COMPUTE_EPOCH_MAX_EPSILON = 3.0;
          const nowEpochSec = currentNowSec();
          const epochId = Math.floor(nowEpochSec / 3600);
          const budgetKey = `${body.deploymentId}:${epochId}`;
          const jobRho = epsilonDeltaToRho(COMPUTE_JOB_EPSILON, DEFAULT_DP_DELTA);
          const maxRho = epsilonDeltaToRho(COMPUTE_EPOCH_MAX_EPSILON, DEFAULT_DP_DELTA);
          const ag = ensureAgenticState(store);
          if (!ag.computeEpochBudgets) ag.computeEpochBudgets = {};
          const existingBudget = ag.computeEpochBudgets[budgetKey] || {
            rhoSpent: 0,
            maxRho,
            updatedAt: nowEpochSec,
          };
          if (existingBudget.rhoSpent + jobRho > maxRho + 1e-12) {
            return reply(429, {
              error: "compute_privacy_budget_exhausted",
              message: `Hourly differential privacy budget exhausted for deployment ${body.deploymentId} (epoch ${epochId})`,
              epochId,
              rhoSpent: existingBudget.rhoSpent,
              maxRho,
            });
          }

          // Clamp <= 1 record per (uidHash, topic)
          const seenUserTopic = new Set<string>();
          const distinctUsers = new Set<string>();
          const topicCountsRaw = new Map<string, number>();
          const topicActors = new Map<string, Set<string>>();
          let ratingSum = 0;
          let ratingCount = 0;

          for (const rec of records) {
            const topic = typeof rec.anon.topic === "string" && rec.anon.topic.trim()
              ? rec.anon.topic.trim().toLowerCase()
              : "unclassified";
            const uid = rec.meta.uidHash || `anon:${rec.meta.timestamp}`;
            const dedupKey = `${uid}:${topic}`;
            if (seenUserTopic.has(dedupKey)) continue;
            seenUserTopic.add(dedupKey);
            distinctUsers.add(uid);

            topicCountsRaw.set(topic, (topicCountsRaw.get(topic) || 0) + 1);
            let actors = topicActors.get(topic);
            if (!actors) {
              actors = new Set<string>();
              topicActors.set(topic, actors);
            }
            actors.add(uid);

            if (typeof rec.anon.score === "number" && Number.isFinite(rec.anon.score)) {
              ratingSum += Math.max(0, Math.min(5, rec.anon.score));
              ratingCount += 1;
            }
          }

          existingBudget.rhoSpent += jobRho;
          existingBudget.maxRho = maxRho;
          existingBudget.updatedAt = nowEpochSec;
          ag.computeEpochBudgets[budgetKey] = existingBudget;
          pruneAgenticMap(ag.computeEpochBudgets, 10_000, (b) => b.updatedAt);
          store.persist();
          await store.flushIfAsync();

          const seed = `compute:${body.deploymentId}:${epochId}:${body.dataId || "*"}:${requiredFlags.toString()}:${algorithm}`;
          const stream = createDeterministicByteStream(getOrInitEpochNoiseSecret(store), seed);
          const rhoPerStat = jobRho / 4;
          const countSigmaSq = rhoToSigmaSquared(rhoPerStat, 1);
          const ratingSumSigmaSq = rhoToSigmaSquared(rhoPerStat, 5);

          const privacyGuarantees = {
            antiReconstructionMode: "strict",
            mechanism: "discrete-gaussian-zcdp",
            epochId,
            kThreshold: COMPUTE_K_THRESHOLD,
            epsilon: COMPUTE_JOB_EPSILON,
            delta: DEFAULT_DP_DELTA,
            rhoSpent: jobRho,
            epochRhoTotal: existingBudget.rhoSpent,
            epochMaxRho: maxRho,
          };

          if (distinctUsers.size < COMPUTE_K_THRESHOLD) {
            aggregateResult =
              algorithm === "avg_rating"
                ? {
                    algorithm,
                    suppressed: true,
                    eligibleRecords: 0,
                    ratingCount: 0,
                    averageRating: null,
                    privacyGuarantees,
                  }
                : {
                    algorithm,
                    suppressed: true,
                    eligibleRecords: 0,
                    distinctTopics: 0,
                    topicCounts: {},
                    privacyGuarantees,
                  };
          } else {
            const surviving: Array<[string, number]> = [];
            let suppressedTopics = 0;
            let suppressedCount = 0;
            for (const [topic, cnt] of Array.from(topicCountsRaw.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
              if ((topicActors.get(topic)?.size || 0) < COMPUTE_K_THRESHOLD) {
                suppressedTopics += 1;
                suppressedCount += cnt;
              } else {
                surviving.push([topic, cnt]);
              }
            }
            if (suppressedTopics === 1 && surviving.length >= 1) {
              surviving.sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]));
              const [, secCnt] = surviving.shift()!;
              suppressedTopics += 1;
              suppressedCount += secCnt;
            }
            const topicCounts: Record<string, number> = Object.create(null);
            for (const [topic, cnt] of surviving) {
              const noisy = Math.max(0, cnt + sampleDiscreteGaussian(countSigmaSq, stream));
              if (noisy > 0) topicCounts[topic] = noisy;
            }
            if (suppressedCount >= COMPUTE_K_THRESHOLD) {
              const noisyOther = Math.max(0, suppressedCount + sampleDiscreteGaussian(countSigmaSq, stream));
              if (noisyOther > 0) topicCounts.other_suppressed = noisyOther;
            }

            const noisyEligible = Math.max(0, seenUserTopic.size + sampleDiscreteGaussian(countSigmaSq, stream));
            const noisyRatingCount = ratingCount >= COMPUTE_K_THRESHOLD
              ? Math.max(0, ratingCount + sampleDiscreteGaussian(countSigmaSq, stream))
              : 0;
            const noisyRatingSum = noisyRatingCount >= COMPUTE_K_THRESHOLD
              ? ratingSum + sampleDiscreteGaussian(ratingSumSigmaSq, stream)
              : 0;
            const noisyAvg = noisyRatingCount >= COMPUTE_K_THRESHOLD
              ? Number(Math.max(0, Math.min(5, noisyRatingSum / noisyRatingCount)).toFixed(3))
              : null;

            aggregateResult =
              algorithm === "topic_counts"
                ? {
                    algorithm,
                    eligibleRecords: noisyEligible,
                    topicCounts,
                    privacyGuarantees: { ...privacyGuarantees, suppressedTopics },
                  }
                : algorithm === "avg_rating"
                ? {
                    algorithm,
                    eligibleRecords: noisyEligible,
                    ratingCount: noisyRatingCount,
                    averageRating: noisyAvg,
                    privacyGuarantees,
                  }
                : {
                    algorithm,
                    eligibleRecords: noisyEligible,
                    distinctTopics: Object.keys(topicCounts).length,
                    topicCounts,
                    privacyGuarantees: { ...privacyGuarantees, suppressedTopics },
                  };
          }
        }

        const canonicalResult = JSON.stringify(aggregateResult);
        const resultCidHash = ethers.keccak256(ethers.toUtf8Bytes(canonicalResult));
        const attestationHash = ethers.solidityPackedKeccak256(
          ["bytes32", "bytes32", "bytes32"],
          [body.deploymentId, tree.root, resultCidHash]
        );

        return reply(200, {
          deploymentId: body.deploymentId,
          merkleRoot: tree.root,
          result: aggregateResult,
          resultCidHash,
          attestationHash,
        });
      }

      return reply(404, { error: `Route not found: ${method} ${pathname}` });
    } catch (err: unknown) {
      if (err instanceof HttpError) {
        return reply(err.status, { error: err.message });
      }
      const msg = err instanceof Error ? err.message : "Internal server error";
      const status =
        msg === "Payload too large"
          ? 413
          : msg === "Invalid JSON body" || msg.startsWith("Invalid domain name:")
          ? 400
          : 500;
      if (status === 500) {
        console.error(
          JSON.stringify({
            level: "error",
            msg: "unhandled request error",
            method,
            pathname,
            error: redactUrlsInText(msg).slice(0, 300),
          })
        );
      }
      return reply(status, { error: status === 500 ? "Internal server error" : msg });
    }
  }

  /**
   * In-process Fetch-compatible dispatcher (useful for airgapped/sandboxed integration tests).
   */
  const fetchImpl: typeof fetch = async (input, init) => {
    const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method || "GET").toUpperCase();
    const hdrs: Record<string, string> = {};
    if (init?.headers) {
      const entries =
        init.headers instanceof Headers
          ? Array.from(init.headers.entries())
          : Array.isArray(init.headers)
          ? init.headers
          : Object.entries(init.headers);
      for (const [k, v] of entries) hdrs[k.toLowerCase()] = String(v);
    }
    const rawBody = typeof init?.body === "string" ? init.body : "";
    const parsedUrl = new URL(urlStr);
    const out = await handleRequest(method, `${parsedUrl.pathname}${parsedUrl.search}`, hdrs, rawBody, "in-process");
    return new Response(out.status === 204 ? null : out.body, { status: out.status, headers: out.headers });
  };

  const server = http.createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const rawBody = await readRawBody(req);

      const normalizedHeaders: Record<string, string | string[] | undefined> = {};
      for (const [k, v] of Object.entries(req.headers)) normalizedHeaders[k.toLowerCase()] = v;

      const out = await handleRequest(
        req.method || "GET",
        req.url || "/",
        normalizedHeaders,
        rawBody,
        req.socket.remoteAddress || "local",
        res
      );
      if (!out.streamed) {
        res.writeHead(out.status, out.headers);
        res.end(out.body);
      }
    } catch (err: unknown) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = status === 500 ? "Internal server error" : err instanceof Error ? err.message : "Request error";
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: msg }));
    }
  });

  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.requestTimeout = 30_000;

  // Run clean-room dataset retention pruning on startup and every 15 minutes
  pruneAllExpiredCleanRoomDatasets(store, currentNowSec());
  const cleanRoomRetentionTimer = setInterval(() => {
    try {
      pruneAllExpiredCleanRoomDatasets(store, currentNowSec());
    } catch {
      // Non-fatal periodic cleanup
    }
  }, 15 * 60 * 1000);
  cleanRoomRetentionTimer.unref?.();
  server.on("close", () => {
    clearInterval(cleanRoomRetentionTimer);
    outboxClosed = true;
    if (outboxTimer) {
      clearInterval(outboxTimer);
      outboxTimer = null;
    }
  });

  return {
    server,
    fetchImpl,
    handleRequest,
    buildDeploymentTree,
    reaper,
    piiCrypto,
    setDraining,
    defraOutbox: {
      mode: defraSyncMode,
      drainOnce: drainDefraOutboxOnce,
      getDepth: () => store.getDefraOutboxDepthAsync(),
    },
  };
}
