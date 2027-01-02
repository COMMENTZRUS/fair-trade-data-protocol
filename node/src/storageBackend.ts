import crypto from "crypto";
import fs from "fs";
import path from "path";
import { ethers } from "ethers";
import { isValidSolanaPubkey, type DataUnionRecord, type DeploymentConfig, type MarketOfferSummary } from "@ftdp/sdk";
import type { DomainVerificationRecord } from "./domains";
import { scanForRawPii } from "./agentic/piiGuard";
import type { NodeSnapshot, OrganizationRecord, PiiSnapshot, StoredAnonRecord, StoredPiiRecord } from "./store";
import type { StoredComplianceConsent } from "./agentic/complianceProofs";

/**
 * Strips `complianceConsents` from the `agentic` control-plane blob before persisting to `kv_meta`,
 * keeping `kv_meta` tiny forever while consent rows live in the indexed `compliance_consents` SQL table.
 */
function stripComplianceConsentsFromKvValue(key: string, val: unknown): unknown {
  if (key !== "agentic" || !val || typeof val !== "object" || Array.isArray(val)) return val;
  const obj = val as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(obj, "complianceConsents")) return val;
  const copy: Record<string, unknown> = { ...obj };
  delete copy.complianceConsents;
  return copy;
}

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

export interface DefraOutboxPayload {
  record: {
    meta: StoredAnonRecord["meta"];
    flags: string;
    anon: Record<string, unknown>;
  };
  encryptedPiiEnvelope?: {
    piiCiphertext: string;
    kmsKeyVersion: string;
  };
}

export interface DefraOutboxItem {
  id: string;
  deploymentId: string;
  recordId: string;
  payload: DefraOutboxPayload;
  attempts: number;
  nextAttemptAt: number;
  lastError?: string | null;
  createdAt: number;
  leaseUntil?: number;
  deadLetter?: boolean;
}

export interface RecordWriteEntry {
  deploymentId: string;
  anon: StoredAnonRecord;
  pii?: StoredPiiRecord;
  flagsChanged: boolean;
  /** Legacy flag; now keeps indexed `anon_records` intact and only skips local `pii_records` duplication. */
  indexOnly?: boolean;
  /** When true (e.g. DefraDB owns `FtdpPiiVault` and `FTDP_LOCAL_PII_CACHE!=true`), skip persisting `pii_records` locally. */
  skipLocalPii?: boolean;
  /** Optional encrypted-only DefraDB outbox item enqueued atomically in the same SQL transaction as `anon_records`. */
  defraOutboxPayload?: DefraOutboxPayload;
  /** Set at ingest time after zero-PII firewall check (defaults to scanned result). */
  piiClean?: boolean;
}

export interface MeteringTallyRow {
  uidHash: string;
  contributorEvm: string | null;
  contributorSol: string | null;
  flags: string;
  count: number;
}

export interface AnonQueryOptions {
  deploymentId: string;
  dataId?: string;
  sinceTimestamp?: number;
  limit?: number;
  cursor?: string;
}

export interface RecentAnonOptions {
  limit: number;
  dataId?: string;
  sinceTimestamp?: number;
}

export interface IterateAnonOptions {
  sinceTimestamp?: number;
  batchSize?: number;
}

export interface BatchWriteOutcome {
  added: number;
  duplicate: number;
  results: Array<{ recordId: string; status: "accepted" | "duplicate" }>;
}

/** Minimal structural type for Node's built-in `node:sqlite` (`DatabaseSync` / `StatementSync`). */
interface SqliteStatementLike {
  run: (...params: unknown[]) => { changes?: number | bigint } | unknown;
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

function extractAnonIndexFields(anon: Record<string, unknown>, piiCleanOverride?: boolean): {
  kind: string | null;
  targetUri: string | null;
  piiClean: number;
  contributorEvm: string | null;
  contributorSol: string | null;
} {
  const { kind, targetUri } = extractCommentFields(anon);
  const rawEvm = anon.contributorWallet;
  let contributorEvm: string | null = null;
  if (typeof rawEvm === "string" && ethers.isAddress(rawEvm)) {
    try {
      contributorEvm = ethers.getAddress(rawEvm);
    } catch {
      contributorEvm = null;
    }
  }
  const rawSol = anon.contributorSolanaWallet;
  const contributorSol =
    typeof rawSol === "string" && isValidSolanaPubkey(rawSol) ? rawSol : null;
  let piiClean = 1;
  if (piiCleanOverride !== undefined) {
    piiClean = piiCleanOverride ? 1 : 0;
  } else if (Object.keys(anon).length > 0) {
    const anonForPiiScan: Record<string, unknown> = { ...anon };
    if (contributorEvm) delete anonForPiiScan.contributorWallet;
    if (contributorSol) delete anonForPiiScan.contributorSolanaWallet;
    if (scanForRawPii(anonForPiiScan, "ingest.anon")) {
      piiClean = 0;
    }
  }
  return {
    kind,
    targetUri,
    piiClean,
    contributorEvm,
    contributorSol,
  };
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
  try {
    fs.chmodSync(dest, 0o600);
  } catch {
    // Ignore on platforms that do not enforce POSIX chmod
  }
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
    if (loaded.meteringDigests) snapshot.meteringDigests = loaded.meteringDigests;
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
  readonly zeroRamRecords?: boolean;
  loadSync(state: NodeSnapshot, piiVault: PiiSnapshot): { migratedFromLegacy: boolean };
  initAsync?(state: NodeSnapshot, piiVault: PiiSnapshot): Promise<{ migratedFromLegacy: boolean }>;
  writeRecords(entries: RecordWriteEntry[]): void;
  writeRecordsSync?(entries: RecordWriteEntry[]): BatchWriteOutcome;
  writeRecordsAsync?(entries: RecordWriteEntry[]): Promise<BatchWriteOutcome>;
  persistControlPlane(state: NodeSnapshot, piiVault: PiiSnapshot, opts?: { piiDirty?: boolean; forceDirSync?: boolean }): void;
  saveOrganization?(org: OrganizationRecord): void;
  saveDeployment?(dep: DeploymentConfig): void;
  saveUnion?(union: DataUnionRecord): void;
  saveKvMeta?(key: string, value: unknown): void;
  setUserFlag(deploymentId: string, uidHash: string, flags: string): void;
  deleteDeployment(deploymentId: string): void;
  hasRecordId?(deploymentId: string, recordId: string): boolean | null;
  hasRecordIdAsync?(deploymentId: string, recordId: string): Promise<boolean>;
  queryCommentThread?(targetUri: string, opts?: CommentQueryOptions): CommentThreadResult | null;
  queryCommentThreadAsync?(targetUri: string, opts?: CommentQueryOptions): Promise<CommentThreadResult>;
  queryKarmaByUid?(uidHash: string): KarmaResult | null;
  queryKarmaByUidAsync?(uidHash: string): Promise<KarmaResult>;
  queryAnonCandidates?(params: AnonQueryOptions): StoredAnonRecord[] | null;
  queryAnonCandidatesAsync?(params: AnonQueryOptions): Promise<StoredAnonRecord[]>;
  getRecentAnonRecords?(deploymentId: string, opts: RecentAnonOptions): StoredAnonRecord[] | null;
  getRecentAnonRecordsAsync?(deploymentId: string, opts: RecentAnonOptions): Promise<StoredAnonRecord[]>;
  getAnonRecordsByUid?(deploymentId: string, uidHash: string, opts?: { limit?: number }): StoredAnonRecord[] | null;
  getAnonRecordsByUidAsync?(deploymentId: string, uidHash: string, opts?: { limit?: number }): Promise<StoredAnonRecord[]>;
  getPiiRecordsByUid?(deploymentId: string, uidHash: string): StoredPiiRecord[] | null;
  getPiiRecordsByUidAsync?(deploymentId: string, uidHash: string): Promise<StoredPiiRecord[]>;
  getPiiByRecordIds?(deploymentId: string, recordIds: string[]): Map<string, StoredPiiRecord> | null;
  getPiiByRecordIdsAsync?(deploymentId: string, recordIds: string[]): Promise<Map<string, StoredPiiRecord>>;
  iterateAnonRecords?(deploymentId: string, opts?: IterateAnonOptions): Iterable<StoredAnonRecord[]>;
  iterateAnonRecordsAsync?(deploymentId: string, opts?: IterateAnonOptions): AsyncIterable<StoredAnonRecord[]>;
  queryMeteringTallies?(deploymentId: string): MeteringTallyRow[] | null;
  queryMeteringTalliesAsync?(deploymentId: string): Promise<MeteringTallyRow[]>;
  getRecordCount?(deploymentId: string): number | null;
  getRecordCountAsync?(deploymentId: string): Promise<number>;
  getPiiCount?(deploymentId: string): number | null;
  getPiiCountAsync?(deploymentId: string): Promise<number>;
  listDueDefraOutbox?(nowSec: number, limit: number): DefraOutboxItem[];
  listDueDefraOutboxAsync?(nowSec: number, limit: number): Promise<DefraOutboxItem[]>;
  claimDueDefraOutbox?(nowSec: number, limit: number, leaseSec?: number): DefraOutboxItem[];
  claimDueDefraOutboxAsync?(nowSec: number, limit: number, leaseSec?: number): Promise<DefraOutboxItem[]>;
  ackDefraOutbox?(ids: string[]): void;
  ackDefraOutboxAsync?(ids: string[]): Promise<void>;
  nackDefraOutbox?(id: string, nextAttemptAt: number, lastError: string, maxAttempts?: number): void;
  nackDefraOutboxAsync?(id: string, nextAttemptAt: number, lastError: string, maxAttempts?: number): Promise<void>;
  getDefraOutboxDepth?(): number;
  getDefraOutboxDepthAsync?(): Promise<number>;
  getDefraOutboxDeadLetterDepth?(): number;
  getDefraOutboxDeadLetterDepthAsync?(): Promise<number>;
  upsertComplianceConsent?(rec: StoredComplianceConsent): void;
  upsertComplianceConsentAsync?(rec: StoredComplianceConsent): Promise<void>;
  listComplianceConsentsByDeployment?(deploymentId: string): StoredComplianceConsent[];
  listComplianceConsentsByDeploymentAsync?(deploymentId: string): Promise<StoredComplianceConsent[]>;
  listComplianceConsentsByDeploymentAndSubject?(deploymentId: string, subjectHash: string): StoredComplianceConsent[];
  listComplianceConsentsByDeploymentAndSubjectAsync?(deploymentId: string, subjectHash: string): Promise<StoredComplianceConsent[]>;
  listComplianceConsentsBySubjectHashes?(subjectHashes: string[]): StoredComplianceConsent[];
  listComplianceConsentsBySubjectHashesAsync?(subjectHashes: string[]): Promise<StoredComplianceConsent[]>;
  findComplianceConsentByProofHash?(proofOrId: string): StoredComplianceConsent | null;
  findComplianceConsentByProofHashAsync?(proofOrId: string): Promise<StoredComplianceConsent | null>;
  countActiveComplianceConsents?(): number;
  countActiveComplianceConsentsAsync?(): Promise<number>;
  pruneRevokedComplianceConsentsBefore?(cutoffSec: number, limit: number): number;
  pruneRevokedComplianceConsentsBeforeAsync?(cutoffSec: number, limit: number): Promise<number>;
  refreshUserFlagsAsync?(): Promise<Record<string, Record<string, string>>>;
  getLastWritePromise?(): Promise<void> | null;
  hasAsyncWrites?: boolean;
  isHealthy?(): boolean;
  ping?(): Promise<boolean>;
  flush(): Promise<void>;
  close(): void;
}

const CONTROL_PLANE_KV_KEYS = [
  "marketOffers",
  "domains",
  "deploymentWriteTokens",
  "acpGrants",
  "meteringDigests",
  "agentic",
] as const;

export class SqliteStorageBackend implements StorageBackend {
  public readonly driver: StorageDriver;
  public readonly zeroRamRecords = true;
  private readonly mainDb: SqliteDatabaseLike;
  private readonly piiDb: SqliteDatabaseLike;
  private readonly mainDbPath: string;
  private readonly piiDbPath: string;
  private readonly dataDir: string;
  private readonly stmts: {
    insertAnon: SqliteStatementLike;
    hasAnonId: SqliteStatementLike;
    bumpAnonCount: SqliteStatementLike;
    getAnonCountRow: SqliteStatementLike;
    setAnonCountRow: SqliteStatementLike;
    delAnonCountRow: SqliteStatementLike;
    upsertFlag: SqliteStatementLike;
    insertPii: SqliteStatementLike;
    bumpPiiCount: SqliteStatementLike;
    getPiiCountRow: SqliteStatementLike;
    setPiiCountRow: SqliteStatementLike;
    delPiiCountRow: SqliteStatementLike;
    upsertOrg: SqliteStatementLike;
    deleteOrg: SqliteStatementLike;
    upsertDep: SqliteStatementLike;
    deleteDep: SqliteStatementLike;
    upsertUnion: SqliteStatementLike;
    deleteUnion: SqliteStatementLike;
    upsertKv: SqliteStatementLike;
    countAnonByDep: SqliteStatementLike;
    countPiiByDep: SqliteStatementLike;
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
    anonByDepUidLimit: SqliteStatementLike;
    piiByDepUid: SqliteStatementLike;
    meteringByDep: SqliteStatementLike;
    iterAnonAll: SqliteStatementLike;
    iterAnonCursor: SqliteStatementLike;
    enqueueDefraOutbox: SqliteStatementLike;
    listDueDefraOutbox: SqliteStatementLike;
    leaseDefraOutbox: SqliteStatementLike;
    ackDefraOutbox: SqliteStatementLike;
    nackDefraOutbox: SqliteStatementLike;
    countDefraOutbox: SqliteStatementLike;
    countDefraOutboxDeadLetter: SqliteStatementLike;
    delDefraOutboxByDep: SqliteStatementLike;
    upsertComplianceConsent: SqliteStatementLike;
    delComplianceByDep: SqliteStatementLike;
    listComplianceByDep: SqliteStatementLike;
    listComplianceByDepSubject: SqliteStatementLike;
    listComplianceBySubject: SqliteStatementLike;
    findComplianceByProof: SqliteStatementLike;
    countActiveCompliance: SqliteStatementLike;
    pruneRevokedComplianceBefore: SqliteStatementLike;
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
        pii_clean INTEGER NOT NULL DEFAULT 1,
        contributor_evm TEXT,
        contributor_sol TEXT,
        PRIMARY KEY (deployment_id, record_id)
      );
      CREATE TABLE IF NOT EXISTS deployment_counts (
        deployment_id TEXT PRIMARY KEY,
        anon_count INTEGER NOT NULL DEFAULT 0
      );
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
      CREATE TABLE IF NOT EXISTS defra_outbox (
        id TEXT PRIMARY KEY,
        deployment_id TEXT NOT NULL,
        record_id TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt_at INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        created_at INTEGER NOT NULL,
        lease_until INTEGER NOT NULL DEFAULT 0,
        dead_letter INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_defra_outbox_due ON defra_outbox (dead_letter, next_attempt_at, created_at);
      CREATE TABLE IF NOT EXISTS compliance_consents (
        consent_id TEXT PRIMARY KEY,
        deployment_id TEXT NOT NULL,
        subject_hash TEXT NOT NULL,
        consent_proof_hash TEXT NOT NULL,
        revocation_proof_hash TEXT,
        status TEXT NOT NULL,
        is_tombstone INTEGER NOT NULL DEFAULT 0,
        consent_ts_sec INTEGER NOT NULL,
        revoked_at INTEGER,
        record_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_cc_dep ON compliance_consents (deployment_id, consent_ts_sec DESC);
      CREATE INDEX IF NOT EXISTS idx_cc_dep_subject ON compliance_consents (deployment_id, subject_hash);
      CREATE INDEX IF NOT EXISTS idx_cc_subject ON compliance_consents (subject_hash);
      CREATE INDEX IF NOT EXISTS idx_cc_proof ON compliance_consents (consent_proof_hash);
      CREATE INDEX IF NOT EXISTS idx_cc_dep_status ON compliance_consents (deployment_id, status, is_tombstone);
    `);

    // Idempotent column migration for existing SQLite databases created before pii_clean / wallet index / outbox DLQ columns
    const outboxCols = new Set(
      this.mainDb.prepare(`PRAGMA table_info(defra_outbox)`).all().map((c) => String(c.name))
    );
    if (!outboxCols.has("lease_until")) {
      this.mainDb.exec(`ALTER TABLE defra_outbox ADD COLUMN lease_until INTEGER NOT NULL DEFAULT 0`);
    }
    if (!outboxCols.has("dead_letter")) {
      this.mainDb.exec(`ALTER TABLE defra_outbox ADD COLUMN dead_letter INTEGER NOT NULL DEFAULT 0`);
    }
    const existingCols = new Set(
      this.mainDb.prepare(`PRAGMA table_info(anon_records)`).all().map((c) => String(c.name))
    );
    if (!existingCols.has("pii_clean")) {
      this.mainDb.exec(`ALTER TABLE anon_records ADD COLUMN pii_clean INTEGER NOT NULL DEFAULT 1`);
    }
    if (!existingCols.has("contributor_evm")) {
      this.mainDb.exec(`ALTER TABLE anon_records ADD COLUMN contributor_evm TEXT`);
    }
    if (!existingCols.has("contributor_sol")) {
      this.mainDb.exec(`ALTER TABLE anon_records ADD COLUMN contributor_sol TEXT`);
    }

    this.mainDb.exec(`
      CREATE INDEX IF NOT EXISTS idx_anon_dep_data_ts ON anon_records (deployment_id, data_id, timestamp);
      CREATE INDEX IF NOT EXISTS idx_anon_dep_uid ON anon_records (deployment_id, uid_hash);
      CREATE INDEX IF NOT EXISTS idx_anon_dep_ts ON anon_records (deployment_id, timestamp DESC, record_id);
      CREATE INDEX IF NOT EXISTS idx_anon_dep_meter ON anon_records (deployment_id, pii_clean, contributor_evm, contributor_sol);
      CREATE INDEX IF NOT EXISTS idx_anon_target_ts ON anon_records (target_uri, timestamp, record_id);
      CREATE INDEX IF NOT EXISTS idx_anon_uid_kind ON anon_records (uid_hash, kind);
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
      CREATE TABLE IF NOT EXISTS pii_counts (
        deployment_id TEXT PRIMARY KEY,
        pii_count INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_pii_dep_uid ON pii_records (deployment_id, uid_hash);
    `);

    chmodPrivateBestEffort(this.mainDbPath);
    chmodPrivateBestEffort(this.piiDbPath);

    this.stmts = {
      insertAnon: this.mainDb.prepare(
        `INSERT OR IGNORE INTO anon_records
          (deployment_id, record_id, uid_hash, data_id, timestamp, kind, target_uri, flags, meta_json, anon_json, pii_clean, contributor_evm, contributor_sol)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ),
      hasAnonId: this.mainDb.prepare(
        `SELECT 1 AS ok FROM anon_records WHERE deployment_id = ? AND record_id = ? LIMIT 1`
      ),
      bumpAnonCount: this.mainDb.prepare(
        `INSERT INTO deployment_counts (deployment_id, anon_count) VALUES (?, ?)
         ON CONFLICT(deployment_id) DO UPDATE SET anon_count = anon_count + excluded.anon_count`
      ),
      getAnonCountRow: this.mainDb.prepare(`SELECT anon_count FROM deployment_counts WHERE deployment_id = ?`),
      setAnonCountRow: this.mainDb.prepare(
        `INSERT INTO deployment_counts (deployment_id, anon_count) VALUES (?, ?)
         ON CONFLICT(deployment_id) DO UPDATE SET anon_count = excluded.anon_count`
      ),
      delAnonCountRow: this.mainDb.prepare(`DELETE FROM deployment_counts WHERE deployment_id = ?`),
      upsertFlag: this.mainDb.prepare(
        `INSERT INTO user_flags (deployment_id, uid_hash, flags) VALUES (?, ?, ?)
         ON CONFLICT(deployment_id, uid_hash) DO UPDATE SET flags = excluded.flags`
      ),
      insertPii: this.piiDb.prepare(
        `INSERT OR IGNORE INTO pii_records (deployment_id, record_id, uid_hash, pii_json, stored_at)
         VALUES (?, ?, ?, ?, ?)`
      ),
      bumpPiiCount: this.piiDb.prepare(
        `INSERT INTO pii_counts (deployment_id, pii_count) VALUES (?, ?)
         ON CONFLICT(deployment_id) DO UPDATE SET pii_count = pii_count + excluded.pii_count`
      ),
      getPiiCountRow: this.piiDb.prepare(`SELECT pii_count FROM pii_counts WHERE deployment_id = ?`),
      setPiiCountRow: this.piiDb.prepare(
        `INSERT INTO pii_counts (deployment_id, pii_count) VALUES (?, ?)
         ON CONFLICT(deployment_id) DO UPDATE SET pii_count = excluded.pii_count`
      ),
      delPiiCountRow: this.piiDb.prepare(`DELETE FROM pii_counts WHERE deployment_id = ?`),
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
      countPiiByDep: this.piiDb.prepare(`SELECT COUNT(*) AS cnt FROM pii_records WHERE deployment_id = ?`),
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
      anonByDepUidLimit: this.mainDb.prepare(
        `SELECT meta_json, flags, anon_json FROM anon_records
         WHERE deployment_id = ? AND uid_hash = ?
         ORDER BY timestamp DESC, record_id DESC LIMIT ?`
      ),
      piiByDepUid: this.piiDb.prepare(
        `SELECT deployment_id, record_id, uid_hash, pii_json, stored_at FROM pii_records
         WHERE deployment_id = ? AND uid_hash = ?`
      ),
      meteringByDep: this.mainDb.prepare(
        `SELECT uid_hash, contributor_evm, contributor_sol, flags, COUNT(*) AS cnt
         FROM anon_records
         WHERE deployment_id = ? AND pii_clean = 1
         GROUP BY uid_hash, contributor_evm, contributor_sol, flags`
      ),
      iterAnonAll: this.mainDb.prepare(
        `SELECT record_id, timestamp, meta_json, flags, anon_json FROM anon_records
         WHERE deployment_id = ? AND timestamp >= ?
         ORDER BY timestamp ASC, record_id ASC LIMIT ?`
      ),
      iterAnonCursor: this.mainDb.prepare(
        `SELECT record_id, timestamp, meta_json, flags, anon_json FROM anon_records
         WHERE deployment_id = ? AND (timestamp > ? OR (timestamp = ? AND record_id > ?))
         ORDER BY timestamp ASC, record_id ASC LIMIT ?`
      ),
      enqueueDefraOutbox: this.mainDb.prepare(
        `INSERT OR IGNORE INTO defra_outbox
         (id, deployment_id, record_id, payload_json, attempts, next_attempt_at, last_error, created_at, lease_until, dead_letter)
         VALUES (?, ?, ?, ?, 0, ?, NULL, ?, 0, 0)`
      ),
      listDueDefraOutbox: this.mainDb.prepare(
        `SELECT id, deployment_id, record_id, payload_json, attempts, next_attempt_at, last_error, created_at, lease_until, dead_letter
         FROM defra_outbox
         WHERE dead_letter = 0 AND next_attempt_at <= ? AND lease_until <= ?
         ORDER BY created_at ASC LIMIT ?`
      ),
      leaseDefraOutbox: this.mainDb.prepare(
        `UPDATE defra_outbox SET lease_until = ? WHERE id = ?`
      ),
      ackDefraOutbox: this.mainDb.prepare(`DELETE FROM defra_outbox WHERE id = ?`),
      nackDefraOutbox: this.mainDb.prepare(
        `UPDATE defra_outbox
         SET attempts = attempts + 1,
             next_attempt_at = ?,
             last_error = ?,
             lease_until = 0,
             dead_letter = CASE WHEN attempts + 1 >= ? THEN 1 ELSE 0 END
         WHERE id = ?`
      ),
      countDefraOutbox: this.mainDb.prepare(`SELECT COUNT(*) AS cnt FROM defra_outbox WHERE dead_letter = 0`),
      countDefraOutboxDeadLetter: this.mainDb.prepare(`SELECT COUNT(*) AS cnt FROM defra_outbox WHERE dead_letter = 1`),
      delDefraOutboxByDep: this.mainDb.prepare(`DELETE FROM defra_outbox WHERE deployment_id = ?`),
      upsertComplianceConsent: this.mainDb.prepare(
        `INSERT INTO compliance_consents
          (consent_id, deployment_id, subject_hash, consent_proof_hash, revocation_proof_hash, status, is_tombstone, consent_ts_sec, revoked_at, record_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(consent_id) DO UPDATE SET
           deployment_id = excluded.deployment_id,
           subject_hash = excluded.subject_hash,
           consent_proof_hash = excluded.consent_proof_hash,
           revocation_proof_hash = excluded.revocation_proof_hash,
           status = excluded.status,
           is_tombstone = excluded.is_tombstone,
           consent_ts_sec = excluded.consent_ts_sec,
           revoked_at = excluded.revoked_at,
           record_json = excluded.record_json`
      ),
      delComplianceByDep: this.mainDb.prepare(`DELETE FROM compliance_consents WHERE deployment_id = ?`),
      listComplianceByDep: this.mainDb.prepare(
        `SELECT record_json FROM compliance_consents WHERE deployment_id = ? ORDER BY consent_ts_sec DESC`
      ),
      listComplianceByDepSubject: this.mainDb.prepare(
        `SELECT record_json FROM compliance_consents WHERE deployment_id = ? AND subject_hash = ? ORDER BY consent_ts_sec DESC`
      ),
      listComplianceBySubject: this.mainDb.prepare(
        `SELECT record_json FROM compliance_consents WHERE subject_hash = ? ORDER BY consent_ts_sec DESC`
      ),
      findComplianceByProof: this.mainDb.prepare(
        `SELECT record_json FROM compliance_consents WHERE is_tombstone = 0 AND (consent_proof_hash = ? OR consent_id = ?) LIMIT 1`
      ),
      countActiveCompliance: this.mainDb.prepare(
        `SELECT COUNT(*) AS cnt FROM compliance_consents WHERE status = 'active' AND is_tombstone = 0`
      ),
      pruneRevokedComplianceBefore: this.mainDb.prepare(
        `DELETE FROM compliance_consents WHERE consent_id IN (
           SELECT consent_id FROM compliance_consents
           WHERE status = 'revoked' AND COALESCE(revoked_at, consent_ts_sec) < ?
           ORDER BY COALESCE(revoked_at, consent_ts_sec) ASC LIMIT ?
         )`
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

    // Hydrate strictly small control-plane tables + user_flags (zero anon_records / pii_records loaded into V8 RAM)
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
      else if (k === "meteringDigests") state.meteringDigests = val as NodeSnapshot["meteringDigests"];
      else if (k === "agentic") state.agentic = val as Record<string, unknown>;
    }

    // Auto-migrate any legacy in-memory `agentic.complianceConsents` into indexed SQLite table and strip from kv_meta
    if (state.agentic && typeof state.agentic === "object" && !Array.isArray(state.agentic)) {
      const legacyMap = (state.agentic as Record<string, unknown>).complianceConsents as
        | Record<string, StoredComplianceConsent>
        | undefined;
      if (legacyMap && typeof legacyMap === "object") {
        const entries = Object.values(legacyMap).filter((c) => c && typeof c.consentId === "string");
        if (entries.length > 0) {
          this.mainDb.exec("BEGIN IMMEDIATE");
          try {
            for (const c of entries) {
              this.upsertComplianceConsentRaw(c);
            }
            const stripped = stripComplianceConsentsFromKvValue("agentic", state.agentic);
            this.stmts.upsertKv.run("agentic", JSON.stringify(stripped), Math.floor(Date.now() / 1000));
            this.mainDb.exec("COMMIT");
          } catch (err) {
            this.mainDb.exec("ROLLBACK");
            throw err;
          }
        }
        delete (state.agentic as Record<string, unknown>).complianceConsents;
      }
    }

    // Hydrate user_flags (compact map needed for Merkle tree root computation)
    state.userFlags = {};
    for (const row of this.mainDb.prepare(`SELECT deployment_id, uid_hash, flags FROM user_flags`).all()) {
      const depId = String(row.deployment_id);
      if (!state.userFlags[depId]) state.userFlags[depId] = {};
      state.userFlags[depId][String(row.uid_hash)] = String(row.flags);
    }

    state.anonRecords = {};
    piiVault.piiRecords = {};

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
        let added = 0;
        for (const rec of recs || []) {
          const idx = extractAnonIndexFields(rec.anon || {});
          const info = this.stmts.insertAnon.run(
            depId,
            rec.meta.recordId,
            rec.meta.uidHash.toLowerCase(),
            (rec.meta.dataId || "").toLowerCase(),
            rec.meta.timestamp,
            idx.kind,
            idx.targetUri,
            rec.flags,
            JSON.stringify(rec.meta),
            JSON.stringify(rec.anon || {}),
            idx.piiClean,
            idx.contributorEvm,
            idx.contributorSol
          ) as { changes?: number | bigint } | undefined;
          if (Number(info?.changes ?? 0) > 0) added += 1;
        }
        if (added > 0) {
          this.stmts.bumpAnonCount.run(depId, added);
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
          let added = 0;
          for (const rec of recs || []) {
            const info = this.stmts.insertPii.run(
              depId,
              rec.recordId,
              rec.uidHash.toLowerCase(),
              JSON.stringify(rec.pii || {}),
              rec.storedAt || nowSec
            ) as { changes?: number | bigint } | undefined;
            if (Number(info?.changes ?? 0) > 0) added += 1;
          }
          if (added > 0) {
            this.stmts.bumpPiiCount.run(depId, added);
          }
        }
        this.piiDb.exec("COMMIT");
      } catch (err) {
        this.piiDb.exec("ROLLBACK");
        throw err;
      }
    }
  }

  writeRecordsSync(entries: RecordWriteEntry[]): BatchWriteOutcome {
    if (this.closed || entries.length === 0) {
      return { added: 0, duplicate: 0, results: [] };
    }
    const piiBatch: StoredPiiRecord[] = [];
    const results: Array<{ recordId: string; status: "accepted" | "duplicate" }> = [];
    const addedByDep = new Map<string, number>();
    let added = 0;
    let duplicate = 0;
    const wrapTx = entries.length > 1;

    if (wrapTx) this.mainDb.exec("BEGIN IMMEDIATE");
    try {
      for (const entry of entries) {
        const rec = entry.anon;
        // Keep zero-PII `anon_records` fully populated & indexed as the fast SQL query/metering/comment layer even when DefraDB is active
        const anonObj = rec.anon || {};
        const idx = extractAnonIndexFields(anonObj, entry.piiClean);
        const info = this.stmts.insertAnon.run(
          entry.deploymentId,
          rec.meta.recordId,
          rec.meta.uidHash.toLowerCase(),
          (rec.meta.dataId || "").toLowerCase(),
          rec.meta.timestamp,
          idx.kind,
          idx.targetUri,
          rec.flags,
          JSON.stringify(rec.meta),
          JSON.stringify(anonObj),
          idx.piiClean,
          idx.contributorEvm,
          idx.contributorSol
        ) as { changes?: number | bigint } | undefined;
        const inserted = Number(info?.changes ?? 0) > 0;
        if (!inserted) {
          duplicate += 1;
          results.push({ recordId: rec.meta.recordId, status: "duplicate" });
          continue;
        }
        added += 1;
        addedByDep.set(entry.deploymentId, (addedByDep.get(entry.deploymentId) || 0) + 1);
        results.push({ recordId: rec.meta.recordId, status: "accepted" });
        if (entry.flagsChanged) {
          this.stmts.upsertFlag.run(entry.deploymentId, rec.meta.uidHash.toLowerCase(), rec.flags);
        }
        if (entry.defraOutboxPayload) {
          const nowSec = Math.floor(Date.now() / 1000);
          this.stmts.enqueueDefraOutbox.run(
            `${entry.deploymentId}|${rec.meta.recordId}`,
            entry.deploymentId,
            rec.meta.recordId,
            JSON.stringify(entry.defraOutboxPayload),
            0,
            nowSec
          );
        }
        // Skip local PII duplication when DefraDB owns `FtdpPiiVault` (unless FTDP_LOCAL_PII_CACHE=true)
        if (entry.pii && !entry.skipLocalPii && !entry.indexOnly) {
          piiBatch.push(entry.pii);
        }
      }
      for (const [depId, delta] of addedByDep.entries()) {
        this.stmts.bumpAnonCount.run(depId, delta);
      }
      if (wrapTx) this.mainDb.exec("COMMIT");
    } catch (err) {
      if (wrapTx) this.mainDb.exec("ROLLBACK");
      throw err;
    }

    if (piiBatch.length > 0) {
      const piiByDep = new Map<string, number>();
      const wrapPii = piiBatch.length > 1;
      if (wrapPii) this.piiDb.exec("BEGIN IMMEDIATE");
      try {
        for (const p of piiBatch) {
          const info = this.stmts.insertPii.run(
            p.deploymentId,
            p.recordId,
            p.uidHash.toLowerCase(),
            JSON.stringify(p.pii),
            p.storedAt
          ) as { changes?: number | bigint } | undefined;
          if (Number(info?.changes ?? 0) > 0) {
            piiByDep.set(p.deploymentId, (piiByDep.get(p.deploymentId) || 0) + 1);
          }
        }
        for (const [depId, delta] of piiByDep.entries()) {
          this.stmts.bumpPiiCount.run(depId, delta);
        }
        if (wrapPii) this.piiDb.exec("COMMIT");
      } catch (err) {
        if (wrapPii) this.piiDb.exec("ROLLBACK");
        throw err;
      }
    }

    return { added, duplicate, results };
  }

  writeRecords(entries: RecordWriteEntry[]): void {
    this.writeRecordsSync(entries);
  }

  hasRecordId(deploymentId: string, recordId: string): boolean | null {
    if (this.closed) return null;
    const row = this.stmts.hasAnonId.get(deploymentId, recordId);
    return Boolean(row);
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
    this.stmts.upsertKv.run(key, JSON.stringify(stripComplianceConsentsFromKvValue(key, value)), Math.floor(Date.now() / 1000));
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
          const toStore = stripComplianceConsentsFromKvValue(key, val);
          this.stmts.upsertKv.run(key, JSON.stringify(toStore), nowSec);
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
      this.stmts.delAnonCountRow.run(deploymentId);
      this.stmts.delFlagsByDep.run(deploymentId);
      this.stmts.delDefraOutboxByDep.run(deploymentId);
      this.stmts.delComplianceByDep.run(deploymentId);
      this.stmts.deleteDep.run(deploymentId);
      this.mainDb.exec("COMMIT");
    } catch (err) {
      this.mainDb.exec("ROLLBACK");
      throw err;
    }
    this.piiDb.exec("BEGIN IMMEDIATE");
    try {
      this.stmts.delPiiByDep.run(deploymentId);
      this.stmts.delPiiCountRow.run(deploymentId);
      this.piiDb.exec("COMMIT");
    } catch (err) {
      this.piiDb.exec("ROLLBACK");
      throw err;
    }
  }

  listDueDefraOutbox(nowSec: number, limit: number): DefraOutboxItem[] {
    if (this.closed) return [];
    const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
    const rows = this.stmts.listDueDefraOutbox.all(nowSec, nowSec, safeLimit);
    return rows.map((r) => ({
      id: String(r.id),
      deploymentId: String(r.deployment_id),
      recordId: String(r.record_id),
      payload: JSON.parse(String(r.payload_json)) as DefraOutboxPayload,
      attempts: Number(r.attempts || 0),
      nextAttemptAt: Number(r.next_attempt_at || 0),
      lastError: r.last_error === null || r.last_error === undefined ? null : String(r.last_error),
      createdAt: Number(r.created_at || 0),
      leaseUntil: Number(r.lease_until || 0),
      deadLetter: Number(r.dead_letter || 0) === 1,
    }));
  }

  claimDueDefraOutbox(nowSec: number, limit: number, leaseSec = 30): DefraOutboxItem[] {
    if (this.closed) return [];
    const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
    const leaseUntil = nowSec + Math.max(5, Math.floor(leaseSec));
    this.mainDb.exec("BEGIN IMMEDIATE");
    try {
      const rows = this.stmts.listDueDefraOutbox.all(nowSec, nowSec, safeLimit);
      for (const r of rows) {
        this.stmts.leaseDefraOutbox.run(leaseUntil, String(r.id));
      }
      this.mainDb.exec("COMMIT");
      return rows.map((r) => ({
        id: String(r.id),
        deploymentId: String(r.deployment_id),
        recordId: String(r.record_id),
        payload: JSON.parse(String(r.payload_json)) as DefraOutboxPayload,
        attempts: Number(r.attempts || 0),
        nextAttemptAt: Number(r.next_attempt_at || 0),
        lastError: r.last_error === null || r.last_error === undefined ? null : String(r.last_error),
        createdAt: Number(r.created_at || 0),
        leaseUntil,
        deadLetter: Number(r.dead_letter || 0) === 1,
      }));
    } catch (err) {
      this.mainDb.exec("ROLLBACK");
      throw err;
    }
  }

  ackDefraOutbox(ids: string[]): void {
    if (this.closed || ids.length === 0) return;
    const wrap = ids.length > 1;
    if (wrap) this.mainDb.exec("BEGIN IMMEDIATE");
    try {
      for (const id of ids) this.stmts.ackDefraOutbox.run(id);
      if (wrap) this.mainDb.exec("COMMIT");
    } catch (err) {
      if (wrap) this.mainDb.exec("ROLLBACK");
      throw err;
    }
  }

  nackDefraOutbox(id: string, nextAttemptAt: number, lastError: string, maxAttempts = 10): void {
    if (this.closed) return;
    const safeMax = Math.max(1, Math.floor(maxAttempts));
    this.stmts.nackDefraOutbox.run(nextAttemptAt, lastError.slice(0, 300), safeMax, id);
  }

  getDefraOutboxDepth(): number {
    if (this.closed) return 0;
    const row = this.stmts.countDefraOutbox.get();
    return Number(row?.cnt ?? 0);
  }

  getDefraOutboxDeadLetterDepth(): number {
    if (this.closed) return 0;
    const row = this.stmts.countDefraOutboxDeadLetter.get();
    return Number(row?.cnt ?? 0);
  }

  private upsertComplianceConsentRaw(rec: StoredComplianceConsent): void {
    this.stmts.upsertComplianceConsent.run(
      rec.consentId,
      rec.deploymentId,
      rec.subjectHash.toLowerCase(),
      rec.consentProofHash.toLowerCase(),
      rec.revocationProofHash ? rec.revocationProofHash.toLowerCase() : null,
      rec.status,
      rec.isTombstone ? 1 : 0,
      Number(rec.consentTimestampSec || 0),
      rec.revokedAt !== undefined && rec.revokedAt !== null ? Number(rec.revokedAt) : null,
      JSON.stringify(rec)
    );
  }

  upsertComplianceConsent(rec: StoredComplianceConsent): void {
    if (this.closed) return;
    this.upsertComplianceConsentRaw(rec);
  }

  async upsertComplianceConsentAsync(rec: StoredComplianceConsent): Promise<void> {
    this.upsertComplianceConsent(rec);
  }

  listComplianceConsentsByDeployment(deploymentId: string): StoredComplianceConsent[] {
    if (this.closed) return [];
    const rows = this.stmts.listComplianceByDep.all(deploymentId);
    return rows.map((r) => JSON.parse(String(r.record_json)) as StoredComplianceConsent);
  }

  async listComplianceConsentsByDeploymentAsync(deploymentId: string): Promise<StoredComplianceConsent[]> {
    return this.listComplianceConsentsByDeployment(deploymentId);
  }

  listComplianceConsentsByDeploymentAndSubject(deploymentId: string, subjectHash: string): StoredComplianceConsent[] {
    if (this.closed) return [];
    const rows = this.stmts.listComplianceByDepSubject.all(deploymentId, subjectHash.toLowerCase());
    return rows.map((r) => JSON.parse(String(r.record_json)) as StoredComplianceConsent);
  }

  async listComplianceConsentsByDeploymentAndSubjectAsync(
    deploymentId: string,
    subjectHash: string
  ): Promise<StoredComplianceConsent[]> {
    return this.listComplianceConsentsByDeploymentAndSubject(deploymentId, subjectHash);
  }

  listComplianceConsentsBySubjectHashes(subjectHashes: string[]): StoredComplianceConsent[] {
    if (this.closed || subjectHashes.length === 0) return [];
    const seen = new Set<string>();
    const out: StoredComplianceConsent[] = [];
    for (const raw of subjectHashes) {
      const sh = String(raw || "").trim().toLowerCase();
      if (!sh) continue;
      const rows = this.stmts.listComplianceBySubject.all(sh);
      for (const r of rows) {
        const rec = JSON.parse(String(r.record_json)) as StoredComplianceConsent;
        if (!seen.has(rec.consentId)) {
          seen.add(rec.consentId);
          out.push(rec);
        }
      }
    }
    return out;
  }

  async listComplianceConsentsBySubjectHashesAsync(subjectHashes: string[]): Promise<StoredComplianceConsent[]> {
    return this.listComplianceConsentsBySubjectHashes(subjectHashes);
  }

  findComplianceConsentByProofHash(proofOrId: string): StoredComplianceConsent | null {
    if (this.closed) return null;
    const raw = String(proofOrId || "").trim();
    if (!raw) return null;
    const row = this.stmts.findComplianceByProof.get(raw.toLowerCase(), raw);
    if (!row) return null;
    return JSON.parse(String(row.record_json)) as StoredComplianceConsent;
  }

  async findComplianceConsentByProofHashAsync(proofOrId: string): Promise<StoredComplianceConsent | null> {
    return this.findComplianceConsentByProofHash(proofOrId);
  }

  countActiveComplianceConsents(): number {
    if (this.closed) return 0;
    const row = this.stmts.countActiveCompliance.get();
    return Number(row?.cnt ?? 0);
  }

  async countActiveComplianceConsentsAsync(): Promise<number> {
    return this.countActiveComplianceConsents();
  }

  pruneRevokedComplianceConsentsBefore(cutoffSec: number, limit: number): number {
    if (this.closed) return 0;
    const safeLimit = Math.max(1, Math.min(5000, Math.floor(limit)));
    const info = this.stmts.pruneRevokedComplianceBefore.run(Math.floor(cutoffSec), safeLimit) as
      | { changes?: number | bigint }
      | undefined;
    return Number(info?.changes ?? 0);
  }

  async pruneRevokedComplianceConsentsBeforeAsync(cutoffSec: number, limit: number): Promise<number> {
    return this.pruneRevokedComplianceConsentsBefore(cutoffSec, limit);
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

  queryAnonCandidates(params: AnonQueryOptions): StoredAnonRecord[] | null {
    if (this.closed) return null;
    const dataId = params.dataId?.toLowerCase();
    const limit =
      typeof params.limit === "number" && Number.isFinite(params.limit) && params.limit > 0
        ? Math.floor(params.limit)
        : undefined;
    const cursor = parseCommentCursor(params.cursor);
    if (limit !== undefined || cursor) {
      const clauses = ["deployment_id = ?"];
      const args: unknown[] = [params.deploymentId];
      if (dataId) {
        clauses.push("data_id = ?");
        args.push(dataId);
      }
      if (params.sinceTimestamp !== undefined) {
        clauses.push("timestamp >= ?");
        args.push(params.sinceTimestamp);
      }
      if (cursor) {
        clauses.push("(timestamp > ? OR (timestamp = ? AND record_id > ?))");
        args.push(cursor.timestamp, cursor.timestamp, cursor.recordId);
      }
      let sql = `SELECT meta_json, flags, anon_json FROM anon_records WHERE ${clauses.join(" AND ")} ORDER BY timestamp ASC, record_id ASC`;
      if (limit !== undefined) {
        sql += " LIMIT ?";
        args.push(limit);
      }
      const rows = this.mainDb.prepare(sql).all(...args);
      return rows.map((row) => ({
        meta: JSON.parse(String(row.meta_json)),
        flags: String(row.flags),
        anon: JSON.parse(String(row.anon_json)),
      }));
    }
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

  getRecentAnonRecords(deploymentId: string, opts: RecentAnonOptions): StoredAnonRecord[] | null {
    if (this.closed) return null;
    const limit = Math.max(1, Math.min(50_000, Math.floor(opts.limit)));
    const clauses = ["deployment_id = ?"];
    const args: unknown[] = [deploymentId];
    if (opts.dataId) {
      clauses.push("data_id = ?");
      args.push(opts.dataId.toLowerCase());
    }
    if (opts.sinceTimestamp !== undefined) {
      clauses.push("timestamp >= ?");
      args.push(opts.sinceTimestamp);
    }
    args.push(limit);
    const rows = this.mainDb
      .prepare(
        `SELECT meta_json, flags, anon_json FROM anon_records
         WHERE ${clauses.join(" AND ")}
         ORDER BY timestamp DESC, record_id DESC LIMIT ?`
      )
      .all(...args);
    return rows.map((row) => ({
      meta: JSON.parse(String(row.meta_json)),
      flags: String(row.flags),
      anon: JSON.parse(String(row.anon_json)),
    }));
  }

  getAnonRecordsByUid(deploymentId: string, uidHash: string, opts?: { limit?: number }): StoredAnonRecord[] | null {
    if (this.closed) return null;
    const limit = Math.max(1, Math.min(50_000, Math.floor(opts?.limit ?? 1000)));
    const rows = this.stmts.anonByDepUidLimit.all(deploymentId, uidHash.toLowerCase(), limit);
    return rows.map((row) => ({
      meta: JSON.parse(String(row.meta_json)),
      flags: String(row.flags),
      anon: JSON.parse(String(row.anon_json)),
    }));
  }

  getPiiRecordsByUid(deploymentId: string, uidHash: string): StoredPiiRecord[] | null {
    if (this.closed) return null;
    const rows = this.stmts.piiByDepUid.all(deploymentId, uidHash.toLowerCase());
    return rows.map((row) => ({
      recordId: String(row.record_id),
      deploymentId: String(row.deployment_id),
      uidHash: String(row.uid_hash),
      pii: JSON.parse(String(row.pii_json)),
      storedAt: Number(row.stored_at),
    }));
  }

  getPiiByRecordIds(deploymentId: string, recordIds: string[]): Map<string, StoredPiiRecord> | null {
    if (this.closed) return null;
    const out = new Map<string, StoredPiiRecord>();
    if (recordIds.length === 0) return out;
    for (let i = 0; i < recordIds.length; i += 400) {
      const chunk = recordIds.slice(i, i + 400);
      const placeholders = chunk.map(() => "?").join(",");
      const rows = this.piiDb
        .prepare(
          `SELECT deployment_id, record_id, uid_hash, pii_json, stored_at FROM pii_records
           WHERE deployment_id = ? AND record_id IN (${placeholders})`
        )
        .all(deploymentId, ...chunk);
      for (const row of rows) {
        const rec: StoredPiiRecord = {
          recordId: String(row.record_id),
          deploymentId: String(row.deployment_id),
          uidHash: String(row.uid_hash),
          pii: JSON.parse(String(row.pii_json)),
          storedAt: Number(row.stored_at),
        };
        out.set(rec.recordId, rec);
      }
    }
    return out;
  }

  *iterateAnonRecords(deploymentId: string, opts?: IterateAnonOptions): Iterable<StoredAnonRecord[]> {
    if (this.closed) return;
    const batchSize = Math.max(100, Math.min(5000, Math.floor(opts?.batchSize ?? 1000)));
    let lastTs: number | null = null;
    let lastId: string | null = null;
    const sinceTs = opts?.sinceTimestamp ?? 0;

    while (!this.closed) {
      const rows: Array<Record<string, unknown>> =
        lastTs === null || lastId === null
          ? this.stmts.iterAnonAll.all(deploymentId, sinceTs, batchSize)
          : this.stmts.iterAnonCursor.all(deploymentId, lastTs, lastTs, lastId, batchSize);
      if (rows.length === 0) break;
      const chunk: StoredAnonRecord[] = rows.map((row) => ({
        meta: JSON.parse(String(row.meta_json)),
        flags: String(row.flags),
        anon: JSON.parse(String(row.anon_json)),
      }));
      const tail = rows[rows.length - 1];
      lastTs = Number(tail.timestamp);
      lastId = String(tail.record_id);
      yield chunk;
      if (rows.length < batchSize) break;
    }
  }

  queryMeteringTallies(deploymentId: string): MeteringTallyRow[] | null {
    if (this.closed) return null;
    const rows = this.stmts.meteringByDep.all(deploymentId);
    return rows.map((row) => ({
      uidHash: String(row.uid_hash),
      contributorEvm: row.contributor_evm ? String(row.contributor_evm) : null,
      contributorSol: row.contributor_sol ? String(row.contributor_sol) : null,
      flags: String(row.flags),
      count: Number(row.cnt || 0),
    }));
  }

  getRecordCount(deploymentId: string): number | null {
    if (this.closed) return null;
    const counterRow = this.stmts.getAnonCountRow.get(deploymentId);
    if (counterRow && counterRow.anon_count !== undefined && counterRow.anon_count !== null) {
      return Number(counterRow.anon_count);
    }
    const row = this.stmts.countAnonByDep.get(deploymentId);
    const cnt = Number(row?.cnt ?? 0);
    if (cnt > 0) this.stmts.setAnonCountRow.run(deploymentId, cnt);
    return cnt;
  }

  getPiiCount(deploymentId: string): number | null {
    if (this.closed) return null;
    const counterRow = this.stmts.getPiiCountRow.get(deploymentId);
    if (counterRow && counterRow.pii_count !== undefined && counterRow.pii_count !== null) {
      return Number(counterRow.pii_count);
    }
    const row = this.stmts.countPiiByDep.get(deploymentId);
    const cnt = Number(row?.cnt ?? 0);
    if (cnt > 0) this.stmts.setPiiCountRow.run(deploymentId, cnt);
    return cnt;
  }

  isHealthy(): boolean {
    return !this.closed;
  }

  async ping(): Promise<boolean> {
    if (this.closed) return false;
    try {
      this.mainDb.prepare(`SELECT 1 AS ok`).get();
      this.piiDb.prepare(`SELECT 1 AS ok`).get();
      return true;
    } catch {
      return false;
    }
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

interface PgClientLike {
  query: (text: string, values?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
  release: (err?: Error | boolean) => void;
}

interface PgPoolLike {
  query: (text: string, values?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
  connect?: () => Promise<PgClientLike>;
  on?: (event: "error", listener: (err: Error) => void) => void;
  end: () => Promise<void>;
}

function createPgPool(connectionString: string): PgPoolLike {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const pg = require("pg") as { Pool: new (cfg: Record<string, unknown>) => PgPoolLike };
  const wantsSsl =
    process.env.FTDP_PG_SSL === "true" ||
    process.env.PGSSLMODE === "require" ||
    /[?&]sslmode=require\b/i.test(connectionString);
  const rejectUnauthorized = process.env.FTDP_PG_SSL_REJECT_UNAUTHORIZED !== "false";
  const connTimeout = Number(process.env.FTDP_PG_CONNECT_TIMEOUT_MS || 10_000);
  const idleTimeout = Number(process.env.FTDP_PG_IDLE_TIMEOUT_MS || 30_000);
  const stmtTimeout = Number(process.env.FTDP_PG_STATEMENT_TIMEOUT_MS || 30_000);
  const pool = new pg.Pool({
    connectionString,
    max: Math.max(2, Math.min(20, Number(process.env.FTDP_PG_POOL_MAX || 10))),
    connectionTimeoutMillis: Number.isFinite(connTimeout) && connTimeout > 0 ? connTimeout : 10_000,
    idleTimeoutMillis: Number.isFinite(idleTimeout) && idleTimeout > 0 ? idleTimeout : 30_000,
    statement_timeout: Number.isFinite(stmtTimeout) && stmtTimeout > 0 ? stmtTimeout : 30_000,
    ...(wantsSsl ? { ssl: { rejectUnauthorized } } : {}),
  });
  pool.on?.("error", (err) => {
    console.error(JSON.stringify({ level: "error", msg: "postgres idle client error", error: String(err) }));
  });
  return pool;
}

async function runInPgTransaction(
  pool: PgPoolLike,
  fn: (q: (text: string, values?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>) => Promise<void>
): Promise<void> {
  if (!pool.connect) {
    await fn((t, v) => pool.query(t, v));
    return;
  }
  const client = await pool.connect();
  let broken = false;
  try {
    await client.query("BEGIN");
    await fn((t, v) => client.query(t, v));
    await client.query("COMMIT");
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      broken = true;
    }
    throw err;
  } finally {
    client.release(broken ? true : undefined);
  }
}

export class PostgresStorageBackend implements StorageBackend {
  public readonly driver: StorageDriver;
  public readonly zeroRamRecords = true;
  public readonly hasAsyncWrites = true;
  private readonly mainPool: PgPoolLike;
  private readonly piiPool: PgPoolLike;
  private readonly dataDir?: string;
  private readonly inFlight = new Set<Promise<void>>();
  private readonly writeErrorWindowMs = 30_000;
  private lastWriteErrorAtMs = 0;
  private lastWritePromise: Promise<void> | null = null;
  private writeErrors: string[] = [];
  private closed = false;

  constructor(databaseUrl: string, opts?: { piiDatabaseUrl?: string; dataDir?: string; driver?: StorageDriver }) {
    this.driver = opts?.driver || "postgres";
    this.dataDir = opts?.dataDir;
    this.mainPool = createPgPool(databaseUrl);
    this.piiPool = opts?.piiDatabaseUrl && opts.piiDatabaseUrl.trim() ? createPgPool(opts.piiDatabaseUrl.trim()) : this.mainPool;
  }

  private track(label: string, fn: () => Promise<void>): Promise<void> {
    if (this.closed) return Promise.resolve();
    let opErr: string | undefined;
    const rawOp = fn().catch((err) => {
      const msg = `${label}: ${err instanceof Error ? err.message : String(err)}`;
      opErr = msg;
      this.lastWriteErrorAtMs = Date.now();
      if (this.writeErrors.length < 50) this.writeErrors.push(msg);
      console.error(JSON.stringify({ level: "error", msg: `postgres write failed (${label})`, error: String(err) }));
    });
    const tracked = rawOp.then(() => {
      if (opErr) throw new Error(`Postgres write error(s): ${opErr}`);
    });
    // Retain rejection handler on lastWritePromise so unawaited fire-and-forget writes never trigger unhandledRejection
    tracked.catch(() => {});
    this.lastWritePromise = tracked;
    this.inFlight.add(rawOp);
    void rawOp.finally(() => {
      this.inFlight.delete(rawOp);
    });
    return rawOp;
  }

  getLastWritePromise(): Promise<void> | null {
    return this.lastWritePromise;
  }

  isHealthy(): boolean {
    if (this.closed) return false;
    if (this.lastWriteErrorAtMs === 0) return true;
    return Date.now() - this.lastWriteErrorAtMs > this.writeErrorWindowMs;
  }

  async ping(): Promise<boolean> {
    if (this.closed) return false;
    try {
      await this.mainPool.query(`SELECT 1`);
      if (this.piiPool !== this.mainPool) {
        await this.piiPool.query(`SELECT 1`);
      }
      this.lastWriteErrorAtMs = 0;
      return true;
    } catch {
      this.lastWriteErrorAtMs = Date.now();
      return false;
    }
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
        pii_clean INTEGER NOT NULL DEFAULT 1,
        contributor_evm TEXT,
        contributor_sol TEXT,
        PRIMARY KEY (deployment_id, record_id)
      );
      ALTER TABLE anon_records ADD COLUMN IF NOT EXISTS pii_clean INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE anon_records ADD COLUMN IF NOT EXISTS contributor_evm TEXT;
      ALTER TABLE anon_records ADD COLUMN IF NOT EXISTS contributor_sol TEXT;
      CREATE INDEX IF NOT EXISTS idx_anon_dep_data_ts ON anon_records (deployment_id, data_id, timestamp);
      CREATE INDEX IF NOT EXISTS idx_anon_dep_uid ON anon_records (deployment_id, uid_hash);
      CREATE INDEX IF NOT EXISTS idx_anon_dep_ts ON anon_records (deployment_id, timestamp DESC, record_id);
      CREATE INDEX IF NOT EXISTS idx_anon_dep_meter ON anon_records (deployment_id, pii_clean, contributor_evm, contributor_sol);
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
      CREATE TABLE IF NOT EXISTS deployment_counts (
        deployment_id TEXT PRIMARY KEY,
        anon_count BIGINT NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS defra_outbox (
        id TEXT PRIMARY KEY,
        deployment_id TEXT NOT NULL,
        record_id TEXT NOT NULL,
        payload_json JSONB NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt_at BIGINT NOT NULL DEFAULT 0,
        last_error TEXT,
        created_at BIGINT NOT NULL,
        lease_until BIGINT NOT NULL DEFAULT 0,
        dead_letter INTEGER NOT NULL DEFAULT 0
      );
      ALTER TABLE defra_outbox ADD COLUMN IF NOT EXISTS lease_until BIGINT NOT NULL DEFAULT 0;
      ALTER TABLE defra_outbox ADD COLUMN IF NOT EXISTS dead_letter INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX IF NOT EXISTS idx_defra_outbox_due ON defra_outbox (dead_letter, next_attempt_at, created_at);
      CREATE TABLE IF NOT EXISTS compliance_consents (
        consent_id TEXT PRIMARY KEY,
        deployment_id TEXT NOT NULL,
        subject_hash TEXT NOT NULL,
        consent_proof_hash TEXT NOT NULL,
        revocation_proof_hash TEXT,
        status TEXT NOT NULL,
        is_tombstone INTEGER NOT NULL DEFAULT 0,
        consent_ts_sec BIGINT NOT NULL,
        revoked_at BIGINT,
        record_json JSONB NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_cc_dep ON compliance_consents (deployment_id, consent_ts_sec DESC);
      CREATE INDEX IF NOT EXISTS idx_cc_dep_subject ON compliance_consents (deployment_id, subject_hash);
      CREATE INDEX IF NOT EXISTS idx_cc_subject ON compliance_consents (subject_hash);
      CREATE INDEX IF NOT EXISTS idx_cc_proof ON compliance_consents (consent_proof_hash);
      CREATE INDEX IF NOT EXISTS idx_cc_dep_status ON compliance_consents (deployment_id, status, is_tombstone);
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
        const [mainCheck, piiCheck] = await Promise.all([
          this.mainPool.query(
            `SELECT 1 FROM (
               SELECT 1 FROM organizations LIMIT 1
               UNION ALL SELECT 1 FROM deployments LIMIT 1
               UNION ALL SELECT 1 FROM unions LIMIT 1
               UNION ALL SELECT 1 FROM kv_meta LIMIT 1
               UNION ALL SELECT 1 FROM anon_records LIMIT 1
               UNION ALL SELECT 1 FROM user_flags LIMIT 1
             ) t LIMIT 1`
          ),
          this.piiPool.query(`SELECT 1 FROM pii_records LIMIT 1`),
        ]);
        const hasLegacyPii = Object.keys(legacy.piiVault.piiRecords || {}).length > 0;
        const needsMain = mainCheck.rows.length === 0;
        const needsPii = hasLegacyPii && piiCheck.rows.length === 0;
        if (needsMain || needsPii) {
          await this.migrateFromSnapshotAsync(legacy.snapshot, legacy.piiVault, {
            migrateMain: needsMain,
            migratePii: needsPii,
          });
          archiveLegacyFile(path.join(this.dataDir, "ftdp-state.json"));
          archiveLegacyFile(path.join(this.dataDir, "ftdp-pii-vault.json"));
          migratedFromLegacy = true;
        }
      }
    }

    // Hydrate strictly control-plane tables + user_flags (NEVER SELECT * FROM anon_records / pii_records)
    const [orgsRes, depsRes, unionsRes, kvRes, flagsRes] = await Promise.all([
      this.mainPool.query(`SELECT id, value_json FROM organizations`),
      this.mainPool.query(`SELECT id, value_json FROM deployments`),
      this.mainPool.query(`SELECT id, value_json FROM unions`),
      this.mainPool.query(`SELECT key, value_json FROM kv_meta`),
      this.mainPool.query(`SELECT deployment_id, uid_hash, flags FROM user_flags`),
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
      else if (k === "meteringDigests") state.meteringDigests = r.value_json as NodeSnapshot["meteringDigests"];
      else if (k === "agentic") state.agentic = r.value_json as Record<string, unknown>;
    }
    // Auto-migrate any legacy in-memory `agentic.complianceConsents` into indexed Postgres table and strip from kv_meta
    if (state.agentic && typeof state.agentic === "object" && !Array.isArray(state.agentic)) {
      const legacyMap = (state.agentic as Record<string, unknown>).complianceConsents as
        | Record<string, StoredComplianceConsent>
        | undefined;
      if (legacyMap && typeof legacyMap === "object") {
        const entries = Object.values(legacyMap).filter((c) => c && typeof c.consentId === "string");
        if (entries.length > 0) {
          const stripped = stripComplianceConsentsFromKvValue("agentic", state.agentic);
          await runInPgTransaction(this.mainPool, async (q) => {
            for (const rec of entries) {
              await q(
                `INSERT INTO compliance_consents
                  (consent_id, deployment_id, subject_hash, consent_proof_hash, revocation_proof_hash, status, is_tombstone, consent_ts_sec, revoked_at, record_json)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
                 ON CONFLICT (consent_id) DO NOTHING`,
                [
                  rec.consentId,
                  rec.deploymentId,
                  rec.subjectHash.toLowerCase(),
                  rec.consentProofHash.toLowerCase(),
                  rec.revocationProofHash ? rec.revocationProofHash.toLowerCase() : null,
                  rec.status,
                  rec.isTombstone ? 1 : 0,
                  Number(rec.consentTimestampSec || 0),
                  rec.revokedAt !== undefined && rec.revokedAt !== null ? Number(rec.revokedAt) : null,
                  JSON.stringify(rec),
                ]
              );
            }
            await q(
              `INSERT INTO kv_meta (key, value_json, updated_at) VALUES ('agentic', $1::jsonb, $2)
               ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = EXCLUDED.updated_at`,
              [JSON.stringify(stripped), Math.floor(Date.now() / 1000)]
            );
          });
        }
        delete (state.agentic as Record<string, unknown>).complianceConsents;
      }
    }
    state.userFlags = {};
    for (const r of flagsRes.rows) {
      const depId = String(r.deployment_id);
      if (!state.userFlags[depId]) state.userFlags[depId] = {};
      state.userFlags[depId][String(r.uid_hash)] = String(r.flags);
    }
    state.anonRecords = {};
    piiVault.piiRecords = {};

    return { migratedFromLegacy };
  }

  private async migrateFromSnapshotAsync(
    snapshot: NodeSnapshot,
    piiVault: PiiSnapshot,
    opts: { migrateMain: boolean; migratePii: boolean } = { migrateMain: true, migratePii: true }
  ): Promise<void> {
    const nowSec = Math.floor(Date.now() / 1000);
    if (opts.migrateMain) {
      await runInPgTransaction(this.mainPool, async (q) => {
        for (const [id, org] of Object.entries(snapshot.organizations || {})) {
          await q(
            `INSERT INTO organizations (id, value_json) VALUES ($1, $2::jsonb)
             ON CONFLICT (id) DO NOTHING`,
            [id, JSON.stringify(org)]
          );
        }
        for (const [id, dep] of Object.entries(snapshot.deployments || {})) {
          await q(
            `INSERT INTO deployments (id, value_json) VALUES ($1, $2::jsonb)
             ON CONFLICT (id) DO NOTHING`,
            [id, JSON.stringify(dep)]
          );
        }
        for (const [id, union] of Object.entries(snapshot.unions || {})) {
          await q(
            `INSERT INTO unions (id, value_json) VALUES ($1, $2::jsonb)
             ON CONFLICT (id) DO NOTHING`,
            [id, JSON.stringify(union)]
          );
        }
        for (const key of CONTROL_PLANE_KV_KEYS) {
          const val = snapshot[key];
          if (val !== undefined) {
            await q(
              `INSERT INTO kv_meta (key, value_json, updated_at) VALUES ($1, $2::jsonb, $3)
               ON CONFLICT (key) DO NOTHING`,
              [key, JSON.stringify(val), nowSec]
            );
          }
        }
        for (const [depId, flagsMap] of Object.entries(snapshot.userFlags || {})) {
          for (const [uidHash, flags] of Object.entries(flagsMap || {})) {
            await q(
              `INSERT INTO user_flags (deployment_id, uid_hash, flags) VALUES ($1, $2, $3)
               ON CONFLICT (deployment_id, uid_hash) DO NOTHING`,
              [depId, uidHash.toLowerCase(), String(flags)]
            );
          }
        }
        for (const [depId, recs] of Object.entries(snapshot.anonRecords || {})) {
          for (const rec of recs || []) {
            const idx = extractAnonIndexFields(rec.anon || {});
            await q(
              `INSERT INTO anon_records
                (deployment_id, record_id, uid_hash, data_id, timestamp, kind, target_uri, flags, meta_json, anon_json, pii_clean, contributor_evm, contributor_sol)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11, $12, $13)
               ON CONFLICT (deployment_id, record_id) DO NOTHING`,
              [
                depId,
                rec.meta.recordId,
                rec.meta.uidHash.toLowerCase(),
                (rec.meta.dataId || "").toLowerCase(),
                rec.meta.timestamp,
                idx.kind,
                idx.targetUri,
                rec.flags,
                JSON.stringify(rec.meta),
                JSON.stringify(rec.anon || {}),
                idx.piiClean,
                idx.contributorEvm,
                idx.contributorSol,
              ]
            );
          }
        }
      });
    }
    if (opts.migratePii) {
      await runInPgTransaction(this.piiPool, async (q) => {
        for (const [depId, recs] of Object.entries(piiVault.piiRecords || {})) {
          for (const rec of recs || []) {
            await q(
              `INSERT INTO pii_records (deployment_id, record_id, uid_hash, pii_json, stored_at)
               VALUES ($1, $2, $3, $4::jsonb, $5)
               ON CONFLICT (deployment_id, record_id) DO NOTHING`,
              [depId, rec.recordId, rec.uidHash.toLowerCase(), JSON.stringify(rec.pii || {}), rec.storedAt || nowSec]
            );
          }
        }
      });
    }
  }

  async writeRecordsAsync(entries: RecordWriteEntry[]): Promise<BatchWriteOutcome> {
    if (this.closed || entries.length === 0) {
      return { added: 0, duplicate: 0, results: [] };
    }
    const acceptedIds = new Set<string>();
    const insertedFlags = new Map<string, { depId: string; uid: string; flags: string }>();
    const acceptedCountsByDep = new Map<string, number>();
    const piiCandidates = entries
      .filter((e) => e.pii && !e.skipLocalPii && !e.indexOnly)
      .map((e) => e.pii!);
    const samePool = this.piiPool === this.mainPool;

    // When PII lives on a separate Postgres database, write PII FIRST so a piiPool outage
    // never leaves orphaned anon_records / user_flags / defra_outbox rows committed on mainPool.
    const preInsertedPii: Array<{ deploymentId: string; recordId: string }> = [];
    if (!samePool && piiCandidates.length > 0) {
      await runInPgTransaction(this.piiPool, async (q) => {
        for (let i = 0; i < piiCandidates.length; i += 200) {
          const chunk = piiCandidates.slice(i, i + 200);
          const pp: unknown[] = [];
          const pph: string[] = [];
          let ppIdx = 1;
          for (const item of chunk) {
            pph.push(`($${ppIdx++},$${ppIdx++},$${ppIdx++},$${ppIdx++}::jsonb,$${ppIdx++})`);
            pp.push(item.deploymentId, item.recordId, item.uidHash.toLowerCase(), JSON.stringify(item.pii), item.storedAt);
          }
          const res = await q(
            `INSERT INTO pii_records (deployment_id, record_id, uid_hash, pii_json, stored_at)
             VALUES ${pph.join(",")}
             ON CONFLICT (deployment_id, record_id) DO NOTHING
             RETURNING deployment_id, record_id`,
            pp
          );
          for (const row of res.rows) {
            preInsertedPii.push({ deploymentId: String(row.deployment_id), recordId: String(row.record_id) });
          }
        }
      });
    }

    const rollbackPiiKeys = async (keys: Array<{ deploymentId: string; recordId: string }>) => {
      if (keys.length === 0) return;
      const byDep = new Map<string, string[]>();
      for (const k of keys) {
        const list = byDep.get(k.deploymentId) || [];
        list.push(k.recordId);
        byDep.set(k.deploymentId, list);
      }
      for (const [depId, rids] of byDep.entries()) {
        try {
          await this.piiPool.query(
            `DELETE FROM pii_records WHERE deployment_id = $1 AND record_id = ANY($2::text[])`,
            [depId, rids]
          );
        } catch (cleanupErr) {
          console.error(JSON.stringify({ level: "error", msg: "postgres PII compensation cleanup failed", deploymentId: depId, error: String(cleanupErr) }));
        }
      }
    };

    try {
      await runInPgTransaction(this.mainPool, async (q) => {
        for (let i = 0; i < entries.length; i += 200) {
          const chunk = entries.slice(i, i + 200);
          const params: unknown[] = [];
          const placeholders: string[] = [];
          let p = 1;
          for (const e of chunk) {
            // Keep zero-PII `anon_records` fully populated & indexed as the fast SQL query/metering/comment layer even when DefraDB is active
            const anonObj = e.anon.anon || {};
            const idx = extractAnonIndexFields(anonObj, e.piiClean);
            placeholders.push(
              `($${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++}::jsonb,$${p++}::jsonb,$${p++},$${p++},$${p++})`
            );
            params.push(
              e.deploymentId,
              e.anon.meta.recordId,
              e.anon.meta.uidHash.toLowerCase(),
              (e.anon.meta.dataId || "").toLowerCase(),
              e.anon.meta.timestamp,
              idx.kind,
              idx.targetUri,
              e.anon.flags,
              JSON.stringify(e.anon.meta),
              JSON.stringify(anonObj),
              idx.piiClean,
              idx.contributorEvm,
              idx.contributorSol
            );
          }
          const insertedRes = await q(
            `INSERT INTO anon_records
              (deployment_id, record_id, uid_hash, data_id, timestamp, kind, target_uri, flags, meta_json, anon_json, pii_clean, contributor_evm, contributor_sol)
             VALUES ${placeholders.join(",")}
             ON CONFLICT (deployment_id, record_id) DO NOTHING
             RETURNING deployment_id, record_id`,
            params
          );
          for (const row of insertedRes.rows) {
            const dId = String(row.deployment_id);
            const rId = String(row.record_id);
            acceptedIds.add(`${dId}|${rId}`);
            acceptedCountsByDep.set(dId, (acceptedCountsByDep.get(dId) || 0) + 1);
          }

          for (const e of chunk) {
            const key = `${e.deploymentId}|${e.anon.meta.recordId}`;
            if (e.flagsChanged && acceptedIds.has(key)) {
              const uid = e.anon.meta.uidHash.toLowerCase();
              insertedFlags.set(`${e.deploymentId}|${uid}`, { depId: e.deploymentId, uid, flags: e.anon.flags });
            }
          }
        }

        for (const [depId, delta] of acceptedCountsByDep.entries()) {
          if (delta <= 0) continue;
          await q(
            `INSERT INTO deployment_counts (deployment_id, anon_count) VALUES ($1, $2)
             ON CONFLICT (deployment_id) DO UPDATE SET anon_count = deployment_counts.anon_count + EXCLUDED.anon_count`,
            [depId, delta]
          );
        }

        if (insertedFlags.size > 0) {
          const fp: unknown[] = [];
          const fph: string[] = [];
          let fpIdx = 1;
          for (const row of insertedFlags.values()) {
            fph.push(`($${fpIdx++},$${fpIdx++},$${fpIdx++})`);
            fp.push(row.depId, row.uid, row.flags);
          }
          await q(
            `INSERT INTO user_flags (deployment_id, uid_hash, flags) VALUES ${fph.join(",")}
             ON CONFLICT (deployment_id, uid_hash) DO UPDATE SET flags = EXCLUDED.flags`,
            fp
          );
        }

        const outboxItems = entries.filter(
          (e) => e.defraOutboxPayload && acceptedIds.has(`${e.deploymentId}|${e.anon.meta.recordId}`)
        );
        if (outboxItems.length > 0) {
          const nowSec = Math.floor(Date.now() / 1000);
          for (let i = 0; i < outboxItems.length; i += 200) {
            const chunk = outboxItems.slice(i, i + 200);
            const op: unknown[] = [];
            const oph: string[] = [];
            let oIdx = 1;
            for (const e of chunk) {
              oph.push(`($${oIdx++},$${oIdx++},$${oIdx++},$${oIdx++}::jsonb,0,0,NULL,$${oIdx++},0,0)`);
              op.push(
                `${e.deploymentId}|${e.anon.meta.recordId}`,
                e.deploymentId,
                e.anon.meta.recordId,
                JSON.stringify(e.defraOutboxPayload),
                nowSec
              );
            }
            await q(
              `INSERT INTO defra_outbox
                 (id, deployment_id, record_id, payload_json, attempts, next_attempt_at, last_error, created_at, lease_until, dead_letter)
               VALUES ${oph.join(",")}
               ON CONFLICT (id) DO NOTHING`,
              op
            );
          }
        }

        // Single-DB Postgres: insert PII inside the exact same transaction for true atomicity
        if (samePool && piiCandidates.length > 0) {
          const acceptedPii = piiCandidates.filter((item) => acceptedIds.has(`${item.deploymentId}|${item.recordId}`));
          for (let i = 0; i < acceptedPii.length; i += 200) {
            const chunk = acceptedPii.slice(i, i + 200);
            const pp: unknown[] = [];
            const pph: string[] = [];
            let ppIdx = 1;
            for (const item of chunk) {
              pph.push(`($${ppIdx++},$${ppIdx++},$${ppIdx++},$${ppIdx++}::jsonb,$${ppIdx++})`);
              pp.push(item.deploymentId, item.recordId, item.uidHash.toLowerCase(), JSON.stringify(item.pii), item.storedAt);
            }
            await q(
              `INSERT INTO pii_records (deployment_id, record_id, uid_hash, pii_json, stored_at)
               VALUES ${pph.join(",")}
               ON CONFLICT (deployment_id, record_id) DO NOTHING`,
              pp
            );
          }
        }
      });
    } catch (mainErr) {
      if (preInsertedPii.length > 0) {
        await rollbackPiiKeys(preInsertedPii);
      }
      throw mainErr;
    }

    // Remove any pre-inserted PII rows whose corresponding anon_records conflicted as duplicates
    if (!samePool && preInsertedPii.length > 0) {
      const dupPii = preInsertedPii.filter((k) => !acceptedIds.has(`${k.deploymentId}|${k.recordId}`));
      if (dupPii.length > 0) {
        await rollbackPiiKeys(dupPii);
      }
    }

    let added = 0;
    let duplicate = 0;
    const results: Array<{ recordId: string; status: "accepted" | "duplicate" }> = [];
    for (const e of entries) {
      const ok = acceptedIds.has(`${e.deploymentId}|${e.anon.meta.recordId}`);
      if (ok) {
        added += 1;
        results.push({ recordId: e.anon.meta.recordId, status: "accepted" });
      } else {
        duplicate += 1;
        results.push({ recordId: e.anon.meta.recordId, status: "duplicate" });
      }
    }
    return { added, duplicate, results };
  }

  writeRecords(entries: RecordWriteEntry[]): void {
    if (entries.length === 0) return;
    const copy = entries.slice();
    void this.track("writeRecords", async () => {
      await this.writeRecordsAsync(copy);
    });
  }

  async hasRecordIdAsync(deploymentId: string, recordId: string): Promise<boolean> {
    if (this.closed) return false;
    const res = await this.mainPool.query(
      `SELECT 1 FROM anon_records WHERE deployment_id = $1 AND record_id = $2 LIMIT 1`,
      [deploymentId, recordId]
    );
    return res.rows.length > 0;
  }

  async getRecordCountAsync(deploymentId: string): Promise<number> {
    if (this.closed) return 0;
    const cached = await this.mainPool.query(
      `SELECT anon_count FROM deployment_counts WHERE deployment_id = $1`,
      [deploymentId]
    );
    if (cached.rows.length > 0) {
      return Number(cached.rows[0]?.anon_count ?? 0);
    }
    const res = await this.mainPool.query(
      `SELECT COUNT(*)::bigint AS cnt FROM anon_records WHERE deployment_id = $1`,
      [deploymentId]
    );
    const cnt = Number(res.rows[0]?.cnt ?? 0);
    if (cnt > 0) {
      await this.mainPool.query(
        `INSERT INTO deployment_counts (deployment_id, anon_count) VALUES ($1, $2)
         ON CONFLICT (deployment_id) DO NOTHING`,
        [deploymentId, cnt]
      );
    }
    return cnt;
  }

  async getPiiCountAsync(deploymentId: string): Promise<number> {
    if (this.closed) return 0;
    const res = await this.piiPool.query(
      `SELECT COUNT(*)::bigint AS cnt FROM pii_records WHERE deployment_id = $1`,
      [deploymentId]
    );
    return Number(res.rows[0]?.cnt ?? 0);
  }

  async getRecentAnonRecordsAsync(deploymentId: string, opts: RecentAnonOptions): Promise<StoredAnonRecord[]> {
    if (this.closed) return [];
    const limit = Math.max(1, Math.min(50_000, Math.floor(opts.limit)));
    const clauses = ["deployment_id = $1"];
    const args: unknown[] = [deploymentId];
    let p = 2;
    if (opts.dataId) {
      clauses.push(`data_id = $${p++}`);
      args.push(opts.dataId.toLowerCase());
    }
    if (opts.sinceTimestamp !== undefined) {
      clauses.push(`timestamp >= $${p++}`);
      args.push(opts.sinceTimestamp);
    }
    args.push(limit);
    const res = await this.mainPool.query(
      `SELECT meta_json, flags, anon_json FROM anon_records
       WHERE ${clauses.join(" AND ")}
       ORDER BY timestamp DESC, record_id DESC LIMIT $${p}`,
      args
    );
    return res.rows.map((r) => ({
      meta: r.meta_json as StoredAnonRecord["meta"],
      flags: String(r.flags),
      anon: r.anon_json as Record<string, unknown>,
    }));
  }

  async getAnonRecordsByUidAsync(
    deploymentId: string,
    uidHash: string,
    opts?: { limit?: number }
  ): Promise<StoredAnonRecord[]> {
    if (this.closed) return [];
    const limit = Math.max(1, Math.min(50_000, Math.floor(opts?.limit ?? 1000)));
    const res = await this.mainPool.query(
      `SELECT meta_json, flags, anon_json FROM anon_records
       WHERE deployment_id = $1 AND uid_hash = $2
       ORDER BY timestamp DESC, record_id DESC LIMIT $3`,
      [deploymentId, uidHash.toLowerCase(), limit]
    );
    return res.rows.map((r) => ({
      meta: r.meta_json as StoredAnonRecord["meta"],
      flags: String(r.flags),
      anon: r.anon_json as Record<string, unknown>,
    }));
  }

  async getPiiRecordsByUidAsync(deploymentId: string, uidHash: string): Promise<StoredPiiRecord[]> {
    if (this.closed) return [];
    const res = await this.piiPool.query(
      `SELECT deployment_id, record_id, uid_hash, pii_json, stored_at FROM pii_records
       WHERE deployment_id = $1 AND uid_hash = $2`,
      [deploymentId, uidHash.toLowerCase()]
    );
    return res.rows.map((r) => ({
      recordId: String(r.record_id),
      deploymentId: String(r.deployment_id),
      uidHash: String(r.uid_hash),
      pii: r.pii_json as Record<string, unknown>,
      storedAt: Number(r.stored_at),
    }));
  }

  async getPiiByRecordIdsAsync(deploymentId: string, recordIds: string[]): Promise<Map<string, StoredPiiRecord>> {
    const out = new Map<string, StoredPiiRecord>();
    if (this.closed || recordIds.length === 0) return out;
    for (let i = 0; i < recordIds.length; i += 500) {
      const chunk = recordIds.slice(i, i + 500);
      const res = await this.piiPool.query(
        `SELECT deployment_id, record_id, uid_hash, pii_json, stored_at FROM pii_records
         WHERE deployment_id = $1 AND record_id = ANY($2::text[])`,
        [deploymentId, chunk]
      );
      for (const r of res.rows) {
        const rec: StoredPiiRecord = {
          recordId: String(r.record_id),
          deploymentId: String(r.deployment_id),
          uidHash: String(r.uid_hash),
          pii: r.pii_json as Record<string, unknown>,
          storedAt: Number(r.stored_at),
        };
        out.set(rec.recordId, rec);
      }
    }
    return out;
  }

  async *iterateAnonRecordsAsync(
    deploymentId: string,
    opts?: IterateAnonOptions
  ): AsyncIterable<StoredAnonRecord[]> {
    if (this.closed) return;
    const batchSize = Math.max(100, Math.min(5000, Math.floor(opts?.batchSize ?? 1000)));
    let lastTs: number | null = null;
    let lastId: string | null = null;
    const sinceTs = opts?.sinceTimestamp ?? 0;

    while (!this.closed) {
      const res: { rows: Array<Record<string, unknown>> } =
        lastTs === null || lastId === null
          ? await this.mainPool.query(
              `SELECT record_id, timestamp, meta_json, flags, anon_json FROM anon_records
               WHERE deployment_id = $1 AND timestamp >= $2
               ORDER BY timestamp ASC, record_id ASC LIMIT $3`,
              [deploymentId, sinceTs, batchSize]
            )
          : await this.mainPool.query(
              `SELECT record_id, timestamp, meta_json, flags, anon_json FROM anon_records
               WHERE deployment_id = $1 AND (timestamp > $2 OR (timestamp = $2 AND record_id > $3))
               ORDER BY timestamp ASC, record_id ASC LIMIT $4`,
              [deploymentId, lastTs, lastId, batchSize]
            );
      if (res.rows.length === 0) break;
      const chunk: StoredAnonRecord[] = res.rows.map((r) => ({
        meta: r.meta_json as StoredAnonRecord["meta"],
        flags: String(r.flags),
        anon: r.anon_json as Record<string, unknown>,
      }));
      const tail = res.rows[res.rows.length - 1];
      lastTs = Number(tail.timestamp);
      lastId = String(tail.record_id);
      yield chunk;
      if (res.rows.length < batchSize) break;
    }
  }

  async queryAnonCandidatesAsync(params: AnonQueryOptions): Promise<StoredAnonRecord[]> {
    if (this.closed) return [];
    const clauses = ["deployment_id = $1"];
    const args: unknown[] = [params.deploymentId];
    let p = 2;
    if (params.dataId) {
      clauses.push(`data_id = $${p++}`);
      args.push(params.dataId.toLowerCase());
    }
    if (params.sinceTimestamp !== undefined) {
      clauses.push(`timestamp >= $${p++}`);
      args.push(params.sinceTimestamp);
    }
    const cursor = parseCommentCursor(params.cursor);
    if (cursor) {
      clauses.push(`(timestamp > $${p} OR (timestamp = $${p} AND record_id > $${p + 1}))`);
      args.push(cursor.timestamp, cursor.recordId);
      p += 2;
    }
    let sql = `SELECT meta_json, flags, anon_json FROM anon_records WHERE ${clauses.join(" AND ")} ORDER BY timestamp ASC, record_id ASC`;
    if (typeof params.limit === "number" && Number.isFinite(params.limit) && params.limit > 0) {
      sql += ` LIMIT $${p}`;
      args.push(Math.floor(params.limit));
    }
    const res = await this.mainPool.query(sql, args);
    return res.rows.map((r) => ({
      meta: r.meta_json as StoredAnonRecord["meta"],
      flags: String(r.flags),
      anon: r.anon_json as Record<string, unknown>,
    }));
  }

  async queryCommentThreadAsync(targetUri: string, opts?: CommentQueryOptions): Promise<CommentThreadResult> {
    const rawLimit = opts?.limit;
    const limit =
      typeof rawLimit === "number" && Number.isFinite(rawLimit) && rawLimit > 0
        ? Math.min(500, Math.floor(rawLimit))
        : 500;
    const fetchLimit = limit + 1;
    const cursor = parseCommentCursor(opts?.cursor);

    const [commentRes, ratingRes, countRes, ratingStatsRes, voteRes] = await Promise.all([
      cursor
        ? this.mainPool.query(
            `SELECT record_id, deployment_id, uid_hash, timestamp, anon_json
             FROM anon_records WHERE target_uri = $1 AND kind = 'comment'
               AND (timestamp > $2 OR (timestamp = $2 AND record_id > $3))
             ORDER BY timestamp ASC, record_id ASC LIMIT $4`,
            [targetUri, cursor.timestamp, cursor.recordId, fetchLimit]
          )
        : this.mainPool.query(
            `SELECT record_id, deployment_id, uid_hash, timestamp, anon_json
             FROM anon_records WHERE target_uri = $1 AND kind = 'comment'
             ORDER BY timestamp ASC, record_id ASC LIMIT $2`,
            [targetUri, fetchLimit]
          ),
      cursor
        ? this.mainPool.query(
            `SELECT record_id, deployment_id, uid_hash, timestamp, anon_json
             FROM anon_records WHERE target_uri = $1 AND kind = 'rating'
               AND (timestamp > $2 OR (timestamp = $2 AND record_id > $3))
             ORDER BY timestamp ASC, record_id ASC LIMIT $4`,
            [targetUri, cursor.timestamp, cursor.recordId, fetchLimit]
          )
        : this.mainPool.query(
            `SELECT record_id, deployment_id, uid_hash, timestamp, anon_json
             FROM anon_records WHERE target_uri = $1 AND kind = 'rating'
             ORDER BY timestamp ASC, record_id ASC LIMIT $2`,
            [targetUri, fetchLimit]
          ),
      this.mainPool.query(
        `SELECT COUNT(*)::bigint AS cnt FROM anon_records WHERE target_uri = $1 AND kind = 'comment'`,
        [targetUri]
      ),
      this.mainPool.query(
        `SELECT COUNT(*)::bigint AS cnt, AVG((anon_json->>'score')::double precision) AS avg_score
         FROM anon_records WHERE target_uri = $1 AND kind = 'rating' AND jsonb_typeof(anon_json->'score') = 'number'`,
        [targetUri]
      ),
      this.mainPool.query(
        `SELECT COALESCE(SUM((anon_json->>'direction')::int), 0)::bigint AS score
         FROM anon_records WHERE target_uri = $1 AND kind = 'vote' AND (anon_json->>'direction') IN ('1', '-1')`,
        [targetUri]
      ),
    ]);

    const hasMoreComments = commentRes.rows.length > limit;
    const hasMoreRatings = ratingRes.rows.length > limit;
    const hasMore = hasMoreComments || hasMoreRatings;
    const slicedComments = hasMoreComments ? commentRes.rows.slice(0, limit) : commentRes.rows;
    const slicedRatings = hasMoreRatings ? ratingRes.rows.slice(0, limit) : ratingRes.rows;

    const comments: CommentThreadEntry[] = [];
    for (const row of slicedComments) {
      const anon = row.anon_json as Record<string, unknown>;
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
      const anon = row.anon_json as Record<string, unknown>;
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

    const totalCommentCount = Number(countRes.rows[0]?.cnt ?? comments.length);
    const totalRatingCount = Number(ratingStatsRes.rows[0]?.cnt ?? ratings.length);
    const avgRaw = ratingStatsRes.rows[0]?.avg_score;
    const averageRating =
      avgRaw !== null && avgRaw !== undefined && Number.isFinite(Number(avgRaw))
        ? Number(Number(avgRaw).toFixed(2))
        : null;
    const voteScore = Number(voteRes.rows[0]?.score ?? 0);

    let nextCursor: string | undefined;
    if (hasMore) {
      const lastC = comments[comments.length - 1];
      const lastR = ratings[ratings.length - 1];
      const pivot = hasMoreComments && lastC ? lastC : hasMoreRatings && lastR ? lastR : undefined;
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

  async queryKarmaByUidAsync(uidHash: string): Promise<KarmaResult> {
    const normalized = uidHash.toLowerCase();
    const res = await this.mainPool.query(
      `SELECT deployment_id, kind, COUNT(*)::bigint AS cnt
       FROM anon_records WHERE uid_hash = $1 AND kind IN ('comment', 'rating', 'vote')
       GROUP BY deployment_id, kind`,
      [normalized]
    );
    let commentCount = 0;
    let ratingCount = 0;
    let voteCount = 0;
    const deployments = new Set<string>();
    for (const row of res.rows) {
      const cnt = Number(row.cnt || 0);
      if (cnt <= 0) continue;
      const kind = String(row.kind);
      if (kind === "comment") commentCount += cnt;
      else if (kind === "rating") ratingCount += cnt;
      else if (kind === "vote") voteCount += cnt;
      deployments.add(String(row.deployment_id));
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

  async queryMeteringTalliesAsync(deploymentId: string): Promise<MeteringTallyRow[]> {
    if (this.closed) return [];
    const res = await this.mainPool.query(
      `SELECT uid_hash, contributor_evm, contributor_sol, flags, COUNT(*)::bigint AS cnt
       FROM anon_records
       WHERE deployment_id = $1 AND pii_clean = 1
       GROUP BY uid_hash, contributor_evm, contributor_sol, flags`,
      [deploymentId]
    );
    return res.rows.map((r) => ({
      uidHash: String(r.uid_hash),
      contributorEvm: r.contributor_evm ? String(r.contributor_evm) : null,
      contributorSol: r.contributor_sol ? String(r.contributor_sol) : null,
      flags: String(r.flags),
      count: Number(r.cnt || 0),
    }));
  }

  setUserFlag(deploymentId: string, uidHash: string, flags: string): void {
    const uid = uidHash.toLowerCase();
    void this.track("setUserFlag", async () => {
      await this.mainPool.query(
        `INSERT INTO user_flags (deployment_id, uid_hash, flags) VALUES ($1, $2, $3)
         ON CONFLICT (deployment_id, uid_hash) DO UPDATE SET flags = EXCLUDED.flags`,
        [deploymentId, uid, flags]
      );
    });
  }

  saveOrganization(org: OrganizationRecord): void {
    const json = JSON.stringify(org);
    void this.track("saveOrganization", async () => {
      await this.mainPool.query(
        `INSERT INTO organizations (id, value_json) VALUES ($1, $2::jsonb)
         ON CONFLICT (id) DO UPDATE SET value_json = EXCLUDED.value_json`,
        [org.id, json]
      );
    });
  }

  saveDeployment(dep: DeploymentConfig): void {
    const json = JSON.stringify(dep);
    void this.track("saveDeployment", async () => {
      await this.mainPool.query(
        `INSERT INTO deployments (id, value_json) VALUES ($1, $2::jsonb)
         ON CONFLICT (id) DO UPDATE SET value_json = EXCLUDED.value_json`,
        [dep.id, json]
      );
    });
  }

  saveUnion(union: DataUnionRecord): void {
    const json = JSON.stringify(union);
    void this.track("saveUnion", async () => {
      await this.mainPool.query(
        `INSERT INTO unions (id, value_json) VALUES ($1, $2::jsonb)
         ON CONFLICT (id) DO UPDATE SET value_json = EXCLUDED.value_json`,
        [union.id, json]
      );
    });
  }

  saveKvMeta(key: string, value: unknown): void {
    const json = JSON.stringify(stripComplianceConsentsFromKvValue(key, value));
    const nowSec = Math.floor(Date.now() / 1000);
    void this.track("saveKvMeta", async () => {
      await this.mainPool.query(
        `INSERT INTO kv_meta (key, value_json, updated_at) VALUES ($1, $2::jsonb, $3)
         ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = EXCLUDED.updated_at`,
        [key, json, nowSec]
      );
    });
  }

  async refreshUserFlagsAsync(): Promise<Record<string, Record<string, string>>> {
    if (this.closed) return {};
    const flagsRes = await this.mainPool.query(`SELECT deployment_id, uid_hash, flags FROM user_flags`);
    const nextFlags: Record<string, Record<string, string>> = {};
    for (const r of flagsRes.rows) {
      const depId = String(r.deployment_id);
      if (!nextFlags[depId]) nextFlags[depId] = {};
      nextFlags[depId][String(r.uid_hash)] = String(r.flags);
    }
    return nextFlags;
  }

  persistControlPlane(state: NodeSnapshot): void {
    const orgEntries = Object.entries(state.organizations || {}).map(([k, v]) => [k, JSON.stringify(v)] as const);
    const depEntries = Object.entries(state.deployments || {}).map(([k, v]) => [k, JSON.stringify(v)] as const);
    const unionEntries = Object.entries(state.unions || {}).map(([k, v]) => [k, JSON.stringify(v)] as const);
    const kvEntries: Array<[string, string]> = [];
    for (const key of CONTROL_PLANE_KV_KEYS) {
      const val = state[key];
      if (val !== undefined) kvEntries.push([key, JSON.stringify(stripComplianceConsentsFromKvValue(key, val))]);
    }
    const nowSec = Math.floor(Date.now() / 1000);
    // Row-level upserts only (never table-wide DELETE ... WHERE NOT id = ANY(...))
    // so concurrent replicas cannot silently wipe each other's newly created orgs/deployments/unions.
    // Explicit removals go through deleteDeployment().
    void this.track("persistControlPlane", async () => {
      await runInPgTransaction(this.mainPool, async (q) => {
        for (const [id, json] of orgEntries) {
          await q(
            `INSERT INTO organizations (id, value_json) VALUES ($1, $2::jsonb)
             ON CONFLICT (id) DO UPDATE SET value_json = EXCLUDED.value_json`,
            [id, json]
          );
        }

        for (const [id, json] of depEntries) {
          await q(
            `INSERT INTO deployments (id, value_json) VALUES ($1, $2::jsonb)
             ON CONFLICT (id) DO UPDATE SET value_json = EXCLUDED.value_json`,
            [id, json]
          );
        }

        for (const [id, json] of unionEntries) {
          await q(
            `INSERT INTO unions (id, value_json) VALUES ($1, $2::jsonb)
             ON CONFLICT (id) DO UPDATE SET value_json = EXCLUDED.value_json`,
            [id, json]
          );
        }

        for (const [k, json] of kvEntries) {
          await q(
            `INSERT INTO kv_meta (key, value_json, updated_at) VALUES ($1, $2::jsonb, $3)
             ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = EXCLUDED.updated_at`,
            [k, json, nowSec]
          );
        }
      });
    });
  }

  deleteDeployment(deploymentId: string): void {
    void this.track("deleteDeployment", async () => {
      await runInPgTransaction(this.mainPool, async (q) => {
        await q(`DELETE FROM anon_records WHERE deployment_id = $1`, [deploymentId]);
        await q(`DELETE FROM deployment_counts WHERE deployment_id = $1`, [deploymentId]);
        await q(`DELETE FROM user_flags WHERE deployment_id = $1`, [deploymentId]);
        await q(`DELETE FROM defra_outbox WHERE deployment_id = $1`, [deploymentId]);
        await q(`DELETE FROM compliance_consents WHERE deployment_id = $1`, [deploymentId]);
        await q(`DELETE FROM deployments WHERE id = $1`, [deploymentId]);
      });
      await this.piiPool.query(`DELETE FROM pii_records WHERE deployment_id = $1`, [deploymentId]);
    });
  }

  async listDueDefraOutboxAsync(nowSec: number, limit: number): Promise<DefraOutboxItem[]> {
    if (this.closed) return [];
    const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
    const res = await this.mainPool.query(
      `SELECT id, deployment_id, record_id, payload_json, attempts, next_attempt_at, last_error, created_at, lease_until, dead_letter
       FROM defra_outbox
       WHERE dead_letter = 0 AND next_attempt_at <= $1 AND lease_until <= $1
       ORDER BY created_at ASC LIMIT $2`,
      [nowSec, safeLimit]
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      deploymentId: String(r.deployment_id),
      recordId: String(r.record_id),
      payload: r.payload_json as DefraOutboxPayload,
      attempts: Number(r.attempts || 0),
      nextAttemptAt: Number(r.next_attempt_at || 0),
      lastError: r.last_error === null || r.last_error === undefined ? null : String(r.last_error),
      createdAt: Number(r.created_at || 0),
      leaseUntil: Number(r.lease_until || 0),
      deadLetter: Number(r.dead_letter || 0) === 1,
    }));
  }

  async claimDueDefraOutboxAsync(nowSec: number, limit: number, leaseSec = 30): Promise<DefraOutboxItem[]> {
    if (this.closed) return [];
    const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
    const leaseUntil = nowSec + Math.max(5, Math.floor(leaseSec));
    const res = await this.mainPool.query(
      `UPDATE defra_outbox
       SET lease_until = $2
       WHERE id IN (
         SELECT id FROM defra_outbox
         WHERE dead_letter = 0 AND next_attempt_at <= $1 AND lease_until <= $1
         ORDER BY created_at ASC
         LIMIT $3
         FOR UPDATE SKIP LOCKED
       )
       RETURNING id, deployment_id, record_id, payload_json, attempts, next_attempt_at, last_error, created_at, lease_until, dead_letter`,
      [nowSec, leaseUntil, safeLimit]
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      deploymentId: String(r.deployment_id),
      recordId: String(r.record_id),
      payload: r.payload_json as DefraOutboxPayload,
      attempts: Number(r.attempts || 0),
      nextAttemptAt: Number(r.next_attempt_at || 0),
      lastError: r.last_error === null || r.last_error === undefined ? null : String(r.last_error),
      createdAt: Number(r.created_at || 0),
      leaseUntil: Number(r.lease_until || leaseUntil),
      deadLetter: Number(r.dead_letter || 0) === 1,
    }));
  }

  async ackDefraOutboxAsync(ids: string[]): Promise<void> {
    if (this.closed || ids.length === 0) return;
    await this.mainPool.query(`DELETE FROM defra_outbox WHERE id = ANY($1::text[])`, [ids]);
  }

  async nackDefraOutboxAsync(id: string, nextAttemptAt: number, lastError: string, maxAttempts = 10): Promise<void> {
    if (this.closed) return;
    const safeMax = Math.max(1, Math.floor(maxAttempts));
    await this.mainPool.query(
      `UPDATE defra_outbox
       SET attempts = attempts + 1,
           next_attempt_at = $1,
           last_error = $2,
           lease_until = 0,
           dead_letter = CASE WHEN attempts + 1 >= $4 THEN 1 ELSE 0 END
       WHERE id = $3`,
      [nextAttemptAt, lastError.slice(0, 300), id, safeMax]
    );
  }

  async getDefraOutboxDepthAsync(): Promise<number> {
    if (this.closed) return 0;
    const res = await this.mainPool.query(`SELECT COUNT(*)::bigint AS cnt FROM defra_outbox WHERE dead_letter = 0`);
    return Number(res.rows[0]?.cnt ?? 0);
  }

  async getDefraOutboxDeadLetterDepthAsync(): Promise<number> {
    if (this.closed) return 0;
    const res = await this.mainPool.query(`SELECT COUNT(*)::bigint AS cnt FROM defra_outbox WHERE dead_letter = 1`);
    return Number(res.rows[0]?.cnt ?? 0);
  }

  upsertComplianceConsent(rec: StoredComplianceConsent): void {
    if (this.closed) return;
    void this.track("upsertComplianceConsent", () => this.upsertComplianceConsentAsync(rec));
  }

  async upsertComplianceConsentAsync(rec: StoredComplianceConsent): Promise<void> {
    if (this.closed) return;
    await this.mainPool.query(
      `INSERT INTO compliance_consents
        (consent_id, deployment_id, subject_hash, consent_proof_hash, revocation_proof_hash, status, is_tombstone, consent_ts_sec, revoked_at, record_json)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
       ON CONFLICT (consent_id) DO UPDATE SET
         deployment_id = EXCLUDED.deployment_id,
         subject_hash = EXCLUDED.subject_hash,
         consent_proof_hash = EXCLUDED.consent_proof_hash,
         revocation_proof_hash = EXCLUDED.revocation_proof_hash,
         status = EXCLUDED.status,
         is_tombstone = EXCLUDED.is_tombstone,
         consent_ts_sec = EXCLUDED.consent_ts_sec,
         revoked_at = EXCLUDED.revoked_at,
         record_json = EXCLUDED.record_json`,
      [
        rec.consentId,
        rec.deploymentId,
        rec.subjectHash.toLowerCase(),
        rec.consentProofHash.toLowerCase(),
        rec.revocationProofHash ? rec.revocationProofHash.toLowerCase() : null,
        rec.status,
        rec.isTombstone ? 1 : 0,
        Number(rec.consentTimestampSec || 0),
        rec.revokedAt !== undefined && rec.revokedAt !== null ? Number(rec.revokedAt) : null,
        JSON.stringify(rec),
      ]
    );
  }

  async listComplianceConsentsByDeploymentAsync(deploymentId: string): Promise<StoredComplianceConsent[]> {
    if (this.closed) return [];
    const res = await this.mainPool.query(
      `SELECT record_json FROM compliance_consents WHERE deployment_id = $1 ORDER BY consent_ts_sec DESC`,
      [deploymentId]
    );
    return res.rows.map((r) => r.record_json as StoredComplianceConsent);
  }

  async listComplianceConsentsByDeploymentAndSubjectAsync(
    deploymentId: string,
    subjectHash: string
  ): Promise<StoredComplianceConsent[]> {
    if (this.closed) return [];
    const res = await this.mainPool.query(
      `SELECT record_json FROM compliance_consents WHERE deployment_id = $1 AND subject_hash = $2 ORDER BY consent_ts_sec DESC`,
      [deploymentId, subjectHash.toLowerCase()]
    );
    return res.rows.map((r) => r.record_json as StoredComplianceConsent);
  }

  async listComplianceConsentsBySubjectHashesAsync(subjectHashes: string[]): Promise<StoredComplianceConsent[]> {
    if (this.closed || subjectHashes.length === 0) return [];
    const clean = Array.from(
      new Set(subjectHashes.map((h) => String(h || "").trim().toLowerCase()).filter(Boolean))
    );
    if (clean.length === 0) return [];
    const res = await this.mainPool.query(
      `SELECT record_json FROM compliance_consents WHERE subject_hash = ANY($1::text[]) ORDER BY consent_ts_sec DESC`,
      [clean]
    );
    return res.rows.map((r) => r.record_json as StoredComplianceConsent);
  }

  async findComplianceConsentByProofHashAsync(proofOrId: string): Promise<StoredComplianceConsent | null> {
    if (this.closed) return null;
    const raw = String(proofOrId || "").trim();
    if (!raw) return null;
    const res = await this.mainPool.query(
      `SELECT record_json FROM compliance_consents WHERE is_tombstone = 0 AND (consent_proof_hash = $1 OR consent_id = $2) LIMIT 1`,
      [raw.toLowerCase(), raw]
    );
    return res.rows[0] ? (res.rows[0].record_json as StoredComplianceConsent) : null;
  }

  async countActiveComplianceConsentsAsync(): Promise<number> {
    if (this.closed) return 0;
    const res = await this.mainPool.query(
      `SELECT COUNT(*)::bigint AS cnt FROM compliance_consents WHERE status = 'active' AND is_tombstone = 0`
    );
    return Number(res.rows[0]?.cnt ?? 0);
  }

  async pruneRevokedComplianceConsentsBeforeAsync(cutoffSec: number, limit: number): Promise<number> {
    if (this.closed) return 0;
    const safeLimit = Math.max(1, Math.min(5000, Math.floor(limit)));
    const res = await this.mainPool.query(
      `DELETE FROM compliance_consents WHERE consent_id IN (
         SELECT consent_id FROM compliance_consents
         WHERE status = 'revoked' AND COALESCE(revoked_at, consent_ts_sec) < $1
         ORDER BY COALESCE(revoked_at, consent_ts_sec) ASC LIMIT $2
       ) RETURNING consent_id`,
      [Math.floor(cutoffSec), safeLimit]
    );
    return res.rows.length;
  }

  async flush(): Promise<void> {
    while (this.inFlight.size > 0) {
      await Promise.allSettled(Array.from(this.inFlight));
    }
    if (this.writeErrors.length > 0) {
      const joined = this.writeErrors.join("; ");
      this.writeErrors = [];
      throw new Error(`Postgres write error(s): ${joined}`);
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
      if (loaded.meteringDigests) state.meteringDigests = loaded.meteringDigests;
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
    try {
      fs.chmodSync(this.dataDir, 0o700);
    } catch {
      // Ignore on platforms that do not enforce POSIX chmod
    }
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
