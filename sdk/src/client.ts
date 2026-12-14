import {
  DataUnionRecord,
  DeploymentAnalyticsSummary,
  DeploymentConfig,
  DomainVerificationView,
  FtdpRecord,
  MarketOfferSummary,
  MeteringResult,
  NodeHealthSummary,
  OptInFlagDefinition,
  UsdcPayoutRail,
} from "./types";
import { hashUserId } from "./merkle";

export interface FtdpClientOptions {
  baseUrl: string;
  apiKey?: string;
  bearerToken?: string;
  fetchImpl?: typeof fetch;
}

export class FtdpClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private apiKey?: string;
  private bearerToken?: string;

  constructor(options: FtdpClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.bearerToken = options.bearerToken;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  setBearerToken(token: string | undefined) {
    this.bearerToken = token;
  }

  async request<T>(method: string, path: string, body?: unknown, extraHeaders?: Record<string, string>): Promise<T> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(extraHeaders || {}),
    };
    if (this.apiKey) headers["x-ftdp-api-key"] = this.apiKey;
    if (this.bearerToken) headers["Authorization"] = `Bearer ${this.bearerToken}`;

    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(`FTDP API ${method} ${path} failed (${res.status}): ${JSON.stringify(data)}`);
    }
    return data as T;
  }

  async requestText(method: string, path: string, extraHeaders?: Record<string, string>): Promise<string> {
    const headers: Record<string, string> = { ...(extraHeaders || {}) };
    if (this.apiKey) headers["x-ftdp-api-key"] = this.apiKey;
    if (this.bearerToken) headers["Authorization"] = `Bearer ${this.bearerToken}`;

    const res = await this.fetchImpl(`${this.baseUrl}${path}`, { method, headers });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`FTDP API ${method} ${path} failed (${res.status}): ${text}`);
    }
    return text;
  }

  health() {
    return this.request<NodeHealthSummary>("GET", "/health");
  }

  createDeployment(payload: {
    id: string;
    organizationId: string;
    name: string;
    adminAddress: string;
    ownerEmail?: string;
    payoutRail?: UsdcPayoutRail;
    payoutWallet?: string;
    unionId?: string;
    unionIds?: string[];
    flags?: Array<{ bit: number; name: string; description: string }>;
  }) {
    return this.request<{ data: DeploymentConfig; enrolledUnionIds: string[] }>(
      "POST",
      "/api/v1/deployments",
      payload
    );
  }

  listDeployments(owners?: string[]) {
    const query =
      owners && owners.length > 0 ? `?owners=${encodeURIComponent(owners.join(","))}` : "";
    return this.request<{ data: DeploymentConfig[] }>("GET", `/api/v1/deployments${query}`);
  }

  getDeployment(deploymentId: string) {
    return this.request<{ data: DeploymentConfig }>(
      "GET",
      `/api/v1/deployments/${encodeURIComponent(deploymentId)}`
    );
  }

  updateDeployment(
    deploymentId: string,
    payload: { name?: string; payoutRail?: UsdcPayoutRail; payoutWallet?: string }
  ) {
    return this.request<{ data: DeploymentConfig }>(
      "PUT",
      `/api/v1/deployments/${encodeURIComponent(deploymentId)}`,
      payload
    );
  }

  deleteDeployment(deploymentId: string) {
    return this.request<{ deleted: boolean; id: string }>(
      "DELETE",
      `/api/v1/deployments/${encodeURIComponent(deploymentId)}`
    );
  }

  updateFlags(
    deploymentId: string,
    flags: Array<{ bit: number; name: string; description: string }>
  ) {
    return this.request<{
      deploymentId: string;
      flags: OptInFlagDefinition[];
      data: DeploymentConfig;
    }>("PUT", `/api/v1/deployments/${encodeURIComponent(deploymentId)}/flags`, { flags });
  }

  getAnalytics(deploymentId: string) {
    return this.request<DeploymentAnalyticsSummary>(
      "GET",
      `/api/v1/deployments/${encodeURIComponent(deploymentId)}/analytics`
    );
  }

  exportCsv(deploymentId: string) {
    return this.requestText(
      "GET",
      `/api/v1/deployments/${encodeURIComponent(deploymentId)}/export/csv`
    );
  }

  addDomain(deploymentId: string, domain: string) {
    return this.request<{ data: DomainVerificationView; instructions?: string }>(
      "POST",
      `/api/v1/deployments/${encodeURIComponent(deploymentId)}/domains`,
      { domain }
    );
  }

  verifyDomain(deploymentId: string, domain: string) {
    return this.request<{
      verified: boolean;
      matchedHost?: string;
      data: DomainVerificationView;
    }>("POST", `/api/v1/deployments/${encodeURIComponent(deploymentId)}/domains/verify`, { domain });
  }

  ingestRecord(deploymentId: string, record: FtdpRecord) {
    return this.request<{
      accepted: boolean;
      recordId: string;
      merkleRoot: string;
      leafCount?: number;
      defraDocId?: string;
      defraCid?: string;
    }>("POST", `/api/v1/deployments/${encodeURIComponent(deploymentId)}/records`, record);
  }

  ingestV1Record(record: FtdpRecord, extraHeaders?: Record<string, string>) {
    return this.request<{
      accepted: boolean;
      recordId: string;
      merkleRoot: string;
      leafCount: number;
      defraDocId?: string;
      defraCid?: string;
    }>("POST", "/v1/records", record, extraHeaders);
  }

  /**
   * Convenience helper for apps (Panorama, Top News) to emit a consent-segregated event.
   */
  trackEvent(params: {
    deploymentId: string;
    namespace: string;
    userId: string;
    flags: bigint;
    anon: Record<string, unknown>;
    pii?: Record<string, unknown>;
    dataId?: string;
    contributorWallet?: string;
    contributorSolanaWallet?: string;
  }) {
    const uidHash = hashUserId(params.namespace, params.userId);
    const record: FtdpRecord = {
      meta: {
        recordId: `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
        deploymentId: params.deploymentId,
        uidHash,
        dataId: params.dataId,
        schemaVersion: "1.0.0",
        timestamp: Math.floor(Date.now() / 1000),
        source: "serverApi",
      },
      flags: params.flags.toString(),
      anon: {
        ...params.anon,
        ...(params.contributorWallet ? { contributorWallet: params.contributorWallet } : {}),
        ...(params.contributorSolanaWallet ? { contributorSolanaWallet: params.contributorSolanaWallet } : {}),
      },
      ...(params.pii ? { pii: params.pii } : {}),
    };
    return this.ingestRecord(params.deploymentId, record);
  }

  getMerkleRoot(deploymentId: string) {
    return this.request<{ deploymentId: string; merkleRoot: string; leafCount: number }>(
      "GET",
      `/api/v1/deployments/${encodeURIComponent(deploymentId)}/merkle/root`
    );
  }

  getMerkleProof(deploymentId: string, uidHash: string) {
    return this.request<{
      deploymentId: string;
      uidHash: string;
      flags: string;
      leaf: string;
      merkleRoot: string;
      proof: string[];
    }>("GET", `/api/v1/deployments/${encodeURIComponent(deploymentId)}/merkle/proof/${encodeURIComponent(uidHash)}`);
  }

  readConsentedRecords(
    deploymentId: string,
    params: { granteeAddress: string; dataId?: string; requiredFlags?: string }
  ) {
    return this.request<{
      deploymentId: string;
      merkleRoot: string;
      records: Array<{ meta: FtdpRecord["meta"]; flags: string; anon: Record<string, unknown>; proof: string[] }>;
    }>("POST", `/api/v1/deployments/${encodeURIComponent(deploymentId)}/records/read`, params);
  }

  createDataUnion(payload: {
    id: string;
    name: string;
    splitterAddress?: string;
    sharesTokenAddress?: string;
    upstreamSplitterAddress?: string;
    chainMode?: DataUnionRecord["chainMode"];
    evm?: DataUnionRecord["evm"];
    solana?: DataUnionRecord["solana"];
    kind: DataUnionRecord["kind"];
    deploymentIds: string[];
  }) {
    return this.request<{ data: DataUnionRecord }>("POST", "/api/v1/unions", payload);
  }

  listDataUnions() {
    return this.request<{ data: DataUnionRecord[] }>("GET", "/api/v1/unions");
  }

  meterDataUnion(unionId: string, requiredFlags = "0", weightPerRecord?: string) {
    return this.request<MeteringResult>(
      "POST",
      `/api/v1/unions/${encodeURIComponent(unionId)}/meter`,
      { requiredFlags, ...(weightPerRecord !== undefined ? { weightPerRecord } : {}) }
    );
  }

  listMarketOffers(marketAddress: string) {
    return this.request<{ data: MarketOfferSummary[] }>(
      "GET",
      `/market_public/${encodeURIComponent(marketAddress)}/offers`
    );
  }
}
