import { FtdpRecord } from "@ftdp/sdk";

export interface DefraClientOptions {
  baseUrl: string;
  identityToken?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface DefraAnonRow {
  _docID: string;
  _cid?: string;
  recordId: string;
  deploymentId: string;
  uidHash: string;
  dataId?: string;
  schemaVersion: string;
  timestamp: number;
  source?: string;
  flags: string;
  anonJson: string;
}

export interface DefraPiiVaultInput {
  recordId: string;
  deploymentId: string;
  uidHash: string;
  piiCiphertext: string;
  kmsKeyVersion: string;
  timestamp: number;
}

const REPLICABLE_COLLECTIONS = new Set([
  "FtdpAnonRecord",
  "FtdpConsentState",
  "CommentRecord",
  "RatingRecord",
  "VoteRecord",
]);

const MUTABLE_COLLECTIONS = new Set([
  "FtdpAnonRecord",
  "FtdpPiiVault",
  "FtdpConsentState",
  "CommentRecord",
  "RatingRecord",
  "VoteRecord",
  "FtdpContextVault",
]);

export class DefraClient {
  private readonly baseUrl: string;
  private readonly identityToken?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: DefraClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.identityToken = options.identityToken;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  private redactError(err: unknown): string {
    const msg = err instanceof Error ? err.message : String(err);
    return msg.replace(/https?:\/\/[^\s"'<>]+/gi, "[redacted-url]").slice(0, 240);
  }

  private headers(actorToken?: string): Record<string, string> {
    const h: Record<string, string> = { "Content-Type": "application/json" };
    const token = actorToken ?? this.identityToken;
    if (token) h["Authorization"] = `Bearer ${token}`;
    return h;
  }

  async healthCheck(): Promise<boolean> {
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/health-check`, {
        method: "GET",
        signal: AbortSignal.timeout(Math.min(this.timeoutMs, 3_000)),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async graphql<T>(query: string, variables?: Record<string, unknown>, actorToken?: string): Promise<T> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/v0/graphql`, {
      method: "POST",
      headers: this.headers(actorToken),
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const json = (await res.json().catch(() => ({}))) as { data?: T; errors?: Array<{ message: string }> };
    if (!res.ok || (json.errors && json.errors.length > 0)) {
      const errMsg = json.errors?.map((e) => e.message).join("; ") || `HTTP ${res.status}`;
      throw new Error(`DefraDB GraphQL error: ${this.redactError(errMsg)}`);
    }
    return ((json.data !== undefined ? json.data : json) as unknown) as T;
  }

  async createAnonRecord(record: FtdpRecord): Promise<{ docId: string; cid?: string }> {
    const mutation = `
      mutation CreateAnon($input: [FtdpAnonRecordMutationInputArg!]) {
        create_FtdpAnonRecord(input: $input) {
          _docID
          _cid
          recordId
        }
      }
    `;
    const data = await this.graphql<
      Record<string, Array<{ _docID?: string; _cid?: string; recordId?: string }> | { _docID?: string; _cid?: string; recordId?: string }>
    >(mutation, {
      input: [
        {
          recordId: record.meta.recordId,
          deploymentId: record.meta.deploymentId,
          uidHash: record.meta.uidHash,
          dataId: record.meta.dataId || "",
          schemaVersion: record.meta.schemaVersion,
          timestamp: record.meta.timestamp,
          source: record.meta.source || "serverApi",
          flags: record.flags,
          anonJson: JSON.stringify(record.anon),
        },
      ],
    });
    const raw = data?.create_FtdpAnonRecord ?? Object.values(data || {})[0];
    const created = Array.isArray(raw) ? raw[0] : raw;
    if (!created?._docID) {
      throw new Error(`DefraDB did not return _docID for FtdpAnonRecord (got: ${JSON.stringify(data)})`);
    }
    return { docId: created._docID, cid: created._cid };
  }

  async queryAnonRecords(
    filter: { deploymentId: string; dataId?: string; sinceTimestamp?: number; limit?: number },
    actorToken?: string
  ): Promise<DefraAnonRow[]> {
    const safeLimit =
      typeof filter.limit === "number" && Number.isFinite(filter.limit) && filter.limit > 0
        ? Math.min(5000, Math.floor(filter.limit))
        : 1000;
    const query = `
      query QueryAnon($deploymentId: String!, $limit: Int!) {
        FtdpAnonRecord(filter: { deploymentId: { _eq: $deploymentId } }, limit: $limit) {
          _docID
          _cid
          recordId
          deploymentId
          uidHash
          dataId
          schemaVersion
          timestamp
          source
          flags
          anonJson
        }
      }
    `;
    let data: { FtdpAnonRecord: DefraAnonRow[] };
    try {
      data = await this.graphql<{ FtdpAnonRecord: DefraAnonRow[] }>(
        query,
        { deploymentId: filter.deploymentId, limit: safeLimit },
        actorToken
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/unknown argument|limit/i.test(msg)) throw err;
      // Compatibility fallback for older DefraDB schemas that do not accept `limit`
      const legacyQuery = `
        query QueryAnon($deploymentId: String!) {
          FtdpAnonRecord(filter: { deploymentId: { _eq: $deploymentId } }) {
            _docID
            _cid
            recordId
            deploymentId
            uidHash
            dataId
            schemaVersion
            timestamp
            source
            flags
            anonJson
          }
        }
      `;
      data = await this.graphql<{ FtdpAnonRecord: DefraAnonRow[] }>(
        legacyQuery,
        { deploymentId: filter.deploymentId },
        actorToken
      );
    }
    const rows = data.FtdpAnonRecord || [];
    const filtered = rows.filter((row) => {
      if (filter.dataId && (row.dataId || "").toLowerCase() !== filter.dataId.toLowerCase()) return false;
      if (filter.sinceTimestamp !== undefined && row.timestamp < filter.sinceTimestamp) return false;
      return true;
    });
    return filtered.slice(0, safeLimit);
  }

  async createPiiVaultRecord(input: DefraPiiVaultInput): Promise<{ docId: string }> {
    const mutation = `
      mutation CreatePii($input: [FtdpPiiVaultMutationInputArg!]) {
        create_FtdpPiiVault(input: $input) {
          _docID
          recordId
        }
      }
    `;
    const data = await this.graphql<
      Record<string, Array<{ _docID?: string }> | { _docID?: string }>
    >(mutation, { input: [input] });
    const raw = data?.create_FtdpPiiVault ?? Object.values(data || {})[0];
    const created = Array.isArray(raw) ? raw[0] : raw;
    if (!created?._docID) {
      throw new Error(`DefraDB did not return _docID for FtdpPiiVault (got: ${JSON.stringify(data)})`);
    }
    return { docId: created._docID };
  }

  async queryPiiVault(deploymentId: string, actorToken?: string): Promise<Array<{ _docID: string; recordId: string; piiCiphertext: string }>> {
    const query = `
      query QueryPii($deploymentId: String!) {
        FtdpPiiVault(filter: { deploymentId: { _eq: $deploymentId } }) {
          _docID
          recordId
          piiCiphertext
        }
      }
    `;
    const data = await this.graphql<{
      FtdpPiiVault: Array<{ _docID: string; recordId: string; piiCiphertext: string }>;
    }>(query, { deploymentId }, actorToken);
    return data.FtdpPiiVault || [];
  }

  async queryConsentStates(
    deploymentId: string,
    actorToken?: string
  ): Promise<Array<{ _docID: string; deploymentId?: string; uidHash?: string; flags?: string }>> {
    const query = `
      query QueryConsent($deploymentId: String!) {
        FtdpConsentState(filter: { deploymentId: { _eq: $deploymentId } }) {
          _docID
          deploymentId
          uidHash
          flags
        }
      }
    `;
    const data = await this.graphql<{
      FtdpConsentState?: Array<{ _docID: string; deploymentId?: string; uidHash?: string; flags?: string }>;
    }>(query, { deploymentId }, actorToken);
    return data.FtdpConsentState || [];
  }

  async upsertConsentState(input: {
    deploymentId: string;
    uidHash: string;
    flags: string;
    updatedAt: number;
  }): Promise<void> {
    let existingDocId: string | undefined;
    try {
      const existingRows = await this.queryConsentStates(input.deploymentId);
      const match = existingRows.find(
        (r) => r._docID && (r.uidHash || "").toLowerCase() === input.uidHash.toLowerCase()
      );
      existingDocId = match?._docID;
    } catch {
      // Older DefraDB schemas/mocks may not expose FtdpConsentState query; fall back to create
    }
    if (existingDocId) {
      const updateMutation = `
        mutation UpdateConsent($docID: String!, $input: FtdpConsentStateMutationInputArg!) {
          update_FtdpConsentState(docID: $docID, input: $input) {
            _docID
          }
        }
      `;
      await this.graphql(updateMutation, {
        docID: existingDocId,
        input: { flags: input.flags, updatedAt: input.updatedAt },
      });
      return;
    }
    const mutation = `
      mutation UpsertConsent($input: [FtdpConsentStateMutationInputArg!]) {
        create_FtdpConsentState(input: $input) {
          _docID
        }
      }
    `;
    await this.graphql(mutation, { input: [input] });
  }

  async addDocumentRelation(params: {
    collection: string;
    docId: string;
    relation: string;
    actorDid: string;
  }): Promise<void> {
    if (!MUTABLE_COLLECTIONS.has(params.collection)) {
      throw new Error(`SECURITY VIOLATION: disallowed DefraDB collection "${params.collection}"`);
    }
    const res = await this.fetchImpl(`${this.baseUrl}/api/v0/acp/document/relationship`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`DefraDB ACP addDocumentRelation failed (HTTP ${res.status})`);
  }

  async deleteDocumentRelation(params: {
    collection: string;
    docId: string;
    relation: string;
    actorDid: string;
  }): Promise<void> {
    if (!MUTABLE_COLLECTIONS.has(params.collection)) {
      throw new Error(`SECURITY VIOLATION: disallowed DefraDB collection "${params.collection}"`);
    }
    const res = await this.fetchImpl(`${this.baseUrl}/api/v0/acp/document/relationship`, {
      method: "DELETE",
      headers: this.headers(),
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    // Treat HTTP 404 as idempotent success so retries after partial reaper sweeps complete cleanly
    if (!res.ok && res.status !== 404) {
      throw new Error(`DefraDB ACP deleteDocumentRelation failed (HTTP ${res.status})`);
    }
  }

  async addP2pReplicator(params: { collection: string; peerMultiaddr: string }): Promise<void> {
    if (params.collection === "FtdpPiiVault") {
      throw new Error("SECURITY VIOLATION: FtdpPiiVault MUST NEVER be replicated to external P2P peers");
    }
    if (!REPLICABLE_COLLECTIONS.has(params.collection)) {
      throw new Error(`SECURITY VIOLATION: collection "${params.collection}" is not in the P2P replication allowlist`);
    }
    const res = await this.fetchImpl(`${this.baseUrl}/api/v0/p2p/replicators`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`DefraDB addP2pReplicator failed (HTTP ${res.status})`);
  }

  async removeP2pReplicator(params: { collection: string; peerMultiaddr: string }): Promise<void> {
    if (!REPLICABLE_COLLECTIONS.has(params.collection)) {
      throw new Error(`SECURITY VIOLATION: collection "${params.collection}" is not in the P2P replication allowlist`);
    }
    const res = await this.fetchImpl(`${this.baseUrl}/api/v0/p2p/replicators`, {
      method: "DELETE",
      headers: this.headers(),
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    // Treat HTTP 404 as idempotent success so retries after partial reaper sweeps complete cleanly
    if (!res.ok && res.status !== 404) {
      throw new Error(`DefraDB removeP2pReplicator failed (HTTP ${res.status})`);
    }
  }

  async deleteDocument(collection: string, docId: string): Promise<void> {
    if (!MUTABLE_COLLECTIONS.has(collection)) {
      throw new Error(`SECURITY VIOLATION: disallowed DefraDB delete collection "${collection}"`);
    }
    const mutation = `
      mutation DeleteDoc($docID: String!) {
        delete_${collection}(docID: $docID) {
          _docID
        }
      }
    `;
    try {
      await this.graphql(mutation, { docID: docId });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/HTTP 404|not found/i.test(msg)) return;
      throw err;
    }
  }

  async deleteDeploymentDocuments(
    deploymentId: string
  ): Promise<{ anonDeleted: number; piiDeleted: number; consentDeleted: number; errors?: string[] }> {
    let anonDeleted = 0;
    let piiDeleted = 0;
    let consentDeleted = 0;
    const errors: string[] = [];
    try {
      const anonRows = await this.queryAnonRecords({ deploymentId });
      for (const row of anonRows) {
        if (!row._docID) continue;
        await this.deleteDocument("FtdpAnonRecord", row._docID);
        anonDeleted += 1;
      }
    } catch (err) {
      errors.push(`anon: ${this.redactError(err)}`);
    }
    try {
      const piiRows = await this.queryPiiVault(deploymentId);
      for (const row of piiRows) {
        if (!row._docID) continue;
        await this.deleteDocument("FtdpPiiVault", row._docID);
        piiDeleted += 1;
      }
    } catch (err) {
      errors.push(`pii: ${this.redactError(err)}`);
    }
    try {
      const consentRows = await this.queryConsentStates(deploymentId);
      for (const row of consentRows) {
        if (!row._docID) continue;
        await this.deleteDocument("FtdpConsentState", row._docID);
        consentDeleted += 1;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/HTTP 404|not found/i.test(msg)) {
        errors.push(`consent: ${this.redactError(err)}`);
      }
    }
    return errors.length > 0
      ? { anonDeleted, piiDeleted, consentDeleted, errors }
      : { anonDeleted, piiDeleted, consentDeleted };
  }
}
