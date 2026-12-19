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
  /** HTTP request timeout in milliseconds (default: 15000) */
  timeoutMs?: number;
  /** Allow non-HTTPS baseUrl for local testing (default: false; localhost/127.0.0.1 always allowed) */
  allowInsecureHttp?: boolean;
  /** Custom fetch override */
  fetchImpl?: typeof fetch;
}

const DEFAULT_SOLANA_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

export function decodeX402Header(headerValue: string): X402PaymentRequirements {
  const trimmed = headerValue.trim();
  const raw = trimmed.startsWith("{")
    ? trimmed
    : typeof Buffer !== "undefined"
    ? Buffer.from(trimmed, "base64").toString("utf8")
    : atob(trimmed);
  return JSON.parse(raw) as X402PaymentRequirements;
}

export class FtdpAgentClient {
  public readonly baseUrl: string;
  private readonly agentKey?: string;
  private readonly actorId?: string;
  private readonly x402Pay?: X402PaymentHandler;
  private readonly maxPriceUsdc: number;
  private readonly expectedUsdcMint: string;
  private readonly timeoutMs: number;
  private readonly doFetch: typeof fetch;
  private rpcSeq = 1;

  constructor(options: FtdpAgentClientOptions = {}) {
    const rawBase = (options.baseUrl || "https://ftdp-node-production.up.railway.app").replace(/\/+$/, "");
    let parsed: URL;
    try {
      parsed = new URL(rawBase);
    } catch {
      throw new Error(`Invalid FTDP baseUrl: "${rawBase}"`);
    }
    const isLocalhost = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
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
    const text = await res.text();
    if (!text.trim()) return {} as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new Error(`FTDP node returned non-JSON response (HTTP ${res.status}): ${text.slice(0, 140)}`);
    }
  }

  private buildHeaders(extra: Record<string, string> = {}): Record<string, string> {
    const h: Record<string, string> = {
      Accept: "application/json",
      ...extra,
    };
    if (this.agentKey) {
      h.Authorization = `Bearer ${this.agentKey}`;
      h["x-ftdp-agent-key"] = this.agentKey;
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
    opts: { topic?: string; paymentProof?: X402PaymentProof; x402Pay?: X402PaymentHandler; maxPriceUsdc?: number } = {}
  ): Promise<Record<string, unknown>> {
    const qs = opts.topic ? `?topic=${encodeURIComponent(opts.topic)}` : "";
    const url = `${this.baseUrl}/v1/x402/unions/${encodeURIComponent(unionId)}/query${qs}`;

    const initialHeaders = this.buildHeaders(
      opts.paymentProof ? { "X-Payment": JSON.stringify(opts.paymentProof) } : {}
    );
    const res = await this.safeFetch(url, { headers: initialHeaders });

    if (res.status === 402) {
      const headerReq = res.headers.get("x-payment-requirements");
      const body = await this.parseJsonSafe<{ paymentRequirements?: X402PaymentRequirements }>(res);
      const requirements = headerReq ? decodeX402Header(headerReq) : body.paymentRequirements;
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

      const proof = await payHandler(requirements);
      const retryRes = await this.safeFetch(url, {
        headers: this.buildHeaders({ "X-Payment": JSON.stringify(proof) }),
      });
      const retryJson = await this.parseJsonSafe<Record<string, unknown>>(retryRes);
      if (!retryRes.ok) {
        throw new Error(`FTDP x402 settlement failed: HTTP ${retryRes.status} — ${JSON.stringify(retryJson)}`);
      }
      return retryJson;
    }

    const json = await this.parseJsonSafe<Record<string, unknown>>(res);
    if (!res.ok) {
      throw new Error(`FTDP queryUnion failed: HTTP ${res.status} — ${JSON.stringify(json)}`);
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
    if (!res.ok) throw new Error(`FTDP publishSignal failed: HTTP ${res.status} — ${JSON.stringify(json)}`);
    return json;
  }

  async verifyConsentReceipt(receiptId: string): Promise<Record<string, unknown>> {
    const res = await this.safeFetch(`${this.baseUrl}/v1/receipts/${encodeURIComponent(receiptId)}`, {
      headers: this.buildHeaders(),
    });
    const json = await this.parseJsonSafe<Record<string, unknown>>(res);
    if (!res.ok) throw new Error(`FTDP verifyConsentReceipt failed: HTTP ${res.status} — ${JSON.stringify(json)}`);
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
    if (!res.ok) throw new Error(`FTDP createRfd failed: HTTP ${res.status} — ${JSON.stringify(json)}`);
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
      throw new Error(`MCP error (${json.error.code}): ${json.error.message}`);
    }
    if (!res.ok) {
      throw new Error(`FTDP MCP call failed: HTTP ${res.status} — ${JSON.stringify(json)}`);
    }
    if (json.result?.structuredContent !== undefined) {
      return json.result.structuredContent;
    }
    const text = json.result?.content?.[0]?.text || "{}";
    return JSON.parse(text) as T;
  }
}

export * from "./adapters";
