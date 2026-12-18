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
  /** Custom fetch override */
  fetchImpl?: typeof fetch;
}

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
  private readonly doFetch: typeof fetch;
  private rpcSeq = 1;

  constructor(options: FtdpAgentClientOptions = {}) {
    this.baseUrl = (options.baseUrl || "https://ftdp-node-production.up.railway.app").replace(/\/+$/, "");
    this.agentKey = options.agentKey;
    this.actorId = options.actorId;
    this.x402Pay = options.x402Pay;
    this.doFetch = options.fetchImpl ?? fetch;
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
    const res = await this.doFetch(`${this.baseUrl}/.well-known/agent.json`, {
      headers: this.buildHeaders(),
    });
    if (!res.ok) throw new Error(`FTDP discovery failed: HTTP ${res.status}`);
    return (await res.json()) as Record<string, unknown>;
  }

  async listUnions(): Promise<Array<Record<string, unknown>>> {
    const res = await this.doFetch(`${this.baseUrl}/v1/x402/unions`, {
      headers: this.buildHeaders(),
    });
    if (!res.ok) throw new Error(`FTDP listUnions failed: HTTP ${res.status}`);
    const json = (await res.json()) as { data: Array<Record<string, unknown>> };
    return json.data;
  }

  /**
   * Executes an HTTP 402 (x402) pay-per-query Data Union license request.
   * If the first call returns 402 and an `x402Pay` handler is configured (or passed per-call),
   * it automatically decodes `X-Payment-Requirements`, invokes the payment handler,
   * and retries with `X-Payment` to return the settled zero-PII cohort + `FTDP_CONSENT_V1` receipt.
   */
  async queryUnion(
    unionId: string,
    opts: { topic?: string; paymentProof?: X402PaymentProof; x402Pay?: X402PaymentHandler } = {}
  ): Promise<Record<string, unknown>> {
    const qs = opts.topic ? `?topic=${encodeURIComponent(opts.topic)}` : "";
    const url = `${this.baseUrl}/v1/x402/unions/${encodeURIComponent(unionId)}/query${qs}`;

    const initialHeaders = this.buildHeaders(
      opts.paymentProof ? { "X-Payment": JSON.stringify(opts.paymentProof) } : {}
    );
    const res = await this.doFetch(url, { headers: initialHeaders });

    if (res.status === 402) {
      const headerReq = res.headers.get("x-payment-requirements");
      const body = (await res.json()) as { paymentRequirements?: X402PaymentRequirements };
      const requirements = headerReq ? decodeX402Header(headerReq) : body.paymentRequirements;
      const payHandler = opts.x402Pay || this.x402Pay;
      if (!payHandler || !requirements) {
        return { status: 402, paymentRequired: true, paymentRequirements: requirements, ...body };
      }
      const proof = await payHandler(requirements);
      const retryRes = await this.doFetch(url, {
        headers: this.buildHeaders({ "X-Payment": JSON.stringify(proof) }),
      });
      const retryJson = (await retryRes.json()) as Record<string, unknown>;
      if (!retryRes.ok) {
        throw new Error(`FTDP x402 settlement failed: HTTP ${retryRes.status} — ${JSON.stringify(retryJson)}`);
      }
      return retryJson;
    }

    const json = (await res.json()) as Record<string, unknown>;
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
    const res = await this.doFetch(`${this.baseUrl}/v1/unions/${encodeURIComponent(unionId)}/signals`, {
      method: "POST",
      headers: this.buildHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ unionId, ...signal }),
    });
    const json = (await res.json()) as Record<string, unknown>;
    if (!res.ok) throw new Error(`FTDP publishSignal failed: HTTP ${res.status} — ${JSON.stringify(json)}`);
    return json;
  }

  async verifyConsentReceipt(receiptId: string): Promise<Record<string, unknown>> {
    const res = await this.doFetch(`${this.baseUrl}/v1/receipts/${encodeURIComponent(receiptId)}`, {
      headers: this.buildHeaders(),
    });
    return (await res.json()) as Record<string, unknown>;
  }

  async getKyaReputation(actorId: string): Promise<Record<string, unknown>> {
    const res = await this.doFetch(`${this.baseUrl}/v1/kya/${encodeURIComponent(actorId)}`, {
      headers: this.buildHeaders(),
    });
    if (!res.ok) throw new Error(`FTDP getKyaReputation failed: HTTP ${res.status}`);
    return (await res.json()) as Record<string, unknown>;
  }

  async listRfds(status?: "open" | "cleared" | "expired" | "cancelled"): Promise<Array<Record<string, unknown>>> {
    const qs = status ? `?status=${encodeURIComponent(status)}` : "";
    const res = await this.doFetch(`${this.baseUrl}/v1/a2a/rfds${qs}`, {
      headers: this.buildHeaders(),
    });
    if (!res.ok) throw new Error(`FTDP listRfds failed: HTTP ${res.status}`);
    const json = (await res.json()) as { data: Array<Record<string, unknown>> };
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
    const res = await this.doFetch(`${this.baseUrl}/v1/a2a/rfds`, {
      method: "POST",
      headers: this.buildHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ piiFields: 0, ...input }),
    });
    const json = (await res.json()) as Record<string, unknown>;
    if (!res.ok) throw new Error(`FTDP createRfd failed: HTTP ${res.status} — ${JSON.stringify(json)}`);
    return json;
  }

  async callMcpTool<T = Record<string, unknown>>(
    name: string,
    args: Record<string, unknown> = {}
  ): Promise<T> {
    const id = this.rpcSeq++;
    const res = await this.doFetch(`${this.baseUrl}/mcp`, {
      method: "POST",
      headers: this.buildHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    const json = (await res.json()) as {
      result?: { structuredContent?: T; content?: Array<{ text?: string }> };
      error?: { code: number; message: string };
    };
    if (json.error) {
      throw new Error(`MCP error (${json.error.code}): ${json.error.message}`);
    }
    if (json.result?.structuredContent !== undefined) {
      return json.result.structuredContent;
    }
    const text = json.result?.content?.[0]?.text || "{}";
    return JSON.parse(text) as T;
  }
}

export * from "./adapters";
