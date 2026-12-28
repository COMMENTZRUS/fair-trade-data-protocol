import crypto from "crypto";
import fs from "fs";
import path from "path";
import type { DataUnionRecord, DeploymentConfig, MarketOfferSummary } from "@ftdp/sdk";
import type { DomainVerificationRecord } from "./domains";
import type { NodeSnapshot, OrganizationRecord, PiiSnapshot, StoredAnonRecord, StoredPiiRecord } from "./store";

export type StorageDriver = "sqlite" | "postgres" | "defradb" | "file" | "memory";

export interface CommentThreadEntry {
  recordId: string;
  deploymentId: string;
  uidHash: string;
  parentId?: string;
  body: string;
  timestamp: number;
}

export interface RatingThreadEntry {
  recordId: string;
  deploymentId: string;
  uidHash: string;
  score: number;
  maxScore: number;
  review?: string;
  timestamp: number;
}

export interface CommentThreadResult {
  targetUri: string;
  commentCount: number;
  ratingCount: number;
  averageRating: number | null;
  voteScore: number;
  comments: CommentThreadEntry[];
  ratings: RatingThreadEntry[];
  nextCursor?: string;
  hasMore?: boolean;
}

export interface KarmaResult {
  uidHash: string;
  totalKarma: number;
  commentCount: number;
  ratingCount: number;
  voteCount: number;
  deployments: string[];
}

export interface CommentQueryOptions {
  limit?: number;
  cursor?: string;
}

export interface RecordWriteEntry {
  deploymentId: string;
  anon: StoredAnonRecord;
  pii?: StoredPiiRecord;
  flagsChanged: boolean;
  /** When true (e.g. DefraDB owns full payloads), persist lightweight dedup/consent index only. */
  indexOnly?: boolean;
}

/** Minimal structural type for Node's built-in `node:sqlite` (`DatabaseSync` / `StatementSync`). */
interface SqliteStatementLike {
  run: (...params: unknown[]) => unknown;
  get: (...params: unknown[]) => Record<string, unknown> | undefined;
  all: (...params: unknown[]) => Array<Record<string, unknown>>;
}

interface SqliteDatabaseLike {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatementLike;
  close: () => void;
}

function tryLoadNodeSqlite(): { DatabaseSync: new (filename: string) => SqliteDatabaseLike } | null {
  try {
    // Dynamic require avoids hard TS dep on Node >= 22.13 typings and allows graceful fallback on older runtimes.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require("node:sqlite") as { DatabaseSync?: new (filename: string) => SqliteDatabaseLike };
    if (mod && typeof mod.DatabaseSync === "function") {
      return { DatabaseSync: mod.DatabaseSync };
    }
    return null;
  } catch {
    return null;
  }
}

function extractCommentFields(anon: Record<string, unknown>): {
  kind: string | null;
  targetUri: string | null;
} {
  const kind = typeof anon.kind === "string" && anon.kind.length <= 64 ? anon.kind : null;
  const targetUri = typeof anon.targetUri === "string" && anon.targetUri.length <= 1024 ? anon.targetUri : null;
  return { kind, targetUri };
}

function chmodPrivateBestEffort(filePath: string) {
  for (const candidate of [filePath, `${filePath}-wal`, `${filePath}-shm`]) {
    try {
      if (fs.existsSync(candidate)) fs.chmodSync(candidate, 0o600);
    } catch {
      // Ignore on platforms that do not enforce POSIX chmod
    }
  }
}

function archiveLegacyFile(filePath: string): void {
  if (!fs.existsSync(filePath)) return;
  let dest = `${filePath}.migrated.bak`;
  if (fs.existsSync(dest)) {
    dest = `${filePath}.migrated.${Date.now()}.bak`;
  }
  fs.renameSync(filePath, dest);
}

function loadLegacyJsonFiles(dataDir: string): {
  hasLegacy: boolean;
  snapshot: NodeSnapshot;
  piiVault: PiiSnapshot;
} {
  const statePath = path.join(dataDir, "ftdp-state.json");
  const piiPath = path.join(dataDir, "ftdp-pii-vault.json");
  const hasState = fs.existsSync(statePath);
  const hasPii = fs.existsSync(piiPath);
  const snapshot: NodeSnapshot = {
    organizations: {},
    deployments: {},
    unions: {},
    userFlags: {},
    anonRecords: {},
    marketOffers: {},
    domains: {},
  };
  const piiVault: PiiSnapshot = { piiRecords: {} };
  if (hasState) {
    const loaded = JSON.parse(fs.readFileSync(statePath, "utf8")) as Partial<NodeSnapshot>;
    snapshot.organizations = loaded.organizations || {};
    snapshot.deployments = loaded.deployments || {};
    snapshot.unions = loaded.unions || {};
    snapshot.userFlags = loaded.userFlags || {};
    snapshot.anonRecords = loaded.anonRecords || {};
    snapshot.marketOffers = loaded.marketOffers || {};
    snapshot.domains = loaded.domains || {};
    if (loaded.deploymentWriteTokens) snapshot.deploymentWriteTokens = loaded.deploymentWriteTokens;
    if (loaded.acpGrants) snapshot.acpGrants = loaded.acpGrants;
    if (loaded.agentic) snapshot.agentic = loaded.agentic;
  }
  if (hasPii) {
    const loadedPii = JSON.parse(fs.readFileSync(piiPath, "utf8")) as Partial<PiiSnapshot>;
    piiVault.piiRecords = loadedPii.piiRecords || {};
  }
  return { hasLegacy: hasState || hasPii, snapshot, piiVault };
}

function writeAtomicPrivateFile(targetPath: string, content: string, tmpSuffix: string) {
  const tmpPath = `${targetPath}.${tmpSuffix}`;
  let fd: number | undefined;
  try {
    fd = fs.openSync(tmpPath, "w", 0o600);
    fs.writeFileSync(fd, content, "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmpPath, targetPath);
    try {
      fs.chmodSync(targetPath, 0o600);
    } catch {
      // Best effort on platforms that ignore POSIX chmod
    }
  } catch (err) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    throw err;
  }
}

export function resolveStorageDriver(dataDir?: string, env: NodeJS.ProcessEnv = process.env): StorageDriver {
  if (!dataDir) {
    const explicit = (env.FTDP_STORAGE_DRIVER || "").trim().toLowerCase();
    if (explicit === "postgres" && env.DATABASE_URL) return "postgres";
    return "memory";
  }
  const explicit = (env.FTDP_STORAGE_DRIVER || "").trim().toLowerCase();
  if (explicit === "postgres") {
    if (!env.DATABASE_URL) {
      throw new Error("FTDP_STORAGE_DRIVER=postgres requires DATABASE_URL to be configured");
    }
    return "postgres";
  }
  if (explicit === "sqlite") return "sqlite";
  if (explicit === "file") return "file";
  if (explicit === "defradb") return "defradb";
  if (env.DATABASE_URL && env.DATABASE_URL.trim()) return "postgres";
  return "sqlite";
}

export function parseCommentCursor(cursor?: string): { timestamp: number; recordId: string } | null {
  if (!cursor || typeof cursor !== "string") return null;
  try {
    const decoded = Buffer.from(cursor, "base64url").toString("utf8");
    const parsed = JSON.parse(decoded) as { t?: unknown; r?: unknown };
    if (typeof parsed.t === "number" && Number.isFinite(parsed.t) && typeof parsed.r === "string") {
      return { timestamp: Math.floor(parsed.t), recordId: parsed.r };
    }
    return null;
  } catch {
    return null;
  }
}

export function encodeCommentCursor(timestamp: number, recordId: string): string {
  return Buffer.from(JSON.stringify({ t: timestamp, r: recordId }), "utf8").toString("base64url");
}

export interface StorageBackend {
  readonly driver: StorageDriver;
  loadSync(state: NodeSnapshot, piiVault: PiiSnapshot): { migratedFromLegacy: boolean };
  initAsync?(state: NodeSnapshot, piiVault: PiiSnapshot): Promise<{ migratedFromLegacy: boolean }>;
  writeRecords(entries: RecordWriteEntry[]): void;
  persistControlPlane(state: NodeSnapshot, piiVault: PiiSnapshot, opts?: { piiDirty?: boolean; forceDirSync?: boolean }): void;
  saveOrganization?(org: OrganizationRecord): void;
  saveDeployment?(dep: DeploymentConfig): void;
  saveUnion?(union: DataUnionRecord): void;
  saveKvMeta?(key: string, value: unknown): void;
  setUserFlag(deploymentId: string, uidHash: string, flags: string): void;
  deleteDeployment(deploymentId: string): void;
  queryCommentThread?(targetUri: string, opts?: CommentQueryOptions): CommentThreadResult | null;
  queryKarmaByUid?(uidHash: string): KarmaResult | null;
  queryAnonCandidates?(params: {
    deploymentId: string;
    dataId?: string;
    sinceTimestamp?: number;
  }): StoredAnonRecord[] | null;
  getRecordCount?(deploymentId: string): number | null;
  flush(): Promise<void>;
  close(): void;
}

const CONTROL_PLANE_KV_KEYS = [
  "marketOffers",
  "domains",
  "deploymentWriteTokens",
  "acpGrants",
  "agentic",
] as const;

export class SqliteStorageBackend implements StorageBackend {
  public readonly driver: StorageDriver;
  private readonly mainDb: SqliteDatabaseLike;
  private readonly piiDb: SqliteDatabaseLike;
  private readonly mainDbPath: string;
  private readonly piiDbPath: string;
  private readonly dataDir: string;
  private readonly stmts: {
    insertAnon: SqliteStatementLike;
    upsertFlag: SqliteStatementLike;
    insertPii: SqliteStatementLike;
    upsertOrg: SqliteStatementLike;
    deleteOrg: SqliteStatementLike;
    upsertDep: SqliteStatementLike;
    deleteDep: SqliteStatementLike;
    upsertUnion: SqliteStatementLike;
    deleteUnion: SqliteStatementLike;
    upsertKv: SqliteStatementLike;
    countAnonByDep: SqliteStatementLike;
    delAnonByDep: SqliteStatementLike;
    delFlagsByDep: SqliteStatementLike;
    delPiiByDep: SqliteStatementLike;
    threadCommentsAll: SqliteStatementLike;
    threadCommentsCursor: SqliteStatementLike;
    threadCommentsCount: SqliteStatementLike;
    threadRatingsAll: SqliteStatementLike;
    threadRatingsCursor: SqliteStatementLike;
    threadRatingsStats: SqliteStatementLike;
    threadVoteSum: SqliteStatementLike;
    karmaByUid: SqliteStatementLike;
    anonByDep: SqliteStatementLike;
    anonByDepData: SqliteStatementLike;
    anonByDepSince: SqliteStatementLike;
    anonByDepDataSince: SqliteStatementLike;
  };
  private closed = false;

  constructor(dataDir: string, driver: StorageDriver = "sqlite") {
    const sqlite = tryLoadNodeSqlite();
    if (!sqlite) {
      throw new Error("node:sqlite (DatabaseSync) is unavailable in this Node.js runtime");
    }
    this.driver = driver;
    this.dataDir = dataDir;
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.mainDbPath = path.join(dataDir, "ftdp-node.db");
    this.piiDbPath = path.join(dataDir, "ftdp-pii-vault.db");

    this.mainDb = new sqlite.DatabaseSync(this.mainDbPath);
    this.piiDb = new sqlite.DatabaseSync(this.piiDbPath);

    // WAL + synchronous=NORMAL gives crash-resilient durability with >10k writes/sec single-node throughput
    this.mainDb.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA temp_store = MEMORY;
      CREATE TABLE IF NOT EXISTS anon_records (
        deployment_id TEXT NOT NULL,
        record_id TEXT NOT NULL,
        uid_hash TEXT NOT NULL,
        data_id TEXT NOT NULL DEFAULT '',
        timestamp INTEGER NOT NULL,
        kind TEXT,
        target_uri TEXT,
        flags TEXT NOT NULL,
        meta_json TEXT NOT NULL,
        anon_json TEXT NOT NULL,
        PRIMARY KEY (deployment_id, record_id)
      );
      CREATE INDEX IF NOT EXISTS idx_anon_dep_data_ts ON anon_records (deployment_id, data_id, timestamp);
      CREATE INDEX IF NOT EXISTS idx_anon_dep_uid ON anon_records (deployment_id, uid_hash);
      CREATE INDEX IF NOT EXISTS idx_anon_target_ts ON anon_records (target_uri, timestamp, record_id);
      CREATE INDEX IF NOT EXISTS idx_anon_uid_kind ON anon_records (uid_hash, kind);
      CREATE TABLE IF NOT EXISTS user_flags (
        deployment_id TEXT NOT NULL,
        uid_hash TEXT NOT NULL,
        flags TEXT NOT NULL,
        PRIMARY KEY (deployment_id, uid_hash)
      );
      CREATE TABLE IF NOT EXISTS organizations (
        id TEXT PRIMARY KEY,
        value_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS deployments (
        id TEXT PRIMARY KEY,
        value_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS unions (
        id TEXT PRIMARY KEY,
        value_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS kv_meta (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    // Physically segregated PII vault database file
    this.piiDb.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA temp_store = MEMORY;
      CREATE TABLE IF NOT EXISTS pii_records (
        deployment_id TEXT NOT NULL,
        record_id TEXT NOT NULL,
        uid_hash TEXT NOT NULL,
        pii_json TEXT NOT NULL,
        stored_at INTEGER NOT NULL,
        PRIMARY KEY (deployment_id, record_id)
      );
      CREATE INDEX IF NOT EXISTS idx_pii_dep_uid ON pii_records (deployment_id, uid_hash);
    `);

    chmodPrivateBestEffort(this.mainDbPath);
    chmodPrivateBestEffort(this.piiDbPath);

    this.stmts = {
      insertAnon: this.mainDb.prepare(
        `INSERT OR IGNORE INTO anon_records
          (deployment_id, record_id, uid_hash, data_id, timestamp, kind, target_uri, flags, meta_json, anon_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ),
      upsertFlag: this.mainDb.prepare(
        `INSERT INTO user_flags (deployment_id, uid_hash, flags) VALUES (?, ?, ?)
         ON CONFLICT(deployment_id, uid_hash) DO UPDATE SET flags = excluded.flags`
      ),
      insertPii: this.piiDb.prepare(
        `INSERT OR IGNORE INTO pii_records (deployment_id, record_id, uid_hash, pii_json, stored_at)
         VALUES (?, ?, ?, ?, ?)`
      ),
      upsertOrg: this.mainDb.prepare(
        `INSERT INTO organizations (id, value_json) VALUES (?, ?)
         ON CONFLICT(id) DO UPDATE SET value_json = excluded.value_json`
      ),
      deleteOrg: this.mainDb.prepare(`DELETE FROM organizations WHERE id = ?`),
      upsertDep: this.mainDb.prepare(
        `INSERT INTO deployments (id, value_json) VALUES (?, ?)
         ON CONFLICT(id) DO UPDATE SET value_json = excluded.value_json`
      ),
      deleteDep: this.mainDb.prepare(`DELETE FROM deployments WHERE id = ?`),
      upsertUnion: this.mainDb.prepare(
        `INSERT INTO unions (id, value_json) VALUES (?, ?)
         ON CONFLICT(id) DO UPDATE SET value_json = excluded.value_json`
      ),
      deleteUnion: this.mainDb.prepare(`DELETE FROM unions WHERE id = ?`),
      upsertKv: this.mainDb.prepare(
        `INSERT INTO kv_meta (key, value_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
      ),
      countAnonByDep: this.mainDb.prepare(`SELECT COUNT(*) AS cnt FROM anon_records WHERE deployment_id = ?`),
      delAnonByDep: this.mainDb.prepare(`DELETE FROM anon_records WHERE deployment_id = ?`),
      delFlagsByDep: this.mainDb.prepare(`DELETE FROM user_flags WHERE deployment_id = ?`),
      delPiiByDep: this.piiDb.prepare(`DELETE FROM pii_records WHERE deployment_id = ?`),
      threadCommentsAll: this.mainDb.prepare(
        `SELECT record_id, deployment_id, uid_hash, timestamp, anon_json
         FROM anon_records WHERE target_uri = ? AND kind = 'comment'
         ORDER BY timestamp ASC, record_id ASC LIMIT ?`
      ),
      threadCommentsCursor: this.mainDb.prepare(
        `SELECT record_id, deployment_id, uid_hash, timestamp, anon_json
         FROM anon_records WHERE target_uri = ? AND kind = 'comment'
           AND (timestamp > ? OR (timestamp = ? AND record_id > ?))
         ORDER BY timestamp ASC, record_id ASC LIMIT ?`
      ),
      threadCommentsCount: this.mainDb.prepare(
        `SELECT COUNT(*) AS cnt FROM anon_records WHERE target_uri = ? AND kind = 'comment'`
      ),
      threadRatingsAll: this.mainDb.prepare(
        `SELECT record_id, deployment_id, uid_hash, timestamp, anon_json
         FROM anon_records WHERE target_uri = ? AND kind = 'rating'
         ORDER BY timestamp ASC, record_id ASC LIMIT ?`
      ),
      threadRatingsCursor: this.mainDb.prepare(
        `SELECT record_id, deployment_id, uid_hash, timestamp, anon_json
         FROM anon_records WHERE target_uri = ? AND kind = 'rating'
           AND (timestamp > ? OR (timestamp = ? AND record_id > ?))
         ORDER BY timestamp ASC, record_id ASC LIMIT ?`
      ),
      threadRatingsStats: this.mainDb.prepare(
        `SELECT COUNT(*) AS cnt, AVG(CAST(json_extract(anon_json, '$.score') AS REAL)) AS avg_score
         FROM anon_records WHERE target_uri = ? AND kind = 'rating' AND json_type(anon_json, '$.score') IN ('integer', 'real')`
      ),
      threadVoteSum: this.mainDb.prepare(
        `SELECT COALESCE(SUM(CAST(json_extract(anon_json, '$.direction') AS INTEGER)), 0) AS score
         FROM anon_records WHERE target_uri = ? AND kind = 'vote'
           AND json_extract(anon_json, '$.direction') IN (1, -1)`
      ),
      karmaByUid: this.mainDb.prepare(
        `SELECT deployment_id, kind, COUNT(*) AS cnt
         FROM anon_records WHERE uid_hash = ? AND kind IN ('comment', 'rating', 'vote')
         GROUP BY deployment_id, kind`
      ),
      anonByDep: this.mainDb.prepare(
        `SELECT meta_json, flags, anon_json FROM anon_records WHERE deployment_id = ?`
      ),
      anonByDepData: this.mainDb.prepare(
        `SELECT meta_json, flags, anon_json FROM anon_records WHERE deployment_id = ? AND data_id = ?`
      ),
      anonByDepSince: this.mainDb.prepare(
        `SELECT meta_json, flags, anon_json FROM anon_records WHERE deployment_id = ? AND timestamp >= ?`
      ),
      anonByDepDataSince: this.mainDb.prepare(
        `SELECT meta_json, flags, anon_json FROM anon_records WHERE deployment_id = ? AND data_id = ? AND timestamp >= ?`
      ),
    };
  }

  private isDbEmpty(): boolean {
    const tables = ["organizations", "deployments", "unions", "kv_meta", "user_flags", "anon_records"];
    for (const t of tables) {
      const row = this.mainDb.prepare(`SELECT 1 AS ok FROM ${t} LIMIT 1`).get();
      if (row) return false;
    }
    const piiRow = this.piiDb.prepare(`SELECT 1 AS ok FROM pii_records LIMIT 1`).get();
    return !piiRow;
  }

  loadSync(state: NodeSnapshot, piiVault: PiiSnapshot): { migratedFromLegacy: boolean } {
    let migratedFromLegacy = false;
    const legacy = loadLegacyJsonFiles(this.dataDir);
    if (legacy.hasLegacy && this.isDbEmpty()) {
      this.migrateFromSnapshot(legacy.snapshot, legacy.piiVault);
      archiveLegacyFile(path.join(this.dataDir, "ftdp-state.json"));
      archiveLegacyFile(path.join(this.dataDir, "ftdp-pii-vault.json"));
      migratedFromLegacy = true;
    }

    // Hydrate control-plane tables
    state.organizations = {};
    for (const row of this.mainDb.prepare(`SELECT id, value_json FROM organizations`).all()) {
      state.organizations[String(row.id)] = JSON.parse(String(row.value_json)) as OrganizationRecord;
    }
    state.deployments = {};
    for (const row of this.mainDb.prepare(`SELECT id, value_json FROM deployments`).all()) {
      state.deployments[String(row.id)] = JSON.parse(String(row.value_json)) as DeploymentConfig;
    }
    state.unions = {};
    for (const row of this.mainDb.prepare(`SELECT id, value_json FROM unions`).all()) {
      state.unions[String(row.id)] = JSON.parse(String(row.value_json)) as DataUnionRecord;
    }
    state.marketOffers = {};
    state.domains = {};
    for (const row of this.mainDb.prepare(`SELECT key, value_json FROM kv_meta`).all()) {
      const k = String(row.key);
      const val = JSON.parse(String(row.value_json));
      if (k === "marketOffers") state.marketOffers = val as Record<string, MarketOfferSummary[]>;
      else if (k === "domains") state.domains = val as Record<string, DomainVerificationRecord[]>;
      else if (k === "deploymentWriteTokens") state.deploymentWriteTokens = val as Record<string, string>;
      else if (k === "acpGrants") state.acpGrants = val as NodeSnapshot["acpGrants"];
      else if (k === "agentic") state.agentic = val as Record<string, unknown>;
    }

    // Hydrate user_flags
    state.userFlags = {};
    for (const row of this.mainDb.prepare(`SELECT deployment_id, uid_hash, flags FROM user_flags`).all()) {
      const depId = String(row.deployment_id);
      if (!state.userFlags[depId]) state.userFlags[depId] = {};
      state.userFlags[depId][String(row.uid_hash)] = String(row.flags);
    }

    // Hydrate anon_records
    state.anonRecords = {};
    for (const row of this.mainDb.prepare(`SELECT deployment_id, flags, meta_json, anon_json FROM anon_records`).all()) {
      const depId = String(row.deployment_id);
      if (!state.anonRecords[depId]) state.anonRecords[depId] = [];
      state.anonRecords[depId].push({
        meta: JSON.parse(String(row.meta_json)),
        flags: String(row.flags),
        anon: JSON.parse(String(row.anon_json)),
      });
    }

    // Hydrate physically segregated pii_records
    piiVault.piiRecords = {};
    for (const row of this.piiDb
      .prepare(`SELECT deployment_id, record_id, uid_hash, pii_json, stored_at FROM pii_records`)
      .all()) {
      const depId = String(row.deployment_id);
      if (!piiVault.piiRecords[depId]) piiVault.piiRecords[depId] = [];
      piiVault.piiRecords[depId].push({
        recordId: String(row.record_id),
        deploymentId: depId,
        uidHash: String(row.uid_hash),
        pii: JSON.parse(String(row.pii_json)),
        storedAt: Number(row.stored_at),
      });
    }

    return { migratedFromLegacy };
  }

  private migrateFromSnapshot(snapshot: NodeSnapshot, piiVault: PiiSnapshot): void {
    const nowSec = Math.floor(Date.now() / 1000);
    this.mainDb.exec("BEGIN IMMEDIATE");
    try {
      for (const [id, org] of Object.entries(snapshot.organizations || {})) {
        this.stmts.upsertOrg.run(id, JSON.stringify(org));
      }
      for (const [id, dep] of Object.entries(snapshot.deployments || {})) {
        this.stmts.upsertDep.run(id, JSON.stringify(dep));
      }
      for (const [id, union] of Object.entries(snapshot.unions || {})) {
        this.stmts.upsertUnion.run(id, JSON.stringify(union));
      }
      for (const key of CONTROL_PLANE_KV_KEYS) {
        const val = snapshot[key];
        if (val !== undefined) {
          this.stmts.upsertKv.run(key, JSON.stringify(val), nowSec);
        }
      }
      for (const [depId, flagsMap] of Object.entries(snapshot.userFlags || {})) {
        for (const [uidHash, flags] of Object.entries(flagsMap || {})) {
          this.stmts.upsertFlag.run(depId, uidHash.toLowerCase(), String(flags));
        }
      }
      for (const [depId, recs] of Object.entries(snapshot.anonRecords || {})) {
        for (const rec of recs || []) {
          const { kind, targetUri } = extractCommentFields(rec.anon || {});
          this.stmts.insertAnon.run(
            depId,
            rec.meta.recordId,
            rec.meta.uidHash.toLowerCase(),
            (rec.meta.dataId || "").toLowerCase(),
            rec.meta.timestamp,
            kind,
            targetUri,
            rec.flags,
            JSON.stringify(rec.meta),
            JSON.stringify(rec.anon || {})
          );
        }
      }
      this.mainDb.exec("COMMIT");
    } catch (err) {
      this.mainDb.exec("ROLLBACK");
      throw err;
    }

    const piiEntries = Object.entries(piiVault.piiRecords || {});
    if (piiEntries.length > 0) {
      this.piiDb.exec("BEGIN IMMEDIATE");
      try {
        for (const [depId, recs] of piiEntries) {
          for (const rec of recs || []) {
            this.stmts.insertPii.run(
              depId,
              rec.recordId,
              rec.uidHash.toLowerCase(),
              JSON.stringify(rec.pii || {}),
              rec.storedAt || nowSec
            );
          }
        }
        this.piiDb.exec("COMMIT");
      } catch (err) {
        this.piiDb.exec("ROLLBACK");
        throw err;
      }
    }
  }

  writeRecords(entries: RecordWriteEntry[]): void {
    if (this.closed || entries.length === 0) return;
    const piiBatch: StoredPiiRecord[] = [];
    const wrapTx = entries.length > 1;

    if (wrapTx) this.mainDb.exec("BEGIN IMMEDIATE");
    try {
      for (const entry of entries) {
        const rec = entry.anon;
        const anonObj = entry.indexOnly ? {} : rec.anon || {};
        const { kind, targetUri } = extractCommentFields(rec.anon || {});
        this.stmts.insertAnon.run(
          entry.deploymentId,
          rec.meta.recordId,
          rec.meta.uidHash.toLowerCase(),
          (rec.meta.dataId || "").toLowerCase(),
          rec.meta.timestamp,
          kind,
          targetUri,
          rec.flags,
          JSON.stringify(rec.meta),
          JSON.stringify(anonObj)
        );
        if (entry.flagsChanged) {
          this.stmts.upsertFlag.run(entry.deploymentId, rec.meta.uidHash.toLowerCase(), rec.flags);
        }
        if (entry.pii && !entry.indexOnly) {
          piiBatch.push(entry.pii);
        }
      }
      if (wrapTx) this.mainDb.exec("COMMIT");
    } catch (err) {
      if (wrapTx) this.mainDb.exec("ROLLBACK");
      throw err;
    }

    if (piiBatch.length > 0) {
      const wrapPii = piiBatch.length > 1;
      if (wrapPii) this.piiDb.exec("BEGIN IMMEDIATE");
      try {
        for (const p of piiBatch) {
          this.stmts.insertPii.run(
            p.deploymentId,
            p.recordId,
            p.uidHash.toLowerCase(),
            JSON.stringify(p.pii),
            p.storedAt
          );
        }
        if (wrapPii) this.piiDb.exec("COMMIT");
      } catch (err) {
        if (wrapPii) this.piiDb.exec("ROLLBACK");
        throw err;
      }
    }
  }

  saveOrganization(org: OrganizationRecord): void {
    if (this.closed) return;
    this.stmts.upsertOrg.run(org.id, JSON.stringify(org));
  }

  saveDeployment(dep: DeploymentConfig): void {
    if (this.closed) return;
    this.stmts.upsertDep.run(dep.id, JSON.stringify(dep));
  }

  saveUnion(union: DataUnionRecord): void {
    if (this.closed) return;
    this.stmts.upsertUnion.run(union.id, JSON.stringify(union));
  }

  saveKvMeta(key: string, value: unknown): void {
    if (this.closed) return;
    this.stmts.upsertKv.run(key, JSON.stringify(value), Math.floor(Date.now() / 1000));
  }

  setUserFlag(deploymentId: string, uidHash: string, flags: string): void {
    if (this.closed) return;
    this.stmts.upsertFlag.run(deploymentId, uidHash.toLowerCase(), flags);
  }

  persistControlPlane(state: NodeSnapshot): void {
    if (this.closed) return;
    const nowSec = Math.floor(Date.now() / 1000);
    this.mainDb.exec("BEGIN IMMEDIATE");
    try {
      // Sync organizations, deployments, unions (small control-plane tables; never touches anon_records / pii_records)
      const orgIds = new Set(Object.keys(state.organizations || {}));
      for (const row of this.mainDb.prepare(`SELECT id FROM organizations`).all()) {
        const id = String(row.id);
        if (!orgIds.has(id)) this.stmts.deleteOrg.run(id);
      }
      for (const [id, org] of Object.entries(state.organizations || {})) {
        this.stmts.upsertOrg.run(id, JSON.stringify(org));
      }

      const depIds = new Set(Object.keys(state.deployments || {}));
      for (const row of this.mainDb.prepare(`SELECT id FROM deployments`).all()) {
        const id = String(row.id);
        if (!depIds.has(id)) this.stmts.deleteDep.run(id);
      }
      for (const [id, dep] of Object.entries(state.deployments || {})) {
        this.stmts.upsertDep.run(id, JSON.stringify(dep));
      }

      const unionIds = new Set(Object.keys(state.unions || {}));
      for (const row of this.mainDb.prepare(`SELECT id FROM unions`).all()) {
        const id = String(row.id);
        if (!unionIds.has(id)) this.stmts.deleteUnion.run(id);
      }
      for (const [id, union] of Object.entries(state.unions || {})) {
        this.stmts.upsertUnion.run(id, JSON.stringify(union));
      }

      for (const key of CONTROL_PLANE_KV_KEYS) {
        const val = state[key];
        if (val !== undefined) {
          this.stmts.upsertKv.run(key, JSON.stringify(val), nowSec);
        }
      }
      this.mainDb.exec("COMMIT");
    } catch (err) {
      this.mainDb.exec("ROLLBACK");
      throw err;
    }
  }

  deleteDeployment(deploymentId: string): void {
    if (this.closed) return;
    this.mainDb.exec("BEGIN IMMEDIATE");
    try {
      this.stmts.delAnonByDep.run(deploymentId);
      this.stmts.delFlagsByDep.run(deploymentId);
      this.stmts.deleteDep.run(deploymentId);
      this.mainDb.exec("COMMIT");
    } catch (err) {
      this.mainDb.exec("ROLLBACK");
      throw err;
    }
    this.piiDb.exec("BEGIN IMMEDIATE");
    try {
      this.stmts.delPiiByDep.run(deploymentId);
      this.piiDb.exec("COMMIT");
    } catch (err) {
      this.piiDb.exec("ROLLBACK");
      throw err;
    }
  }

  queryCommentThread(targetUri: string, opts?: CommentQueryOptions): CommentThreadResult | null {
    if (this.closed) return null;
    const rawLimit = opts?.limit;
    const limit =
      typeof rawLimit === "number" && Number.isFinite(rawLimit) && rawLimit > 0
        ? Math.min(500, Math.floor(rawLimit))
        : 500;
    const fetchLimit = limit + 1;
    const cursor = parseCommentCursor(opts?.cursor);

    const commentRows = cursor
      ? this.stmts.threadCommentsCursor.all(targetUri, cursor.timestamp, cursor.timestamp, cursor.recordId, fetchLimit)
      : this.stmts.threadCommentsAll.all(targetUri, fetchLimit);
    const ratingRows = cursor
      ? this.stmts.threadRatingsCursor.all(targetUri, cursor.timestamp, cursor.timestamp, cursor.recordId, fetchLimit)
      : this.stmts.threadRatingsAll.all(targetUri, fetchLimit);

    const hasMoreComments = commentRows.length > limit;
    const hasMoreRatings = ratingRows.length > limit;
    const hasMore = hasMoreComments || hasMoreRatings;
    const slicedComments = hasMoreComments ? commentRows.slice(0, limit) : commentRows;
    const slicedRatings = hasMoreRatings ? ratingRows.slice(0, limit) : ratingRows;

    const comments: CommentThreadEntry[] = [];
    for (const row of slicedComments) {
      const anon = JSON.parse(String(row.anon_json)) as Record<string, unknown>;
      if (typeof anon.body !== "string") continue;
      comments.push({
        recordId: String(row.record_id),
        deploymentId: String(row.deployment_id),
        uidHash: String(row.uid_hash),
        parentId: typeof anon.parentId === "string" ? anon.parentId : undefined,
        body: anon.body,
        timestamp: Number(row.timestamp),
      });
    }
    const ratings: RatingThreadEntry[] = [];
    for (const row of slicedRatings) {
      const anon = JSON.parse(String(row.anon_json)) as Record<string, unknown>;
      if (typeof anon.score !== "number") continue;
      ratings.push({
        recordId: String(row.record_id),
        deploymentId: String(row.deployment_id),
        uidHash: String(row.uid_hash),
        score: anon.score,
        maxScore: typeof anon.maxScore === "number" ? anon.maxScore : 5,
        review: typeof anon.review === "string" ? anon.review : undefined,
        timestamp: Number(row.timestamp),
      });
    }

    const totalCommentsRow = this.stmts.threadCommentsCount.get(targetUri);
    const ratingStatsRow = this.stmts.threadRatingsStats.get(targetUri);
    const voteRow = this.stmts.threadVoteSum.get(targetUri);

    const totalCommentCount = Number(totalCommentsRow?.cnt ?? comments.length);
    const totalRatingCount = Number(ratingStatsRow?.cnt ?? ratings.length);
    const avgRaw = ratingStatsRow?.avg_score;
    const averageRating =
      avgRaw !== null && avgRaw !== undefined && Number.isFinite(Number(avgRaw))
        ? Number(Number(avgRaw).toFixed(2))
        : null;
    const voteScore = Number(voteRow?.score ?? 0);

    let nextCursor: string | undefined;
    if (hasMore) {
      const lastC = comments[comments.length - 1];
      const lastR = ratings[ratings.length - 1];
      const pivot =
        hasMoreComments && lastC
          ? lastC
          : hasMoreRatings && lastR
            ? lastR
            : undefined;
      if (pivot) nextCursor = encodeCommentCursor(pivot.timestamp, pivot.recordId);
    }

    return {
      targetUri,
      commentCount: totalCommentCount,
      ratingCount: totalRatingCount,
      averageRating,
      voteScore,
      comments,
      ratings,
      ...(opts?.limit !== undefined || opts?.cursor !== undefined ? { hasMore, ...(nextCursor ? { nextCursor } : {}) } : {}),
    };
  }

  queryKarmaByUid(uidHash: string): KarmaResult | null {
    if (this.closed) return null;
    const normalized = uidHash.toLowerCase();
    const rows = this.stmts.karmaByUid.all(normalized);
    let commentCount = 0;
    let ratingCount = 0;
    let voteCount = 0;
    const deployments = new Set<string>();
    for (const row of rows) {
      const depId = String(row.deployment_id);
      const kind = String(row.kind);
      const cnt = Number(row.cnt || 0);
      if (cnt <= 0) continue;
      if (kind === "comment") commentCount += cnt;
      else if (kind === "rating") ratingCount += cnt;
      else if (kind === "vote") voteCount += cnt;
      deployments.add(depId);
    }
    return {
      uidHash: normalized,
      totalKarma: commentCount * 5 + ratingCount * 3 + voteCount * 1,
      commentCount,
      ratingCount,
      voteCount,
      deployments: Array.from(deployments),
    };
  }

  queryAnonCandidates(params: {
    deploymentId: string;
    dataId?: string;
    sinceTimestamp?: number;
  }): StoredAnonRecord[] | null {
    if (this.closed) return null;
    const dataId = params.dataId?.toLowerCase();
    const rows =
      dataId && params.sinceTimestamp !== undefined
        ? this.stmts.anonByDepDataSince.all(params.deploymentId, dataId, params.sinceTimestamp)
        : dataId
          ? this.stmts.anonByDepData.all(params.deploymentId, dataId)
          : params.sinceTimestamp !== undefined
            ? this.stmts.anonByDepSince.all(params.deploymentId, params.sinceTimestamp)
            : this.stmts.anonByDep.all(params.deploymentId);
    return rows.map((row) => ({
      meta: JSON.parse(String(row.meta_json)),
      flags: String(row.flags),
      anon: JSON.parse(String(row.anon_json)),
    }));
  }

  getRecordCount(deploymentId: string): number | null {
    if (this.closed) return null;
    const row = this.stmts.countAnonByDep.get(deploymentId);
    return Number(row?.cnt ?? 0);
  }

  async flush(): Promise<void> {
    if (this.closed) return;
    try {
      this.mainDb.exec("PRAGMA wal_checkpoint(PASSIVE)");
      this.piiDb.exec("PRAGMA wal_checkpoint(PASSIVE)");
    } catch {
      // Non-fatal; WAL stays durable
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.mainDb.close();
    } catch {
      // ignore
    }
    try {
      this.piiDb.close();
    } catch {
      // ignore
    }
  }
}

interface PgPoolLike {
  query: (text: string, values?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
  end: () => Promise<void>;
}

function createPgPool(connectionString: string): PgPoolLike {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const pg = require("pg") as { Pool: new (cfg: { connectionString: string; max?: number }) => PgPoolLike };
  return new pg.Pool({
    connectionString,
    max: Math.max(2, Math.min(20, Number(process.env.FTDP_PG_POOL_MAX || 10))),
  });
}

export class PostgresStorageBackend implements StorageBackend {
  public readonly driver: StorageDriver;
  private readonly mainPool: PgPoolLike;
  private readonly piiPool: PgPoolLike;
  private readonly dataDir?: string;
  private writeQueue: Promise<void> = Promise.resolve();
  private lastWriteError: Error | null = null;
  private closed = false;

  constructor(databaseUrl: string, opts?: { piiDatabaseUrl?: string; dataDir?: string; driver?: StorageDriver }) {
    this.driver = opts?.driver || "postgres";
    this.dataDir = opts?.dataDir;
    this.mainPool = createPgPool(databaseUrl);
    this.piiPool = opts?.piiDatabaseUrl && opts.piiDatabaseUrl.trim() ? createPgPool(opts.piiDatabaseUrl.trim()) : this.mainPool;
  }

  private enqueue(label: string, fn: () => Promise<void>): void {
    if (this.closed) return;
    this.writeQueue = this.writeQueue
      .then(fn)
      .catch((err) => {
        this.lastWriteError = err instanceof Error ? err : new Error(String(err));
        console.error(JSON.stringify({ level: "error", msg: `postgres write failed (${label})`, error: String(err) }));
      });
  }

  loadSync(_state: NodeSnapshot, _piiVault: PiiSnapshot): { migratedFromLegacy: boolean } {
    // Postgres hydration is asynchronous via `initAsync()`; callers await `store.initAsync()` before listen().
    return { migratedFromLegacy: false };
  }

  async initAsync(state: NodeSnapshot, piiVault: PiiSnapshot): Promise<{ migratedFromLegacy: boolean }> {
    await this.mainPool.query(`
      CREATE TABLE IF NOT EXISTS anon_records (
        deployment_id TEXT NOT NULL,
        record_id TEXT NOT NULL,
        uid_hash TEXT NOT NULL,
        data_id TEXT NOT NULL DEFAULT '',
        timestamp BIGINT NOT NULL,
        kind TEXT,
        target_uri TEXT,
        flags TEXT NOT NULL,
        meta_json JSONB NOT NULL,
        anon_json JSONB NOT NULL,
        PRIMARY KEY (deployment_id, record_id)
      );
      CREATE INDEX IF NOT EXISTS idx_anon_dep_data_ts ON anon_records (deployment_id, data_id, timestamp);
      CREATE INDEX IF NOT EXISTS idx_anon_dep_uid ON anon_records (deployment_id, uid_hash);
      CREATE INDEX IF NOT EXISTS idx_anon_target_ts ON anon_records (target_uri, timestamp, record_id);
      CREATE INDEX IF NOT EXISTS idx_anon_uid_kind ON anon_records (uid_hash, kind);
      CREATE TABLE IF NOT EXISTS user_flags (
        deployment_id TEXT NOT NULL,
        uid_hash TEXT NOT NULL,
        flags TEXT NOT NULL,
        PRIMARY KEY (deployment_id, uid_hash)
      );
      CREATE TABLE IF NOT EXISTS organizations (
        id TEXT PRIMARY KEY,
        value_json JSONB NOT NULL
      );
      CREATE TABLE IF NOT EXISTS deployments (
        id TEXT PRIMARY KEY,
        value_json JSONB NOT NULL
      );
      CREATE TABLE IF NOT EXISTS unions (
        id TEXT PRIMARY KEY,
        value_json JSONB NOT NULL
      );
      CREATE TABLE IF NOT EXISTS kv_meta (
        key TEXT PRIMARY KEY,
        value_json JSONB NOT NULL,
        updated_at BIGINT NOT NULL
      );
    `);

    await this.piiPool.query(`
      CREATE TABLE IF NOT EXISTS pii_records (
        deployment_id TEXT NOT NULL,
        record_id TEXT NOT NULL,
        uid_hash TEXT NOT NULL,
        pii_json JSONB NOT NULL,
        stored_at BIGINT NOT NULL,
        PRIMARY KEY (deployment_id, record_id)
      );
      CREATE INDEX IF NOT EXISTS idx_pii_dep_uid ON pii_records (deployment_id, uid_hash);
    `);

    let migratedFromLegacy = false;
    if (this.dataDir) {
      const legacy = loadLegacyJsonFiles(this.dataDir);
      if (legacy.hasLegacy) {
        const check = await this.mainPool.query(
          `SELECT 1 FROM (
             SELECT 1 FROM organizations LIMIT 1
             UNION ALL SELECT 1 FROM deployments LIMIT 1
             UNION ALL SELECT 1 FROM unions LIMIT 1
             UNION ALL SELECT 1 FROM kv_meta LIMIT 1
             UNION ALL SELECT 1 FROM anon_records LIMIT 1
             UNION ALL SELECT 1 FROM user_flags LIMIT 1
           ) t LIMIT 1`
        );
        if (check.rows.length === 0) {
          await this.migrateFromSnapshotAsync(legacy.snapshot, legacy.piiVault);
          archiveLegacyFile(path.join(this.dataDir, "ftdp-state.json"));
          archiveLegacyFile(path.join(this.dataDir, "ftdp-pii-vault.json"));
          migratedFromLegacy = true;
        }
      }
    }

    const [orgsRes, depsRes, unionsRes, kvRes, flagsRes, anonRes, piiRes] = await Promise.all([
      this.mainPool.query(`SELECT id, value_json FROM organizations`),
      this.mainPool.query(`SELECT id, value_json FROM deployments`),
      this.mainPool.query(`SELECT id, value_json FROM unions`),
      this.mainPool.query(`SELECT key, value_json FROM kv_meta`),
      this.mainPool.query(`SELECT deployment_id, uid_hash, flags FROM user_flags`),
      this.mainPool.query(`SELECT deployment_id, flags, meta_json, anon_json FROM anon_records`),
      this.piiPool.query(`SELECT deployment_id, record_id, uid_hash, pii_json, stored_at FROM pii_records`),
    ]);

    state.organizations = {};
    for (const r of orgsRes.rows) state.organizations[String(r.id)] = r.value_json as OrganizationRecord;
    state.deployments = {};
    for (const r of depsRes.rows) state.deployments[String(r.id)] = r.value_json as DeploymentConfig;
    state.unions = {};
    for (const r of unionsRes.rows) state.unions[String(r.id)] = r.value_json as DataUnionRecord;
    state.marketOffers = {};
    state.domains = {};
    for (const r of kvRes.rows) {
      const k = String(r.key);
      if (k === "marketOffers") state.marketOffers = r.value_json as Record<string, MarketOfferSummary[]>;
      else if (k === "domains") state.domains = r.value_json as Record<string, DomainVerificationRecord[]>;
      else if (k === "deploymentWriteTokens") state.deploymentWriteTokens = r.value_json as Record<string, string>;
      else if (k === "acpGrants") state.acpGrants = r.value_json as NodeSnapshot["acpGrants"];
      else if (k === "agentic") state.agentic = r.value_json as Record<string, unknown>;
    }
    state.userFlags = {};
    for (const r of flagsRes.rows) {
      const depId = String(r.deployment_id);
      if (!state.userFlags[depId]) state.userFlags[depId] = {};
      state.userFlags[depId][String(r.uid_hash)] = String(r.flags);
    }
    state.anonRecords = {};
    for (const r of anonRes.rows) {
      const depId = String(r.deployment_id);
      if (!state.anonRecords[depId]) state.anonRecords[depId] = [];
      state.anonRecords[depId].push({
        meta: r.meta_json as StoredAnonRecord["meta"],
        flags: String(r.flags),
        anon: r.anon_json as Record<string, unknown>,
      });
    }
    piiVault.piiRecords = {};
    for (const r of piiRes.rows) {
      const depId = String(r.deployment_id);
      if (!piiVault.piiRecords[depId]) piiVault.piiRecords[depId] = [];
      piiVault.piiRecords[depId].push({
        recordId: String(r.record_id),
        deploymentId: depId,
        uidHash: String(r.uid_hash),
        pii: r.pii_json as Record<string, unknown>,
        storedAt: Number(r.stored_at),
      });
    }

    return { migratedFromLegacy };
  }

  private async migrateFromSnapshotAsync(snapshot: NodeSnapshot, piiVault: PiiSnapshot): Promise<void> {
    const nowSec = Math.floor(Date.now() / 1000);
    for (const [id, org] of Object.entries(snapshot.organizations || {})) {
      await this.mainPool.query(
        `INSERT INTO organizations (id, value_json) VALUES ($1, $2::jsonb)
         ON CONFLICT (id) DO UPDATE SET value_json = EXCLUDED.value_json`,
        [id, JSON.stringify(org)]
      );
    }
    for (const [id, dep] of Object.entries(snapshot.deployments || {})) {
      await this.mainPool.query(
        `INSERT INTO deployments (id, value_json) VALUES ($1, $2::jsonb)
         ON CONFLICT (id) DO UPDATE SET value_json = EXCLUDED.value_json`,
        [id, JSON.stringify(dep)]
      );
    }
    for (const [id, union] of Object.entries(snapshot.unions || {})) {
      await this.mainPool.query(
        `INSERT INTO unions (id, value_json) VALUES ($1, $2::jsonb)
         ON CONFLICT (id) DO UPDATE SET value_json = EXCLUDED.value_json`,
        [id, JSON.stringify(union)]
      );
    }
    for (const key of CONTROL_PLANE_KV_KEYS) {
      const val = snapshot[key];
      if (val !== undefined) {
        await this.mainPool.query(
          `INSERT INTO kv_meta (key, value_json, updated_at) VALUES ($1, $2::jsonb, $3)
           ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = EXCLUDED.updated_at`,
          [key, JSON.stringify(val), nowSec]
        );
      }
    }
    for (const [depId, flagsMap] of Object.entries(snapshot.userFlags || {})) {
      for (const [uidHash, flags] of Object.entries(flagsMap || {})) {
        await this.mainPool.query(
          `INSERT INTO user_flags (deployment_id, uid_hash, flags) VALUES ($1, $2, $3)
           ON CONFLICT (deployment_id, uid_hash) DO UPDATE SET flags = EXCLUDED.flags`,
          [depId, uidHash.toLowerCase(), String(flags)]
        );
      }
    }
    for (const [depId, recs] of Object.entries(snapshot.anonRecords || {})) {
      for (const rec of recs || []) {
        const { kind, targetUri } = extractCommentFields(rec.anon || {});
        await this.mainPool.query(
          `INSERT INTO anon_records
            (deployment_id, record_id, uid_hash, data_id, timestamp, kind, target_uri, flags, meta_json, anon_json)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb)
           ON CONFLICT (deployment_id, record_id) DO NOTHING`,
          [
            depId,
            rec.meta.recordId,
            rec.meta.uidHash.toLowerCase(),
            (rec.meta.dataId || "").toLowerCase(),
            rec.meta.timestamp,
            kind,
            targetUri,
            rec.flags,
            JSON.stringify(rec.meta),
            JSON.stringify(rec.anon || {}),
          ]
        );
      }
    }
    for (const [depId, recs] of Object.entries(piiVault.piiRecords || {})) {
      for (const rec of recs || []) {
        await this.piiPool.query(
          `INSERT INTO pii_records (deployment_id, record_id, uid_hash, pii_json, stored_at)
           VALUES ($1, $2, $3, $4::jsonb, $5)
           ON CONFLICT (deployment_id, record_id) DO NOTHING`,
          [depId, rec.recordId, rec.uidHash.toLowerCase(), JSON.stringify(rec.pii || {}), rec.storedAt || nowSec]
        );
      }
    }
  }

  writeRecords(entries: RecordWriteEntry[]): void {
    if (entries.length === 0) return;
    const copy = entries.slice();
    this.enqueue("writeRecords", async () => {
      for (let i = 0; i < copy.length; i += 200) {
        const chunk = copy.slice(i, i + 200);
        const params: unknown[] = [];
        const placeholders: string[] = [];
        let p = 1;
        for (const e of chunk) {
          const anonObj = e.indexOnly ? {} : e.anon.anon || {};
          const { kind, targetUri } = extractCommentFields(e.anon.anon || {});
          placeholders.push(`($${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++}::jsonb,$${p++}::jsonb)`);
          params.push(
            e.deploymentId,
            e.anon.meta.recordId,
            e.anon.meta.uidHash.toLowerCase(),
            (e.anon.meta.dataId || "").toLowerCase(),
            e.anon.meta.timestamp,
            kind,
            targetUri,
            e.anon.flags,
            JSON.stringify(e.anon.meta),
            JSON.stringify(anonObj)
          );
        }
        await this.mainPool.query(
          `INSERT INTO anon_records
            (deployment_id, record_id, uid_hash, data_id, timestamp, kind, target_uri, flags, meta_json, anon_json)
           VALUES ${placeholders.join(",")}
           ON CONFLICT (deployment_id, record_id) DO NOTHING`,
          params
        );

        const flagChanges = chunk.filter((e) => e.flagsChanged);
        if (flagChanges.length > 0) {
          const dedup = new Map<string, { depId: string; uid: string; flags: string }>();
          for (const e of flagChanges) {
            const uid = e.anon.meta.uidHash.toLowerCase();
            dedup.set(`${e.deploymentId}|${uid}`, { depId: e.deploymentId, uid, flags: e.anon.flags });
          }
          const fp: unknown[] = [];
          const fph: string[] = [];
          let fpIdx = 1;
          for (const row of dedup.values()) {
            fph.push(`($${fpIdx++},$${fpIdx++},$${fpIdx++})`);
            fp.push(row.depId, row.uid, row.flags);
          }
          await this.mainPool.query(
            `INSERT INTO user_flags (deployment_id, uid_hash, flags) VALUES ${fph.join(",")}
             ON CONFLICT (deployment_id, uid_hash) DO UPDATE SET flags = EXCLUDED.flags`,
            fp
          );
        }

        const piiItems = chunk.filter((e) => e.pii && !e.indexOnly).map((e) => e.pii!);
        if (piiItems.length > 0) {
          const pp: unknown[] = [];
          const pph: string[] = [];
          let ppIdx = 1;
          for (const item of piiItems) {
            pph.push(`($${ppIdx++},$${ppIdx++},$${ppIdx++},$${ppIdx++}::jsonb,$${ppIdx++})`);
            pp.push(item.deploymentId, item.recordId, item.uidHash.toLowerCase(), JSON.stringify(item.pii), item.storedAt);
          }
          await this.piiPool.query(
            `INSERT INTO pii_records (deployment_id, record_id, uid_hash, pii_json, stored_at)
             VALUES ${pph.join(",")}
             ON CONFLICT (deployment_id, record_id) DO NOTHING`,
            pp
          );
        }
      }
    });
  }

  setUserFlag(deploymentId: string, uidHash: string, flags: string): void {
    const uid = uidHash.toLowerCase();
    this.enqueue("setUserFlag", async () => {
      await this.mainPool.query(
        `INSERT INTO user_flags (deployment_id, uid_hash, flags) VALUES ($1, $2, $3)
         ON CONFLICT (deployment_id, uid_hash) DO UPDATE SET flags = EXCLUDED.flags`,
        [deploymentId, uid, flags]
      );
    });
  }

  persistControlPlane(state: NodeSnapshot): void {
    const orgEntries = Object.entries(state.organizations || {}).map(([k, v]) => [k, JSON.stringify(v)] as const);
    const depEntries = Object.entries(state.deployments || {}).map(([k, v]) => [k, JSON.stringify(v)] as const);
    const unionEntries = Object.entries(state.unions || {}).map(([k, v]) => [k, JSON.stringify(v)] as const);
    const kvEntries: Array<[string, string]> = [];
    for (const key of CONTROL_PLANE_KV_KEYS) {
      const val = state[key];
      if (val !== undefined) kvEntries.push([key, JSON.stringify(val)]);
    }
    const nowSec = Math.floor(Date.now() / 1000);
    this.enqueue("persistControlPlane", async () => {
      for (const [id, json] of orgEntries) {
        await this.mainPool.query(
          `INSERT INTO organizations (id, value_json) VALUES ($1, $2::jsonb)
           ON CONFLICT (id) DO UPDATE SET value_json = EXCLUDED.value_json`,
          [id, json]
        );
      }
      for (const [id, json] of depEntries) {
        await this.mainPool.query(
          `INSERT INTO deployments (id, value_json) VALUES ($1, $2::jsonb)
           ON CONFLICT (id) DO UPDATE SET value_json = EXCLUDED.value_json`,
          [id, json]
        );
      }
      for (const [id, json] of unionEntries) {
        await this.mainPool.query(
          `INSERT INTO unions (id, value_json) VALUES ($1, $2::jsonb)
           ON CONFLICT (id) DO UPDATE SET value_json = EXCLUDED.value_json`,
          [id, json]
        );
      }
      for (const [k, json] of kvEntries) {
        await this.mainPool.query(
          `INSERT INTO kv_meta (key, value_json, updated_at) VALUES ($1, $2::jsonb, $3)
           ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = EXCLUDED.updated_at`,
          [k, json, nowSec]
        );
      }
    });
  }

  deleteDeployment(deploymentId: string): void {
    this.enqueue("deleteDeployment", async () => {
      await this.mainPool.query(`DELETE FROM anon_records WHERE deployment_id = $1`, [deploymentId]);
      await this.mainPool.query(`DELETE FROM user_flags WHERE deployment_id = $1`, [deploymentId]);
      await this.mainPool.query(`DELETE FROM deployments WHERE id = $1`, [deploymentId]);
      await this.piiPool.query(`DELETE FROM pii_records WHERE deployment_id = $1`, [deploymentId]);
    });
  }

  async flush(): Promise<void> {
    await this.writeQueue;
    if (this.lastWriteError) {
      const err = this.lastWriteError;
      this.lastWriteError = null;
      throw err;
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    void this.mainPool.end().catch(() => {});
    if (this.piiPool !== this.mainPool) {
      void this.piiPool.end().catch(() => {});
    }
  }
}

export class FileStorageBackend implements StorageBackend {
  public readonly driver: StorageDriver = "file";
  private readonly dataDir: string;
  private lastPiiWrittenHash = "";

  constructor(dataDir: string) {
    this.dataDir = dataDir;
  }

  private get statePath(): string {
    return path.join(this.dataDir, "ftdp-state.json");
  }

  private get piiPath(): string {
    return path.join(this.dataDir, "ftdp-pii-vault.json");
  }

  loadSync(state: NodeSnapshot, piiVault: PiiSnapshot): { migratedFromLegacy: boolean } {
    fs.mkdirSync(this.dataDir, { recursive: true });
    if (fs.existsSync(this.statePath)) {
      const loaded = JSON.parse(fs.readFileSync(this.statePath, "utf8")) as Partial<NodeSnapshot>;
      state.organizations = loaded.organizations || {};
      state.deployments = loaded.deployments || {};
      state.unions = loaded.unions || {};
      state.userFlags = loaded.userFlags || {};
      state.anonRecords = loaded.anonRecords || {};
      state.marketOffers = loaded.marketOffers || {};
      state.domains = loaded.domains || {};
      if (loaded.deploymentWriteTokens) state.deploymentWriteTokens = loaded.deploymentWriteTokens;
      if (loaded.acpGrants) state.acpGrants = loaded.acpGrants;
      if (loaded.agentic) state.agentic = loaded.agentic;
    }
    if (fs.existsSync(this.piiPath)) {
      const raw = fs.readFileSync(this.piiPath, "utf8");
      const loadedPii = JSON.parse(raw) as Partial<PiiSnapshot>;
      piiVault.piiRecords = loadedPii.piiRecords || {};
      this.lastPiiWrittenHash = crypto.createHash("sha256").update(raw, "utf8").digest("hex");
    }
    return { migratedFromLegacy: false };
  }

  writeRecords(_entries: RecordWriteEntry[]): void {
    // Handled via dirty-tracked persistControlPlane so writes coalesce cleanly and never rewrite unchanged PII vault.
  }

  setUserFlag(_deploymentId: string, _uidHash: string, _flags: string): void {
    // Included in state snapshot when persisted.
  }

  persistControlPlane(
    state: NodeSnapshot,
    piiVault: PiiSnapshot,
    opts?: { piiDirty?: boolean; forceDirSync?: boolean }
  ): void {
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    const tmpSuffix = `${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    writeAtomicPrivateFile(this.statePath, JSON.stringify(state), tmpSuffix);
    // Only rewrite the physically segregated PII vault when PII actually changed
    if (opts?.piiDirty !== false) {
      const piiRaw = JSON.stringify(piiVault);
      const piiHash = crypto.createHash("sha256").update(piiRaw, "utf8").digest("hex");
      if (piiHash !== this.lastPiiWrittenHash) {
        writeAtomicPrivateFile(this.piiPath, piiRaw, tmpSuffix);
        this.lastPiiWrittenHash = piiHash;
      }
    }
    if (opts?.forceDirSync) {
      try {
        const dirFd = fs.openSync(this.dataDir, "r");
        try {
          fs.fsyncSync(dirFd);
        } finally {
          fs.closeSync(dirFd);
        }
      } catch {
        // Ignore EINVAL/EPERM on platforms that disallow fsync on directory descriptors
      }
    }
  }

  deleteDeployment(_deploymentId: string): void {
    // Handled by persistControlPlane after store mutates in-memory maps
  }

  async flush(): Promise<void> {}

  close(): void {}
}

export function createStorageBackend(
  dataDir?: string,
  env: NodeJS.ProcessEnv = process.env
): StorageBackend | null {
  const driver = resolveStorageDriver(dataDir, env);
  if (driver === "memory") return null;
  if (driver === "postgres") {
    return new PostgresStorageBackend(env.DATABASE_URL!.trim(), {
      piiDatabaseUrl: env.PII_DATABASE_URL,
      dataDir,
      driver: "postgres",
    });
  }
  if (driver === "file") {
    return new FileStorageBackend(dataDir!);
  }
  // Both "sqlite" and "defradb" use indexed SQLite WAL locally (or Postgres when DATABASE_URL is set alongside defradb)
  if (driver === "defradb" && env.DATABASE_URL && env.DATABASE_URL.trim()) {
    return new PostgresStorageBackend(env.DATABASE_URL.trim(), {
      piiDatabaseUrl: env.PII_DATABASE_URL,
      dataDir,
      driver: "defradb",
    });
  }
  if (tryLoadNodeSqlite()) {
    return new SqliteStorageBackend(dataDir!, driver);
  }
  console.warn(
    JSON.stringify({
      level: "warn",
      msg: "node:sqlite unavailable on this Node.js version; falling back to dirty-tracked file storage backend",
      nodeVersion: process.version,
    })
  );
  return new FileStorageBackend(dataDir!);
}
