import React, { useMemo, useRef, useState } from "react";
import { FtdpApiClient } from "../../lib/api";
import { BrowserDownloadButtons } from "../BrowserDownloadButtons";
import { AutoBackfillConnectorsCard } from "./AutoBackfillConnectorsCard";

type SourceFormat = "ga4" | "plausible" | "shopify" | "csv";

interface SanitizedHistoricalRow {
  uidHash: string;
  timestamp: number;
  event: string;
  topic: string;
  path: string;
  title?: string;
  trafficChannel?: "direct" | "search" | "social" | "newsletter" | "referral";
  deviceClass?: "desktop" | "mobile" | "tablet";
  region?: string;
  activeReadSeconds?: number;
  maxScrollPct?: number;
  isReturningReader?: boolean;
  destinationHost?: string;
  query?: string;
  piiFields: 0;
}

interface ParsedCsvAudit {
  fileName: string;
  totalRawRows: number;
  shreddedPiiColumns: string[];
  hashedIdColumns: string[];
  mappedBehavioralColumns: string[];
  inlinePiiRedactions: number;
  queryParamsStripped: number;
  sanitizedRows: SanitizedHistoricalRow[];
}

interface ImportApiResponse {
  accepted: boolean;
  deploymentId: string;
  sourceFormat: SourceFormat;
  importedCount: number;
  skippedDuplicates: number;
  totalDeploymentRecords: number;
  merkleRoot: string;
  leafCount: number;
  enrolledUnionIds: string[];
  piiFields: 0;
}

interface HistoricalImportTabProps {
  api: FtdpApiClient;
  deploymentId: string;
  siteName: string;
  enrolledUnionNames: string[];
  onImportComplete: () => void;
  notify: (text: string, isError?: boolean) => void;
}

const PII_COLUMN_RE =
  /(^|[_\-\s.])(email|e-mail|ip|ip_?address|client_?ip|remote_?addr|phone|mobile|tel|ssn|social_?security|password|passwd|pwd|secret|token|jwt|auth|csrf|cookie|cookies|card|cc|cvv|cvc|iban|address|street|zip|postal|first_?name|last_?name|full_?name|customer_?name|name|dob|birth|passport|license|fingerprint)($|[_\-\s.])/i;

const HASHABLE_ID_COLUMN_RE =
  /(^|[_\-\s.])(user_?id|client_?id|visitor_?id|session_?id|anon_?id|anonymous_?id|ga_?client_?id|uid|uid_?hash|customer_?id|member_?id)($|[_\-\s.])/i;

const INLINE_EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const INLINE_IPV4_RE = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g;
const INLINE_SSN_RE = /\b\d{3}[-\s]?\d{2}[-\s]?\d{4}\b/g;
const INLINE_CARD_RE = /(?:\d[ -]*?){13,19}/g;
const INLINE_PHONE_RE = /(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4}\b/g;
const INLINE_JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;

const SAMPLE_GA4_CSV = [
  "date,ga_client_id,email,ip_address,full_name,page_path,page_title,category,event_name,session_source_medium,device_category,country,engagement_time_sec,scroll_pct,returning_visitor",
  "2026-12-10T14:22:00Z,GA1.1.184920112.170001,alice@example.com,203.0.113.42,Alice Smith,/technology/ai-chip-supply-2026?utm_email=alice@example.com,AI Chip Supply Outlook 2026,artificial-intelligence,article_read_complete,google / organic,desktop,US,118,95,true",
  "2026-12-11T09:15:00Z,GA1.1.992018311.170002,bob.jones@corp.org,198.51.100.19,Bob Jones,/markets/usdc-treasury-settlement?ref=mail,USDC Treasury Settlement Goes Live,macro-finance,article_read_complete,substack / newsletter,mobile,GB,94,88,true",
  "2026-12-12T18:40:00Z,GA1.1.773812901.170003,carol@news.io,192.0.2.88,Carol Diaz,/policy/open-web-privacy-rules,Open Web Privacy Standards 2026,privacy-policy,page_view,twitter / social,desktop,DE,52,74,false",
  "2026-12-13T11:05:00Z,GA1.1.184920112.170001,alice@example.com,203.0.113.42,Alice Smith,/technology/agentic-data-unions?token=secret123,Agentic Data Unions Explained,artificial-intelligence,article_read_complete,direct / (none),desktop,US,146,100,true",
  "2026-12-14T16:50:00Z,GA1.1.441029384.170004,dave@shop.co,198.51.100.77,Dave Patel,/finance/creator-payout-rails,Zero-Token Stablecoin Payout Rails,macro-finance,page_view,bing / organic,tablet,CA,61,68,false",
  "2026-12-15T20:10:00Z,GA1.1.552910482.170005,erin@media.net,203.0.113.99,Erin Lee,/technology/zero-pii-browser-firewalls,Client-Side Browser Privacy Firewalls,artificial-intelligence,article_read_complete,morning-brief / newsletter,mobile,JP,105,92,true",
].join("\n");

/** Minimal RFC-4180 CSV parser supporting quoted commas & escaped quotes locally in the browser */
function parseCsvText(csvText: string): { headers: string[]; rows: Record<string, string>[] } {
  const rawRows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i++) {
    const ch = csvText[i];
    const next = csvText[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell.trim());
      cell = "";
    } else if (ch === "\n") {
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) rawRows.push(row);
      row = [];
      cell = "";
    } else if (ch !== "\r") {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    if (row.some((c) => c.length > 0)) rawRows.push(row);
  }

  if (rawRows.length < 2) return { headers: [], rows: [] };
  const headers = rawRows[0].map((h) => h.replace(/^\uFEFF/, "").trim());
  const rows: Record<string, string>[] = [];
  for (let r = 1; r < rawRows.length; r++) {
    const rec: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      if (headers[c]) rec[headers[c]] = (rawRows[r][c] || "").trim();
    }
    rows.push(rec);
  }
  return { headers, rows };
}

async function sha256HexBrowser(input: string): Promise<string> {
  if (typeof crypto !== "undefined" && crypto.subtle) {
    const bytes = new TextEncoder().encode(input);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const hex = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    return `0x${hex}`;
  }
  // Fallback deterministic 64-hex hash if crypto.subtle unavailable (e.g. non-secure localhost)
  let h1 = 0x811c9dc5;
  let h2 = 0x1000193;
  for (let i = 0; i < input.length; i++) {
    h1 ^= input.charCodeAt(i);
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= input.charCodeAt(i) + i;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  const part = `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
  return `0x${part.repeat(4)}`;
}

function scrubInlinePii(raw: string): { clean: string; redactedCount: number } {
  let count = 0;
  const replace = (re: RegExp, text: string) =>
    text.replace(re, () => {
      count += 1;
      return "[redacted]";
    });
  let out = raw;
  out = replace(INLINE_EMAIL_RE, out);
  out = replace(INLINE_IPV4_RE, out);
  out = replace(INLINE_JWT_RE, out);
  out = replace(INLINE_SSN_RE, out);
  out = replace(INLINE_CARD_RE, out);
  out = replace(INLINE_PHONE_RE, out);
  return { clean: out.trim(), redactedCount: count };
}

function mapTrafficChannel(raw: string): SanitizedHistoricalRow["trafficChannel"] {
  const s = raw.toLowerCase();
  if (!s) return undefined;
  if (s.includes("news") || s.includes("mail") || s.includes("substack") || s.includes("beehiiv")) {
    return "newsletter";
  }
  if (s.includes("organic") || s.includes("google") || s.includes("bing") || s.includes("duckduckgo") || s.includes("search")) {
    return "search";
  }
  if (
    s.includes("social") ||
    s.includes("twitter") ||
    s.includes("x.com") ||
    s.includes("reddit") ||
    s.includes("linkedin") ||
    s.includes("facebook") ||
    s.includes("instagram") ||
    s.includes("tiktok")
  ) {
    return "social";
  }
  if (s.includes("direct") || s.includes("(none)")) return "direct";
  return "referral";
}

function mapDeviceClass(raw: string): SanitizedHistoricalRow["deviceClass"] {
  const s = raw.toLowerCase();
  if (s.includes("mobile") || s.includes("phone") || s.includes("ios") || s.includes("android")) {
    return "mobile";
  }
  if (s.includes("tablet") || s.includes("ipad")) return "tablet";
  if (s.includes("desktop") || s.includes("pc") || s.includes("mac") || s.includes("web")) {
    return "desktop";
  }
  return undefined;
}

const COUNTRY_NAME_TO_CODE: Record<string, string> = {
  "united states": "US",
  usa: "US",
  "united kingdom": "GB",
  uk: "GB",
  canada: "CA",
  germany: "DE",
  france: "FR",
  japan: "JP",
  australia: "AU",
  brazil: "BR",
  india: "IN",
  netherlands: "NL",
  spain: "ES",
  italy: "IT",
  singapore: "SG",
  mexico: "MX",
};

function mapRegionCode(raw: string): string | undefined {
  const s = raw.trim();
  if (!s) return undefined;
  if (/^[A-Za-z]{2}$/.test(s)) return s.toUpperCase();
  return COUNTRY_NAME_TO_CODE[s.toLowerCase()];
}

function inferTopicFromPath(path: string): string {
  const seg = path
    .split("/")
    .map((p) => p.trim())
    .find((p) => p && !/^(en|us|blog|posts|articles|p|index|home|pages?|\d{4})$/i.test(p));
  if (!seg) return "general";
  return seg
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48) || "general";
}

function pickField(row: Record<string, string>, candidates: string[]): string {
  const keys = Object.keys(row);
  for (const cand of candidates) {
    const exact = keys.find((k) => k.toLowerCase() === cand);
    if (exact && row[exact]) return row[exact];
  }
  for (const cand of candidates) {
    const partial = keys.find((k) => k.toLowerCase().includes(cand));
    if (partial && row[partial]) return row[partial];
  }
  return "";
}

export function HistoricalImportTab(props: HistoricalImportTabProps) {
  const [sourceFormat, setSourceFormat] = useState<SourceFormat>("ga4");
  const [audit, setAudit] = useState<ParsedCsvAudit | null>(null);
  const [parsing, setParsing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<ImportApiResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const processCsvLocally = async (csvText: string, fileName: string) => {
    setParsing(true);
    setErrorMsg(null);
    setImportResult(null);
    try {
      const { headers, rows } = parseCsvText(csvText);
      if (headers.length === 0 || rows.length === 0) {
        throw new Error("CSV appears empty or missing a header row. Upload a valid UTF-8 CSV file.");
      }

      const shreddedPiiColumns: string[] = [];
      const hashedIdColumns: string[] = [];
      const mappedBehavioralColumns: string[] = [];

      for (const h of headers) {
        if (HASHABLE_ID_COLUMN_RE.test(h)) {
          hashedIdColumns.push(h);
        } else if (PII_COLUMN_RE.test(h)) {
          shreddedPiiColumns.push(h);
        } else {
          mappedBehavioralColumns.push(h);
        }
      }

      let inlinePiiRedactions = 0;
      let queryParamsStripped = 0;
      const sanitizedRows: SanitizedHistoricalRow[] = [];

      // Cap client preview/upload at 2,000 rows per file (chunked into <=400-row API batches)
      const cappedRows = rows.slice(0, 2000);
      const nowSec = Math.floor(Date.now() / 1000);

      for (let i = 0; i < cappedRows.length; i++) {
        const raw = cappedRows[i];

        // Create a PII-stripped copy before reading any behavioral column
        const safeRow: Record<string, string> = {};
        for (const col of mappedBehavioralColumns) {
          safeRow[col] = raw[col] || "";
        }

        // Hash any visitor/client/session ID column locally using WebCrypto SHA-256 (salted by deploymentId)
        // Strip GA1.1. / GA1.2. prefix to guarantee 100% hash parity with ftdp-snippet.js v1.5.0 Cookie Bridge!
        const rawVisitorId = hashedIdColumns.map((c) => raw[c]).find((v) => v && v.length > 0) || "";
        const normalizedVisitorId = rawVisitorId.trim().replace(/^GA\d+\.\d+\./i, "");
        let uidHash: string;
        if (/^(?:0x)?[0-9a-fA-F]{64}$/.test(normalizedVisitorId)) {
          uidHash = normalizedVisitorId.toLowerCase().startsWith("0x")
            ? normalizedVisitorId.toLowerCase()
            : `0x${normalizedVisitorId.toLowerCase()}`;
        } else {
          const seed = normalizedVisitorId
            ? `${props.deploymentId}:visitor:${normalizedVisitorId}`
            : `${props.deploymentId}:hist-row:${fileName}:${i}:${safeRow[mappedBehavioralColumns[0]] || ""}`;
          uidHash = await sha256HexBrowser(seed);
        }

        // Path (strip protocol/host + query string + hash fragment)
        const rawPath = pickField(safeRow, [
          "page_path",
          "page path",
          "path",
          "page_location",
          "url",
          "landing_page",
          "page",
        ]);
        let cleanPath = rawPath || "/";
        if (cleanPath.includes("?")) {
          queryParamsStripped += 1;
          cleanPath = cleanPath.split("?")[0];
        }
        cleanPath = cleanPath.replace(/^https?:\/\/[^/]+/i, "").split("#")[0].trim() || "/";
        if (!cleanPath.startsWith("/")) cleanPath = `/${cleanPath}`;
        const pathScrub = scrubInlinePii(cleanPath);
        inlinePiiRedactions += pathScrub.redactedCount;
        cleanPath = pathScrub.clean.slice(0, 180) || "/";

        // Topic / Category
        const rawTopic = pickField(safeRow, ["topic", "category", "section", "collection", "product_type", "tag"]);
        const topicScrub = scrubInlinePii(rawTopic);
        inlinePiiRedactions += topicScrub.redactedCount;
        const topic = topicScrub.clean
          ? topicScrub.clean.toLowerCase().replace(/[^a-z0-9._:/ -]+/g, "").replace(/\s+/g, "-").slice(0, 64)
          : inferTopicFromPath(cleanPath);

        // Event name
        const rawEvent = pickField(safeRow, ["event_name", "event", "action", "metric_type"]);
        const event =
          rawEvent && /^[a-zA-Z0-9_:-]{1,48}$/.test(rawEvent.trim())
            ? rawEvent.trim().toLowerCase()
            : "page_view";

        // Timestamp
        const rawTs = pickField(safeRow, ["timestamp", "unix_timestamp", "date", "datetime", "created_at", "time"]);
        let timestamp = nowSec - (cappedRows.length - i) * 60;
        if (rawTs) {
          const asNum = Number(rawTs);
          if (Number.isFinite(asNum) && asNum > 1_000_000_000) {
            timestamp = asNum > 1e12 ? Math.floor(asNum / 1000) : Math.floor(asNum);
          } else {
            const parsedMs = Date.parse(rawTs);
            if (Number.isFinite(parsedMs)) timestamp = Math.floor(parsedMs / 1000);
          }
        }

        // Title (scrub any accidental inline PII)
        const rawTitle = pickField(safeRow, ["page_title", "title", "headline", "product_title"]);
        const titleScrub = scrubInlinePii(rawTitle);
        inlinePiiRedactions += titleScrub.redactedCount;
        const title = titleScrub.clean ? titleScrub.clean.slice(0, 120) : undefined;

        // Channel, Device, Region, Read metrics
        const rawChannel = pickField(safeRow, [
          "traffic_channel",
          "channel",
          "session_source_medium",
          "source_medium",
          "utm_medium",
          "source",
          "referrer",
        ]);
        const trafficChannel = mapTrafficChannel(rawChannel);

        const rawDevice = pickField(safeRow, ["device_class", "device_category", "device", "device_type"]);
        const deviceClass = mapDeviceClass(rawDevice);

        const rawRegion = pickField(safeRow, ["region", "country_code", "country", "geo"]);
        const region = mapRegionCode(rawRegion);

        const rawReadSec = pickField(safeRow, [
          "active_read_seconds",
          "engagement_time_sec",
          "avg_engagement_time",
          "duration",
          "time_on_page",
        ]);
        const readSecNum = Number(rawReadSec);
        const activeReadSeconds =
          rawReadSec && Number.isFinite(readSecNum) && readSecNum >= 0
            ? Math.min(7200, Math.round(readSecNum))
            : undefined;

        const rawScroll = pickField(safeRow, ["max_scroll_pct", "scroll_pct", "scroll_depth"]);
        const scrollNum = Number(rawScroll);
        const maxScrollPct =
          rawScroll && Number.isFinite(scrollNum) && scrollNum >= 0
            ? Math.min(100, Math.round(scrollNum))
            : undefined;

        const rawReturning = pickField(safeRow, ["is_returning_reader", "returning_visitor", "returning"]);
        const isReturningReader =
          rawReturning !== ""
            ? /^(true|1|yes|returning)$/i.test(rawReturning.trim())
            : undefined;

        const rawQuery = pickField(safeRow, ["search_term", "query", "keyword"]);
        const queryScrub = scrubInlinePii(rawQuery);
        inlinePiiRedactions += queryScrub.redactedCount;
        const query = queryScrub.clean ? queryScrub.clean.slice(0, 100) : undefined;

        sanitizedRows.push({
          uidHash,
          timestamp,
          event,
          topic: topic || "general",
          path: cleanPath,
          ...(title ? { title } : {}),
          ...(trafficChannel ? { trafficChannel } : {}),
          ...(deviceClass ? { deviceClass } : {}),
          ...(region ? { region } : {}),
          ...(activeReadSeconds !== undefined ? { activeReadSeconds } : {}),
          ...(maxScrollPct !== undefined ? { maxScrollPct } : {}),
          ...(isReturningReader !== undefined ? { isReturningReader } : {}),
          ...(query ? { query } : {}),
          piiFields: 0,
        });
      }

      setAudit({
        fileName,
        totalRawRows: rows.length,
        shreddedPiiColumns,
        hashedIdColumns,
        mappedBehavioralColumns,
        inlinePiiRedactions,
        queryParamsStripped,
        sanitizedRows,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setAudit(null);
    } finally {
      setParsing(false);
    }
  };

  const handleFileSelected = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) {
      setErrorMsg("CSV file exceeds 8 MB browser limit. Split into smaller monthly exports first.");
      return;
    }
    const text = await file.text();
    await processCsvLocally(text, file.name);
  };

  const handleImportNow = async () => {
    if (!audit || audit.sanitizedRows.length === 0) return;
    setImporting(true);
    setErrorMsg(null);
    try {
      const CHUNK = 400;
      let totalImported = 0;
      let totalSkipped = 0;
      let lastRes: ImportApiResponse | null = null;

      for (let i = 0; i < audit.sanitizedRows.length; i += CHUNK) {
        const batch = audit.sanitizedRows.slice(i, i + CHUNK);
        const res = await props.api.agenticRequest<ImportApiResponse>(
          `/api/v1/deployments/${encodeURIComponent(props.deploymentId)}/import/historical`,
          {
            method: "POST",
            body: {
              sourceFormat,
              rows: batch,
            },
          }
        );
        totalImported += res.importedCount || 0;
        totalSkipped += res.skippedDuplicates || 0;
        lastRes = res;
      }

      if (lastRes) {
        setImportResult({
          ...lastRes,
          importedCount: totalImported,
          skippedDuplicates: totalSkipped,
        });
        props.notify(
          `Imported ${totalImported} zero-PII historical events into ${props.siteName} (${totalSkipped} duplicates skipped).`
        );
        props.onImportComplete();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMsg(msg);
      props.notify(msg, true);
    } finally {
      setImporting(false);
    }
  };

  const previewRows = useMemo(() => (audit ? audit.sanitizedRows.slice(0, 8) : []), [audit]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "1.25em" }}>
      {/* ==================== CARD 1: AUTOMATIC COOKIE BRIDGE & PRIOR-COOKIE IMPORTER (SNIPPET v1.5.0) ==================== */}
      <section
        style={{
          background: "linear-gradient(155deg, #0d2536, #13394f)",
          borderRadius: 16,
          padding: "20px 22px",
          border: "1px solid rgba(104, 199, 189, 0.3)",
          color: "#e6f2f8",
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "flex-start",
            gap: 12,
            flexWrap: "wrap",
            marginBottom: 14,
          }}
        >
          <div>
            <span className="v2-eyebrow gold" style={{ marginBottom: 6 }}>
              Automatic · ftdp-snippet.js v1.5.0
            </span>
            <h2
              style={{
                fontFamily: "var(--ftd-font-display)",
                fontSize: "1.3rem",
                color: "#ffffff",
                margin: "0 0 4px",
              }}
            >
              Salted SHA-256 Cookie Bridge &amp; Prior-Cookie Importer (Live on Your Site Tag)
            </h2>
            <p style={{ color: "rgba(225, 240, 248, 0.82)", fontSize: "0.86rem", margin: 0, maxWidth: 740 }}>
              When a consented visitor returns to <strong>{props.siteName}</strong>, FTDP v1.5.0 automatically
              hashes their existing first-party <code>_ga</code> / <code>_shopify_y</code> /{" "}
              <code>ajs_anonymous_id</code> cookie locally via salted SHA-256 (stitching seamlessly to your
              backfilled GA4/Shopify cohorts) and imports safe prior UTM &amp; topic cookies — with{" "}
              <strong>0 raw cookie IDs or PII</strong> ever leaving the browser.
            </p>
          </div>
          <span
            style={{
              background: "rgba(16, 185, 129, 0.16)",
              border: "1px solid rgba(16, 185, 129, 0.45)",
              color: "#6ee7b7",
              padding: "5px 11px",
              borderRadius: 999,
              fontSize: "0.74rem",
              fontWeight: 700,
              whiteSpace: "nowrap",
            }}
          >
            ● Active · piiFields: 0
          </span>
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
            gap: 12,
          }}
        >
          <div
            style={{
              background: "rgba(6, 22, 34, 0.52)",
              border: "1px solid rgba(104, 199, 189, 0.22)",
              borderRadius: 12,
              padding: "13px 15px",
            }}
          >
            <div style={{ fontSize: "0.78rem", fontWeight: 700, color: "#6ee7b7", marginBottom: 6 }}>
              ✓ Bridged &amp; Imported Safely (Zero PII)
            </div>
            <ul style={{ margin: 0, paddingLeft: 16, fontSize: "0.8rem", color: "#d5e8f2", lineHeight: 1.55 }}>
              <li><strong>Salted SHA-256 Cookie Bridge:</strong> One-way hashes <code>_ga</code>, <code>_shopify_y</code>, <code>ajs_anonymous_id</code>, <code>mp_*</code> locally into <code>0x…</code> so backfilled history stitches to live returning visitors</li>
              <li>Prior UTM / campaign cookies (<code>utm_source</code>, <code>utm_medium</code>, <code>utm_campaign</code>, legacy <code>__utmz</code>)</li>
              <li>Non-PII topic &amp; reading preferences (<code>preferred_topic</code>, <code>category</code>, <code>theme</code>, <code>locale</code>)</li>
            </ul>
          </div>

          <div
            style={{
              background: "rgba(6, 22, 34, 0.52)",
              border: "1px solid rgba(248, 113, 113, 0.28)",
              borderRadius: 12,
              padding: "13px 15px",
            }}
          >
            <div style={{ fontSize: "0.78rem", fontWeight: 700, color: "#fca5a5", marginBottom: 6 }}>
              ✕ Hard-Blocked Locally (Never Sent)
            </div>
            <ul style={{ margin: 0, paddingLeft: 16, fontSize: "0.8rem", color: "#d5e8f2", lineHeight: 1.55 }}>
              <li>All auth, session, JWT, OAuth, SSO, CSRF, password &amp; billing cookies</li>
              <li>Raw unhashed Google Analytics / Shopify / Mixpanel cookie strings (discarded immediately after local SHA-256)</li>
              <li>Any cookie value containing emails, IPs, phones, SSNs, cards, or &gt;160 chars</li>
            </ul>
          </div>
        </div>
      </section>

      {/* ==================== CARD 2: 1-CLICK AUTOMATED API BACKFILL CONNECTORS ==================== */}
      <AutoBackfillConnectorsCard
        api={props.api}
        deploymentId={props.deploymentId}
        siteName={props.siteName}
        onImportComplete={props.onImportComplete}
        notify={props.notify}
      />

      {/* ==================== CARD 2: HISTORICAL CSV / GA4 / PLAUSIBLE / SHOPIFY IMPORTER ==================== */}
      <section className="ftd-viz-card" style={{ padding: "1.5em" }}>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "flex-start",
            flexWrap: "wrap",
            gap: 12,
            marginBottom: "1.1em",
          }}
        >
          <div>
            <h2 style={{ color: "var(--ftd-heading-light)", margin: "0 0 4px", fontSize: "1.22rem" }}>
              Import Historical Analytics (Client-Side Zero-PII Shredder)
            </h2>
            <p style={{ color: "var(--ftd-text-light-muted)", fontSize: "0.86rem", margin: 0, maxWidth: 740 }}>
              Upload a CSV export from Google Analytics 4, Plausible, Shopify, or your legacy web logs.
              Every file is parsed <strong>100% inside your browser</strong> — raw PII columns are shredded
              before upload, visitor IDs are one-way SHA-256 hashed locally, and the server enforces a
              second fail-closed <code className="mono">400 pii_forbidden</code> guard.
            </p>
          </div>
          {props.enrolledUnionNames.length > 0 && (
            <span className="ftd-badge" style={{ fontSize: "0.74rem", padding: "5px 10px" }}>
              Feeds: {props.enrolledUnionNames.join(", ")}
            </span>
          )}
        </div>

        {/* Source format selector */}
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: "1em" }}>
          <span style={{ fontSize: "0.8rem", fontWeight: 700, color: "var(--ftd-heading-light)", marginRight: 4 }}>
            1. Source Format:
          </span>
          {(
            [
              { id: "ga4", label: "Google Analytics 4" },
              { id: "plausible", label: "Plausible Analytics" },
              { id: "shopify", label: "Shopify Reports" },
              { id: "csv", label: "Generic CSV" },
            ] as const
          ).map((fmt) => (
            <button
              key={fmt.id}
              type="button"
              className={`ftd-btn ftd-btn-sm ${sourceFormat === fmt.id ? "ftd-btn-primary" : "ftd-btn-outline"}`}
              onClick={() => setSourceFormat(fmt.id)}
            >
              {fmt.label}
            </button>
          ))}
        </div>

        {/* Drag & drop CSV picker + 1-click sample tester */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            const f = e.dataTransfer.files?.[0];
            void handleFileSelected(f);
          }}
          style={{
            border: `2px dashed ${dragOver ? "#0d9488" : "rgba(15, 42, 62, 0.22)"}`,
            background: dragOver ? "rgba(13, 148, 136, 0.06)" : "rgba(15, 42, 62, 0.025)",
            borderRadius: 14,
            padding: "1.4em 1.2em",
            textAlign: "center",
            transition: "border-color 0.15s ease, background 0.15s ease",
            marginBottom: "1.1em",
          }}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,text/csv"
            style={{ display: "none" }}
            onChange={(e) => {
              void handleFileSelected(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          <div style={{ fontWeight: 700, color: "var(--ftd-heading-light)", marginBottom: 4 }}>
            Drop your historical <code>.csv</code> export here — shredded locally in your browser
          </div>
          <p style={{ fontSize: "0.8rem", color: "var(--ftd-text-light-muted)", margin: "0 0 12px" }}>
            Raw emails, IPs, names, phones, cookies, and URL query strings never leave your device.
          </p>
          <div style={{ display: "flex", gap: 10, justifyContent: "center", flexWrap: "wrap" }}>
            <button
              type="button"
              className="ftd-btn ftd-btn-primary ftd-btn-sm"
              disabled={parsing}
              onClick={() => fileInputRef.current?.click()}
            >
              {parsing ? "Shredding & Hashing..." : "Choose CSV File"}
            </button>
            <button
              type="button"
              className="ftd-btn ftd-btn-outline ftd-btn-sm"
              disabled={parsing}
              onClick={() => {
                setSourceFormat("ga4");
                void processCsvLocally(SAMPLE_GA4_CSV, "sample-ga4-news-export.csv");
              }}
            >
              Test With Sample GA4 CSV (Contains PII to Shred)
            </button>
          </div>
        </div>

        {errorMsg && (
          <div className="ftd-alert-error" style={{ marginBottom: "1em" }}>
            <strong>Import Blocked:</strong> {errorMsg}
          </div>
        )}

        {/* Local Browser PII Shredder Audit + Preview */}
        {audit && (
          <div
            style={{
              border: "1px solid rgba(15, 42, 62, 0.14)",
              borderRadius: 14,
              padding: "1.15em",
              background: "#ffffff",
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 10,
                marginBottom: "0.9em",
              }}
            >
              <div>
                <strong style={{ color: "var(--ftd-heading-light)", fontSize: "0.98rem" }}>
                  2. Local Privacy Firewall Report — {audit.fileName}
                </strong>
                <div style={{ fontSize: "0.78rem", color: "var(--ftd-text-light-muted)" }}>
                  {audit.sanitizedRows.length} of {audit.totalRawRows} rows ready · 0 bytes raw PII in outbound payload
                </div>
              </div>
              <button
                type="button"
                className="ftd-btn ftd-btn-primary"
                disabled={importing || audit.sanitizedRows.length === 0}
                onClick={() => void handleImportNow()}
              >
                {importing
                  ? "Importing Zero-PII Batch..."
                  : `Import ${audit.sanitizedRows.length} Zero-PII Rows Into ${props.siteName} →`}
              </button>
            </div>

            {/* 3 Audit Chips */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
                gap: 10,
                marginBottom: "1em",
              }}
            >
              <div
                style={{
                  background: "#fef2f2",
                  border: "1px solid #fecaca",
                  borderRadius: 10,
                  padding: "10px 12px",
                }}
              >
                <div style={{ fontSize: "0.73rem", fontWeight: 700, color: "#991b1b", marginBottom: 4 }}>
                  SHREDDED PII COLUMNS (0 BYTES SENT)
                </div>
                <div style={{ fontSize: "0.8rem", color: "#7f1d1d", fontFamily: "var(--v2-mono)" }}>
                  {audit.shreddedPiiColumns.length > 0
                    ? audit.shreddedPiiColumns.join(", ")
                    : "None detected in headers"}
                </div>
                {(audit.queryParamsStripped > 0 || audit.inlinePiiRedactions > 0) && (
                  <div style={{ fontSize: "0.72rem", color: "#b91c1c", marginTop: 4 }}>
                    Also stripped: {audit.queryParamsStripped} URL query string(s), {audit.inlinePiiRedactions} inline PII value(s)
                  </div>
                )}
              </div>

              <div
                style={{
                  background: "#fffbeb",
                  border: "1px solid #fde68a",
                  borderRadius: 10,
                  padding: "10px 12px",
                }}
              >
                <div style={{ fontSize: "0.73rem", fontWeight: 700, color: "#92400e", marginBottom: 4 }}>
                  ONE-WAY SHA-256 HASHED LOCALLY
                </div>
                <div style={{ fontSize: "0.8rem", color: "#78350f", fontFamily: "var(--v2-mono)" }}>
                  {audit.hashedIdColumns.length > 0
                    ? `${audit.hashedIdColumns.join(", ")} → 0x… (64-hex)`
                    : "Synthetic per-row SHA-256 uidHash"}
                </div>
              </div>

              <div
                style={{
                  background: "#ecfdf5",
                  border: "1px solid #a7f3d0",
                  borderRadius: 10,
                  padding: "10px 12px",
                }}
              >
                <div style={{ fontSize: "0.73rem", fontWeight: 700, color: "#065f46", marginBottom: 4 }}>
                  ZERO-PII BEHAVIORAL FIELDS KEPT
                </div>
                <div style={{ fontSize: "0.8rem", color: "#064e3b", fontFamily: "var(--v2-mono)" }}>
                  {audit.mappedBehavioralColumns.slice(0, 7).join(", ")}
                  {audit.mappedBehavioralColumns.length > 7
                    ? ` +${audit.mappedBehavioralColumns.length - 7} more`
                    : ""}
                </div>
              </div>
            </div>

            {/* Sanitized Outbound Preview Table */}
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.78rem" }}>
                <thead>
                  <tr style={{ borderBottom: "1px solid rgba(15, 42, 62, 0.14)", textAlign: "left", color: "var(--ftd-text-light-muted)" }}>
                    <th style={{ padding: "6px 8px" }}>SHA-256 uidHash</th>
                    <th style={{ padding: "6px 8px" }}>Event</th>
                    <th style={{ padding: "6px 8px" }}>Topic</th>
                    <th style={{ padding: "6px 8px" }}>Clean Path</th>
                    <th style={{ padding: "6px 8px" }}>Channel / Device</th>
                    <th style={{ padding: "6px 8px" }}>Region</th>
                    <th style={{ padding: "6px 8px" }}>Read / Scroll</th>
                    <th style={{ padding: "6px 8px" }}>PII</th>
                  </tr>
                </thead>
                <tbody>
                  {previewRows.map((row, idx) => (
                    <tr key={`${row.uidHash}-${idx}`} style={{ borderBottom: "1px solid rgba(15, 42, 62, 0.07)" }}>
                      <td style={{ padding: "6px 8px", fontFamily: "var(--v2-mono)", color: "#0f766e" }}>
                        {row.uidHash.slice(0, 12)}…
                      </td>
                      <td style={{ padding: "6px 8px" }}>
                        <span className="ftd-badge" style={{ fontSize: "0.68rem", padding: "1px 6px" }}>
                          {row.event}
                        </span>
                      </td>
                      <td style={{ padding: "6px 8px", fontWeight: 600 }}>{row.topic}</td>
                      <td style={{ padding: "6px 8px", fontFamily: "var(--v2-mono)" }}>{row.path}</td>
                      <td style={{ padding: "6px 8px" }}>
                        {[row.trafficChannel, row.deviceClass].filter(Boolean).join(" · ") || "—"}
                      </td>
                      <td style={{ padding: "6px 8px" }}>{row.region || "—"}</td>
                      <td style={{ padding: "6px 8px" }}>
                        {row.activeReadSeconds !== undefined ? `${row.activeReadSeconds}s` : "—"}
                        {row.maxScrollPct !== undefined ? ` / ${row.maxScrollPct}%` : ""}
                      </td>
                      <td style={{ padding: "6px 8px", color: "#15803d", fontWeight: 700 }}>0</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {audit.sanitizedRows.length > previewRows.length && (
                <div style={{ fontSize: "0.74rem", color: "var(--ftd-text-light-muted)", marginTop: 6 }}>
                  Showing first {previewRows.length} of {audit.sanitizedRows.length} sanitized rows.
                </div>
              )}
            </div>
          </div>
        )}

        {/* Success Summary Banner */}
        {importResult && (
          <div
            style={{
              marginTop: "1em",
              background: "#ecfdf5",
              border: "1px solid #6ee7b7",
              borderRadius: 12,
              padding: "14px 16px",
              color: "#065f46",
            }}
          >
            <div style={{ fontWeight: 700, fontSize: "0.95rem", marginBottom: 4 }}>
              ✓ Historical Zero-PII Import Committed to Consent Merkle Tree
            </div>
            <div style={{ fontSize: "0.82rem", lineHeight: 1.55 }}>
              <strong>{importResult.importedCount}</strong> new zero-PII events added to{" "}
              <strong>{props.siteName}</strong> ({importResult.skippedDuplicates} duplicates skipped ·{" "}
              {importResult.totalDeploymentRecords} total events · {importResult.leafCount} Merkle consent leaves).
              Your Live Analytics charts, Geo map, and <strong>Talk to My Data Union</strong> are updated now.
            </div>
            <div style={{ fontSize: "0.74rem", fontFamily: "var(--v2-mono)", marginTop: 6, opacity: 0.85 }}>
              Consent Merkle Root: {importResult.merkleRoot}
            </div>
          </div>
        )}
      </section>

      {/* ==================== CARD 3: OPT-IN BROWSER EXTENSION (LIVING HISTORY APP) ==================== */}
      <section
        style={{
          background: "linear-gradient(155deg, #0b2233, #11344a)",
          borderRadius: 16,
          padding: "20px 22px",
          border: "1px solid rgba(246, 185, 76, 0.32)",
          color: "#e6f2f8",
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "flex-start",
            gap: 14,
            flexWrap: "wrap",
            marginBottom: 14,
          }}
        >
          <div>
            <span className="v2-eyebrow gold" style={{ marginBottom: 6 }}>
              Living History App · Chrome · Brave · Firefox (v3.3.1 · Zero Wallet Setup)
            </span>
            <h2
              style={{
                fontFamily: "var(--ftd-font-display)",
                fontSize: "1.28rem",
                color: "#ffffff",
                margin: "0 0 4px",
              }}
            >
              Living History App — Local Memory, AI Chat &amp; Light Verification Node
            </h2>
            <p style={{ color: "rgba(225, 240, 248, 0.82)", fontSize: "0.86rem", margin: 0, maxWidth: 740 }}>
              Install our free, open-source <strong>Living History App</strong> browser extension with{" "}
              <strong>zero account or wallet setup</strong>. It saves clean browsing sessions locally on your
              device so you can search and chat with past research, while its built-in{" "}
              <strong>RISC Zero Light Verification Node</strong> verifies zero-PII Data Union integrity proofs
              every 10 minutes. All Data Union USDC licensing revenue goes strictly to verified B2B websites
              &amp; publishers (<strong>96.5% Websites / 3.5% Foundation</strong>).
            </p>
          </div>
        </div>

        <div style={{ marginBottom: 14 }}>
          <BrowserDownloadButtons compact />
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 220px), 1fr))",
            gap: 10,
          }}
        >
          <div style={{ background: "rgba(6, 22, 34, 0.52)", border: "1px solid rgba(104, 199, 189, 0.22)", borderRadius: 11, padding: "12px 14px" }}>
            <div style={{ fontSize: "0.77rem", fontWeight: 700, color: "#6ee7b7", marginBottom: 4 }}>
              1. Local Privacy Shield &amp; Zero Keystrokes
            </div>
            <div style={{ fontSize: "0.79rem", color: "#d5e8f2", lineHeight: 1.5 }}>
              Auto-blocks banking, medical, webmail, auth/login, checkout, .gov, crypto wallets, private IPs,
              and Private windows. Strips all URL query strings and never reads typed form inputs or passwords.
            </div>
          </div>

          <div style={{ background: "rgba(6, 22, 34, 0.52)", border: "1px solid rgba(104, 199, 189, 0.22)", borderRadius: 11, padding: "12px 14px" }}>
            <div style={{ fontSize: "0.77rem", fontWeight: 700, color: "#fde68a", marginBottom: 4 }}>
              2. Private History + Built-In Ask AI
            </div>
            <div style={{ fontSize: "0.79rem", color: "#d5e8f2", lineHeight: 1.5 }}>
              Your clean links stay on your device. Search past research, reopen sessions in 1 click, or chat
              with your history in the built-in Ask AI tab while choosing which Data Unions to support in Settings.
            </div>
          </div>

          <div style={{ background: "rgba(6, 22, 34, 0.52)", border: "1px solid rgba(104, 199, 189, 0.22)", borderRadius: 11, padding: "12px 14px" }}>
            <div style={{ fontSize: "0.77rem", fontWeight: 700, color: "#93c5fd", marginBottom: 4 }}>
              3. Zero-Setup B2B Light Node
            </div>
            <div style={{ fontSize: "0.79rem", color: "#d5e8f2", lineHeight: 1.5 }}>
              Works immediately after install — no wallet paste or consumer payouts. Uncheck all Data Unions in
              Settings anytime to run 100% local-only.
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
