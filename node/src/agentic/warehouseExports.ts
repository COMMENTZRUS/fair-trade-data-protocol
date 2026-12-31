import crypto from "crypto";
import { FtdpStore } from "../store";
import { AuthSession } from "../auth";
import {
  ensureAgenticState,
  FrozenUnionEpochSnapshot,
  hasAgentScope,
  resolveCanonicalUnionId,
  StoredAgentKey,
} from "./agenticStore";
import { authenticateSubscriptionPass, SubscriptionPassRecord } from "./marketplace";
import { normalizeRegionCohort } from "./privacyMath";
import { scanForRawPii } from "./piiGuard";
import { computeSchemaHash } from "./receipts";
import { assertSafeExternalUrl, safeOutboundFetch, SafeFetchOptions } from "./ssrfGuard";
import {
  buildZeroPiiCohortPayload,
  checkAndConsumeCrossEpochBudget,
  computeUnionConsentRoot,
  X402_K_THRESHOLD,
} from "./x402";

export const WAREHOUSE_SCHEMA_VERSION = "ftdp-warehouse-export.v1";
export const WAREHOUSE_EPOCH_DURATION_SEC = 3600;
export const DEFAULT_EXPORT_ROW_LIMIT = 500;
export const MAX_EXPORT_ROW_LIMIT = 1_000;
export const MAX_EXPORT_AUDIT_LOGS = 200;

export interface ExportColumnDef {
  name: string;
  ftdpType: string;
  snowflakeType: string;
  bigqueryType: string;
  databricksType: string;
  nullable: boolean;
  description: string;
}

export const WAREHOUSE_EXPORT_COLUMNS: readonly ExportColumnDef[] = [
  {
    name: "record_type",
    ftdpType: "string",
    snowflakeType: "VARCHAR(32)",
    bigqueryType: "STRING",
    databricksType: "STRING",
    nullable: false,
    description: "Row kind: cohort_summary, topic_metric, engagement_metric, channel_metric, device_metric, or region_metric",
  },
  {
    name: "union_id",
    ftdpType: "string",
    snowflakeType: "VARCHAR(128)",
    bigqueryType: "STRING",
    databricksType: "STRING",
    nullable: false,
    description: "Canonical FTDP Data Union identifier",
  },
  {
    name: "epoch_id",
    ftdpType: "integer",
    snowflakeType: "NUMBER(18,0)",
    bigqueryType: "INT64",
    databricksType: "BIGINT",
    nullable: false,
    description: "Hourly UTC epoch identifier (floor(unix_sec / 3600))",
  },
  {
    name: "freshness_timestamp",
    ftdpType: "integer",
    snowflakeType: "NUMBER(18,0)",
    bigqueryType: "INT64",
    databricksType: "BIGINT",
    nullable: false,
    description: "Epoch snapshot freshness timestamp (Unix seconds UTC)",
  },
  {
    name: "region_cohort",
    ftdpType: "string",
    snowflakeType: "VARCHAR(16)",
    bigqueryType: "STRING",
    databricksType: "STRING",
    nullable: false,
    description: "Coarse resolved region cohort after k>=20 auto-rollup (e.g. GLOBAL, US, US-CA)",
  },
  {
    name: "dimension",
    ftdpType: "string",
    snowflakeType: "VARCHAR(32)",
    bigqueryType: "STRING",
    databricksType: "STRING",
    nullable: false,
    description: "Cohort dimension (summary, category, engagement, traffic_channel, device_class, region)",
  },
  {
    name: "bucket_key",
    ftdpType: "string",
    snowflakeType: "VARCHAR(128)",
    bigqueryType: "STRING",
    databricksType: "STRING",
    nullable: false,
    description: "Bucket label within the dimension (or ALL for cohort_summary)",
  },
  {
    name: "signal_count",
    ftdpType: "integer",
    snowflakeType: "NUMBER(18,0)",
    bigqueryType: "INT64",
    databricksType: "BIGINT",
    nullable: false,
    description: "DP-noised aggregate signal count (k>=20 enforced)",
  },
  {
    name: "share_pct",
    ftdpType: "number",
    snowflakeType: "FLOAT",
    bigqueryType: "FLOAT64",
    databricksType: "DOUBLE",
    nullable: true,
    description: "Percentage share within dimension when applicable",
  },
  {
    name: "avg_active_read_seconds",
    ftdpType: "number",
    snowflakeType: "FLOAT",
    bigqueryType: "FLOAT64",
    databricksType: "DOUBLE",
    nullable: false,
    description: "DP-noised average active dwell seconds (0 when suppressed below k>=20)",
  },
  {
    name: "contributor_count",
    ftdpType: "integer",
    snowflakeType: "NUMBER(18,0)",
    bigqueryType: "INT64",
    databricksType: "BIGINT",
    nullable: false,
    description: "Distinct contributing publisher/deployment count in the union",
  },
  {
    name: "k_threshold",
    ftdpType: "integer",
    snowflakeType: "NUMBER(10,0)",
    bigqueryType: "INT64",
    databricksType: "INT",
    nullable: false,
    description: "Minimum distinct actors required per released bucket (20)",
  },
  {
    name: "pii_fields",
    ftdpType: "integer",
    snowflakeType: "NUMBER(4,0)",
    bigqueryType: "INT64",
    databricksType: "INT",
    nullable: false,
    description: "Guaranteed count of raw PII fields in row (always 0)",
  },
  {
    name: "suppressed_buckets",
    ftdpType: "integer",
    snowflakeType: "NUMBER(10,0)",
    bigqueryType: "INT64",
    databricksType: "INT",
    nullable: false,
    description: "Number of small buckets suppressed to satisfy k-anonymity",
  },
  {
    name: "mechanism",
    ftdpType: "string",
    snowflakeType: "VARCHAR(32)",
    bigqueryType: "STRING",
    databricksType: "STRING",
    nullable: false,
    description: "Differential privacy mechanism applied (discrete-gaussian-zcdp)",
  },
  {
    name: "epsilon",
    ftdpType: "number",
    snowflakeType: "FLOAT",
    bigqueryType: "FLOAT64",
    databricksType: "DOUBLE",
    nullable: false,
    description: "Per-epoch privacy budget epsilon",
  },
  {
    name: "delta",
    ftdpType: "number",
    snowflakeType: "FLOAT",
    bigqueryType: "FLOAT64",
    databricksType: "DOUBLE",
    nullable: false,
    description: "Differential privacy failure probability delta",
  },
  {
    name: "consent_root",
    ftdpType: "string",
    snowflakeType: "VARCHAR(66)",
    bigqueryType: "STRING",
    databricksType: "STRING",
    nullable: false,
    description: "0x-prefixed SHA-256 union consent Merkle root commitment",
  },
  {
    name: "schema_hash",
    ftdpType: "string",
    snowflakeType: "VARCHAR(66)",
    bigqueryType: "STRING",
    databricksType: "STRING",
    nullable: false,
    description: "0x-prefixed SHA-256 canonical schema commitment",
  },
] as const;

export interface WarehouseExportRow {
  record_type:
    | "cohort_summary"
    | "topic_metric"
    | "engagement_metric"
    | "channel_metric"
    | "device_metric"
    | "region_metric";
  union_id: string;
  epoch_id: number;
  freshness_timestamp: number;
  region_cohort: string;
  dimension: string;
  bucket_key: string;
  signal_count: number;
  share_pct: number | null;
  avg_active_read_seconds: number;
  contributor_count: number;
  k_threshold: number;
  pii_fields: 0;
  suppressed_buckets: number;
  mechanism: string;
  epsilon: number;
  delta: number;
  consent_root: string;
  schema_hash: string;
}

export interface WarehouseExportAuditRecord {
  exportId: string;
  unionId: string;
  epochId: number;
  format: "ndjson" | "csv";
  method: "POST" | "PUT";
  destinationHash: string;
  destinationHostHash: string;
  secretHash: string;
  rowCount: number;
  byteLength: number;
  delivered: boolean;
  statusCode: number | null;
  errorCode?: string;
  actorHash: string;
  timestamp: number;
  piiFields: 0;
}

export interface ExportAuthResultOk {
  ok: true;
  authMode: "operator" | "subscription_pass" | "agent_key" | "session_subscription";
  buyerKey: string;
  pass?: SubscriptionPassRecord;
}

export interface ExportAuthResultErr {
  ok: false;
  status: number;
  error: string;
  message: string;
}

export type ExportAuthResult = ExportAuthResultOk | ExportAuthResultErr;

function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function getHeaderSingle(headers: Record<string, string | string[] | undefined>, name: string): string {
  const val = headers[name.toLowerCase()];
  if (typeof val === "string") return val.trim();
  if (Array.isArray(val) && typeof val[0] === "string") return val[0].trim();
  return "";
}

function getSessionCandidateActorIds(session: AuthSession | null): string[] {
  if (!session) return [];
  const ids = new Set<string>();
  if (session.privyUserId) ids.add(session.privyUserId.trim());
  if (session.verifiedWallet) ids.add(session.verifiedWallet.trim());
  if (session.subject) ids.add(session.subject.trim());
  return Array.from(ids).filter(Boolean);
}

function findActivePassForBuyer(
  store: FtdpStore,
  unionId: string,
  candidateActorIds: string[],
  nowSec: number
): SubscriptionPassRecord | undefined {
  if (candidateActorIds.length === 0) return undefined;
  const canonical = resolveCanonicalUnionId(unionId);
  const ag = ensureAgenticState(store);
  const matches = Object.values(ag.subscriptionPasses || {})
    .filter(
      (p) =>
        p.unionId === canonical &&
        p.status === "active" &&
        nowSec <= p.expiresAt &&
        p.queriesUsed < p.queryQuota &&
        candidateActorIds.includes(p.buyerActorId)
    )
    .sort((a, b) => b.expiresAt - a.expiresAt || b.createdAt - a.createdAt);
  return matches[0];
}

/**
 * Authenticates warehouse export endpoints using the same access rules as paid x402 queries:
 * - Node operator key / allowlisted operator session
 * - Active Data Union subscription pass token (`x-ftdp-subscription-pass`)
 * - Scoped agent key with `query:union` or `manage:union` (a `read:catalog`-only key is REJECTED
 *   unless its tenant holds an active pass for this union)
 * - Signed-in session matching an active, unexpired subscription pass for this union
 * Fails closed with 401/403 (or 429 if pass quota is exhausted).
 */
export function authenticateWarehouseExport(params: {
  store: FtdpStore;
  unionId: string;
  headers: Record<string, string | string[] | undefined>;
  isNodeOperator: boolean;
  agentKey: StoredAgentKey | null;
  session: AuthSession | null;
  actorId: string;
  nowSec: number;
}): ExportAuthResult {
  const { store, unionId, headers, isNodeOperator, agentKey, session, actorId, nowSec } = params;
  const passToken = getHeaderSingle(headers, "x-ftdp-subscription-pass");

  if (passToken) {
    const check = authenticateSubscriptionPass(store, passToken, unionId, nowSec);
    if (!check.ok) {
      return {
        ok: false,
        status: check.status,
        error: check.status === 429 ? "quota_exhausted" : "invalid_subscription_pass",
        message: check.error,
      };
    }
    return {
      ok: true,
      authMode: "subscription_pass",
      buyerKey: check.pass.buyerActorId || `pass:${check.pass.passId}`,
      pass: check.pass,
    };
  }

  if (isNodeOperator) {
    return { ok: true, authMode: "operator", buyerKey: actorId || "operator" };
  }

  if (agentKey) {
    if (hasAgentScope(agentKey, "query:union")) {
      return {
        ok: true,
        authMode: "agent_key",
        buyerKey: agentKey.tenantId || actorId,
      };
    }
    const agentPass = findActivePassForBuyer(store, unionId, [agentKey.tenantId, actorId], nowSec);
    if (agentPass) {
      return {
        ok: true,
        authMode: "session_subscription",
        buyerKey: agentPass.buyerActorId || agentKey.tenantId,
        pass: agentPass,
      };
    }
    return {
      ok: false,
      status: 403,
      error: "forbidden_insufficient_scope",
      message: "Bulk warehouse export requires query:union, manage:union, operator auth, or an active union subscription pass.",
    };
  }

  if (session) {
    const sessionPass = findActivePassForBuyer(
      store,
      unionId,
      [...getSessionCandidateActorIds(session), actorId],
      nowSec
    );
    if (sessionPass) {
      return {
        ok: true,
        authMode: "session_subscription",
        buyerKey: sessionPass.buyerActorId || actorId,
        pass: sessionPass,
      };
    }
    return {
      ok: false,
      status: 403,
      error: "active_subscription_required",
      message: "An active Data Union subscription pass (x-ftdp-subscription-pass or account pass) is required for warehouse exports.",
    };
  }

  return {
    ok: false,
    status: 401,
    error: "unauthorized",
    message: "Authentication required: provide x-ftdp-subscription-pass, query:union agent key, or operator credentials.",
  };
}

function parseSinceEpoch(raw: string | null): { ok: true; value?: number } | { ok: false; error: string } {
  if (raw === null || raw.trim() === "") return { ok: true };
  if (!/^\d+$/.test(raw.trim())) {
    return { ok: false, error: "sinceEpoch must be a non-negative integer epoch ID" };
  }
  const parsed = Number(raw.trim());
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    return { ok: false, error: "sinceEpoch must be a valid non-negative integer" };
  }
  return { ok: true, value: parsed };
}

function parseRowLimit(raw: string | null | undefined): number {
  const n = typeof raw === "number" ? raw : Number(raw ?? DEFAULT_EXPORT_ROW_LIMIT);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_EXPORT_ROW_LIMIT;
  return Math.min(MAX_EXPORT_ROW_LIMIT, Math.floor(n));
}

function buildRowsFromSnapshot(params: {
  unionId: string;
  payload: FrozenUnionEpochSnapshot["payload"];
  consentRoot: string;
  schemaHash: string;
}): WarehouseExportRow[] {
  const { unionId, payload, consentRoot, schemaHash } = params;
  const epochId = payload.privacyGuarantees.epochId;
  const freshness = payload.freshnessTimestamp;
  const regionCohort = payload.regionFilter?.resolvedRegion || "GLOBAL";
  const base = {
    union_id: unionId,
    epoch_id: epochId,
    freshness_timestamp: freshness,
    region_cohort: regionCohort,
    avg_active_read_seconds: payload.avgActiveReadSeconds,
    contributor_count: payload.contributorCount,
    k_threshold: X402_K_THRESHOLD,
    pii_fields: 0 as const,
    suppressed_buckets: payload.privacyGuarantees.suppressedBuckets,
    mechanism: payload.privacyGuarantees.mechanism,
    epsilon: payload.privacyGuarantees.epsilon,
    delta: payload.privacyGuarantees.delta,
    consent_root: consentRoot,
    schema_hash: schemaHash,
  };

  const rows: WarehouseExportRow[] = [
    {
      ...base,
      record_type: "cohort_summary",
      dimension: "summary",
      bucket_key: "ALL",
      signal_count: payload.totalConsentedSignals,
      share_pct: payload.totalConsentedSignals > 0 ? 100 : 0,
    },
  ];

  const sortedCategories = [...payload.topCategories].sort((a, b) =>
    a.category.localeCompare(b.category)
  );
  for (const cat of sortedCategories) {
    rows.push({
      ...base,
      record_type: "topic_metric",
      dimension: "category",
      bucket_key: cat.category,
      signal_count: cat.count,
      share_pct: cat.pct,
    });
  }

  const pushMapRows = (
    map: Record<string, number>,
    recordType: WarehouseExportRow["record_type"],
    dimension: string
  ) => {
    const entries = Object.entries(map || {}).sort(([a], [b]) => a.localeCompare(b));
    const total = entries.reduce((acc, [, v]) => acc + v, 0);
    for (const [key, count] of entries) {
      rows.push({
        ...base,
        record_type: recordType,
        dimension,
        bucket_key: key,
        signal_count: count,
        share_pct: total > 0 ? Number(((count / total) * 100).toFixed(2)) : 0,
      });
    }
  };

  pushMapRows(payload.engagementBuckets, "engagement_metric", "engagement");
  pushMapRows(payload.trafficChannels, "channel_metric", "traffic_channel");
  pushMapRows(payload.deviceClasses, "device_metric", "device_class");
  pushMapRows(payload.regionCohorts, "region_metric", "region");

  return rows;
}

/**
 * RFC 4180 CSV escaping with spreadsheet formula-injection neutralization.
 * Leading =, +, -, @, tab, or CR on text fields are prefixed with a single quote
 * so Excel/Sheets/Snowflake/BI viewers never evaluate exported cells as formulas.
 */
export function escapeCsvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "";
  }
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text) || text.startsWith("'")) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function formatExportRowsAsCsv(rows: WarehouseExportRow[]): string {
  const headerNames = WAREHOUSE_EXPORT_COLUMNS.map((c) => c.name);
  const lines: string[] = [headerNames.join(",")];
  for (const row of rows) {
    const vals = headerNames.map((name) => escapeCsvCell((row as unknown as Record<string, string | number | null>)[name]));
    lines.push(vals.join(","));
  }
  return `${lines.join("\r\n")}\r\n`;
}

export function formatExportRowsAsNdjson(rows: WarehouseExportRow[]): string {
  if (rows.length === 0) return "";
  return `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`;
}

function collectExportDataset(params: {
  store: FtdpStore;
  unionId: string;
  sinceEpoch?: number;
  regionFilter?: string;
  limit: number;
  buyerKey: string;
  nowSec: number;
  consumeBudget: boolean;
  pass?: SubscriptionPassRecord;
  antiReconstructionStrict?: boolean;
}):
  | {
      ok: true;
      unionId: string;
      epochId: number;
      consentRoot: string;
      schemaHash: string;
      freshnessTimestamp: number;
      resolvedRegion: string;
      privacyGuarantees: FrozenUnionEpochSnapshot["payload"]["privacyGuarantees"];
      rows: WarehouseExportRow[];
    }
  | { ok: false; status: number; error: string; message: string; retryAfterSec?: number } {
  const { store, sinceEpoch, regionFilter, limit, buyerKey, nowSec, consumeBudget, pass } = params;
  const unionId = resolveCanonicalUnionId(params.unionId);
  const ag = ensureAgenticState(store);
  const profile = Object.hasOwn(ag.unionCatalog, unionId) ? ag.unionCatalog[unionId] : undefined;
  if (!profile) {
    return { ok: false, status: 404, error: "union_not_found", message: `Data Union "${params.unionId}" not found` };
  }

  const regionNorm = normalizeRegionCohort(regionFilter);
  if (regionFilter !== undefined && regionNorm === null) {
    return {
      ok: false,
      status: 400,
      error: "invalid_region_filter",
      message: "region must be a valid ISO-3166-1 alpha-2 country or approved subregion/timezone cohort (e.g. US, US-CA, US-ET)",
    };
  }
  const activeRegionFilter = typeof regionNorm === "string" ? regionNorm : undefined;
  const strict = params.antiReconstructionStrict ?? true;

  if (consumeBudget) {
    const budget = checkAndConsumeCrossEpochBudget(store, {
      unionId,
      regionFilter: activeRegionFilter,
      buyerKey,
      nowSec,
      strict,
      dryRun: false,
    });
    if (!budget.allowed) {
      return {
        ok: false,
        status: 429,
        error: budget.error || "cross_epoch_privacy_budget_exhausted",
        message: "Rolling 7-day cross-epoch privacy budget exhausted for this union.",
        retryAfterSec: budget.retryAfterSec,
      };
    }
  }

  const consentRoot = computeUnionConsentRoot(store, unionId);
  const schemaHash = computeSchemaHash(profile.schema);
  const currentEpochId = Math.floor(nowSec / WAREHOUSE_EPOCH_DURATION_SEC);

  const currentPayload = buildZeroPiiCohortPayload(store, unionId, undefined, {
    nowSec,
    antiReconstructionStrict: strict,
    regionFilter: activeRegionFilter,
    consumeEpochBudget: consumeBudget,
  });
  const resolvedRegion = currentPayload.regionFilter?.resolvedRegion || "GLOBAL";

  const epochMap = new Map<number, FrozenUnionEpochSnapshot["payload"]>();

  // Include matching historical frozen hourly snapshots when ?sinceEpoch= requests earlier epochs
  if (sinceEpoch !== undefined && sinceEpoch < currentEpochId && ag.unionEpochSnapshots) {
    const snaps = Object.values(ag.unionEpochSnapshots)
      .filter((s) => {
        if (s.unionId !== unionId) return false;
        if (s.topicFilter && s.topicFilter !== "" && s.topicFilter !== "*") return false;
        if (s.payload.privacyGuarantees.epochDurationSec !== WAREHOUSE_EPOCH_DURATION_SEC) return false;
        if (s.epochId < sinceEpoch || s.epochId >= currentEpochId) return false;
        if (activeRegionFilter) {
          const snapRegion = s.regionFilter || "GLOBAL";
          return snapRegion === resolvedRegion;
        }
        return !s.regionFilter;
      })
      .sort((a, b) => a.epochId - b.epochId);
    for (const s of snaps) {
      if (!epochMap.has(s.epochId)) {
        epochMap.set(s.epochId, s.payload);
      }
    }
  }

  if (sinceEpoch === undefined || currentEpochId >= sinceEpoch) {
    epochMap.set(currentEpochId, currentPayload);
  }

  const sortedEpochs = Array.from(epochMap.entries()).sort(([a], [b]) => a - b);
  const rows: WarehouseExportRow[] = [];
  for (const [, payload] of sortedEpochs) {
    const built = buildRowsFromSnapshot({ unionId, payload, consentRoot, schemaHash });
    for (const r of built) {
      if (rows.length >= limit) break;
      if (scanForRawPii(r as unknown as Record<string, unknown>, `export.${unionId}`)) {
        return {
          ok: false,
          status: 500,
          error: "zero_pii_guard_triggered",
          message: "Export aborted fail-closed by zero-PII guard.",
        };
      }
      rows.push(r);
    }
    if (rows.length >= limit) break;
  }

  if (consumeBudget && pass) {
    pass.queriesUsed += 1;
    pass.lastUsedAt = nowSec;
    store.persist();
  }

  return {
    ok: true,
    unionId,
    epochId: currentEpochId,
    consentRoot,
    schemaHash,
    freshnessTimestamp: currentPayload.freshnessTimestamp,
    resolvedRegion,
    privacyGuarantees: currentPayload.privacyGuarantees,
    rows,
  };
}

export function buildWarehouseExportManifest(params: {
  store: FtdpStore;
  unionId: string;
  apiBaseUrl: string;
  nowSec: number;
  regionFilter?: string;
  antiReconstructionStrict?: boolean;
}): { ok: true; manifest: Record<string, unknown> } | { ok: false; status: number; error: string; message: string } {
  const { store, apiBaseUrl, nowSec, regionFilter } = params;
  const unionId = resolveCanonicalUnionId(params.unionId);
  const ag = ensureAgenticState(store);
  const profile = Object.hasOwn(ag.unionCatalog, unionId) ? ag.unionCatalog[unionId] : undefined;
  if (!profile) {
    return { ok: false, status: 404, error: "union_not_found", message: `Data Union "${params.unionId}" not found` };
  }
  const regionNorm = normalizeRegionCohort(regionFilter);
  if (regionFilter !== undefined && regionNorm === null) {
    return {
      ok: false,
      status: 400,
      error: "invalid_region_filter",
      message: "region must be a valid ISO-3166-1 alpha-2 country or approved subregion/timezone cohort",
    };
  }
  const payload = buildZeroPiiCohortPayload(store, unionId, undefined, {
    nowSec,
    antiReconstructionStrict: params.antiReconstructionStrict ?? true,
    regionFilter: typeof regionNorm === "string" ? regionNorm : undefined,
    consumeEpochBudget: false,
  });
  const consentRoot = computeUnionConsentRoot(store, unionId);
  const schemaHash = computeSchemaHash(profile.schema);
  const cleanApi = apiBaseUrl.replace(/\/+$/, "");
  const encodedId = encodeURIComponent(unionId);

  return {
    ok: true,
    manifest: {
      schemaVersion: WAREHOUSE_SCHEMA_VERSION,
      unionId,
      unionName: profile.name,
      category: profile.category,
      consentRoot,
      schemaHash,
      epochId: payload.privacyGuarantees.epochId,
      epochDurationSec: WAREHOUSE_EPOCH_DURATION_SEC,
      freshnessTimestamp: payload.freshnessTimestamp,
      piiFields: 0,
      kThreshold: X402_K_THRESHOLD,
      privacyGuarantees: payload.privacyGuarantees,
      columns: WAREHOUSE_EXPORT_COLUMNS,
      warehouseCompatibility: {
        snowflake: {
          formats: ["NDJSON", "CSV"],
          fileFormatHint: "TYPE = JSON / TYPE = CSV FIELD_OPTIONALLY_ENCLOSED_BY = '\"' SKIP_HEADER = 1",
        },
        bigquery: {
          formats: ["NEWLINE_DELIMITED_JSON", "CSV"],
          writeDisposition: "WRITE_APPEND",
        },
        databricks: {
          formats: ["json", "csv"],
          autoLoaderOption: "cloudFiles.format",
        },
      },
      endpoints: {
        manifest: `${cleanApi}/v1/exports/unions/${encodedId}/manifest.json`,
        ndjson: `${cleanApi}/v1/exports/unions/${encodedId}/data.ndjson`,
        csv: `${cleanApi}/v1/exports/unions/${encodedId}/data.csv`,
        push: `${cleanApi}/v1/exports/unions/${encodedId}/push`,
      },
    },
  };
}

export function buildWarehouseExportFile(params: {
  store: FtdpStore;
  unionId: string;
  format: "ndjson" | "csv";
  sinceEpochParam: string | null;
  regionParam: string | null;
  limitParam: string | null;
  buyerKey: string;
  nowSec: number;
  pass?: SubscriptionPassRecord;
  antiReconstructionStrict?: boolean;
}):
  | {
      ok: true;
      unionId: string;
      epochId: number;
      rowCount: number;
      body: string;
      headers: Record<string, string>;
    }
  | { ok: false; status: number; error: string; message: string; retryAfterSec?: number } {
  const sinceParsed = parseSinceEpoch(params.sinceEpochParam);
  if (!sinceParsed.ok) {
    return { ok: false, status: 400, error: "invalid_since_epoch", message: sinceParsed.error };
  }
  const limit = parseRowLimit(params.limitParam);
  const collected = collectExportDataset({
    store: params.store,
    unionId: params.unionId,
    sinceEpoch: sinceParsed.value,
    regionFilter: params.regionParam || undefined,
    limit,
    buyerKey: params.buyerKey,
    nowSec: params.nowSec,
    consumeBudget: true,
    pass: params.pass,
    antiReconstructionStrict: params.antiReconstructionStrict,
  });
  if (!collected.ok) return collected;

  const body =
    params.format === "csv"
      ? formatExportRowsAsCsv(collected.rows)
      : formatExportRowsAsNdjson(collected.rows);
  const safeId = collected.unionId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48) || "union";
  const headers: Record<string, string> =
    params.format === "csv"
      ? {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="ftdp-union-${safeId}-epoch-${collected.epochId}.csv"`,
          "Cache-Control": "no-store",
          "X-FTDP-PII-Fields": "0",
          "X-FTDP-K-Threshold": String(X402_K_THRESHOLD),
          "X-FTDP-Epoch-Id": String(collected.epochId),
          "X-FTDP-Row-Count": String(collected.rows.length),
          "X-FTDP-Consent-Root": collected.consentRoot,
        }
      : {
          "Content-Type": "application/x-ndjson; charset=utf-8",
          "Cache-Control": "no-store",
          "X-FTDP-PII-Fields": "0",
          "X-FTDP-K-Threshold": String(X402_K_THRESHOLD),
          "X-FTDP-Epoch-Id": String(collected.epochId),
          "X-FTDP-Row-Count": String(collected.rows.length),
          "X-FTDP-Consent-Root": collected.consentRoot,
        };
  return {
    ok: true,
    unionId: collected.unionId,
    epochId: collected.epochId,
    rowCount: collected.rows.length,
    body,
    headers,
  };
}

function deriveNodeExportSigningKey(signingSecret: string): string {
  return Buffer.from(
    crypto.hkdfSync(
      "sha256",
      Buffer.from(signingSecret, "utf8"),
      Buffer.from("ftdp-warehouse-push-salt-v1", "utf8"),
      Buffer.from("hmac-sha256-push-v1", "utf8"),
      32
    )
  ).toString("hex");
}

function recordExportAuditLog(store: FtdpStore, entry: WarehouseExportAuditRecord): void {
  const ag = ensureAgenticState(store) as unknown as {
    warehouseExportLogs?: WarehouseExportAuditRecord[];
  };
  if (!Array.isArray(ag.warehouseExportLogs)) ag.warehouseExportLogs = [];
  ag.warehouseExportLogs.push(entry);
  if (ag.warehouseExportLogs.length > MAX_EXPORT_AUDIT_LOGS) {
    ag.warehouseExportLogs = ag.warehouseExportLogs.slice(-MAX_EXPORT_AUDIT_LOGS);
  }
  store.persist();
}

export async function pushWarehouseExport(params: {
  store: FtdpStore;
  unionId: string;
  body: Record<string, unknown>;
  buyerKey: string;
  signingSecret: string;
  nowSec: number;
  pass?: SubscriptionPassRecord;
  outboundFetchOpts?: Pick<SafeFetchOptions, "lookupAll" | "fetchImpl" | "timeoutMs">;
  antiReconstructionStrict?: boolean;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const { store, body, buyerKey, signingSecret, nowSec, pass, outboundFetchOpts } = params;
  const destinationUrl = typeof body.destinationUrl === "string" ? body.destinationUrl.trim() : "";
  if (!destinationUrl) {
    return { status: 400, body: { error: "missing_destination_url", message: "destinationUrl is required" } };
  }
  const formatRaw = typeof body.format === "string" ? body.format.trim().toLowerCase() : "ndjson";
  if (formatRaw !== "ndjson" && formatRaw !== "csv") {
    return { status: 400, body: { error: "invalid_format", message: "format must be ndjson or csv" } };
  }
  const methodRaw = typeof body.method === "string" ? body.method.trim().toUpperCase() : "POST";
  if (methodRaw !== "POST" && methodRaw !== "PUT") {
    return { status: 400, body: { error: "invalid_method", message: "method must be POST or PUT" } };
  }

  let callerSecret = "";
  if (body.signingSecret !== undefined) {
    if (typeof body.signingSecret !== "string" || body.signingSecret.trim().length < 16) {
      return {
        status: 400,
        body: { error: "invalid_signing_secret", message: "signingSecret must be at least 16 characters" },
      };
    }
    callerSecret = body.signingSecret.trim();
  }

  // Strictly validate HTTPS + block private/loopback/metadata IPs (never reflect raw destinationUrl in errors)
  let safeParsed: URL;
  try {
    safeParsed = await assertSafeExternalUrl(destinationUrl, outboundFetchOpts?.lookupAll);
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : "SSRF guard rejected destination URL";
    const redactedMsg = rawMsg.includes("SSRF guard:")
      ? rawMsg.replace(/https?:\/\/\S+/gi, "[redacted-url]")
      : "Destination URL rejected by SSRF guard";
    return { status: 400, body: { error: "ssrf_blocked", message: redactedMsg } };
  }

  const sinceRaw =
    body.sinceEpoch === undefined || body.sinceEpoch === null ? null : String(body.sinceEpoch);
  const sinceParsed = parseSinceEpoch(sinceRaw);
  if (!sinceParsed.ok) {
    return { status: 400, body: { error: "invalid_since_epoch", message: sinceParsed.error } };
  }
  const limit = parseRowLimit(body.limit as string | null | undefined);
  const regionParam = typeof body.region === "string" ? body.region : undefined;

  const collected = collectExportDataset({
    store,
    unionId: params.unionId,
    sinceEpoch: sinceParsed.value,
    regionFilter: regionParam,
    limit,
    buyerKey,
    nowSec,
    consumeBudget: true,
    pass,
    antiReconstructionStrict: params.antiReconstructionStrict,
  });
  if (!collected.ok) {
    return {
      status: collected.status,
      body: {
        error: collected.error,
        message: collected.message,
        ...(collected.retryAfterSec !== undefined ? { retryAfterSec: collected.retryAfterSec } : {}),
      },
    };
  }

  const payloadBody =
    formatRaw === "csv"
      ? formatExportRowsAsCsv(collected.rows)
      : formatExportRowsAsNdjson(collected.rows);
  const byteLength = Buffer.byteLength(payloadBody, "utf8");
  const effectiveSecret = callerSecret || deriveNodeExportSigningKey(signingSecret);
  const signatureHex = crypto
    .createHmac("sha256", effectiveSecret)
    .update(payloadBody, "utf8")
    .digest("hex");
  const signatureHeader = `sha256=${signatureHex}`;
  const exportId = `wexp_${crypto.randomBytes(8).toString("hex")}`;
  const destinationHash = `sha256:${sha256Hex(safeParsed.toString())}`;
  const destinationHostHash = `sha256:${sha256Hex(safeParsed.hostname).slice(0, 16)}`;
  const secretHash = `sha256:${sha256Hex(effectiveSecret)}`;
  const actorHash = `sha256:${sha256Hex(buyerKey).slice(0, 16)}`;

  let delivered = false;
  let statusCode: number | null = null;
  let errorCode: string | undefined;
  try {
    const res = await safeOutboundFetch(safeParsed.toString(), {
      method: methodRaw,
      headers: {
        "Content-Type": formatRaw === "csv" ? "text/csv; charset=utf-8" : "application/x-ndjson; charset=utf-8",
        "X-FTDP-Signature-256": signatureHeader,
        "X-FTDP-Timestamp": String(nowSec),
        "X-FTDP-Export-Id": exportId,
        "X-FTDP-Union-Id": collected.unionId,
        "X-FTDP-Epoch-Id": String(collected.epochId),
        "X-FTDP-PII-Fields": "0",
        "X-FTDP-K-Threshold": String(X402_K_THRESHOLD),
      },
      body: payloadBody,
      timeoutMs: outboundFetchOpts?.timeoutMs ?? 8_000,
      lookupAll: outboundFetchOpts?.lookupAll,
      fetchImpl: outboundFetchOpts?.fetchImpl,
    });
    statusCode = res.status;
    delivered = res.ok;
    if (!res.ok) errorCode = `destination_http_${res.status}`;
  } catch (err) {
    errorCode = err instanceof Error && err.message.includes("SSRF guard:")
      ? "ssrf_blocked"
      : "destination_delivery_failed";
  }

  recordExportAuditLog(store, {
    exportId,
    unionId: collected.unionId,
    epochId: collected.epochId,
    format: formatRaw,
    method: methodRaw,
    destinationHash,
    destinationHostHash,
    secretHash,
    rowCount: collected.rows.length,
    byteLength,
    delivered,
    statusCode,
    ...(errorCode ? { errorCode } : {}),
    actorHash,
    timestamp: nowSec,
    piiFields: 0,
  });

  if (!delivered) {
    return {
      status: errorCode === "ssrf_blocked" ? 400 : 502,
      body: {
        delivered: false,
        exportId,
        unionId: collected.unionId,
        epochId: collected.epochId,
        format: formatRaw,
        method: methodRaw,
        destinationHash,
        rowCount: collected.rows.length,
        byteLength,
        statusCode,
        error: errorCode || "destination_delivery_failed",
        piiFields: 0,
      },
    };
  }

  return {
    status: 200,
    body: {
      delivered: true,
      exportId,
      unionId: collected.unionId,
      epochId: collected.epochId,
      format: formatRaw,
      method: methodRaw,
      destinationHash,
      signatureHeader: "X-FTDP-Signature-256",
      signaturePrefix: signatureHeader.slice(0, 19),
      rowCount: collected.rows.length,
      byteLength,
      statusCode,
      piiFields: 0,
      kThreshold: X402_K_THRESHOLD,
    },
  };
}
