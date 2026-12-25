/**
 * RFC-4180 client-side CSV parser & SHA-256 cohort hasher.
 * Hashes column 0 strictly in memory so raw emails/phones/IDs are NEVER stored in DOM/textarea state.
 */

export interface HashedCohortRowPayload {
  keyHash: string;
  segment: string;
  topic: string;
  converted: boolean;
  revenueUsdc: number;
}

export interface CsvHashBatchResult {
  rows: HashedCohortRowPayload[];
  skippedHeaders: number;
  skippedInvalid: number;
  truncatedCount: number;
  alreadyHashedCount: number;
  previewDigest: string;
  totalParsed: number;
}

const MAX_CSV_FILE_BYTES = 5 * 1024 * 1024; // 5 MiB
export const MAX_CLEAN_ROOM_BATCH_ROWS = 1500;
export const MAX_CLEAN_ROOM_BATCH_BYTES = 750_000;
const HEX64_RE = /^(?:0x)?[0-9a-fA-F]{64}$/;
const HEADER_COL_RE =
  /^(?:email|e[-_]?mail|email[-_]?address|user[-_]?id|customer[-_]?email|customer[-_]?id|client[-_]?id|account[-_]?id|member[-_]?id|subscriber[-_]?id|id|phone|phone[-_]?number|mobile|sha256|key[-_]?hash|uid[-_]?hash|hashed[-_]?id|identifier)$/i;
const UTF8_ENCODER = new TextEncoder();

export async function sha256RawBrowserHex(input: string): Promise<string> {
  if (typeof globalThis.crypto === "undefined" || !globalThis.crypto.subtle?.digest) {
    throw new Error(
      "Web Crypto (crypto.subtle) is unavailable. Open this page over HTTPS (or localhost) to hash identifiers locally in your browser."
    );
  }
  const bytes = UTF8_ENCODER.encode(input);
  const hashBuf = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hashBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function sha256BrowserHex(input: string, salt?: string): Promise<string> {
  const normalized = input.trim().toLowerCase();
  const payload = salt && salt.trim() ? `${salt.trim()}:${normalized}` : normalized;
  return sha256RawBrowserHex(payload);
}

/**
 * Parses RFC-4180 CSV text handling UTF-8 BOM, quoted fields, embedded commas, escaped quotes (""), and CRLF/CR/LF.
 * Opens quotes strictly at field start and rejects unclosed quotes.
 */
export function parseRfc4180Csv(text: string): string[][] {
  const cleaned = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let fieldStarted = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && !fieldStarted) {
      inQuotes = true;
      fieldStarted = true;
    } else if (ch === ",") {
      row.push(field.trim());
      field = "";
      fieldStarted = false;
    } else if (ch === "\r") {
      if (cleaned[i + 1] === "\n") i += 1;
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = "";
      fieldStarted = false;
    } else if (ch === "\n") {
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = "";
      fieldStarted = false;
    } else {
      field += ch;
      if (ch !== " " && ch !== "\t") {
        fieldStarted = true;
      }
    }
  }
  if (inQuotes) {
    throw new Error("Invalid CSV: unclosed quoted field detected. Fix quoting before uploading.");
  }
  row.push(field.trim());
  if (row.some((cell) => cell.length > 0)) rows.push(row);
  return rows;
}

function hasPiiLikeToken(v: string): boolean {
  if (/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/.test(v)) return true;
  if (/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/.test(v)) return true;
  if (/\b(?:https?:\/\/|www\.)\S+/i.test(v)) return true;
  if (/\b(?:\d{1,3}\.){3}\d{1,3}\b/.test(v)) return true;
  if (/(?:[0-9a-fA-F]{1,4}:){2,7}[0-9a-fA-F]{0,4}|::[0-9a-fA-F]{1,4}/.test(v)) return true;
  if (/\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/i.test(v)) return true;
  if (/\b(?:\d[ -]?){13,19}\b/.test(v)) return true;
  if (/\+\d{1,3}[\s.-]?(?:\d[\s.-]?){7,14}\b/.test(v)) return true;
  if (/(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}\b/.test(v)) return true;
  if (/\b\d{3}[-\s]?\d{2}[-\s]?\d{4}\b/.test(v)) return true;
  return false;
}

function scrubLabel(raw: string | undefined, fallback: string): string {
  const v = (raw || "").trim().replace(/[<>]/g, "").slice(0, 64);
  if (!v) return fallback;
  // Never emit email/phone/SSN/card/IP/JWT/IBAN/URL-looking tokens into plaintext segment/topic labels
  if (hasPiiLikeToken(v)) return fallback;
  return v;
}

export function sanitizeDatasetFileName(name: string): string {
  const base = String(name || "")
    .split(/[\\/]/)
    .pop() || "";
  const withoutExt = base.replace(/\.(csv|txt|tsv)$/i, "");
  const cleaned = withoutExt
    .replace(/[^a-zA-Z0-9._\-\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  if (!cleaned || hasPiiLikeToken(cleaned)) {
    return "hashed-dataset";
  }
  return cleaned;
}

function parseRevenue(raw: string | undefined): number {
  if (!raw) return 0;
  const num = Number(raw.replace(/[$,\s]/g, ""));
  return Number.isFinite(num) && num >= 0 ? Math.min(100000, num) : 0;
}

export async function hashCsvTextToCohort(
  text: string,
  opts?: { salt?: string; maxRows?: number }
): Promise<CsvHashBatchResult> {
  if (UTF8_ENCODER.encode(text).length > MAX_CSV_FILE_BYTES) {
    throw new Error(`CSV text exceeds maximum ${Math.round(MAX_CSV_FILE_BYTES / (1024 * 1024))} MiB client-side hashing limit.`);
  }
  const parsed = parseRfc4180Csv(text);
  const limit = opts?.maxRows ?? 10000;
  const rows: HashedCohortRowPayload[] = [];
  let skippedHeaders = 0;
  let skippedInvalid = 0;
  let truncatedCount = 0;
  let alreadyHashedCount = 0;

  for (let i = 0; i < parsed.length; i++) {
    const cols = parsed[i];
    const rawId = (cols[0] || "").trim();
    if (!rawId) {
      skippedInvalid += 1;
      continue;
    }
    if (i === 0 && HEADER_COL_RE.test(rawId.replace(/^"|"$/g, ""))) {
      skippedHeaders += 1;
      continue;
    }
    if (rows.length >= limit) {
      truncatedCount += 1;
      continue;
    }

    let keyHash: string;
    if (HEX64_RE.test(rawId)) {
      keyHash = rawId.replace(/^0x/i, "").toLowerCase();
      alreadyHashedCount += 1;
    } else {
      keyHash = await sha256BrowserHex(rawId, opts?.salt);
    }

    if (
      keyHash === "0".repeat(64) ||
      keyHash === "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    ) {
      skippedInvalid += 1;
      continue;
    }

    const segment = scrubLabel(cols[1], "general");
    const topic = scrubLabel(cols[2], segment);
    const convRaw = (cols[3] || "").trim().toLowerCase();
    const converted = convRaw === "true" || convRaw === "1" || convRaw === "yes";
    const revenueUsdc = parseRevenue(cols[4]);

    rows.push({ keyHash, segment, topic, converted, revenueUsdc });
  }

  return {
    rows,
    skippedHeaders,
    skippedInvalid,
    truncatedCount,
    alreadyHashedCount,
    previewDigest: rows[0]?.keyHash ? `${rows[0].keyHash.slice(0, 22)}…` : "",
    totalParsed: Math.max(0, parsed.length - skippedHeaders),
  };
}

export async function readAndHashCsvFile(
  file: File,
  opts?: { salt?: string; maxRows?: number }
): Promise<CsvHashBatchResult> {
  if (file.size > MAX_CSV_FILE_BYTES) {
    throw new Error(`File "${sanitizeDatasetFileName(file.name)}" exceeds the ${Math.round(MAX_CSV_FILE_BYTES / (1024 * 1024))} MiB browser limit.`);
  }
  const text = await file.text();
  return hashCsvTextToCohort(text, opts);
}

export function chunkCohortRows(
  rows: HashedCohortRowPayload[],
  chunkSize = MAX_CLEAN_ROOM_BATCH_ROWS,
  maxBytes = MAX_CLEAN_ROOM_BATCH_BYTES
): HashedCohortRowPayload[][] {
  const chunks: HashedCohortRowPayload[][] = [];
  let current: HashedCohortRowPayload[] = [];
  let currentBytes = 2; // "[]"

  for (const row of rows) {
    const rowBytes = UTF8_ENCODER.encode(JSON.stringify(row)).length + 1; // comma overhead
    if (current.length > 0 && (current.length >= chunkSize || currentBytes + rowBytes > maxBytes)) {
      chunks.push(current);
      current = [];
      currentBytes = 2;
    }
    current.push(row);
    currentBytes += rowBytes;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}
