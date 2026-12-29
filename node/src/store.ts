import crypto from "crypto";
import { ConsentMerkleTree, DataUnionRecord, DeploymentConfig, FtdpRecord, MarketOfferSummary } from "@ftdp/sdk";
import { DomainVerificationRecord } from "./domains";
import {
  CommentQueryOptions,
  CommentThreadEntry,
  CommentThreadResult,
  createStorageBackend,
  encodeCommentCursor,
  KarmaResult,
  parseCommentCursor,
  RatingThreadEntry,
  RecordWriteEntry,
  StorageBackend,
  StorageDriver,
} from "./storageBackend";

export type { CommentQueryOptions, CommentThreadResult, KarmaResult, StorageDriver };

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
  /** When true (e.g., DefraDB owns full record payloads), skip persisting full blobs to local DB/JSON. */
  indexOnly?: boolean;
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
}

export class FtdpStore {
  public state: NodeSnapshot;
  public piiVault: PiiSnapshot;
  private readonly dataDir?: string;
  private readonly backend: StorageBackend | null;
  private readonly recordIdIndex = new Map<string, Set<string>>();
  private readonly merkleCache = new Map<string, MerkleCacheEntry>();
  private readonly commentsByTarget = new Map<string, TargetThreadBucket>();
  private readonly karmaByUid = new Map<string, KarmaBucket>();
  private readonly merkleCoalesceMs: number;
  private readonly merkleCoalesceThreshold: number;
  private readonly maxMerkleCacheEntries: number;
  private piiDirty = false;
  public migratedFromLegacy = false;

  constructor(dataDir?: string, options?: FtdpStoreOptions) {
    const env = options?.env ?? process.env;
    this.dataDir = dataDir;
    this.merkleCoalesceMs =
      options?.merkleCoalesceMs ?? Math.max(0, Number(env.FTDP_MERKLE_COALESCE_MS ?? 250));
    this.merkleCoalesceThreshold =
      options?.merkleCoalesceThreshold ?? Math.max(1, Number(env.FTDP_MERKLE_COALESCE_THRESHOLD ?? 500));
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

  /** Awaits backend durability ONLY for async write-queue drivers (e.g., Postgres); no-op for sync SQLite/file/memory. */
  public async flushIfAsync(): Promise<void> {
    if (this.backend?.hasAsyncWrites) {
      await this.backend.flush();
    }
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
    this.backend?.close();
  }

  private rebuildInMemoryIndexes(): void {
    this.recordIdIndex.clear();
    this.commentsByTarget.clear();
    this.karmaByUid.clear();
    this.merkleCache.clear();
    const useSqlCommentIndex = this.backend?.driver === "sqlite" || (this.backend?.driver === "defradb" && Boolean(this.backend?.queryCommentThread));
    for (const [depId, recs] of Object.entries(this.state.anonRecords || {})) {
      const idSet = new Set<string>();
      for (const rec of recs || []) {
        idSet.add(rec.meta.recordId);
        if (!useSqlCommentIndex) {
          this.indexCommentRecord(depId, rec);
        }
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
    const set = this.recordIdIndex.get(deploymentId);
    if (set) return set.has(recordId);
    const recs = this.state.anonRecords[deploymentId];
    if (!recs || recs.length === 0) return false;
    return this.getOrCreateRecordIdSet(deploymentId).has(recordId);
  }

  getRecordCount(deploymentId: string): number {
    const cachedArr = this.state.anonRecords[deploymentId];
    if (cachedArr) return cachedArr.length;
    const sqlCount = this.backend?.getRecordCount?.(deploymentId);
    return sqlCount ?? 0;
  }

  queryAnonCandidates(params: {
    deploymentId: string;
    dataId?: string;
    sinceTimestamp?: number;
  }): StoredAnonRecord[] {
    if (this.backend?.driver === "sqlite" && this.backend.queryAnonCandidates && (params.dataId || params.sinceTimestamp !== undefined)) {
      const sqlRows = this.backend.queryAnonCandidates(params);
      if (sqlRows) return sqlRows;
    }
    const recs = this.state.anonRecords[params.deploymentId] || [];
    if (!params.dataId && params.sinceTimestamp === undefined) return recs;
    const dataIdLower = params.dataId?.toLowerCase();
    const out: StoredAnonRecord[] = [];
    for (const rec of recs) {
      if (dataIdLower && (rec.meta.dataId || "").toLowerCase() !== dataIdLower) continue;
      if (params.sinceTimestamp !== undefined && rec.meta.timestamp < params.sinceTimestamp) continue;
      out.push(rec);
    }
    return out;
  }

  invalidateMerkleCache(deploymentId: string): void {
    const cached = this.merkleCache.get(deploymentId);
    if (cached) {
      cached.dirty = true;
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
    this.touchMerkleCache(deploymentId, {
      tree,
      dirty: false,
      lastBuiltAtMs: Date.now(),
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
   * on large deployments (`>= merkleCoalesceThreshold`) so read bursts never stall the event loop.
   */
  getConsentTree(deploymentId: string, opts?: { forceFresh?: boolean }): { tree: ConsentMerkleTree; stale: boolean } {
    const cached = this.merkleCache.get(deploymentId);
    if (cached && !cached.dirty) {
      this.touchMerkleCache(deploymentId, cached);
      return { tree: cached.tree, stale: false };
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

  addRecordsBatch(
    deploymentId: string,
    records: FtdpRecord[],
    opts?: AddRecordOptions
  ): BatchInsertResult {
    if (!this.state.anonRecords[deploymentId]) this.state.anonRecords[deploymentId] = [];
    if (!this.state.userFlags[deploymentId]) this.state.userFlags[deploymentId] = {};

    const idSet = this.getOrCreateRecordIdSet(deploymentId);
    const anonList = this.state.anonRecords[deploymentId];
    const flagsMap = this.state.userFlags[deploymentId];
    const writeEntries: RecordWriteEntry[] = [];
    const results: Array<{ recordId: string; status: "accepted" | "duplicate" }> = [];
    let added = 0;
    let duplicate = 0;
    let anyFlagChanged = false;
    let anyPiiAdded = false;
    const nowSec = Math.floor(Date.now() / 1000);
    const useSqlCommentIndex =
      this.backend?.driver === "sqlite" ||
      (this.backend?.driver === "defradb" && Boolean(this.backend?.queryCommentThread));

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
      if (!useSqlCommentIndex) {
        this.indexCommentRecord(deploymentId, anonRec);
      }

      const uidLower = record.meta.uidHash.toLowerCase();
      const flagsChanged = flagsMap[uidLower] !== record.flags;
      if (flagsChanged) {
        flagsMap[uidLower] = record.flags;
        anyFlagChanged = true;
      }

      let piiRec: StoredPiiRecord | undefined;
      if (record.pii && Object.keys(record.pii).length > 0) {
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

      writeEntries.push({
        deploymentId,
        anon: anonRec,
        pii: piiRec,
        flagsChanged,
        indexOnly: opts?.indexOnly,
      });
      added += 1;
      results.push({ recordId, status: "accepted" });
    }

    if (anyFlagChanged) {
      this.invalidateMerkleCache(deploymentId);
    }

    if (writeEntries.length > 0 && this.backend) {
      if (this.backend.driver === "file") {
        // Legacy file fallback: only rewrite PII vault when PII actually changed; skip dirFd fsync on hot record writes
        if (!opts?.indexOnly) {
          this.persist({ piiDirty: anyPiiAdded, forceDirSync: false });
        }
      } else {
        this.backend.writeRecords(writeEntries);
      }
    }

    return { added, duplicate, results };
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
    delete this.state.deployments[deploymentId];
    if (this.state.deploymentWriteTokens) delete this.state.deploymentWriteTokens[deploymentId];
    if (this.state.domains) delete this.state.domains[deploymentId];
    const hadPii = Boolean(this.piiVault.piiRecords[deploymentId]?.length);
    delete this.state.anonRecords[deploymentId];
    delete this.state.userFlags[deploymentId];
    delete this.piiVault.piiRecords[deploymentId];
    this.recordIdIndex.delete(deploymentId);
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
      const privateUnions = ag.privateUnions as Record<string, { deploymentIds?: string[] }> | undefined;
      if (privateUnions) {
        for (const pu of Object.values(privateUnions)) {
          if (Array.isArray(pu.deploymentIds)) {
            pu.deploymentIds = pu.deploymentIds.filter((id: string) => id !== deploymentId);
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
