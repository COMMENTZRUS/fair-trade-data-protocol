import { DEFAULT_NODE_URL } from "./constants";
import {
  AnalyticsPayload,
  ConsentFlag,
  ConsentFlagDefinition,
  DataUnion,
  Deployment,
  DomainRecord,
  UsdcPayoutRail,
} from "./types";

export function cleanBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

export function isLocalhostOrigin(url: string): boolean {
  try {
    const parsed = new URL(cleanBaseUrl(url));
    return (
      parsed.hostname === "localhost" ||
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "::1" ||
      parsed.hostname === "[::1]"
    );
  } catch {
    return false;
  }
}

export function isSafeNodeBaseUrl(url: string): boolean {
  const cleaned = cleanBaseUrl(url);
  if (!cleaned) return false;
  try {
    const parsed = new URL(cleaned);
    if (parsed.username || parsed.password) return false;
    if (parsed.protocol === "https:") return Boolean(parsed.hostname);
    if (parsed.protocol === "http:") {
      return isLocalhostOrigin(cleaned);
    }
    return false;
  } catch {
    return false;
  }
}

export function isDefaultNodeOrigin(url: string): boolean {
  try {
    return new URL(cleanBaseUrl(url)).origin === new URL(cleanBaseUrl(DEFAULT_NODE_URL)).origin;
  } catch {
    return false;
  }
}

export function canAttachBearerToNode(
  nodeUrl: string,
  allowCustomOriginJwt?: boolean
): boolean {
  const cleaned = cleanBaseUrl(nodeUrl);
  return isSafeNodeBaseUrl(cleaned) && (isDefaultNodeOrigin(cleaned) || Boolean(allowCustomOriginJwt));
}

export async function safeNodeFetch(
  nodeUrl: string,
  path: string,
  init: RequestInit & {
    bearerToken?: string;
    allowCustomOriginJwt?: boolean;
    timeoutMs?: number;
  } = {}
): Promise<Response> {
  const baseUrl = cleanBaseUrl(nodeUrl);
  if (!isSafeNodeBaseUrl(baseUrl)) {
    throw new Error(
      "Refusing request to invalid or insecure FTDP node URL. Use https:// (or http://localhost for local dev)."
    );
  }
  if (!path.startsWith("/") || path.startsWith("//")) {
    throw new Error("Refusing request with unexpected API path.");
  }
  const { bearerToken, allowCustomOriginJwt, timeoutMs, headers: initHeaders, signal: callerSignal, ...rest } = init;
  const headers = new Headers(initHeaders);
  if (bearerToken && canAttachBearerToNode(baseUrl, allowCustomOriginJwt)) {
    headers.set("Authorization", `Bearer ${bearerToken}`);
  } else if (headers.has("Authorization") && !canAttachBearerToNode(baseUrl, allowCustomOriginJwt)) {
    headers.delete("Authorization");
  }

  let signal = callerSignal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let controller: AbortController | undefined;
  if (timeoutMs && timeoutMs > 0) {
    controller = new AbortController();
    const onCallerAbort = () => controller?.abort(callerSignal?.reason);
    if (callerSignal) {
      if (callerSignal.aborted) controller.abort(callerSignal.reason);
      else callerSignal.addEventListener("abort", onCallerAbort, { once: true });
    }
    timer = setTimeout(() => controller?.abort(), timeoutMs);
    signal = controller.signal;
    try {
      return await fetch(`${baseUrl}${path}`, { ...rest, headers, signal });
    } finally {
      if (timer) clearTimeout(timer);
      if (callerSignal) callerSignal.removeEventListener("abort", onCallerAbort);
    }
  }
  return fetch(`${baseUrl}${path}`, { ...rest, headers, signal });
}

export interface FtdpApiClient {
  baseUrl: string;
  getHealth(): Promise<{ status: string; defradbConnected?: boolean }>;
  listDeployments(owners?: string[]): Promise<Deployment[]>;
  createDeployment(body: {
    id: string;
    organizationId: string;
    name: string;
    adminAddress?: string;
    ownerEmail?: string;
    payoutRail: UsdcPayoutRail;
    payoutWallet?: string;
    unionId?: string;
    domain?: string;
    flags: ConsentFlagDefinition[];
  }): Promise<{
    data: Deployment;
    enrolledUnionIds: string[];
    privateUnion?: { id: string; name: string; visibility: string; autoCreatedForDeploymentId?: string };
  }>;
  updateDeployment(
    deploymentId: string,
    updates: { name: string; payoutRail: UsdcPayoutRail; payoutWallet: string }
  ): Promise<Deployment>;
  deleteDeployment(deploymentId: string): Promise<{ deleted: boolean; id: string }>;
  updateDeploymentFlags(
    deploymentId: string,
    flags: ConsentFlagDefinition[]
  ): Promise<{ deploymentId: string; flags: ConsentFlag[]; data?: Deployment }>;
  getAnalytics(deploymentId: string): Promise<AnalyticsPayload>;
  exportCsv(deploymentId: string): Promise<string>;
  getMerkleRoot(deploymentId: string): Promise<{ merkleRoot?: string; leafCount?: number }>;
  listDomains(deploymentId: string): Promise<DomainRecord[]>;
  addDomain(deploymentId: string, domain: string): Promise<DomainRecord>;
  verifyDomain(
    deploymentId: string,
    domain: string
  ): Promise<{ verified: boolean; matchedHost?: string; privateUnionId?: string; data: DomainRecord }>;
  ingestRecord(record: {
    meta: {
      recordId: string;
      deploymentId: string;
      uidHash: string;
      schemaVersion: string;
      timestamp: number;
      source: string;
    };
    flags: string;
    anon: Record<string, unknown>;
    pii?: Record<string, unknown>;
  }): Promise<{
    accepted: boolean;
    recordId: string;
    merkleRoot: string;
    leafCount: number;
    defraDocId?: string;
  }>;
  listUnions(): Promise<DataUnion[]>;
  meterUnion(
    unionId: string,
    requiredFlags?: string
  ): Promise<Record<string, unknown> & { totalConsentedRecords?: number }>;
  verifyPrivyAuth(body: {
    accessToken: string;
    walletAddress?: string;
    evmWalletAddress?: string;
    email?: string;
  }): Promise<{ token?: string }>;
  requestSolanaNonce(publicKey: string): Promise<{ nonce: string }>;
  verifySolanaAuth(publicKey: string, signature: string): Promise<{ token: string }>;
  requestEvmNonce(address: string): Promise<{ nonce: string }>;
  verifyEvmAuth(address: string, signature: string): Promise<{ token: string; wallet: string }>;
  agenticRequest<T = Record<string, unknown>>(path: string, init?: { method?: string; body?: unknown }): Promise<T>;
}

export function createFtdpApi(
  nodeUrl: string,
  getBearerToken: () => string | null | undefined,
  options?: { allowCustomOriginJwt?: boolean }
): FtdpApiClient {
  const baseUrl = cleanBaseUrl(nodeUrl);
  const safeBaseUrl = isSafeNodeBaseUrl(baseUrl);
  const canAttachBearer =
    safeBaseUrl && (isDefaultNodeOrigin(baseUrl) || Boolean(options?.allowCustomOriginJwt));

  function buildHeaders(hasJsonBody = false): Record<string, string> {
    const headers: Record<string, string> = {};
    if (hasJsonBody) {
      headers["Content-Type"] = "application/json";
    }
    const token = getBearerToken();
    if (token && canAttachBearer) {
      headers.Authorization = `Bearer ${token}`;
    }
    return headers;
  }

  async function requestJson<T>(
    path: string,
    init?: { method?: string; body?: unknown }
  ): Promise<T> {
    if (!safeBaseUrl) {
      throw new Error(
        "Refusing request to invalid or insecure FTDP node URL. Use https:// (or http://localhost for local dev)."
      );
    }
    const hasBody = init?.body !== undefined;
    const res = await fetch(`${baseUrl}${path}`, {
      method: init?.method || "GET",
      headers: buildHeaders(hasBody),
      body: hasBody ? JSON.stringify(init?.body) : undefined,
    });
    const text = await res.text();
    let parsed: Record<string, unknown> = {};
    if (text) {
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        if (!res.ok) {
          throw new Error(`Request failed (${res.status}): ${text.slice(0, 140)}`);
        }
      }
    }
    if (!res.ok) {
      const msg =
        typeof parsed.error === "string" && parsed.error
          ? parsed.error
          : `Request failed (HTTP ${res.status})`;
      throw new Error(msg);
    }
    return parsed as T;
  }

  return {
    baseUrl,
    getHealth() {
      return requestJson<{ status: string; defradbConnected?: boolean }>("/health");
    },
    async listDeployments(owners?: string[]) {
      const query =
        owners && owners.length > 0
          ? `?owners=${encodeURIComponent(owners.join(","))}`
          : "";
      const payload = await requestJson<{ data?: Deployment[] }>(`/api/v1/deployments${query}`);
      return Array.isArray(payload.data) ? payload.data : [];
    },
    async createDeployment(body) {
      const payload = await requestJson<{
        data: Deployment;
        enrolledUnionIds?: string[];
        privateUnion?: { id: string; name: string; visibility: string; autoCreatedForDeploymentId?: string };
      }>(
        "/api/v1/deployments",
        { method: "POST", body }
      );
      return {
        data: payload.data,
        enrolledUnionIds: Array.isArray(payload.enrolledUnionIds) ? payload.enrolledUnionIds : [],
        ...(payload.privateUnion ? { privateUnion: payload.privateUnion } : {}),
      };
    },
    async updateDeployment(deploymentId, updates) {
      const payload = await requestJson<{ data: Deployment }>(
        `/api/v1/deployments/${encodeURIComponent(deploymentId)}`,
        { method: "PUT", body: updates }
      );
      return payload.data;
    },
    deleteDeployment(deploymentId) {
      return requestJson<{ deleted: boolean; id: string }>(
        `/api/v1/deployments/${encodeURIComponent(deploymentId)}`,
        { method: "DELETE" }
      );
    },
    updateDeploymentFlags(deploymentId, flags) {
      return requestJson<{ deploymentId: string; flags: ConsentFlag[]; data?: Deployment }>(
        `/api/v1/deployments/${encodeURIComponent(deploymentId)}/flags`,
        { method: "PUT", body: { flags } }
      );
    },
    getAnalytics(deploymentId) {
      return requestJson<AnalyticsPayload>(
        `/api/v1/deployments/${encodeURIComponent(deploymentId)}/analytics`
      );
    },
    async exportCsv(deploymentId) {
      if (!safeBaseUrl) {
        throw new Error(
          "Refusing request to invalid or insecure FTDP node URL. Use https:// (or http://localhost for local dev)."
        );
      }
      const res = await fetch(
        `${baseUrl}/api/v1/deployments/${encodeURIComponent(deploymentId)}/export/csv`,
        { headers: buildHeaders(false) }
      );
      if (!res.ok) {
        let msg = `CSV export failed (HTTP ${res.status})`;
        try {
          const err = (await res.json()) as { error?: string };
          if (err.error) msg = err.error;
        } catch {
          // ignore non-json error body
        }
        throw new Error(msg);
      }
      return res.text();
    },
    getMerkleRoot(deploymentId) {
      return requestJson<{ merkleRoot?: string; leafCount?: number }>(
        `/api/v1/deployments/${encodeURIComponent(deploymentId)}/merkle/root`
      );
    },
    async listDomains(deploymentId) {
      const payload = await requestJson<{ data?: DomainRecord[] }>(
        `/api/v1/deployments/${encodeURIComponent(deploymentId)}/domains`
      );
      return Array.isArray(payload.data) ? payload.data : [];
    },
    async addDomain(deploymentId, domain) {
      const payload = await requestJson<{ data: DomainRecord }>(
        `/api/v1/deployments/${encodeURIComponent(deploymentId)}/domains`,
        { method: "POST", body: { domain } }
      );
      return payload.data;
    },
    verifyDomain(deploymentId, domain) {
      return requestJson<{ verified: boolean; matchedHost?: string; data: DomainRecord }>(
        `/api/v1/deployments/${encodeURIComponent(deploymentId)}/domains/verify`,
        { method: "POST", body: { domain } }
      );
    },
    ingestRecord(record) {
      return requestJson("/v1/records", { method: "POST", body: record });
    },
    async listUnions() {
      const payload = await requestJson<{ data?: DataUnion[] }>("/api/v1/unions");
      return Array.isArray(payload.data) ? payload.data : [];
    },
    meterUnion(unionId, requiredFlags = "2") {
      return requestJson(`/api/v1/unions/${encodeURIComponent(unionId)}/meter`, {
        method: "POST",
        body: { requiredFlags },
      });
    },
    verifyPrivyAuth(body) {
      return requestJson<{ token?: string }>("/api/v1/auth/privy/verify", {
        method: "POST",
        body,
      });
    },
    requestSolanaNonce(publicKey) {
      return requestJson<{ nonce: string }>("/api/v1/auth/solana/nonce", {
        method: "POST",
        body: { publicKey },
      });
    },
    verifySolanaAuth(publicKey, signature) {
      return requestJson<{ token: string }>("/api/v1/auth/solana/verify", {
        method: "POST",
        body: { publicKey, signature },
      });
    },
    requestEvmNonce(address) {
      return requestJson<{ nonce: string }>("/market_public/accounts/nonce", {
        method: "POST",
        body: { address },
      });
    },
    verifyEvmAuth(address, signature) {
      return requestJson<{ token: string; wallet: string }>("/market_public/accounts/verify", {
        method: "POST",
        body: { address, signature },
      });
    },
    agenticRequest<T = Record<string, unknown>>(path: string, init?: { method?: string; body?: unknown }) {
      return requestJson<T>(path, init);
    },
  };
}
