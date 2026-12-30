import crypto from "crypto";
import { FtdpRecord } from "@ftdp/sdk";
import { FtdpStore } from "../store";
import { scanForRawPii } from "./piiGuard";

export type HistoricalSourceFormat = "ga4" | "plausible" | "shopify" | "csv";

const ALLOWED_SOURCE_FORMATS = new Set<HistoricalSourceFormat>(["ga4", "plausible", "shopify", "csv"]);

const ALLOWED_ROW_KEYS = new Set([
  "recordId",
  "uidHash",
  "timestamp",
  "event",
  "topic",
  "path",
  "title",
  "trafficChannel",
  "deviceClass",
  "region",
  "timeOfDayBucket",
  "activeReadSeconds",
  "maxScrollPct",
  "isReturningReader",
  "destinationHost",
  "query",
  "piiFields",
  "syntheticCohort",
]);

const HASH_HEX_RE = /^(?:0x)?[0-9a-fA-F]{64}$/;
const MAX_BATCH_ROWS = 500;
const FIVE_YEARS_SEC = 5 * 365 * 24 * 60 * 60;

export interface HistoricalImportValidationOk {
  ok: true;
  sourceFormat: HistoricalSourceFormat;
  records: FtdpRecord[];
}

export interface HistoricalImportValidationErr {
  ok: false;
  code: "pii_forbidden" | "invalid_import";
  error: string;
  rowIndex?: number;
  field?: string;
}

export type HistoricalImportValidationResult =
  | HistoricalImportValidationOk
  | HistoricalImportValidationErr;

export interface HistoricalImportSummary {
  accepted: true;
  deploymentId: string;
  sourceFormat: HistoricalSourceFormat;
  importedCount: number;
  skippedDuplicates: number;
  totalDeploymentRecords: number;
  merkleRoot: string;
  leafCount: number;
  enrolledUnionIds: string[];
  piiFields: 0;
}

function normalizeUidHash(raw: unknown, fallbackSeed: string): string | null {
  if (raw === undefined || raw === null || raw === "") {
    return "0x" + crypto.createHash("sha256").update(fallbackSeed, "utf8").digest("hex");
  }
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!HASH_HEX_RE.test(trimmed)) return null;
  const lower = trimmed.toLowerCase();
  return lower.startsWith("0x") ? lower : `0x${lower}`;
}

function normalizeTimestamp(raw: unknown, nowSec: number): number {
  let ts = nowSec;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    ts = raw > 1e12 ? Math.floor(raw / 1000) : Math.floor(raw);
  } else if (typeof raw === "string" && raw.trim()) {
    const asNum = Number(raw.trim());
    if (Number.isFinite(asNum) && asNum > 0) {
      ts = asNum > 1e12 ? Math.floor(asNum / 1000) : Math.floor(asNum);
    } else {
      const parsed = Date.parse(raw.trim());
      if (Number.isFinite(parsed)) {
        ts = Math.floor(parsed / 1000);
      }
    }
  }
  const minTs = Math.max(0, nowSec - FIVE_YEARS_SEC);
  const maxTs = nowSec + 300;
  if (ts < minTs) return minTs;
  if (ts > maxTs) return maxTs;
  return ts;
}

function deriveTimeOfDayBucket(unixSec: number): "morning" | "afternoon" | "evening" | "night" {
  const hr = new Date(unixSec * 1000).getUTCHours();
  if (hr >= 5 && hr < 12) return "morning";
  if (hr >= 12 && hr < 17) return "afternoon";
  if (hr >= 17 && hr < 22) return "evening";
  return "night";
}

function normalizeTopic(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) return "general";
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._:/ -]+/g, "")
    .replace(/\s+/g, "-")
    .slice(0, 64);
  return slug || "general";
}

function normalizePath(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) return "/";
  const trimmed = raw.trim();
  if (trimmed.includes("?")) {
    // Caller should have stripped query params; fail-closed check happens before this.
    return trimmed.split("?")[0].slice(0, 200) || "/";
  }
  const cleaned = trimmed.replace(/^https?:\/\/[^/]+/i, "").split("#")[0];
  if (!cleaned) return "/";
  return (cleaned.startsWith("/") ? cleaned : `/${cleaned}`).slice(0, 200);
}

/**
 * Computes the active opt-in consent flags bitmask for a deployment.
 */
export function computeActiveFlagsMask(flags: Array<{ bit: number }> | undefined): string {
  if (!Array.isArray(flags) || flags.length === 0) return "1";
  let mask = 0n;
  for (const f of flags) {
    if (typeof f?.bit === "number" && Number.isInteger(f.bit) && f.bit >= 0 && f.bit < 256) {
      mask |= 1n << BigInt(f.bit);
    }
  }
  return mask === 0n ? "1" : mask.toString();
}

/**
 * Strictly validates a batch of pre-shredded zero-PII historical analytics rows (fail-closed).
 * Rejects the entire batch with `pii_forbidden` if ANY row contains raw PII, disallowed identity fields,
 * query strings, or unhashed visitor IDs.
 */
export function validateHistoricalImportBatch(
  rawBody: unknown,
  deploymentId: string,
  activeFlagsMask: string,
  nowSec: number
): HistoricalImportValidationResult {
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return { ok: false, code: "invalid_import", error: "Request body must be a JSON object" };
  }
  const body = rawBody as Record<string, unknown>;

  const rawFormat =
    typeof body.sourceFormat === "string" && body.sourceFormat.trim()
      ? (body.sourceFormat.trim().toLowerCase() as HistoricalSourceFormat)
      : "csv";
  if (!ALLOWED_SOURCE_FORMATS.has(rawFormat)) {
    return {
      ok: false,
      code: "invalid_import",
      field: "sourceFormat",
      error: "sourceFormat must be one of: ga4, plausible, shopify, csv",
    };
  }

  if (!Array.isArray(body.rows) || body.rows.length === 0) {
    return {
      ok: false,
      code: "invalid_import",
      field: "rows",
      error: "rows must be a non-empty array of zero-PII behavioral records",
    };
  }
  if (body.rows.length > MAX_BATCH_ROWS) {
    return {
      ok: false,
      code: "invalid_import",
      field: "rows",
      error: `Maximum ${MAX_BATCH_ROWS} rows per import batch (split larger CSVs into multiple batches)`,
    };
  }

  const records: FtdpRecord[] = [];
  for (let i = 0; i < body.rows.length; i++) {
    const rawRow = body.rows[i];
    if (!rawRow || typeof rawRow !== "object" || Array.isArray(rawRow)) {
      return {
        ok: false,
        code: "invalid_import",
        rowIndex: i,
        error: `Row ${i} must be a JSON object`,
      };
    }
    const row = rawRow as Record<string, unknown>;

    // 1. Fail-closed key allowlist + deep PII scan across all keys and values
    for (const key of Object.keys(row)) {
      if (!ALLOWED_ROW_KEYS.has(key)) {
        return {
          ok: false,
          code: "pii_forbidden",
          rowIndex: i,
          field: key,
          error: `pii_forbidden: unrecognized or prohibited field "${key}" in row ${i} (shred PII columns before uploading)`,
        };
      }
    }

    const piiHit = scanForRawPii(row, `rows[${i}]`, 0, ALLOWED_ROW_KEYS);
    if (piiHit) {
      return {
        ok: false,
        code: "pii_forbidden",
        rowIndex: i,
        field: piiHit.field,
        error: `pii_forbidden: ${piiHit.reason} in ${piiHit.field}`,
      };
    }

    if (row.piiFields !== undefined && row.piiFields !== 0) {
      return {
        ok: false,
        code: "pii_forbidden",
        rowIndex: i,
        field: "piiFields",
        error: `pii_forbidden: row ${i} piiFields must equal 0`,
      };
    }

    // Reject relative paths containing query strings (?email=..., ?token=..., etc.)
    if (typeof row.path === "string" && row.path.includes("?")) {
      return {
        ok: false,
        code: "pii_forbidden",
        rowIndex: i,
        field: `rows[${i}].path`,
        error: `pii_forbidden: query string detected in path on row ${i}; strip query parameters before importing`,
      };
    }

    // 2. Validate pre-hashed uidHash (if provided, MUST be a 64-hex SHA-256 hash — never raw user IDs)
    const timestamp = normalizeTimestamp(row.timestamp, nowSec);
    const cleanPath = normalizePath(row.path);
    const topic = normalizeTopic(row.topic);
    const event =
      typeof row.event === "string" && /^[a-zA-Z0-9_:-]{1,48}$/.test(row.event.trim())
        ? row.event.trim().toLowerCase()
        : "page_view";

    const uidHash = normalizeUidHash(
      row.uidHash,
      `${deploymentId}:historical:${rawFormat}:${i}:${timestamp}:${cleanPath}:${topic}`
    );
    const isSyntheticCohort =
      row.syntheticCohort === true || row.uidHash === undefined || row.uidHash === null || row.uidHash === "";
    if (!uidHash) {
      return {
        ok: false,
        code: "pii_forbidden",
        rowIndex: i,
        field: `rows[${i}].uidHash`,
        error: `pii_forbidden: uidHash on row ${i} must be a 64-hex SHA-256 hash (0x...) — raw visitor IDs are prohibited`,
      };
    }

    // 3. Build sanitized zero-PII anon payload
    const anon: Record<string, unknown> = {
      event,
      topic,
      path: cleanPath,
      importedFrom: rawFormat,
      piiFields: 0,
      ...(isSyntheticCohort ? { syntheticCohort: true } : {}),
    };

    if (typeof row.title === "string" && row.title.trim()) {
      anon.title = row.title.trim().slice(0, 120);
    }
    if (
      typeof row.trafficChannel === "string" &&
      /^(direct|search|social|newsletter|referral)$/i.test(row.trafficChannel.trim())
    ) {
      anon.trafficChannel = row.trafficChannel.trim().toLowerCase();
    }
    if (
      typeof row.deviceClass === "string" &&
      /^(desktop|mobile|tablet)$/i.test(row.deviceClass.trim())
    ) {
      anon.deviceClass = row.deviceClass.trim().toLowerCase();
    }
    if (typeof row.region === "string" && /^[A-Za-z]{2,8}$/.test(row.region.trim())) {
      anon.region = row.region.trim().toUpperCase();
    }
    if (
      row.timeOfDayBucket === "morning" ||
      row.timeOfDayBucket === "afternoon" ||
      row.timeOfDayBucket === "evening" ||
      row.timeOfDayBucket === "night"
    ) {
      anon.timeOfDayBucket = row.timeOfDayBucket;
    } else {
      anon.timeOfDayBucket = deriveTimeOfDayBucket(timestamp);
    }
    if (
      typeof row.activeReadSeconds === "number" &&
      Number.isFinite(row.activeReadSeconds) &&
      row.activeReadSeconds >= 0
    ) {
      anon.activeReadSeconds = Math.min(7200, Math.round(row.activeReadSeconds));
    }
    if (
      typeof row.maxScrollPct === "number" &&
      Number.isFinite(row.maxScrollPct) &&
      row.maxScrollPct >= 0
    ) {
      anon.maxScrollPct = Math.min(100, Math.round(row.maxScrollPct));
    }
    if (typeof row.isReturningReader === "boolean") {
      anon.isReturningReader = row.isReturningReader;
    }
    if (
      typeof row.destinationHost === "string" &&
      /^[a-zA-Z0-9.-]{2,100}$/.test(row.destinationHost.trim())
    ) {
      anon.destinationHost = row.destinationHost.trim().toLowerCase();
    }
    if (typeof row.query === "string" && row.query.trim()) {
      anon.query = row.query.trim().slice(0, 100);
    }

    const recordId =
      typeof row.recordId === "string" && /^[a-zA-Z0-9._:-]{6,96}$/.test(row.recordId.trim())
        ? row.recordId.trim()
        : "hist-" +
          crypto
            .createHash("sha256")
            .update(`${deploymentId}:${rawFormat}:${uidHash}:${timestamp}:${event}:${cleanPath}:${topic}:${i}`)
            .digest("hex")
            .slice(0, 24);

    records.push({
      meta: {
        recordId,
        deploymentId,
        uidHash,
        dataId: "historical-import",
        schemaVersion: "1.0.0",
        timestamp,
        source: "csvImport",
      },
      flags: activeFlagsMask,
      anon,
    });
  }

  return { ok: true, sourceFormat: rawFormat, records };
}

/**
 * Persists a validated zero-PII historical batch atomically into `store` and refreshes
 * the deployment's Consent Merkle root (automatically reflected in analytics, Talk to Your Data,
 * and enrolled Data Unions).
 */
export function applyHistoricalImportBatch(
  store: FtdpStore,
  deploymentId: string,
  records: FtdpRecord[],
  sourceFormat: HistoricalSourceFormat
): HistoricalImportSummary {
  const batchRes = store.addRecordsBatch(deploymentId, records);
  const merkle = store.getMerkleSummary(deploymentId);
  const enrolledUnionIds = Object.values(store.state.unions)
    .filter((u) => u.deploymentIds.includes(deploymentId))
    .map((u) => u.id);

  return {
    accepted: true,
    deploymentId,
    sourceFormat,
    importedCount: batchRes.added,
    skippedDuplicates: batchRes.duplicate,
    totalDeploymentRecords: store.getRecordCount(deploymentId),
    merkleRoot: merkle.root,
    leafCount: merkle.leafCount,
    enrolledUnionIds,
    piiFields: 0,
  };
}

/**
 * Async variant for Postgres / zero-RAM backends: atomically awaits `addRecordsBatchAsync`
 * and `flushIfAsync()` so duplicate counts and persistence are exact across replicas.
 */
export async function applyHistoricalImportBatchAsync(
  store: FtdpStore,
  deploymentId: string,
  records: FtdpRecord[],
  sourceFormat: HistoricalSourceFormat
): Promise<HistoricalImportSummary> {
  const batchRes = await store.addRecordsBatchAsync(deploymentId, records);
  await store.flushIfAsync();
  const totalDeploymentRecords = await store.getRecordCountAsync(deploymentId);
  const merkle = store.getMerkleSummary(deploymentId);
  const enrolledUnionIds = Object.values(store.state.unions)
    .filter((u) => u.deploymentIds.includes(deploymentId))
    .map((u) => u.id);

  return {
    accepted: true,
    deploymentId,
    sourceFormat,
    importedCount: batchRes.added,
    skippedDuplicates: batchRes.duplicate,
    totalDeploymentRecords,
    merkleRoot: merkle.root,
    leafCount: merkle.leafCount,
    enrolledUnionIds,
    piiFields: 0,
  };
}
