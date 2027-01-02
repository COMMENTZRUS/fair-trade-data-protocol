import crypto from "crypto";
import fs from "fs";
import path from "path";
import { Worker } from "node:worker_threads";
import { ConsentMerkleTree, DataUnionRecord, DeploymentConfig, FtdpRecord, MarketOfferSummary } from "@ftdp/sdk";
import type { StoredComplianceConsent } from "./agentic/complianceProofs";
import { DomainVerificationRecord } from "./domains";
import {
  AnonQueryOptions,
  CommentQueryOptions,
  CommentThreadEntry,
  CommentThreadResult,
  createStorageBackend,
  DefraOutboxItem,
  DefraOutboxPayload,
  encodeCommentCursor,
  IterateAnonOptions,
  KarmaResult,
  MeteringTallyRow,
  parseCommentCursor,
  RatingThreadEntry,
  RecentAnonOptions,
  RecordWriteEntry,
  StorageBackend,
  StorageDriver,
} from "./storageBackend";

export type {
  AnonQueryOptions,
  CommentQueryOptions,
  CommentThreadResult,
  DefraOutboxItem,
  DefraOutboxPayload,
  IterateAnonOptions,
  KarmaResult,
  MeteringTallyRow,
  RecentAnonOptions,
  StorageDriver,
};

export interface OrganizationRecord {
  id: string;
  name: string;
  adminAddress: string;
  createdAt: number;
}

export interface StoredAnonRecord {
  meta: FtdpRecord["meta"];
  flags: string;
  anon: Record<string, unknown>;
}

export interface StoredPiiRecord {
  recordId: string;
  deploymentId: string;
  uidHash: string;
  pii: Record<string, unknown>;
  storedAt: number;
}

export interface NodeSnapshot {
  organizations: Record<string, OrganizationRecord>;
  deployments: Record<string, DeploymentConfig>;
  unions: Record<string, DataUnionRecord>;
  /** deploymentId => (uidHash => latest consent flags bitmask string) */
  userFlags: Record<string, Record<string, string>>;
  /** deploymentId => StoredAnonRecord[] */
  anonRecords: Record<string, StoredAnonRecord[]>;
  /** marketAddress (lowercase) => MarketOfferSummary[] */
  marketOffers: Record<string, MarketOfferSummary[]>;
  /** deploymentId => DNS TXT verified domain records */
  domains?: Record<string, DomainVerificationRecord[]>;
  /** deploymentId => SHA-256 hex digest of per-deployment ingestion write token (`x-ftdp-write-token`) */
  deploymentWriteTokens?: Record<string, string>;
  /** Persisted DefraDB Zanzibar ACP grants tracked by GrantExpirationReaper */
  acpGrants?: Record<string, import("./reaper").TrackedAcpGrant>;
  /** Persisted DualChainMeteringWorker digests to avoid duplicate relay after restart */
  meteringDigests?: { evm: Record<string, string>; solana: Record<string, string> };
  /** Agentic Data Economy state (x402, MCP keys, receipts, stewards, KYA, A2A RFDs, webhooks) */
  agentic?: Record<string, unknown>;
}

export interface PiiSnapshot {
  /** deploymentId => StoredPiiRecord[] (physically segregated from anonRecords) */
  piiRecords: Record<string, StoredPiiRecord[]>;
}

interface MerkleCacheEntry {
  tree: ConsentMerkleTree;
  dirty: boolean;
  lastBuiltAtMs: number;
  version: number;
  builtVersion: number;
  inFlightVersion?: number;
  rebuildTimer?: NodeJS.Timeout;
}

interface TargetThreadBucket {
  comments: CommentThreadEntry[];
  ratings: RatingThreadEntry[];
  ratingSum: number;
  voteScore: number;
}

interface KarmaBucket {
  commentCount: number;
  ratingCount: number;
  voteCount: number;
  deployments: Set<string>;
}

export interface AddRecordOptions {
  /** Legacy flag; keeps indexed `anon_records` intact and skips local `pii_records` duplication. */
  indexOnly?: boolean;
  /** When true (e.g. DefraDB owns `FtdpPiiVault` and `FTDP_LOCAL_PII_CACHE!=true`), skip persisting `pii_records` locally. */
  skipLocalPii?: boolean;
  /** Optional encrypted-only DefraDB outbox payload (keyed by recordId for batches) enqueued atomically with writes. */
  defraOutboxPayload?: DefraOutboxPayload;
  defraOutboxPayloads?: Map<string, DefraOutboxPayload>;
  /** Precomputed zero-PII firewall status stored in indexed `pii_clean` column for incremental metering. */
  piiClean?: boolean;
  /** Per-record precomputed zero-PII status for batch inserts (avoids rescanning inside DB transaction). */
  piiCleanByRecordId?: Map<string, boolean>;
}

export interface BatchInsertResult {
  added: number;
  duplicate: number;
  results: Array<{ recordId: string; status: "accepted" | "duplicate" }>;
}

export interface MerkleSummary {
  root: string;
  leafCount: number;
  stale: boolean;
}

export interface FtdpStoreOptions {
  env?: NodeJS.ProcessEnv;
  merkleCoalesceMs?: number;
  merkleCoalesceThreshold?: number;
  merkleWorkerThreshold?: number;
}

const MAX_RECENT_ID_CACHE = 50_000;

export class FtdpStore {
  public state: NodeSnapshot;
  public piiVault: PiiSnapshot;
  private readonly dataDir?: string;
  private readonly backend: StorageBackend | null;
  private readonly recordIdIndex = new Map<string, Set<string>>();
  private readonly recentRecordIds = new Map<string, true>();
  private readonly merkleCache = new Map<string, MerkleCacheEntry>();
  private readonly merkleWaiters = new Map<string, Array<() => void>>();
  private readonly commentsByTarget = new Map<string, TargetThreadBucket>();
  private readonly karmaByUid = new Map<string, KarmaBucket>();
  private readonly merkleCoalesceMs: number;
  private readonly merkleCoalesceThreshold: number;
  private readonly merkleWorkerThreshold: number;
  private readonly maxMerkleCacheEntries: number;
  private merkleWorker: Worker | null = null;
  private merkleWorkerDisabled = false;
  private merkleJobSeq = 0;
  private piiDirty = false;
  private readonly memDefraOutbox = new Map<string, DefraOutboxItem>();
  public migratedFromLegacy = false;

  constructor(dataDir?: string, options?: FtdpStoreOptions) {
    const env = options?.env ?? process.env;
    this.dataDir = dataDir;
    this.merkleCoalesceMs =
      options?.merkleCoalesceMs ?? Math.max(0, Number(env.FTDP_MERKLE_COALESCE_MS ?? 250));
    this.merkleCoalesceThreshold =
      options?.merkleCoalesceThreshold ?? Math.max(1, Number(env.FTDP_MERKLE_COALESCE_THRESHOLD ?? 500));
    this.merkleWorkerThreshold =
      options?.merkleWorkerThreshold ?? Math.max(1, Number(env.FTDP_MERKLE_WORKER_THRESHOLD ?? 10_000));
    this.maxMerkleCacheEntries = Math.max(16, Number(env.FTDP_MERKLE_CACHE_MAX ?? 512));

    this.state = {
      organizations: {},
      deployments: {},
      unions: {},
      userFlags: {},
      anonRecords: {},
      marketOffers: {},
      domains: {},
    };
    this.piiVault = { piiRecords: {} };
    this.backend = createStorageBackend(this.dataDir, env);

    if (this.backend) {
      const loaded = this.backend.loadSync(this.state, this.piiVault);
      this.migratedFromLegacy = loaded.migratedFromLegacy;
      this.rebuildInMemoryIndexes();
    }
  }

  public getStorageDriver(): StorageDriver {
    return this.backend?.driver ?? "memory";
  }

  /** True when anon_records and pii_records live strictly in SQL (SQLite / Postgres / DefraDB) with zero V8 RAM mirror. */
  public usesSqlBackedRecords(): boolean {
    return Boolean(this.backend?.zeroRamRecords);
  }

  private rememberRecentRecordId(deploymentId: string, recordId: string): void {
    const key = `${deploymentId}|${recordId}`;
    if (this.recentRecordIds.has(key)) {
      this.recentRecordIds.delete(key);
    } else if (this.recentRecordIds.size >= MAX_RECENT_ID_CACHE) {
      const oldest = this.recentRecordIds.keys().next().value;
      if (oldest !== undefined) this.recentRecordIds.delete(oldest);
    }
    this.recentRecordIds.set(key, true);
  }

  private forgetDeploymentRecentIds(deploymentId: string): void {
    const prefix = `${deploymentId}|`;
    for (const key of this.recentRecordIds.keys()) {
      if (key.startsWith(prefix)) this.recentRecordIds.delete(key);
    }
  }

  /** Must be awaited before `server.listen()` when `FTDP_STORAGE_DRIVER=postgres` (no-op for SQLite/file/memory). */
  public async initAsync(): Promise<void> {
    if (this.backend?.initAsync) {
      const loaded = await this.backend.initAsync(this.state, this.piiVault);
      this.migratedFromLegacy = loaded.migratedFromLegacy;
      this.rebuildInMemoryIndexes();
    }
  }

  public async flush(): Promise<void> {
    if (this.backend) {
      await this.backend.flush();
    }
  }

  /** Awaits backend durability ONLY for async write-queue drivers (e.g., Postgres); no-op for sync SQLite/file/memory.
   * When `this.backend.getLastWritePromise` is available, awaits only this caller's last queued op
   * so concurrent requests never leak or steal each other's errors. */
  public async flushIfAsync(): Promise<void> {
    if (!this.backend?.hasAsyncWrites) return;
    const lastOp = this.backend.getLastWritePromise?.();
    if (lastOp) {
      await lastOp;
      return;
    }
    await this.backend.flush();
  }

  /** Refreshes `userFlags` from the backing Postgres database (multi-replica invalidation helper). */
  public async refreshUserFlagsAsync(): Promise<boolean> {
    if (!this.backend?.refreshUserFlagsAsync) return false;
    const nextFlags = await this.backend.refreshUserFlagsAsync();
    this.state.userFlags = nextFlags;
    for (const depId of this.merkleCache.keys()) {
      this.invalidateMerkleCache(depId);
    }
    return true;
  }

  public isStorageHealthy(): boolean {
    return this.backend?.isHealthy ? this.backend.isHealthy() : true;
  }

  public async pingStorage(): Promise<boolean> {
    return this.backend?.ping ? this.backend.ping() : true;
  }

  public close(): void {
    for (const entry of this.merkleCache.values()) {
      if (entry.rebuildTimer) {
        clearTimeout(entry.rebuildTimer);
        entry.rebuildTimer = undefined;
      }
    }
    if (this.merkleWorker) {
      void this.merkleWorker.terminate().catch(() => {});
      this.merkleWorker = null;
    }
    this.backend?.close();
  }

  private rebuildInMemoryIndexes(): void {
    this.recordIdIndex.clear();
    this.recentRecordIds.clear();
    this.commentsByTarget.clear();
    this.karmaByUid.clear();
    this.merkleCache.clear();
    if (this.usesSqlBackedRecords()) return;
    for (const [depId, recs] of Object.entries(this.state.anonRecords || {})) {
      const idSet = new Set<string>();
      for (const rec of recs || []) {
        idSet.add(rec.meta.recordId);
        this.indexCommentRecord(depId, rec);
      }
      this.recordIdIndex.set(depId, idSet);
    }
  }

  private indexCommentRecord(depId: string, rec: StoredAnonRecord): void {
    const anon = rec.anon;
    if (!anon) return;
    const kind = anon.kind;
    if (kind !== "comment" && kind !== "rating" && kind !== "vote") return;

    const uidLower = rec.meta.uidHash.toLowerCase();
    let kBucket = this.karmaByUid.get(uidLower);
    if (!kBucket) {
      kBucket = { commentCount: 0, ratingCount: 0, voteCount: 0, deployments: new Set<string>() };
      this.karmaByUid.set(uidLower, kBucket);
    }
    kBucket.deployments.add(depId);
    if (kind === "comment") kBucket.commentCount += 1;
    else if (kind === "rating") kBucket.ratingCount += 1;
    else if (kind === "vote") kBucket.voteCount += 1;

    const targetUri = typeof anon.targetUri === "string" ? anon.targetUri : null;
    if (!targetUri) return;

    let tBucket = this.commentsByTarget.get(targetUri);
    if (!tBucket) {
      tBucket = { comments: [], ratings: [], ratingSum: 0, voteScore: 0 };
      this.commentsByTarget.set(targetUri, tBucket);
    }
    if (kind === "comment" && typeof anon.body === "string") {
      tBucket.comments.push({
        recordId: rec.meta.recordId,
        deploymentId: rec.meta.deploymentId,
        uidHash: rec.meta.uidHash,
        parentId: typeof anon.parentId === "string" ? anon.parentId : undefined,
        body: anon.body,
        timestamp: rec.meta.timestamp,
      });
    } else if (kind === "rating" && typeof anon.score === "number") {
      tBucket.ratings.push({
        recordId: rec.meta.recordId,
        deploymentId: rec.meta.deploymentId,
        uidHash: rec.meta.uidHash,
        score: anon.score,
        maxScore: typeof anon.maxScore === "number" ? anon.maxScore : 5,
        review: typeof anon.review === "string" ? anon.review : undefined,
        timestamp: rec.meta.timestamp,
      });
      tBucket.ratingSum += anon.score;
    } else if (kind === "vote" && (anon.direction === 1 || anon.direction === -1)) {
      tBucket.voteScore += anon.direction;
    }
  }

  private getOrCreateRecordIdSet(deploymentId: string): Set<string> {
    let set = this.recordIdIndex.get(deploymentId);
    if (!set) {
      set = new Set<string>();
      const existing = this.state.anonRecords[deploymentId];
      if (existing) {
        for (const r of existing) set.add(r.meta.recordId);
      }
      this.recordIdIndex.set(deploymentId, set);
    }
    return set;
  }

  public registerRecordId(deploymentId: string, recordId: string): void {
    if (this.usesSqlBackedRecords()) {
      this.rememberRecentRecordId(deploymentId, recordId);
      return;
    }
    this.getOrCreateRecordIdSet(deploymentId).add(recordId);
  }

  persist(opts?: { piiDirty?: boolean; forceDirSync?: boolean }) {
    if (!this.backend) return;
    const writePii = opts?.piiDirty ?? this.piiDirty;
    this.backend.persistControlPlane(this.state, this.piiVault, {
      piiDirty: writePii,
      forceDirSync: opts?.forceDirSync,
    });
    if (writePii) this.piiDirty = false;
  }

  saveOrganization(org: OrganizationRecord): void {
    this.state.organizations[org.id] = org;
    if (this.backend?.saveOrganization) {
      this.backend.saveOrganization(org);
    } else {
      this.persist({ piiDirty: false });
    }
  }

  saveDeployment(dep: DeploymentConfig): void {
    this.state.deployments[dep.id] = dep;
    if (this.backend?.saveDeployment) {
      this.backend.saveDeployment(dep);
    } else {
      this.persist({ piiDirty: false });
    }
  }

  saveUnion(union: DataUnionRecord): void {
    this.state.unions[union.id] = union;
    if (this.backend?.saveUnion) {
      this.backend.saveUnion(union);
    } else {
      this.persist({ piiDirty: false });
    }
  }

  saveAgentic(): void {
    if (this.backend?.saveKvMeta && this.state.agentic !== undefined) {
      this.backend.saveKvMeta("agentic", this.state.agentic);
    } else {
      this.persist({ piiDirty: false });
    }
  }

  setDeploymentWriteToken(deploymentId: string, writeTokenHash: string): void {
    if (!this.state.deploymentWriteTokens) this.state.deploymentWriteTokens = {};
    this.state.deploymentWriteTokens[deploymentId] = writeTokenHash.trim().toLowerCase();
  }

  getDeploymentWriteTokenHash(deploymentId: string): string | undefined {
    const stored = this.state.deploymentWriteTokens?.[deploymentId];
    if (stored && typeof stored === "string") return stored;
    const dep = this.state.deployments[deploymentId] as (DeploymentConfig & { writeTokenHash?: string }) | undefined;
    return typeof dep?.writeTokenHash === "string" && dep.writeTokenHash.trim()
      ? dep.writeTokenHash.trim().toLowerCase()
      : undefined;
  }

  verifyDeploymentWriteToken(deploymentId: string, candidateToken: string | undefined): boolean {
    if (!candidateToken || typeof candidateToken !== "string") return false;
    const trimmed = candidateToken.trim();
    if (!trimmed) return false;
    const expectedHash = this.getDeploymentWriteTokenHash(deploymentId);
    if (!expectedHash) return false;
    const candidateHash = crypto.createHash("sha256").update(trimmed, "utf8").digest("hex");
    const a = crypto.createHash("sha256").update(candidateHash, "utf8").digest();
    const b = crypto.createHash("sha256").update(expectedHash, "utf8").digest();
    return crypto.timingSafeEqual(a, b);
  }

  hasRecordId(deploymentId: string, recordId: string): boolean {
    if (this.usesSqlBackedRecords()) {
      if (this.recentRecordIds.has(`${deploymentId}|${recordId}`)) return true;
      const sqlHas = this.backend?.hasRecordId?.(deploymentId, recordId);
      if (sqlHas !== null && sqlHas !== undefined) {
        if (sqlHas) this.rememberRecentRecordId(deploymentId, recordId);
        return sqlHas;
      }
      return false;
    }
    const set = this.recordIdIndex.get(deploymentId);
    if (set) return set.has(recordId);
    const recs = this.state.anonRecords[deploymentId];
    if (!recs || recs.length === 0) return false;
    return this.getOrCreateRecordIdSet(deploymentId).has(recordId);
  }

  async hasRecordIdAsync(deploymentId: string, recordId: string): Promise<boolean> {
    if (this.usesSqlBackedRecords()) {
      if (this.recentRecordIds.has(`${deploymentId}|${recordId}`)) return true;
      if (this.backend?.hasRecordIdAsync) {
        const exists = await this.backend.hasRecordIdAsync(deploymentId, recordId);
        if (exists) this.rememberRecentRecordId(deploymentId, recordId);
        return exists;
      }
      return this.hasRecordId(deploymentId, recordId);
    }
    return this.hasRecordId(deploymentId, recordId);
  }

  getRecordCount(deploymentId: string): number {
    if (this.usesSqlBackedRecords()) {
      const sqlCount = this.backend?.getRecordCount?.(deploymentId);
      return sqlCount ?? 0;
    }
    const cachedArr = this.state.anonRecords[deploymentId];
    return cachedArr ? cachedArr.length : 0;
  }

  async getRecordCountAsync(deploymentId: string): Promise<number> {
    if (this.usesSqlBackedRecords() && this.backend?.getRecordCountAsync) {
      return this.backend.getRecordCountAsync(deploymentId);
    }
    return this.getRecordCount(deploymentId);
  }

  getPiiCount(deploymentId: string): number {
    if (this.usesSqlBackedRecords()) {
      const sqlCount = this.backend?.getPiiCount?.(deploymentId);
      return sqlCount ?? 0;
    }
    return this.piiVault.piiRecords[deploymentId]?.length ?? 0;
  }

  async getPiiCountAsync(deploymentId: string): Promise<number> {
    if (this.usesSqlBackedRecords() && this.backend?.getPiiCountAsync) {
      return this.backend.getPiiCountAsync(deploymentId);
    }
    return this.getPiiCount(deploymentId);
  }

  getRecentAnonRecords(deploymentId: string, opts: RecentAnonOptions): StoredAnonRecord[] {
    if (this.usesSqlBackedRecords()) {
      return this.backend?.getRecentAnonRecords?.(deploymentId, opts) ?? [];
    }
    const recs = this.state.anonRecords[deploymentId] || [];
    const dataIdLower = opts.dataId?.toLowerCase();
    const filtered = recs.filter((rec) => {
      if (dataIdLower && (rec.meta.dataId || "").toLowerCase() !== dataIdLower) return false;
      if (opts.sinceTimestamp !== undefined && rec.meta.timestamp < opts.sinceTimestamp) return false;
      return true;
    });
    return filtered
      .slice()
      .sort((a, b) => b.meta.timestamp - a.meta.timestamp || (a.meta.recordId < b.meta.recordId ? 1 : -1))
      .slice(0, Math.max(1, opts.limit));
  }

  async getRecentAnonRecordsAsync(deploymentId: string, opts: RecentAnonOptions): Promise<StoredAnonRecord[]> {
    if (this.usesSqlBackedRecords() && this.backend?.getRecentAnonRecordsAsync) {
      return this.backend.getRecentAnonRecordsAsync(deploymentId, opts);
    }
    return this.getRecentAnonRecords(deploymentId, opts);
  }

  getLatestTimestamp(deploymentId: string): number {
    const latest = this.getRecentAnonRecords(deploymentId, { limit: 1 });
    return latest.length > 0 ? Number(latest[0].meta.timestamp || 0) : 0;
  }

  getAnonRecordsByUid(deploymentId: string, uidHash: string, opts?: { limit?: number }): StoredAnonRecord[] {
    if (this.usesSqlBackedRecords()) {
      return this.backend?.getAnonRecordsByUid?.(deploymentId, uidHash, opts) ?? [];
    }
    const uidLower = uidHash.toLowerCase();
    const limit = Math.max(1, opts?.limit ?? 1000);
    return (this.state.anonRecords[deploymentId] || [])
      .filter((r) => r.meta.uidHash.toLowerCase() === uidLower)
      .slice()
      .sort((a, b) => b.meta.timestamp - a.meta.timestamp)
      .slice(0, limit);
  }

  async getAnonRecordsByUidAsync(
    deploymentId: string,
    uidHash: string,
    opts?: { limit?: number }
  ): Promise<StoredAnonRecord[]> {
    if (this.usesSqlBackedRecords() && this.backend?.getAnonRecordsByUidAsync) {
      return this.backend.getAnonRecordsByUidAsync(deploymentId, uidHash, opts);
    }
    return this.getAnonRecordsByUid(deploymentId, uidHash, opts);
  }

  getPiiRecordsByUid(deploymentId: string, uidHash: string): StoredPiiRecord[] {
    if (this.usesSqlBackedRecords()) {
      return this.backend?.getPiiRecordsByUid?.(deploymentId, uidHash) ?? [];
    }
    const uidLower = uidHash.toLowerCase();
    return (this.piiVault.piiRecords[deploymentId] || []).filter(
      (r) => r.uidHash.toLowerCase() === uidLower
    );
  }

  async getPiiRecordsByUidAsync(deploymentId: string, uidHash: string): Promise<StoredPiiRecord[]> {
    if (this.usesSqlBackedRecords() && this.backend?.getPiiRecordsByUidAsync) {
      return this.backend.getPiiRecordsByUidAsync(deploymentId, uidHash);
    }
    return this.getPiiRecordsByUid(deploymentId, uidHash);
  }

  getPiiByRecordIds(deploymentId: string, recordIds: string[]): Map<string, StoredPiiRecord> {
    if (this.usesSqlBackedRecords()) {
      return this.backend?.getPiiByRecordIds?.(deploymentId, recordIds) ?? new Map<string, StoredPiiRecord>();
    }
    const wanted = new Set(recordIds);
    const out = new Map<string, StoredPiiRecord>();
    for (const p of this.piiVault.piiRecords[deploymentId] || []) {
      if (wanted.has(p.recordId)) out.set(p.recordId, p);
    }
    return out;
  }

  async getPiiByRecordIdsAsync(deploymentId: string, recordIds: string[]): Promise<Map<string, StoredPiiRecord>> {
    if (this.usesSqlBackedRecords() && this.backend?.getPiiByRecordIdsAsync) {
      return this.backend.getPiiByRecordIdsAsync(deploymentId, recordIds);
    }
    return this.getPiiByRecordIds(deploymentId, recordIds);
  }

  *iterateAnonRecords(deploymentId: string, opts?: IterateAnonOptions): Iterable<StoredAnonRecord[]> {
    if (this.usesSqlBackedRecords() && this.backend?.iterateAnonRecords) {
      yield* this.backend.iterateAnonRecords(deploymentId, opts);
      return;
    }
    const recs = this.state.anonRecords[deploymentId] || [];
    const batchSize = Math.max(100, Math.min(5000, Math.floor(opts?.batchSize ?? 1000)));
    const filtered =
      opts?.sinceTimestamp !== undefined
        ? recs.filter((r) => r.meta.timestamp >= opts.sinceTimestamp!)
        : recs;
    for (let i = 0; i < filtered.length; i += batchSize) {
      yield filtered.slice(i, i + batchSize);
    }
  }

  async *iterateAnonRecordsAsync(
    deploymentId: string,
    opts?: IterateAnonOptions
  ): AsyncIterable<StoredAnonRecord[]> {
    if (this.usesSqlBackedRecords() && this.backend?.iterateAnonRecordsAsync) {
      yield* this.backend.iterateAnonRecordsAsync(deploymentId, opts);
      return;
    }
    for (const chunk of this.iterateAnonRecords(deploymentId, opts)) {
      yield chunk;
    }
  }

  queryMeteringTallies(deploymentId: string): MeteringTallyRow[] | null {
    if (this.usesSqlBackedRecords() && this.backend?.queryMeteringTallies) {
      return this.backend.queryMeteringTallies(deploymentId);
    }
    return null;
  }

  async queryMeteringTalliesAsync(deploymentId: string): Promise<MeteringTallyRow[] | null> {
    if (this.usesSqlBackedRecords() && this.backend?.queryMeteringTalliesAsync) {
      return this.backend.queryMeteringTalliesAsync(deploymentId);
    }
    return this.queryMeteringTallies(deploymentId);
  }

  /**
   * True when `compliance_consents` is backed by an indexed SQL table (SQLite or Postgres),
   * keeping `kv_meta.agentic` tiny and removing the legacy 10k global in-memory cap.
   */
  public usesSqlComplianceConsents(): boolean {
    return Boolean(this.backend && (this.backend.driver === "sqlite" || this.backend.driver === "postgres"));
  }

  upsertComplianceConsent(rec: StoredComplianceConsent): void {
    if (this.usesSqlComplianceConsents() && this.backend?.upsertComplianceConsent) {
      this.backend.upsertComplianceConsent(rec);
      return;
    }
    const ag = (this.state.agentic || (this.state.agentic = {})) as Record<string, unknown>;
    const map = (ag.complianceConsents || (ag.complianceConsents = {})) as Record<string, StoredComplianceConsent>;
    map[rec.consentId] = rec;
  }

  async upsertComplianceConsentAsync(rec: StoredComplianceConsent): Promise<void> {
    if (this.usesSqlComplianceConsents() && this.backend?.upsertComplianceConsentAsync) {
      await this.backend.upsertComplianceConsentAsync(rec);
      return;
    }
    this.upsertComplianceConsent(rec);
  }

  listComplianceConsentsByDeployment(deploymentId: string): StoredComplianceConsent[] {
    if (this.usesSqlComplianceConsents() && this.backend?.listComplianceConsentsByDeployment) {
      return this.backend.listComplianceConsentsByDeployment(deploymentId);
    }
    const ag = (this.state.agentic || {}) as Record<string, unknown>;
    const map = (ag.complianceConsents || {}) as Record<string, StoredComplianceConsent>;
    return Object.values(map).filter((c) => c && c.deploymentId === deploymentId);
  }

  async listComplianceConsentsByDeploymentAsync(deploymentId: string): Promise<StoredComplianceConsent[]> {
    if (this.usesSqlComplianceConsents() && this.backend?.listComplianceConsentsByDeploymentAsync) {
      return this.backend.listComplianceConsentsByDeploymentAsync(deploymentId);
    }
    return this.listComplianceConsentsByDeployment(deploymentId);
  }

  listComplianceConsentsByDeploymentAndSubject(
    deploymentId: string,
    subjectHash: string
  ): StoredComplianceConsent[] {
    const sh = subjectHash.trim().toLowerCase();
    if (this.usesSqlComplianceConsents() && this.backend?.listComplianceConsentsByDeploymentAndSubject) {
      return this.backend.listComplianceConsentsByDeploymentAndSubject(deploymentId, sh);
    }
    const ag = (this.state.agentic || {}) as Record<string, unknown>;
    const map = (ag.complianceConsents || {}) as Record<string, StoredComplianceConsent>;
    return Object.values(map).filter((c) => c && c.deploymentId === deploymentId && c.subjectHash.toLowerCase() === sh);
  }

  async listComplianceConsentsByDeploymentAndSubjectAsync(
    deploymentId: string,
    subjectHash: string
  ): Promise<StoredComplianceConsent[]> {
    const sh = subjectHash.trim().toLowerCase();
    if (this.usesSqlComplianceConsents() && this.backend?.listComplianceConsentsByDeploymentAndSubjectAsync) {
      return this.backend.listComplianceConsentsByDeploymentAndSubjectAsync(deploymentId, sh);
    }
    return this.listComplianceConsentsByDeploymentAndSubject(deploymentId, sh);
  }

  listComplianceConsentsBySubjectHashes(subjectHashes: string[]): StoredComplianceConsent[] {
    const clean = new Set(subjectHashes.map((h) => String(h || "").trim().toLowerCase()).filter(Boolean));
    if (clean.size === 0) return [];
    if (this.usesSqlComplianceConsents() && this.backend?.listComplianceConsentsBySubjectHashes) {
      return this.backend.listComplianceConsentsBySubjectHashes(Array.from(clean));
    }
    const ag = (this.state.agentic || {}) as Record<string, unknown>;
    const map = (ag.complianceConsents || {}) as Record<string, StoredComplianceConsent>;
    return Object.values(map).filter((c) => c && clean.has(c.subjectHash.toLowerCase()));
  }

  async listComplianceConsentsBySubjectHashesAsync(subjectHashes: string[]): Promise<StoredComplianceConsent[]> {
    const clean = Array.from(
      new Set(subjectHashes.map((h) => String(h || "").trim().toLowerCase()).filter(Boolean))
    );
    if (clean.length === 0) return [];
    if (this.usesSqlComplianceConsents() && this.backend?.listComplianceConsentsBySubjectHashesAsync) {
      return this.backend.listComplianceConsentsBySubjectHashesAsync(clean);
    }
    return this.listComplianceConsentsBySubjectHashes(clean);
  }

  findComplianceConsentByProofHash(proofOrId: string): StoredComplianceConsent | null {
    const raw = String(proofOrId || "").trim();
    if (!raw) return null;
    if (this.usesSqlComplianceConsents() && this.backend?.findComplianceConsentByProofHash) {
      return this.backend.findComplianceConsentByProofHash(raw);
    }
    const lower = raw.toLowerCase();
    const ag = (this.state.agentic || {}) as Record<string, unknown>;
    const map = (ag.complianceConsents || {}) as Record<string, StoredComplianceConsent>;
    return (
      Object.values(map).find(
        (c) => c && !c.isTombstone && (c.consentProofHash.toLowerCase() === lower || c.consentId === raw)
      ) || null
    );
  }

  async findComplianceConsentByProofHashAsync(proofOrId: string): Promise<StoredComplianceConsent | null> {
    const raw = String(proofOrId || "").trim();
    if (!raw) return null;
    if (this.usesSqlComplianceConsents() && this.backend?.findComplianceConsentByProofHashAsync) {
      return this.backend.findComplianceConsentByProofHashAsync(raw);
    }
    return this.findComplianceConsentByProofHash(raw);
  }

  countActiveComplianceConsents(): number {
    if (this.usesSqlComplianceConsents() && this.backend?.countActiveComplianceConsents) {
      return this.backend.countActiveComplianceConsents();
    }
    const ag = (this.state.agentic || {}) as Record<string, unknown>;
    const map = (ag.complianceConsents || {}) as Record<string, StoredComplianceConsent>;
    return Object.values(map).filter((c) => c && c.status === "active" && !c.isTombstone).length;
  }

  async countActiveComplianceConsentsAsync(): Promise<number> {
    if (this.usesSqlComplianceConsents() && this.backend?.countActiveComplianceConsentsAsync) {
      return this.backend.countActiveComplianceConsentsAsync();
    }
    return this.countActiveComplianceConsents();
  }

  async pruneRevokedComplianceConsentsBeforeAsync(cutoffSec: number, limit = 1000): Promise<number> {
    if (this.usesSqlComplianceConsents() && this.backend?.pruneRevokedComplianceConsentsBeforeAsync) {
      return this.backend.pruneRevokedComplianceConsentsBeforeAsync(cutoffSec, limit);
    }
    const ag = (this.state.agentic || {}) as Record<string, unknown>;
    const map = ag.complianceConsents as Record<string, StoredComplianceConsent> | undefined;
    if (!map) return 0;
    let removed = 0;
    for (const [k, c] of Object.entries(map)) {
      if (removed >= limit) break;
      const ts = c?.revokedAt ?? c?.consentTimestampSec ?? 0;
      if (c && c.status === "revoked" && ts < cutoffSec) {
        delete map[k];
        removed += 1;
      }
    }
    return removed;
  }

  queryAnonCandidates(params: AnonQueryOptions): StoredAnonRecord[] {
    if (this.usesSqlBackedRecords()) {
      return this.backend?.queryAnonCandidates?.(params) ?? [];
    }
    const recs = this.state.anonRecords[params.deploymentId] || [];
    const dataIdLower = params.dataId?.toLowerCase();
    const cursor = parseCommentCursor(params.cursor);
    let out: StoredAnonRecord[];
    if (!params.dataId && params.sinceTimestamp === undefined && !cursor) {
      out = recs;
    } else {
      out = [];
      for (const rec of recs) {
        if (dataIdLower && (rec.meta.dataId || "").toLowerCase() !== dataIdLower) continue;
        if (params.sinceTimestamp !== undefined && rec.meta.timestamp < params.sinceTimestamp) continue;
        if (
          cursor &&
          !(rec.meta.timestamp > cursor.timestamp || (rec.meta.timestamp === cursor.timestamp && rec.meta.recordId > cursor.recordId))
        ) {
          continue;
        }
        out.push(rec);
      }
    }
    if (typeof params.limit === "number" && Number.isFinite(params.limit) && params.limit > 0) {
      return out.slice(0, Math.floor(params.limit));
    }
    return out;
  }

  async queryAnonCandidatesAsync(params: AnonQueryOptions): Promise<StoredAnonRecord[]> {
    if (this.usesSqlBackedRecords() && this.backend?.queryAnonCandidatesAsync) {
      return this.backend.queryAnonCandidatesAsync(params);
    }
    return this.queryAnonCandidates(params);
  }

  invalidateMerkleCache(deploymentId: string): void {
    const cached = this.merkleCache.get(deploymentId);
    if (cached) {
      cached.dirty = true;
      cached.version += 1;
    }
  }

  setUserFlags(deploymentId: string, uidHash: string, flags: string): boolean {
    if (!this.state.userFlags[deploymentId]) this.state.userFlags[deploymentId] = {};
    const uidLower = uidHash.toLowerCase();
    const prev = this.state.userFlags[deploymentId][uidLower];
    if (prev === flags) return false;
    this.state.userFlags[deploymentId][uidLower] = flags;
    this.invalidateMerkleCache(deploymentId);
    this.backend?.setUserFlag(deploymentId, uidLower, flags);
    return true;
  }

  private touchMerkleCache(deploymentId: string, entry: MerkleCacheEntry): void {
    // Re-insert to maintain LRU ordering in JS Map
    if (this.merkleCache.has(deploymentId)) {
      this.merkleCache.delete(deploymentId);
    } else if (this.merkleCache.size >= this.maxMerkleCacheEntries) {
      const oldestKey = this.merkleCache.keys().next().value;
      if (oldestKey !== undefined) {
        const oldest = this.merkleCache.get(oldestKey);
        if (oldest?.rebuildTimer) clearTimeout(oldest.rebuildTimer);
        this.merkleCache.delete(oldestKey);
      }
    }
    this.merkleCache.set(deploymentId, entry);
  }

  private ensureMerkleWorker(): Worker | null {
    if (this.merkleWorkerDisabled) return null;
    if (this.merkleWorker) return this.merkleWorker;
    const workerPath = path.join(__dirname, "merkleWorker.js");
    if (!fs.existsSync(workerPath)) {
      this.merkleWorkerDisabled = true;
      return null;
    }
    try {
      const worker = new Worker(workerPath);
      worker.on("message", (msg: {
        ok: boolean;
        jobId: number;
        deploymentId: string;
        entries?: Array<[string, string]>;
        leaves?: string[];
        layers?: string[][];
        root?: string;
        error?: string;
      }) => {
        const entry = this.merkleCache.get(msg.deploymentId);
        if (!entry) {
          this.resolveMerkleWaiters(msg.deploymentId);
          return;
        }
        const completedVersion = entry.inFlightVersion ?? 0;
        entry.inFlightVersion = undefined;
        if (msg.ok && msg.entries && msg.leaves && msg.layers && msg.root && completedVersion >= entry.builtVersion) {
          entry.tree = ConsentMerkleTree.fromPrebuilt({
            entries: msg.entries.map(([uidHash, flags]) => ({ uidHash, flags: BigInt(flags) })),
            leaves: msg.leaves,
            layers: msg.layers,
            root: msg.root,
          });
          entry.builtVersion = completedVersion;
          entry.lastBuiltAtMs = Date.now();
          if (completedVersion === entry.version) {
            entry.dirty = false;
          } else {
            // Newer flag mutations arrived during the worker run — schedule follow-up rebuild off-thread
            this.dispatchMerkleWorker(msg.deploymentId, entry);
          }
        }
        if (!entry.inFlightVersion) {
          this.resolveMerkleWaiters(msg.deploymentId);
        }
      });
      worker.on("error", () => {
        this.merkleWorkerDisabled = true;
        this.merkleWorker = null;
        for (const depId of Array.from(this.merkleWaiters.keys())) {
          this.resolveMerkleWaiters(depId);
        }
      });
      worker.on("exit", () => {
        if (this.merkleWorker === worker) this.merkleWorker = null;
        for (const entry of this.merkleCache.values()) {
          if (entry.inFlightVersion !== undefined) {
            entry.inFlightVersion = undefined;
          }
        }
        for (const depId of Array.from(this.merkleWaiters.keys())) {
          this.resolveMerkleWaiters(depId);
        }
      });
      // Unref AFTER attaching "message" listener (Node.js re-refs the MessagePort on listener registration)
      worker.unref?.();
      this.merkleWorker = worker;
      return worker;
    } catch {
      this.merkleWorkerDisabled = true;
      return null;
    }
  }

  private resolveMerkleWaiters(deploymentId: string): void {
    const waiters = this.merkleWaiters.get(deploymentId);
    if (!waiters || waiters.length === 0) return;
    this.merkleWaiters.delete(deploymentId);
    for (const w of waiters) w();
  }

  private dispatchMerkleWorker(deploymentId: string, entry: MerkleCacheEntry): boolean {
    const worker = this.ensureMerkleWorker();
    if (!worker) return false;
    if (entry.inFlightVersion !== undefined) return true;
    const version = entry.version;
    entry.inFlightVersion = version;
    const entries = Object.entries(this.state.userFlags[deploymentId] || {});
    const jobId = ++this.merkleJobSeq;
    worker.postMessage({ jobId, deploymentId, entries });
    return true;
  }

  public async waitForMerkleIdle(deploymentId?: string): Promise<void> {
    if (deploymentId) {
      const entry = this.merkleCache.get(deploymentId);
      if (!entry || entry.inFlightVersion === undefined) return;
      await new Promise<void>((resolve) => {
        const list = this.merkleWaiters.get(deploymentId) || [];
        list.push(resolve);
        this.merkleWaiters.set(deploymentId, list);
      });
      return;
    }
    const deps = Array.from(this.merkleCache.entries())
      .filter(([, e]) => e.inFlightVersion !== undefined)
      .map(([d]) => d);
    await Promise.all(deps.map((d) => this.waitForMerkleIdle(d)));
  }

  private buildFreshTree(deploymentId: string): ConsentMerkleTree {
    const map = this.state.userFlags[deploymentId] || {};
    const entries = Object.entries(map).map(([uidHash, flags]) => ({
      uidHash,
      flags: BigInt(flags),
    }));
    const tree = new ConsentMerkleTree(entries);
    const prev = this.merkleCache.get(deploymentId);
    if (prev?.rebuildTimer) {
      clearTimeout(prev.rebuildTimer);
    }
    const version = prev?.version ?? 1;
    this.touchMerkleCache(deploymentId, {
      tree,
      dirty: false,
      lastBuiltAtMs: Date.now(),
      version,
      builtVersion: version,
    });
    return tree;
  }

  buildConsentTree(deploymentId: string): ConsentMerkleTree {
    const cached = this.merkleCache.get(deploymentId);
    if (cached && !cached.dirty) {
      this.touchMerkleCache(deploymentId, cached);
      return cached.tree;
    }
    return this.buildFreshTree(deploymentId);
  }

  /**
   * Returns a cached ConsentMerkleTree, reusing a slightly stale tree within `merkleCoalesceMs`
   * on large deployments (`>= merkleCoalesceThreshold`) and offloading rebuilds of `>= merkleWorkerThreshold`
   * unique users onto a background `worker_threads` worker so `/health` never stalls.
   */
  getConsentTree(deploymentId: string, opts?: { forceFresh?: boolean }): { tree: ConsentMerkleTree; stale: boolean } {
    const cached = this.merkleCache.get(deploymentId);
    if (cached && !cached.dirty) {
      this.touchMerkleCache(deploymentId, cached);
      return { tree: cached.tree, stale: false };
    }
    const userCount = cached ? Math.max(cached.tree.leaves.length, Object.keys(this.state.userFlags[deploymentId] || {}).length) : Object.keys(this.state.userFlags[deploymentId] || {}).length;
    if (!opts?.forceFresh && cached && cached.dirty && userCount >= this.merkleWorkerThreshold) {
      if (this.dispatchMerkleWorker(deploymentId, cached)) {
        this.touchMerkleCache(deploymentId, cached);
        return { tree: cached.tree, stale: true };
      }
    }
    if (
      !opts?.forceFresh &&
      cached &&
      cached.dirty &&
      this.merkleCoalesceMs > 0 &&
      cached.tree.leaves.length >= this.merkleCoalesceThreshold &&
      Date.now() - cached.lastBuiltAtMs < this.merkleCoalesceMs
    ) {
      if (!cached.rebuildTimer) {
        const delay = Math.max(10, this.merkleCoalesceMs - (Date.now() - cached.lastBuiltAtMs));
        cached.rebuildTimer = setTimeout(() => {
          const cur = this.merkleCache.get(deploymentId);
          if (cur) cur.rebuildTimer = undefined;
          if (cur?.dirty) {
            const curUsers = Object.keys(this.state.userFlags[deploymentId] || {}).length;
            if (curUsers >= this.merkleWorkerThreshold && this.dispatchMerkleWorker(deploymentId, cur)) {
              return;
            }
            this.buildFreshTree(deploymentId);
          }
        }, delay);
        cached.rebuildTimer.unref?.();
      }
      this.touchMerkleCache(deploymentId, cached);
      return { tree: cached.tree, stale: true };
    }
    return { tree: this.buildFreshTree(deploymentId), stale: false };
  }

  /**
   * Returns `{ root, leafCount, stale }` in O(1) when user consent flags haven't changed.
   * For large deployments (`>= merkleCoalesceThreshold` leaves), coalesces rebuilds within
   * `merkleCoalesceMs` so burst ingestion never blocks the event loop reconstructing full trees.
   */
  getMerkleSummary(deploymentId: string, opts?: { forceFresh?: boolean }): MerkleSummary {
    const { tree, stale } = this.getConsentTree(deploymentId, opts);
    return { root: tree.root, leafCount: tree.leaves.length, stale };
  }

  addRecord(
    deploymentId: string,
    record: FtdpRecord,
    opts?: AddRecordOptions
  ): { added: boolean; duplicate: boolean } {
    const batch = this.addRecordsBatch(deploymentId, [record], opts);
    return { added: batch.added === 1, duplicate: batch.duplicate === 1 };
  }

  async addRecordAsync(
    deploymentId: string,
    record: FtdpRecord,
    opts?: AddRecordOptions
  ): Promise<{ added: boolean; duplicate: boolean }> {
    const batch = await this.addRecordsBatchAsync(deploymentId, [record], opts);
    return { added: batch.added === 1, duplicate: batch.duplicate === 1 };
  }

  addRecordsBatch(
    deploymentId: string,
    records: FtdpRecord[],
    opts?: AddRecordOptions
  ): BatchInsertResult {
    if (!this.state.userFlags[deploymentId]) this.state.userFlags[deploymentId] = {};
    const flagsMap = this.state.userFlags[deploymentId];
    const nowSec = Math.floor(Date.now() / 1000);

    // Zero-RAM SQL path (SQLite / Postgres / DefraDB): never push anonRecords / piiRecords into V8 RAM
    if (this.usesSqlBackedRecords()) {
      const seenBatch = new Set<string>();
      const writeEntries: RecordWriteEntry[] = [];
      const prelimResults: Array<{ recordId: string; status: "accepted" | "duplicate" }> = [];
      let prelimDup = 0;

      for (const record of records) {
        const recordId = record.meta.recordId;
        if (seenBatch.has(recordId)) {
          prelimDup += 1;
          prelimResults.push({ recordId, status: "duplicate" });
          continue;
        }
        seenBatch.add(recordId);
        const anonRec: StoredAnonRecord = {
          meta: record.meta,
          flags: record.flags,
          anon: record.anon,
        };
        const uidLower = record.meta.uidHash.toLowerCase();
        const flagsChanged = flagsMap[uidLower] !== record.flags;
        let piiRec: StoredPiiRecord | undefined;
        if (record.pii && Object.keys(record.pii).length > 0) {
          piiRec = {
            recordId,
            deploymentId,
            uidHash: record.meta.uidHash,
            pii: record.pii,
            storedAt: nowSec,
          };
        }
        writeEntries.push({
          deploymentId,
          anon: anonRec,
          pii: piiRec,
          flagsChanged,
          indexOnly: opts?.indexOnly,
          skipLocalPii: opts?.skipLocalPii,
          defraOutboxPayload: opts?.defraOutboxPayloads?.get(recordId) ?? opts?.defraOutboxPayload,
          piiClean: opts?.piiCleanByRecordId?.get(recordId) ?? opts?.piiClean,
        });
        prelimResults.push({ recordId, status: "accepted" });
      }

      if (writeEntries.length === 0) {
        return { added: 0, duplicate: prelimDup, results: prelimResults };
      }

      if (this.backend?.writeRecordsSync) {
        const outcome = this.backend.writeRecordsSync(writeEntries);
        const statusById = new Map(outcome.results.map((r) => [r.recordId, r.status]));
        let anyFlagChanged = false;
        for (const entry of writeEntries) {
          const rid = entry.anon.meta.recordId;
          const st = statusById.get(rid);
          if (st === "accepted") {
            this.rememberRecentRecordId(deploymentId, rid);
            if (entry.flagsChanged) {
              flagsMap[entry.anon.meta.uidHash.toLowerCase()] = entry.anon.flags;
              anyFlagChanged = true;
            }
          }
        }
        if (anyFlagChanged) this.invalidateMerkleCache(deploymentId);
        for (const r of prelimResults) {
          const st = statusById.get(r.recordId);
          if (st) r.status = st;
        }
        return { added: outcome.added, duplicate: prelimDup + outcome.duplicate, results: prelimResults };
      }

      // Sync wrapper for async Postgres backend (callers needing atomic multi-replica 409 should use addRecordsBatchAsync)
      let anyFlagChanged = false;
      for (const entry of writeEntries) {
        this.rememberRecentRecordId(deploymentId, entry.anon.meta.recordId);
        if (entry.flagsChanged) {
          flagsMap[entry.anon.meta.uidHash.toLowerCase()] = entry.anon.flags;
          anyFlagChanged = true;
        }
      }
      if (anyFlagChanged) this.invalidateMerkleCache(deploymentId);
      this.backend?.writeRecords(writeEntries);
      return { added: writeEntries.length, duplicate: prelimDup, results: prelimResults };
    }

    // Legacy `memory` / `file` path: keep RAM arrays for standalone unit tests & fallback driver
    if (!this.state.anonRecords[deploymentId]) this.state.anonRecords[deploymentId] = [];
    const idSet = this.getOrCreateRecordIdSet(deploymentId);
    const anonList = this.state.anonRecords[deploymentId];
    const writeEntries: RecordWriteEntry[] = [];
    const results: Array<{ recordId: string; status: "accepted" | "duplicate" }> = [];
    let added = 0;
    let duplicate = 0;
    let anyFlagChanged = false;
    let anyPiiAdded = false;

    for (const record of records) {
      const recordId = record.meta.recordId;
      if (idSet.has(recordId)) {
        duplicate += 1;
        results.push({ recordId, status: "duplicate" });
        continue;
      }
      idSet.add(recordId);

      const anonRec: StoredAnonRecord = {
        meta: record.meta,
        flags: record.flags,
        anon: record.anon,
      };
      anonList.push(anonRec);
      this.indexCommentRecord(deploymentId, anonRec);

      const uidLower = record.meta.uidHash.toLowerCase();
      const flagsChanged = flagsMap[uidLower] !== record.flags;
      if (flagsChanged) {
        flagsMap[uidLower] = record.flags;
        anyFlagChanged = true;
      }

      let piiRec: StoredPiiRecord | undefined;
      if (record.pii && Object.keys(record.pii).length > 0 && !opts?.skipLocalPii) {
        if (!this.piiVault.piiRecords[deploymentId]) this.piiVault.piiRecords[deploymentId] = [];
        piiRec = {
          recordId,
          deploymentId,
          uidHash: record.meta.uidHash,
          pii: record.pii,
          storedAt: nowSec,
        };
        this.piiVault.piiRecords[deploymentId].push(piiRec);
        anyPiiAdded = true;
        this.piiDirty = true;
      }

      const outboxPayload = opts?.defraOutboxPayloads?.get(recordId) ?? opts?.defraOutboxPayload;
      if (outboxPayload && (!this.backend || this.backend.driver === "file")) {
        const oid = `${deploymentId}|${recordId}`;
        if (!this.memDefraOutbox.has(oid)) {
          this.memDefraOutbox.set(oid, {
            id: oid,
            deploymentId,
            recordId,
            payload: outboxPayload,
            attempts: 0,
            nextAttemptAt: 0,
            lastError: null,
            createdAt: nowSec,
          });
        }
      }

      writeEntries.push({
        deploymentId,
        anon: anonRec,
        pii: piiRec,
        flagsChanged,
        indexOnly: opts?.indexOnly,
        skipLocalPii: opts?.skipLocalPii,
        defraOutboxPayload: outboxPayload,
        piiClean: opts?.piiClean,
      });
      added += 1;
      results.push({ recordId, status: "accepted" });
    }

    if (anyFlagChanged) {
      this.invalidateMerkleCache(deploymentId);
    }

    if (writeEntries.length > 0 && this.backend) {
      if (this.backend.driver === "file") {
        if (!opts?.indexOnly) {
          this.persist({ piiDirty: anyPiiAdded, forceDirSync: false });
        }
      } else {
        this.backend.writeRecords(writeEntries);
      }
    }

    return { added, duplicate, results };
  }

  async addRecordsBatchAsync(
    deploymentId: string,
    records: FtdpRecord[],
    opts?: AddRecordOptions
  ): Promise<BatchInsertResult> {
    if (!this.usesSqlBackedRecords() || !this.backend?.writeRecordsAsync) {
      return this.addRecordsBatch(deploymentId, records, opts);
    }
    if (!this.state.userFlags[deploymentId]) this.state.userFlags[deploymentId] = {};
    const flagsMap = this.state.userFlags[deploymentId];
    const nowSec = Math.floor(Date.now() / 1000);
    const seenBatch = new Set<string>();
    const writeEntries: RecordWriteEntry[] = [];
    const prelimResults: Array<{ recordId: string; status: "accepted" | "duplicate" }> = [];
    let prelimDup = 0;

    for (const record of records) {
      const recordId = record.meta.recordId;
      if (seenBatch.has(recordId)) {
        prelimDup += 1;
        prelimResults.push({ recordId, status: "duplicate" });
        continue;
      }
      seenBatch.add(recordId);
      const anonRec: StoredAnonRecord = { meta: record.meta, flags: record.flags, anon: record.anon };
      const uidLower = record.meta.uidHash.toLowerCase();
      const flagsChanged = flagsMap[uidLower] !== record.flags;
      let piiRec: StoredPiiRecord | undefined;
      if (record.pii && Object.keys(record.pii).length > 0) {
        piiRec = { recordId, deploymentId, uidHash: record.meta.uidHash, pii: record.pii, storedAt: nowSec };
      }
      writeEntries.push({
        deploymentId,
        anon: anonRec,
        pii: piiRec,
        flagsChanged,
        indexOnly: opts?.indexOnly,
        skipLocalPii: opts?.skipLocalPii,
        defraOutboxPayload: opts?.defraOutboxPayloads?.get(recordId) ?? opts?.defraOutboxPayload,
        piiClean: opts?.piiCleanByRecordId?.get(recordId) ?? opts?.piiClean,
      });
      prelimResults.push({ recordId, status: "accepted" });
    }

    if (writeEntries.length === 0) {
      return { added: 0, duplicate: prelimDup, results: prelimResults };
    }

    const outcome = await this.backend.writeRecordsAsync(writeEntries);
    const statusById = new Map(outcome.results.map((r) => [r.recordId, r.status]));
    let anyFlagChanged = false;
    for (const entry of writeEntries) {
      const rid = entry.anon.meta.recordId;
      if (statusById.get(rid) === "accepted") {
        this.rememberRecentRecordId(deploymentId, rid);
        if (entry.flagsChanged) {
          flagsMap[entry.anon.meta.uidHash.toLowerCase()] = entry.anon.flags;
          anyFlagChanged = true;
        }
      }
    }
    if (anyFlagChanged) this.invalidateMerkleCache(deploymentId);
    for (const r of prelimResults) {
      const st = statusById.get(r.recordId);
      if (st) r.status = st;
    }
    return { added: outcome.added, duplicate: prelimDup + outcome.duplicate, results: prelimResults };
  }

  async listDueDefraOutboxAsync(nowSec: number, limit = 50): Promise<DefraOutboxItem[]> {
    if (this.backend?.listDueDefraOutboxAsync) {
      return this.backend.listDueDefraOutboxAsync(nowSec, limit);
    }
    if (this.backend?.listDueDefraOutbox) {
      return this.backend.listDueDefraOutbox(nowSec, limit);
    }
    const out: DefraOutboxItem[] = [];
    for (const item of this.memDefraOutbox.values()) {
      if (item.nextAttemptAt <= nowSec) out.push(item);
      if (out.length >= limit) break;
    }
    return out;
  }

  async claimDueDefraOutboxAsync(nowSec: number, limit = 50, leaseSec = 30): Promise<DefraOutboxItem[]> {
    if (this.backend?.claimDueDefraOutboxAsync) {
      return this.backend.claimDueDefraOutboxAsync(nowSec, limit, leaseSec);
    }
    if (this.backend?.claimDueDefraOutbox) {
      return this.backend.claimDueDefraOutbox(nowSec, limit, leaseSec);
    }
    const leaseUntil = nowSec + Math.max(5, Math.floor(leaseSec));
    const out: DefraOutboxItem[] = [];
    for (const item of this.memDefraOutbox.values()) {
      if (!item.deadLetter && item.nextAttemptAt <= nowSec && (item.leaseUntil ?? 0) <= nowSec) {
        item.leaseUntil = leaseUntil;
        out.push(item);
      }
      if (out.length >= limit) break;
    }
    return out;
  }

  async ackDefraOutboxAsync(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    if (this.backend?.ackDefraOutboxAsync) {
      await this.backend.ackDefraOutboxAsync(ids);
      return;
    }
    if (this.backend?.ackDefraOutbox) {
      this.backend.ackDefraOutbox(ids);
      return;
    }
    for (const id of ids) this.memDefraOutbox.delete(id);
  }

  async nackDefraOutboxAsync(id: string, nextAttemptAt: number, lastError: string, maxAttempts = 10): Promise<void> {
    if (this.backend?.nackDefraOutboxAsync) {
      await this.backend.nackDefraOutboxAsync(id, nextAttemptAt, lastError, maxAttempts);
      return;
    }
    if (this.backend?.nackDefraOutbox) {
      this.backend.nackDefraOutbox(id, nextAttemptAt, lastError, maxAttempts);
      return;
    }
    const item = this.memDefraOutbox.get(id);
    if (item) {
      item.attempts += 1;
      item.nextAttemptAt = nextAttemptAt;
      item.leaseUntil = 0;
      item.lastError = lastError.slice(0, 300);
      if (item.attempts >= maxAttempts) item.deadLetter = true;
    }
  }

  async getDefraOutboxDepthAsync(): Promise<number> {
    if (this.backend?.getDefraOutboxDepthAsync) {
      return this.backend.getDefraOutboxDepthAsync();
    }
    if (this.backend?.getDefraOutboxDepth) {
      return this.backend.getDefraOutboxDepth();
    }
    let active = 0;
    for (const item of this.memDefraOutbox.values()) {
      if (!item.deadLetter) active += 1;
    }
    return active;
  }

  async getDefraOutboxDeadLetterDepthAsync(): Promise<number> {
    if (this.backend?.getDefraOutboxDeadLetterDepthAsync) {
      return this.backend.getDefraOutboxDeadLetterDepthAsync();
    }
    if (this.backend?.getDefraOutboxDeadLetterDepth) {
      return this.backend.getDefraOutboxDeadLetterDepth();
    }
    let dl = 0;
    for (const item of this.memDefraOutbox.values()) {
      if (item.deadLetter) dl += 1;
    }
    return dl;
  }

  async queryCommentThreadAsync(targetUri: string, opts?: CommentQueryOptions): Promise<CommentThreadResult> {
    if (this.backend?.queryCommentThreadAsync) {
      return this.backend.queryCommentThreadAsync(targetUri, opts);
    }
    return this.queryCommentThread(targetUri, opts);
  }

  async queryKarmaByUidAsync(uidHash: string): Promise<KarmaResult> {
    if (this.backend?.queryKarmaByUidAsync) {
      return this.backend.queryKarmaByUidAsync(uidHash);
    }
    return this.queryKarmaByUid(uidHash);
  }

  queryCommentThread(targetUri: string, opts?: CommentQueryOptions): CommentThreadResult {
    if (this.backend?.queryCommentThread) {
      const sqlRes = this.backend.queryCommentThread(targetUri, opts);
      if (sqlRes) return sqlRes;
    }

    const bucket = this.commentsByTarget.get(targetUri);
    if (!bucket) {
      return {
        targetUri,
        commentCount: 0,
        ratingCount: 0,
        averageRating: null,
        voteScore: 0,
        comments: [],
        ratings: [],
        ...(opts?.limit !== undefined || opts?.cursor !== undefined ? { hasMore: false } : {}),
      };
    }

    const allComments = bucket.comments.slice().sort((a, b) => a.timestamp - b.timestamp || (a.recordId < b.recordId ? -1 : 1));
    const allRatings = bucket.ratings.slice().sort((a, b) => a.timestamp - b.timestamp || (a.recordId < b.recordId ? -1 : 1));
    const cursor = parseCommentCursor(opts?.cursor);
    const filteredComments = cursor
      ? allComments.filter((c) => c.timestamp > cursor.timestamp || (c.timestamp === cursor.timestamp && c.recordId > cursor.recordId))
      : allComments;
    const filteredRatings = cursor
      ? allRatings.filter((r) => r.timestamp > cursor.timestamp || (r.timestamp === cursor.timestamp && r.recordId > cursor.recordId))
      : allRatings;

    const limit =
      typeof opts?.limit === "number" && Number.isFinite(opts.limit) && opts.limit > 0
        ? Math.min(500, Math.floor(opts.limit))
        : undefined;
    const comments = limit !== undefined ? filteredComments.slice(0, limit) : filteredComments;
    const ratings = limit !== undefined ? filteredRatings.slice(0, limit) : filteredRatings;
    const hasMore =
      limit !== undefined && (filteredComments.length > limit || filteredRatings.length > limit);
    const pivot = hasMore
      ? (filteredComments.length > limit ? comments[comments.length - 1] : ratings[ratings.length - 1])
      : undefined;
    const avg = allRatings.length > 0 ? Number((bucket.ratingSum / allRatings.length).toFixed(2)) : null;

    return {
      targetUri,
      commentCount: allComments.length,
      ratingCount: allRatings.length,
      averageRating: avg,
      voteScore: bucket.voteScore,
      comments,
      ratings,
      ...(opts?.limit !== undefined || opts?.cursor !== undefined
        ? { hasMore, ...(pivot ? { nextCursor: encodeCommentCursor(pivot.timestamp, pivot.recordId) } : {}) }
        : {}),
    };
  }

  queryKarmaByUid(uidHash: string): KarmaResult {
    const normalized = uidHash.toLowerCase();
    if (this.backend?.queryKarmaByUid) {
      const sqlRes = this.backend.queryKarmaByUid(normalized);
      if (sqlRes) return sqlRes;
    }
    const bucket = this.karmaByUid.get(normalized);
    if (!bucket) {
      return {
        uidHash: normalized,
        totalKarma: 0,
        commentCount: 0,
        ratingCount: 0,
        voteCount: 0,
        deployments: [],
      };
    }
    const totalKarma = bucket.commentCount * 5 + bucket.ratingCount * 3 + bucket.voteCount * 1;
    return {
      uidHash: normalized,
      totalKarma,
      commentCount: bucket.commentCount,
      ratingCount: bucket.ratingCount,
      voteCount: bucket.voteCount,
      deployments: Array.from(bucket.deployments),
    };
  }

  deleteDeploymentData(deploymentId: string) {
    const existingDep = this.state.deployments[deploymentId];
    const ownerKeys = new Set(
      [existingDep?.ownerPrivyId, existingDep?.ownerVerifiedWallet, existingDep?.adminAddress]
        .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
        .map((v) => v.trim().toLowerCase())
        .filter((v) => v !== "0x0000000000000000000000000000000000000000")
    );
    delete this.state.deployments[deploymentId];
    if (this.state.deploymentWriteTokens) delete this.state.deploymentWriteTokens[deploymentId];
    if (this.state.domains) delete this.state.domains[deploymentId];
    const hadPii = this.getPiiCount(deploymentId) > 0;
    delete this.state.anonRecords[deploymentId];
    delete this.state.userFlags[deploymentId];
    delete this.piiVault.piiRecords[deploymentId];
    this.recordIdIndex.delete(deploymentId);
    this.forgetDeploymentRecentIds(deploymentId);
    for (const [k, item] of this.memDefraOutbox.entries()) {
      if (item.deploymentId === deploymentId) this.memDefraOutbox.delete(k);
    }
    const cached = this.merkleCache.get(deploymentId);
    if (cached?.rebuildTimer) clearTimeout(cached.rebuildTimer);
    this.merkleCache.delete(deploymentId);
    if (hadPii) this.piiDirty = true;

    for (const union of Object.values(this.state.unions)) {
      union.deploymentIds = union.deploymentIds.filter((id) => id !== deploymentId);
    }
    const depLower = deploymentId.toLowerCase();
    if (this.state.acpGrants) {
      for (const [k, grant] of Object.entries(this.state.acpGrants)) {
        if (
          grant.grantorDeploymentId?.toLowerCase() === depLower ||
          grant.granteeDeploymentId?.toLowerCase() === depLower
        ) {
          delete this.state.acpGrants[k];
        }
      }
    }
    const ag = this.state.agentic as Record<string, unknown> | undefined;
    if (ag) {
      const privateUnions = ag.privateUnions as
        | Record<
            string,
            {
              ownerId?: string;
              deploymentIds?: string[];
              autoCreatedForDeploymentId?: string;
              approvedMembers?: string[];
              pixelConfigs?: unknown[];
              invites?: unknown[];
              stats?: { queriesCount?: number };
            }
          >
        | undefined;
      if (privateUnions) {
        for (const [puId, pu] of Object.entries(privateUnions)) {
          if (Array.isArray(pu.deploymentIds)) {
            pu.deploymentIds = pu.deploymentIds.filter((id: string) => id !== deploymentId);
          }
          const hasOnlyOwner = (pu.approvedMembers || []).every(
            (m) => ownerKeys.has(m.toLowerCase()) || m.toLowerCase() === pu.ownerId?.toLowerCase()
          );
          if (
            pu.autoCreatedForDeploymentId === deploymentId &&
            (!pu.deploymentIds || pu.deploymentIds.length === 0) &&
            (pu.stats?.queriesCount || 0) === 0 &&
            (!pu.pixelConfigs || pu.pixelConfigs.length === 0) &&
            (!pu.invites || pu.invites.length === 0) &&
            hasOnlyOwner
          ) {
            delete privateUnions[puId];
          }
        }
      }
      const cleanRooms = ag.cleanRooms as Record<string, { datasets?: Array<{ deploymentId?: string }> }> | undefined;
      if (cleanRooms) {
        for (const cr of Object.values(cleanRooms)) {
          if (Array.isArray(cr.datasets)) {
            cr.datasets = cr.datasets.filter((ds) => ds.deploymentId !== deploymentId);
          }
        }
      }
      const complianceConsents = ag.complianceConsents as Record<string, { deploymentId?: string }> | undefined;
      if (complianceConsents) {
        for (const [k, rec] of Object.entries(complianceConsents)) {
          if (rec?.deploymentId === deploymentId) delete complianceConsents[k];
        }
      }
      const complianceEpochs = ag.complianceEpochs as Record<string, { deploymentId?: string }> | undefined;
      if (complianceEpochs) {
        for (const [k, rec] of Object.entries(complianceEpochs)) {
          if (rec?.deploymentId === deploymentId) delete complianceEpochs[k];
        }
      }
      const sealedEnvelopes = ag.sealedEnvelopes as
        | Record<string, { resourceId?: string; ownerActorId?: string; deploymentId?: string }>
        | undefined;
      if (sealedEnvelopes) {
        for (const [k, rec] of Object.entries(sealedEnvelopes)) {
          if (
            rec?.deploymentId === deploymentId ||
            rec?.ownerActorId === deploymentId ||
            rec?.resourceId === `deployment:${deploymentId}`
          ) {
            delete sealedEnvelopes[k];
          }
        }
      }
      const capabilityRecords = ag.capabilityRecords as
        | Record<string, { res?: string; ownerActorId?: string; deploymentId?: string }>
        | undefined;
      if (capabilityRecords) {
        for (const [k, rec] of Object.entries(capabilityRecords)) {
          if (
            rec?.deploymentId === deploymentId ||
            rec?.ownerActorId === deploymentId ||
            rec?.res === `deployment:${deploymentId}`
          ) {
            delete capabilityRecords[k];
          }
        }
      }
      const contextTraitProofs = ag.contextTraitProofs as
        | Record<string, { ownerKey?: string; deploymentId?: string }>
        | undefined;
      if (contextTraitProofs) {
        for (const [k, rec] of Object.entries(contextTraitProofs)) {
          if (rec?.deploymentId === deploymentId || rec?.ownerKey === deploymentId) {
            delete contextTraitProofs[k];
          }
        }
      }
      const complianceManifests = ag.complianceManifests as Record<string, unknown> | undefined;
      if (complianceManifests && Object.hasOwn(complianceManifests, deploymentId)) {
        delete complianceManifests[deploymentId];
      }
      const computeEpochBudgets = ag.computeEpochBudgets as Record<string, unknown> | undefined;
      if (computeEpochBudgets) {
        const prefix = `${deploymentId}:`;
        for (const k of Object.keys(computeEpochBudgets)) {
          if (k.startsWith(prefix)) delete computeEpochBudgets[k];
        }
      }
    }

    if (this.backend) {
      this.backend.deleteDeployment(deploymentId);
      if (this.backend.driver !== "sqlite" && this.backend.driver !== "defradb") {
        this.rebuildInMemoryIndexes();
      }
    } else {
      this.rebuildInMemoryIndexes();
    }
    this.persist({ piiDirty: hadPii });
  }
}
