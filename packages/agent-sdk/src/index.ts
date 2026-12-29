/**
 * @ftdp/agent-sdk — Lightweight TypeScript client for the FTDP Agentic Data Economy.
 * Compatible with `@panorama-protocol/x402-client` payment handlers & Streamable-HTTP MCP.
 */

export interface X402PaymentRequirements {
  scheme: "exact-solana-spl";
  network: "solana:mainnet-beta";
  mint: string;
  recipient: string;
  amountUsdc: number;
  amountRaw: string;
  amountBaseUnits: string;
  nonce: string;
  memo: string;
  expiresAt: string;
  revenueSplit: {
    publishersPct: number;
    protocolPct: number;
  };
  kyaDiscountPct?: number;
}

export interface X402PaymentProof {
  nonce: string;
  txSignature: string;
  payer?: string;
  network?: string;
  attestation?: string;
}

/**
 * Compatible with `@panorama-protocol/x402-client` payment signer callbacks:
 * receives decoded `X-Payment-Requirements` and returns the settlement proof (`nonce`, `txSignature`, etc.).
 */
export type X402PaymentHandler = (
  requirements: X402PaymentRequirements
) => Promise<X402PaymentProof>;

export interface FtdpAgentClientOptions {
  baseUrl?: string;
  /** Scoped agent key (`ftdp_agt_...`) */
  agentKey?: string;
  /** Optional actor identifier for KYA reputation */
  actorId?: string;
  /** Optional x402 payment handler (e.g. `@panorama-protocol/x402-client` signer) */
  x402Pay?: X402PaymentHandler;
  /** Maximum USDC amount allowed per automatic x402 payment (default: 1.0 USDC) */
  maxPriceUsdc?: number;
  /** Expected Solana USDC mint (defaults to Mainnet-Beta USDC) */
  expectedUsdcMint?: string;
  /** Optional pinned Solana recipient wallet address for x402 payments */
  expectedRecipient?: string;
  /** HTTP request timeout in milliseconds (default: 15000) */
  timeoutMs?: number;
  /** Allow non-HTTPS baseUrl for local testing (default: false; localhost/127.0.0.1 always allowed) */
  allowInsecureHttp?: boolean;
  /** Custom fetch override */
  fetchImpl?: typeof fetch;
}

const DEFAULT_SOLANA_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_MAP = new Map<string, bigint>(
  Array.from(BASE58_ALPHABET).map((ch, idx) => [ch, BigInt(idx)])
);
const BASE58_PUBKEY_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const POSITIVE_INT_STR_RE = /^[1-9]\d*$/;
const KNOWN_SOLANA_PROGRAM_IDS: ReadonlySet<string> = new Set([
  "11111111111111111111111111111111",
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
  "BPFLoader2111111111111111111111111111111111",
  "BPFLoaderUpgradeab1e11111111111111111111111",
  "5wHkEuLUCebJJ99fTbCqDJsHd6sY2ydfabcUTSb1y8uK",
  "7SnCic1zDU5M7a4GvYTNHjZH7y4ykbrRknLC5nRmyFsw",
  "22fCzmUfZDyEK8rYvAUsvAwdxgbreooZsnUfYLBU4hfh",
  "9xy7QDAj6mb7HNJScUhuFFGiiy5sEkiLXapXsX4bn3ue",
]);

const ED25519_P = (1n << 255n) - 19n;
const ED25519_D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n;
const ED25519_EXP_LEGENDRE = (ED25519_P - 1n) >> 1n;
const MAX_JSON_RESPONSE_BYTES = 1_048_576;

function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let result = 1n;
  let b = ((base % mod) + mod) % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return result;
}

function isOnEd25519Curve(pubkeyBytes: Uint8Array): boolean {
  if (pubkeyBytes.length !== 32) return false;
  let y = 0n;
  for (let i = 0; i < 32; i++) {
    const byte = i === 31 ? pubkeyBytes[i] & 0x7f : pubkeyBytes[i];
    y |= BigInt(byte) << BigInt(i * 8);
  }
  if (y >= ED25519_P) return false;
  const y2 = (y * y) % ED25519_P;
  const u = (y2 - 1n + ED25519_P) % ED25519_P;
  const v = (ED25519_D * y2 + 1n) % ED25519_P;
  const x2 = (u * modPow(v, ED25519_P - 2n, ED25519_P)) % ED25519_P;
  if (x2 === 0n) {
    return (pubkeyBytes[31] & 0x80) === 0;
  }
  return modPow(x2, ED25519_EXP_LEGENDRE, ED25519_P) === 1n;
}

function decodeBase58To32Bytes(addr: string): Uint8Array | null {
  let num = 0n;
  for (const ch of addr) {
    const digit = BASE58_MAP.get(ch);
    if (digit === undefined) return null;
    num = num * 58n + digit;
  }
  let leadingZeros = 0;
  for (const ch of addr) {
    if (ch === "1") leadingZeros += 1;
    else break;
  }
  const hex = num === 0n ? "" : num.toString(16);
  const paddedHex = hex.length % 2 === 1 ? "0" + hex : hex;
  const bodyLen = paddedHex ? paddedHex.length / 2 : 0;
  if (leadingZeros + bodyLen !== 32) return null;
  const out = new Uint8Array(32);
  for (let i = 0; i < bodyLen; i++) {
    out[leadingZeros + i] = Number.parseInt(paddedHex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function isValidNonProgramSolanaRecipient(addr: unknown, opts?: { allowOffCurve?: boolean }): boolean {
  if (typeof addr !== "string" || !BASE58_PUBKEY_RE.test(addr)) return false;
  if (KNOWN_SOLANA_PROGRAM_IDS.has(addr)) return false;
  const bytes = decodeBase58To32Bytes(addr);
  if (!bytes) return false;
  if (!opts?.allowOffCurve) {
    return isOnEd25519Curve(bytes);
  }
  return true;
}

function decimalUsdcToBaseUnits(amountUsdc: number): bigint {
  if (typeof amountUsdc !== "number" || !Number.isFinite(amountUsdc) || amountUsdc <= 0) {
    throw new Error(`Invalid x402 amountUsdc: "${String(amountUsdc)}"`);
  }
  const s = amountUsdc.toString().toLowerCase();
  const match = s.match(/^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/);
  if (!match) {
    throw new Error(`Unsupported x402 amountUsdc format: "${s}"`);
  }
  const intPart = match[1];
  const fracPart = match[2] || "";
  const exp = match[3] ? Number.parseInt(match[3], 10) : 0;
  const digits = BigInt(intPart + fracPart);
  const shift = 6 - fracPart.length + exp;
  if (shift >= 0) {
    return digits * 10n ** BigInt(shift);
  }
  const denom = 10n ** BigInt(-shift);
  if (digits % denom !== 0n) {
    throw new Error(`x402 amountUsdc exceeds 6-decimal USDC precision: "${s}"`);
  }
  return digits / denom;
}

function redactSensitiveText(raw: string, maxLen = 140): string {
  return String(raw || "")
    .replace(/\b(?:ftdp_agt_|ftdp_ctx_|sk-proj-|sk_live_|sk_test_|rk_live_|rk_test_|pk_live_|pk_test_|sk-|ghp_|whsec_)[A-Za-z0-9_-]{6,}/g, "[redacted]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, "[redacted-email]")
    .replace(/\b[0-9a-f]{32,}\b/gi, "[redacted-hex]")
    .slice(0, maxLen);
}

function summarizeErrorPayload(payload: unknown): string {
  if (!payload || typeof payload !== "object") return "request rejected";
  const rec = payload as Record<string, unknown>;
  const msg =
    typeof rec.error === "string"
      ? rec.error
      : typeof rec.message === "string"
      ? rec.message
      : "request rejected";
  return redactSensitiveText(msg);
}

function requirementsMatch(a: X402PaymentRequirements, b: X402PaymentRequirements): boolean {
  return (
    a.scheme === b.scheme &&
    a.network === b.network &&
    a.mint === b.mint &&
    a.recipient === b.recipient &&
    a.amountUsdc === b.amountUsdc &&
    a.amountRaw === b.amountRaw &&
    a.amountBaseUnits === b.amountBaseUnits &&
    a.nonce === b.nonce &&
    a.memo === b.memo &&
    a.expiresAt === b.expiresAt &&
    a.revenueSplit?.publishersPct === b.revenueSplit?.publishersPct &&
    a.revenueSplit?.protocolPct === b.revenueSplit?.protocolPct &&
    a.kyaDiscountPct === b.kyaDiscountPct
  );
}

export function decodeX402Header(headerValue: string): X402PaymentRequirements {
  const trimmed = String(headerValue || "").trim();
  if (!trimmed) {
    throw new Error("Empty X-Payment-Requirements header");
  }
  let parsed: unknown;
  try {
    const raw = trimmed.startsWith("{")
      ? trimmed
      : typeof Buffer !== "undefined"
      ? Buffer.from(trimmed, "base64").toString("utf8")
      : atob(trimmed);
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Malformed X-Payment-Requirements header");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid X-Payment-Requirements header payload");
  }
  return parsed as X402PaymentRequirements;
}

export class FtdpAgentClient {
  public readonly baseUrl: string;
  private readonly agentKey?: string;
  private readonly actorId?: string;
  private readonly x402Pay?: X402PaymentHandler;
  private readonly maxPriceUsdc: number;
  private readonly expectedUsdcMint: string;
  private readonly expectedRecipient?: string;
  private readonly timeoutMs: number;
  private readonly doFetch: typeof fetch;
  private rpcSeq = 1;

  constructor(options: FtdpAgentClientOptions = {}) {
    const rawBase = (options.baseUrl || "https://ftdp-node-production.up.railway.app").replace(/\/+$/, "");
    let parsed: URL;
    try {
      parsed = new URL(rawBase);
    } catch {
      throw new Error("Invalid FTDP baseUrl (URL parse failed)");
    }
    if (parsed.username || parsed.password || parsed.search || parsed.hash) {
      throw new Error("FtdpAgentClient baseUrl must not contain credentials, query parameters, or fragments");
    }
    const isLocalhost =
      parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname === "[::1]";
    if (parsed.protocol !== "https:" && !(options.allowInsecureHttp || isLocalhost)) {
      throw new Error("FtdpAgentClient requires an https:// baseUrl (set allowInsecureHttp: true for local dev)");
    }
    this.baseUrl = rawBase;
    this.agentKey = options.agentKey;
    this.actorId = options.actorId;
    this.x402Pay = options.x402Pay;
    this.maxPriceUsdc =
      typeof options.maxPriceUsdc === "number" && Number.isFinite(options.maxPriceUsdc) && options.maxPriceUsdc > 0
        ? options.maxPriceUsdc
        : 1.0;
    this.expectedUsdcMint = options.expectedUsdcMint || DEFAULT_SOLANA_USDC_MINT;
    this.expectedRecipient =
      typeof options.expectedRecipient === "string" && options.expectedRecipient.trim()
        ? options.expectedRecipient.trim()
        : undefined;
    this.timeoutMs =
      typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
        ? options.timeoutMs
        : 15_000;
    this.doFetch = options.fetchImpl ?? fetch;
  }

  private async safeFetch(url: string, init: RequestInit = {}): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await this.doFetch(url, {
        ...init,
        redirect: "error",
        signal: init.signal ?? controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  private async parseJsonSafe<T = Record<string, unknown>>(res: Response): Promise<T> {
    const declaredLen = Number(res.headers.get("content-length") || "0");
    if (Number.isFinite(declaredLen) && declaredLen > MAX_JSON_RESPONSE_BYTES) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`FTDP node response exceeded ${MAX_JSON_RESPONSE_BYTES} byte limit`);
    }
    let text = "";
    if (res.body) {
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            total += value.byteLength;
            if (total > MAX_JSON_RESPONSE_BYTES) {
              await reader.cancel().catch(() => {});
              throw new Error(`FTDP node response exceeded ${MAX_JSON_RESPONSE_BYTES} byte limit`);
            }
            chunks.push(value);
          }
        }
      } finally {
        reader.releaseLock();
      }
      const combined = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        combined.set(chunk, offset);
        offset += chunk.byteLength;
      }
      text = new TextDecoder("utf-8").decode(combined);
    }
    if (!text.trim()) return {} as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new Error(`FTDP node returned non-JSON response (HTTP ${res.status})`);
    }
  }

  private buildHeaders(extra: Record<string, string> = {}): Record<string, string> {
    const h: Record<string, string> = {
      Accept: "application/json",
      ...extra,
    };
    if (this.agentKey) {
      h.Authorization = `Bearer ${this.agentKey}`;
    }
    if (this.actorId) {
      h["x-ftdp-actor-id"] = this.actorId;
    }
    return h;
  }

  async discover(): Promise<Record<string, unknown>> {
    const res = await this.safeFetch(`${this.baseUrl}/.well-known/agent.json`, {
      headers: this.buildHeaders(),
    });
    if (!res.ok) throw new Error(`FTDP discovery failed: HTTP ${res.status}`);
    return await this.parseJsonSafe<Record<string, unknown>>(res);
  }

  async listUnions(): Promise<Array<Record<string, unknown>>> {
    const res = await this.safeFetch(`${this.baseUrl}/v1/x402/unions`, {
      headers: this.buildHeaders(),
    });
    if (!res.ok) throw new Error(`FTDP listUnions failed: HTTP ${res.status}`);
    const json = await this.parseJsonSafe<{ data: Array<Record<string, unknown>> }>(res);
    return json.data;
  }

  /**
   * Executes an HTTP 402 (x402) pay-per-query Data Union license request.
   * Validates scheme, network, USDC mint, and `maxPriceUsdc` safety ceiling BEFORE invoking `x402Pay`.
   */
  async queryUnion(
    unionId: string,
    opts: {
      topic?: string;
      region?: string;
      paymentProof?: X402PaymentProof;
      x402Pay?: X402PaymentHandler;
      maxPriceUsdc?: number;
      expectedRecipient?: string;
    } = {}
  ): Promise<Record<string, unknown>> {
    const params = new URLSearchParams();
    if (opts.topic) params.set("topic", opts.topic);
    if (opts.region) params.set("region", opts.region);
    const qs = params.toString() ? `?${params.toString()}` : "";
    const url = `${this.baseUrl}/v1/x402/unions/${encodeURIComponent(unionId)}/query${qs}`;

    const initialHeaders = this.buildHeaders(
      opts.paymentProof ? { "X-Payment": JSON.stringify(opts.paymentProof) } : {}
    );
    const res = await this.safeFetch(url, { headers: initialHeaders });

    if (res.status === 402) {
      const headerReq = res.headers.get("x-payment-requirements");
      const body = await this.parseJsonSafe<{ paymentRequirements?: X402PaymentRequirements }>(res);
      let decodedHeaderReq: X402PaymentRequirements | undefined;
      if (headerReq) {
        decodedHeaderReq = decodeX402Header(headerReq);
      }
      if (decodedHeaderReq && body.paymentRequirements && !requirementsMatch(decodedHeaderReq, body.paymentRequirements)) {
        throw new Error("x402 paymentRequirements header/body mismatch");
      }
      const requirements = decodedHeaderReq || body.paymentRequirements;
      const payHandler = opts.x402Pay || this.x402Pay;
      if (!payHandler || !requirements) {
        return { status: 402, paymentRequired: true, paymentRequirements: requirements, ...body };
      }

      // Safety checks before signing/sending real USDC
      const priceCap =
        typeof opts.maxPriceUsdc === "number" && Number.isFinite(opts.maxPriceUsdc) && opts.maxPriceUsdc > 0
          ? opts.maxPriceUsdc
          : this.maxPriceUsdc;
      if (requirements.scheme !== "exact-solana-spl") {
        throw new Error(`Unsupported x402 payment scheme: "${String(requirements.scheme)}"`);
      }
      if (requirements.network !== "solana:mainnet-beta") {
        throw new Error(`Unexpected x402 network: "${String(requirements.network)}"`);
      }
      if (requirements.mint !== this.expectedUsdcMint) {
        throw new Error(`Unexpected x402 token mint: "${String(requirements.mint)}"`);
      }
      if (typeof requirements.nonce !== "string" || !requirements.nonce.trim() || requirements.nonce.trim() !== requirements.nonce) {
        throw new Error("x402 payment requirements missing valid non-empty nonce");
      }
      if (requirements.memo !== `ftdp:x402:${requirements.nonce}`) {
        throw new Error("x402 payment requirements memo does not bind to nonce");
      }
      if (
        typeof requirements.amountUsdc !== "number" ||
        !Number.isFinite(requirements.amountUsdc) ||
        requirements.amountUsdc <= 0 ||
        requirements.amountUsdc > priceCap
      ) {
        throw new Error(
          `x402 quoted price ($${requirements.amountUsdc} USDC) exceeds maxPriceUsdc safety cap ($${priceCap} USDC)`
        );
      }
      const expectedBaseUnits = decimalUsdcToBaseUnits(requirements.amountUsdc);
      if (
        typeof requirements.amountBaseUnits !== "string" ||
        !POSITIVE_INT_STR_RE.test(requirements.amountBaseUnits) ||
        BigInt(requirements.amountBaseUnits) !== expectedBaseUnits
      ) {
        throw new Error(
          `x402 amountBaseUnits ("${String(requirements.amountBaseUnits)}") does not match amountUsdc (${requirements.amountUsdc} => ${expectedBaseUnits.toString()})`
        );
      }
      if (
        typeof requirements.amountRaw !== "string" ||
        !POSITIVE_INT_STR_RE.test(requirements.amountRaw) ||
        BigInt(requirements.amountRaw) !== expectedBaseUnits
      ) {
        throw new Error(
          `x402 amountRaw ("${String(requirements.amountRaw)}") does not match amountUsdc (${requirements.amountUsdc} => ${expectedBaseUnits.toString()})`
        );
      }
      const pinnedRecipient =
        typeof opts.expectedRecipient === "string" && opts.expectedRecipient.trim()
          ? opts.expectedRecipient.trim()
          : this.expectedRecipient;
      if (pinnedRecipient && requirements.recipient !== pinnedRecipient) {
        throw new Error("x402 recipient does not match expectedRecipient pin");
      }
      if (!isValidNonProgramSolanaRecipient(requirements.recipient, { allowOffCurve: Boolean(pinnedRecipient && requirements.recipient === pinnedRecipient) })) {
        throw new Error(`Invalid or executable program x402 recipient address: "${String(requirements.recipient)}"`);
      }
      if (typeof requirements.expiresAt !== "string" || !requirements.expiresAt.trim()) {
        throw new Error("x402 payment requirements missing expiresAt timestamp");
      }
      const expiresAtMs = Date.parse(requirements.expiresAt);
      if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
        throw new Error(`x402 payment requirements expired or invalid expiresAt: "${requirements.expiresAt}"`);
      }

      const proof = await payHandler(requirements);
      if (!proof || typeof proof !== "object" || proof.nonce !== requirements.nonce) {
        throw new Error("x402 payment proof nonce does not match payment requirements nonce");
      }
      const retryRes = await this.safeFetch(url, {
        headers: this.buildHeaders({ "X-Payment": JSON.stringify(proof) }),
      });
      const retryJson = await this.parseJsonSafe<Record<string, unknown>>(retryRes);
      if (!retryRes.ok) {
        throw new Error(`FTDP x402 settlement failed: HTTP ${retryRes.status} — ${summarizeErrorPayload(retryJson)}`);
      }
      return retryJson;
    }

    const json = await this.parseJsonSafe<Record<string, unknown>>(res);
    if (!res.ok) {
      throw new Error(`FTDP queryUnion failed: HTTP ${res.status} — ${summarizeErrorPayload(json)}`);
    }
    return json;
  }

  async publishSignal(
    unionId: string,
    signal: {
      publisherId: string;
      category: string;
      engagementBucket: string;
      consentGranted: true;
      piiFields: 0;
      region?: string;
      deviceClass?: "desktop" | "mobile" | "tablet";
      trafficChannel?: "direct" | "search" | "social" | "newsletter" | "referral";
      weight?: number;
    }
  ): Promise<Record<string, unknown>> {
    const res = await this.safeFetch(`${this.baseUrl}/v1/unions/${encodeURIComponent(unionId)}/signals`, {
      method: "POST",
      headers: this.buildHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ unionId, ...signal }),
    });
    const json = await this.parseJsonSafe<Record<string, unknown>>(res);
    if (!res.ok) throw new Error(`FTDP publishSignal failed: HTTP ${res.status} — ${summarizeErrorPayload(json)}`);
    return json;
  }

  async verifyConsentReceipt(receiptId: string): Promise<Record<string, unknown>> {
    const res = await this.safeFetch(`${this.baseUrl}/v1/receipts/${encodeURIComponent(receiptId)}`, {
      headers: this.buildHeaders(),
    });
    const json = await this.parseJsonSafe<Record<string, unknown>>(res);
    if (!res.ok) throw new Error(`FTDP verifyConsentReceipt failed: HTTP ${res.status} — ${summarizeErrorPayload(json)}`);
    return json;
  }

  async getKyaReputation(actorId: string): Promise<Record<string, unknown>> {
    const res = await this.safeFetch(`${this.baseUrl}/v1/kya/${encodeURIComponent(actorId)}`, {
      headers: this.buildHeaders(),
    });
    if (!res.ok) throw new Error(`FTDP getKyaReputation failed: HTTP ${res.status}`);
    return await this.parseJsonSafe<Record<string, unknown>>(res);
  }

  async listRfds(status?: "open" | "cleared" | "expired" | "cancelled"): Promise<Array<Record<string, unknown>>> {
    const qs = status ? `?status=${encodeURIComponent(status)}` : "";
    const res = await this.safeFetch(`${this.baseUrl}/v1/a2a/rfds${qs}`, {
      headers: this.buildHeaders(),
    });
    if (!res.ok) throw new Error(`FTDP listRfds failed: HTTP ${res.status}`);
    const json = await this.parseJsonSafe<{ data: Array<Record<string, unknown>> }>(res);
    return json.data;
  }

  async createRfd(input: {
    topic: string;
    minContributorSites: number;
    budgetUsdc: number;
    durationSec?: number;
    schema?: Record<string, string>;
    piiFields?: 0;
  }): Promise<Record<string, unknown>> {
    const res = await this.safeFetch(`${this.baseUrl}/v1/a2a/rfds`, {
      method: "POST",
      headers: this.buildHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ piiFields: 0, ...input }),
    });
    const json = await this.parseJsonSafe<Record<string, unknown>>(res);
    if (!res.ok) throw new Error(`FTDP createRfd failed: HTTP ${res.status} — ${summarizeErrorPayload(json)}`);
    return json;
  }

  async callMcpTool<T = Record<string, unknown>>(
    name: string,
    args: Record<string, unknown> = {}
  ): Promise<T> {
    const id = this.rpcSeq++;
    const res = await this.safeFetch(`${this.baseUrl}/mcp`, {
      method: "POST",
      headers: this.buildHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    const json = await this.parseJsonSafe<{
      result?: { structuredContent?: T; content?: Array<{ text?: string }> };
      error?: { code: number; message: string };
    }>(res);
    if (json.error) {
      throw new Error(`MCP error (${json.error.code}): ${redactSensitiveText(json.error.message)}`);
    }
    if (!res.ok) {
      throw new Error(`FTDP MCP call failed: HTTP ${res.status} — ${summarizeErrorPayload(json)}`);
    }
    if (json.result?.structuredContent !== undefined) {
      return json.result.structuredContent;
    }
    const text = json.result?.content?.[0]?.text || "{}";
    return JSON.parse(text) as T;
  }
}

export * from "./adapters";
