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
  alreadyHashedCount: number;
  previewDigest: string;
  totalParsed: number;
}

const MAX_CSV_FILE_BYTES = 5 * 1024 * 1024; // 5 MiB
export const MAX_CLEAN_ROOM_BATCH_ROWS = 2500;
const HEX64_RE = /^(?:0x)?[0-9a-fA-F]{64}$/;
const HEADER_COL_RE = /^(?:email|e[-_]?mail|user[-_]?id|customer[-_]?email|customer[-_]?id|member[-_]?id|id|phone|sha256|key[-_]?hash|uid[-_]?hash|identifier)$/i;

export async function sha256BrowserHex(input: string, salt?: string): Promise<string> {
  if (typeof globalThis.crypto === "undefined" || !globalThis.crypto.subtle?.digest) {
    throw new Error(
      "Web Crypto (crypto.subtle) is unavailable. Open this page over HTTPS (or localhost) to hash identifiers locally in your browser."
    );
  }
  const normalized = input.trim().toLowerCase();
  const payload = salt && salt.trim() ? `${salt.trim()}:${normalized}` : normalized;
  const bytes = new TextEncoder().encode(payload);
  const hashBuf = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hashBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Parses RFC-4180 CSV text handling UTF-8 BOM, quoted fields, embedded commas, escaped quotes (""), and CRLF/CR/LF.
 */
export function parseRfc4180Csv(text: string): string[][] {
  const cleaned = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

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

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field.trim());
      field = "";
    } else if (ch === "\r") {
      if (cleaned[i + 1] === "\n") i += 1;
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = "";
    } else if (ch === "\n") {
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((cell) => cell.length > 0)) rows.push(row);
  return rows;
}

function scrubLabel(raw: string | undefined, fallback: string): string {
  const v = (raw || "").trim().replace(/[<>]/g, "").slice(0, 64);
  if (!v) return fallback;
  // Never emit email/phone/SSN-looking tokens into plaintext segment/topic labels
  if (/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/.test(v)) return fallback;
  if (/(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4}\b/.test(v)) return fallback;
  if (/\b\d{3}[-\s]?\d{2}[-\s]?\d{4}\b/.test(v)) return fallback;
  return v;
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
  if (text.length > MAX_CSV_FILE_BYTES) {
    throw new Error(`CSV text exceeds maximum ${Math.round(MAX_CSV_FILE_BYTES / (1024 * 1024))} MiB client-side hashing limit.`);
  }
  const parsed = parseRfc4180Csv(text);
  const limit = opts?.maxRows ?? 10000;
  const rows: HashedCohortRowPayload[] = [];
  let skippedHeaders = 0;
  let skippedInvalid = 0;
  let alreadyHashedCount = 0;

  for (let i = 0; i < parsed.length && rows.length < limit; i++) {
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
    throw new Error(`File "${file.name}" exceeds the ${Math.round(MAX_CSV_FILE_BYTES / (1024 * 1024))} MiB browser limit.`);
  }
  const text = await file.text();
  return hashCsvTextToCohort(text, opts);
}

export function chunkCohortRows(
  rows: HashedCohortRowPayload[],
  chunkSize = MAX_CLEAN_ROOM_BATCH_ROWS
): HashedCohortRowPayload[][] {
  const chunks: HashedCohortRowPayload[][] = [];
  for (let i = 0; i < rows.length; i += chunkSize) {
    chunks.push(rows.slice(i, i + chunkSize));
  }
  return chunks;
}
