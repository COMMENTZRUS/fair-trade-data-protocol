import crypto from "crypto";
import { FtdpStore } from "../store";
import {
  ensureAgenticState,
  getOrInitEpochNoiseSecret,
  resolveCanonicalUnionId,
} from "./agenticStore";
import { capUnionSignals, MAX_UNION_SIGNALS } from "./passport";
import { scanForRawPii } from "./piiGuard";
import { normalizeRegionCohort } from "./privacyMath";
import { RETARGETING_ALLOWED_INTENT_STAGES } from "./retargeting";
import type { EnterpriseCaller, PrivateDataUnionRecord } from "./enterpriseRooms";

export type PixelNetwork =
  | "meta"
  | "google_ads"
  | "ga4"
  | "x"
  | "tiktok"
  | "reddit"
  | "snap"
  | "linkedin";

export interface PixelNetworkSpec {
  id: PixelNetwork;
  label: string;
  pattern: RegExp;
  example: string;
}

export const PIXEL_NETWORK_SPECS: Record<PixelNetwork, PixelNetworkSpec> = {
  meta: {
    id: "meta",
    label: "Meta (Facebook / Instagram) Pixel",
    pattern: /^\d{8,20}$/,
    example: "123456789012345",
  },
  google_ads: {
    id: "google_ads",
    label: "Google Ads Tag",
    pattern: /^AW-\d{6,16}$/i,
    example: "AW-1234567890",
  },
  ga4: {
    id: "ga4",
    label: "Google Analytics 4",
    pattern: /^G-[A-Z0-9]{6,16}$/i,
    example: "G-H02ZJPGLG8",
  },
  x: {
    id: "x",
    label: "X (Twitter) Universal Pixel",
    pattern: /^[a-z0-9]{4,16}$/i,
    example: "o1abc",
  },
  tiktok: {
    id: "tiktok",
    label: "TikTok Pixel",
    pattern: /^[A-Z0-9]{10,32}$/i,
    example: "C1234567890ABCDEF",
  },
  reddit: {
    id: "reddit",
    label: "Reddit Pixel",
    pattern: /^(?:t2_|a2_)?[a-z0-9]{5,24}$/i,
    example: "t2_abc123",
  },
  snap: {
    id: "snap",
    label: "Snap Pixel",
    pattern: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    example: "123e4567-e89b-12d3-a456-426614174000",
  },
  linkedin: {
    id: "linkedin",
    label: "LinkedIn Insight Tag",
    pattern: /^\d{4,12}$/,
    example: "1234567",
  },
};

export const ALL_PIXEL_NETWORKS = Object.keys(PIXEL_NETWORK_SPECS) as PixelNetwork[];

export interface PrivateUnionPixelConfig {
  id: string;
  network: PixelNetwork;
  pixelId: string;
  label?: string;
  consentGateBit: number;
  piiDecoupled: true;
  addedBy: string;
  addedAt: number;
}

const MAX_PIXELS_PER_PRIVATE_UNION = 20;
const MAX_PIXEL_IMPORT_ROWS = 500;
const MAX_CSV_BYTES = 262_144;
const TOPIC_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

// Known raw PII fields dropped immediately on public union pixel import (never stored)
const PII_SHRED_KEYS = new Set([
  "email",
  "e_mail",
  "e-mail",
  "em",
  "phone",
  "phone_number",
  "mobile",
  "tel",
  "ph",
  "first_name",
  "firstname",
  "fn",
  "last_name",
  "lastname",
  "ln",
  "full_name",
  "name",
  "address",
  "street",
  "city",
  "state",
  "zip",
  "zipcode",
  "postal_code",
  "postal",
  "ip",
  "ip_address",
  "client_ip",
  "client_ip_address",
  "remote_addr",
  "user_agent",
  "client_user_agent",
  "ssn",
  "dob",
  "birth_date",
  "password",
  "cookie",
  "cookies",
  "madid",
  "idfa",
  "gaid",
]);

// Known ad-network tracker / click IDs stripped immediately on public union pixel import
const TRACKER_STRIP_KEYS = new Set([
  "fbp",
  "_fbp",
  "fbc",
  "_fbc",
  "fbclid",
  "gclid",
  "wbraid",
  "gbraid",
  "msclkid",
  "ttclid",
  "twclid",
  "rdt_cid",
  "li_fat_id",
  "epik",
  "sccid",
  "click_id",
  "clickid",
]);

// Opaque visitor IDs immediately one-way salted-SHA256 hashed then discarded
const VISITOR_HASH_KEYS = new Set([
  "visitor_id",
  "visitorid",
  "external_id",
  "externalid",
  "client_id",
  "clientid",
  "user_id",
  "userid",
  "anonymous_id",
  "anonymousid",
  "uid",
]);

function normalizeKey(raw: string): string {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

function normalizeTopic(raw: unknown): string {
  const s = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  if (!s || !TOPIC_SLUG_RE.test(s)) return "general-web";
  return s;
}

function mapEventToIntentStage(eventRaw: unknown, stageRaw: unknown): string {
  const st = String(stageRaw || "").trim().toLowerCase();
  if (RETARGETING_ALLOWED_INTENT_STAGES.has(st)) return st;
  const ev = String(eventRaw || "").trim().toLowerCase();
  if (/purchase|order|conversion|buy|subscribed|complete/.test(ev)) return "purchase";
  if (/cart|checkout|initiatecheckout|addtocart|begin_checkout/.test(ev)) return "cart";
  if (/viewcontent|view_item|compare|product/.test(ev)) return "comparison";
  if (/search/.test(ev)) return "search";
  if (/video|watch|play/.test(ev)) return "video";
  if (/news|article|read/.test(ev)) return "news";
  if (/lead|research|signup|form/.test(ev)) return "research";
  return "open-web";
}

function normalizeChannel(raw: unknown): "direct" | "search" | "social" | "newsletter" | "referral" | undefined {
  const s = String(raw || "").trim().toLowerCase();
  if (!s) return undefined;
  if (/email|newsletter|klaviyo|mailchimp/.test(s)) return "newsletter";
  if (/social|meta|facebook|instagram|tiktok|twitter|x\.com|reddit|linkedin|snap/.test(s)) return "social";
  if (/search|organic|google|bing|cpc|sem/.test(s)) return "search";
  if (/direct|none/.test(s)) return "direct";
  return "referral";
}

function normalizeDevice(raw: unknown): "desktop" | "mobile" | "tablet" | undefined {
  const s = String(raw || "").trim().toLowerCase();
  if (!s) return undefined;
  if (/mobile|phone|ios|android/.test(s)) return "mobile";
  if (/tablet|ipad/.test(s)) return "tablet";
  if (/desktop|laptop|mac|windows|linux/.test(s)) return "desktop";
  return undefined;
}

function isOwnerCaller(union: PrivateDataUnionRecord, caller: EnterpriseCaller): boolean {
  return caller.isOperator || caller.ids.has(union.ownerId.toLowerCase());
}

function isMemberOrOwnerCaller(union: PrivateDataUnionRecord, caller: EnterpriseCaller): boolean {
  if (isOwnerCaller(union, caller)) return true;
  return union.approvedMembers.some((m) => caller.ids.has(m.toLowerCase()));
}

export function buildPrivateUnionPixelSnippet(pixels: PrivateUnionPixelConfig[]): string {
  const safeCfg = pixels.map((p) => ({
    network: p.network,
    pixelId: p.pixelId,
    consentGateBit: p.consentGateBit,
    ...(p.label ? { label: p.label } : {}),
  }));
  const serializedCfg = JSON.stringify(safeCfg)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
  return [
    "<!-- FTDP Private Union Consent-Gated Pixel Config (fires ONLY after visitor consent) -->",
    "<script>",
    "  (function () {",
    `    var pixels = ${serializedCfg};`,
    "    function bootPixel(p) {",
    '      window.dispatchEvent(new CustomEvent("ftdp:pixel-ready", { detail: p }));',
    '      if (p.network === "ga4" && typeof window.gtag === "function") {',
    '        window.gtag("config", p.pixelId);',
    '      } else if (p.network === "google_ads" && typeof window.gtag === "function") {',
    '        window.gtag("config", p.pixelId, { allow_ad_personalization_signals: true });',
    '      } else if (p.network === "meta" && typeof window.fbq === "function") {',
    '        window.fbq("init", p.pixelId);',
    '        window.fbq("track", "PageView");',
    '      } else if (p.network === "x" && typeof window.twq === "function") {',
    '        window.twq("config", p.pixelId);',
    "      }",
    "    }",
    "    function attach() {",
    '      if (!window.FTDP || typeof window.FTDP.onConsent !== "function") return;',
    "      pixels.forEach(function (p) {",
    "        window.FTDP.onConsent(p.consentGateBit || 8, function () { bootPixel(p); });",
    "      });",
    "    }",
    '    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", attach);',
    "    else attach();",
    "  })();",
    "</script>",
  ].join("\n");
}

export function getPrivateUnionPixelsForCaller(
  store: FtdpStore,
  unionId: string,
  caller: EnterpriseCaller
):
  | {
      ok: true;
      unionId: string;
      pixels: PrivateUnionPixelConfig[];
      consentSnippet: string;
      zeroPiiGuaranteed: true;
    }
  | { ok: false; status: number; error: string } {
  const ag = ensureAgenticState(store);
  const union = ag.privateUnions && Object.hasOwn(ag.privateUnions, unionId) ? ag.privateUnions[unionId] : undefined;
  if (!union) return { ok: false, status: 404, error: "Private Data Union not found" };
  if (!isMemberOrOwnerCaller(union, caller)) {
    return {
      ok: false,
      status: 403,
      error: "Forbidden: only approved Private Data Union members or the owner can view attached Pixel IDs",
    };
  }
  const pixels = union.pixelConfigs || [];
  return {
    ok: true,
    unionId: union.id,
    pixels,
    consentSnippet: buildPrivateUnionPixelSnippet(pixels),
    zeroPiiGuaranteed: true,
  };
}

export function addPrivateUnionPixel(
  store: FtdpStore,
  unionId: string,
  caller: EnterpriseCaller,
  rawBody: Record<string, unknown>,
  nowSec: number
):
  | { ok: true; pixel: PrivateUnionPixelConfig; pixels: PrivateUnionPixelConfig[]; consentSnippet: string }
  | { ok: false; status: number; error: string } {
  const ag = ensureAgenticState(store);
  const union = ag.privateUnions && Object.hasOwn(ag.privateUnions, unionId) ? ag.privateUnions[unionId] : undefined;
  if (!union) return { ok: false, status: 404, error: "Private Data Union not found" };
  if (!isOwnerCaller(union, caller)) {
    return { ok: false, status: 403, error: "Forbidden: only the Private Data Union owner can add Pixel IDs" };
  }

  const netRaw = String(rawBody.network || "").trim().toLowerCase() as PixelNetwork;
  if (!Object.hasOwn(PIXEL_NETWORK_SPECS, netRaw)) {
    return {
      ok: false,
      status: 400,
      error: `Unsupported pixel network. Choose one of: ${ALL_PIXEL_NETWORKS.join(", ")}`,
    };
  }
  const spec = PIXEL_NETWORK_SPECS[netRaw];
  const pixelId = String(rawBody.pixelId || "").trim();
  if (!pixelId || !spec.pattern.test(pixelId)) {
    return {
      ok: false,
      status: 400,
      error: `Invalid ${spec.label} ID format (example: ${spec.example})`,
    };
  }
  const normalizedPixelId =
    netRaw === "google_ads" || netRaw === "ga4" || netRaw === "tiktok"
      ? pixelId.toUpperCase()
      : pixelId.toLowerCase();

  let label: string | undefined;
  if (typeof rawBody.label === "string" && rawBody.label.trim()) {
    const cleanLabel = rawBody.label.replace(/\s+/g, " ").trim().slice(0, 64);
    if (!/^[a-zA-Z0-9 .,_:()\-/#+&']+$/.test(cleanLabel)) {
      return { ok: false, status: 400, error: "Invalid characters in pixel label" };
    }
    const piiHit = scanForRawPii({ label: cleanLabel }, "pixel_label");
    if (piiHit) {
      return { ok: false, status: 400, error: `pii_forbidden: ${piiHit.reason} in label` };
    }
    label = cleanLabel;
  }

  const rawBit = rawBody.consentGateBit === undefined ? 8 : Number(rawBody.consentGateBit);
  const consentGateBit = Number.isInteger(rawBit) && rawBit >= 1 && rawBit <= 32 ? rawBit : 8;

  if (!union.pixelConfigs) union.pixelConfigs = [];
  if (union.pixelConfigs.some((p) => p.network === netRaw && p.pixelId.toLowerCase() === normalizedPixelId.toLowerCase())) {
    return { ok: false, status: 409, error: "This Pixel ID is already attached to the Private Data Union" };
  }
  if (union.pixelConfigs.length >= MAX_PIXELS_PER_PRIVATE_UNION) {
    return { ok: false, status: 429, error: `Maximum ${MAX_PIXELS_PER_PRIVATE_UNION} Pixel IDs per Private Data Union` };
  }

  const pixel: PrivateUnionPixelConfig = {
    id: `pxl_${crypto.randomBytes(6).toString("hex")}`,
    network: netRaw,
    pixelId: normalizedPixelId,
    ...(label ? { label } : {}),
    consentGateBit,
    piiDecoupled: true,
    addedBy: caller.primaryId,
    addedAt: nowSec,
  };
  union.pixelConfigs.push(pixel);
  union.updatedAt = nowSec;
  store.persist();

  return {
    ok: true,
    pixel,
    pixels: union.pixelConfigs,
    consentSnippet: buildPrivateUnionPixelSnippet(union.pixelConfigs),
  };
}

export function removePrivateUnionPixel(
  store: FtdpStore,
  unionId: string,
  pixelEntryId: string,
  caller: EnterpriseCaller,
  nowSec: number
):
  | { ok: true; removedId: string; pixels: PrivateUnionPixelConfig[]; consentSnippet: string }
  | { ok: false; status: number; error: string } {
  const ag = ensureAgenticState(store);
  const union = ag.privateUnions && Object.hasOwn(ag.privateUnions, unionId) ? ag.privateUnions[unionId] : undefined;
  if (!union) return { ok: false, status: 404, error: "Private Data Union not found" };
  if (!isOwnerCaller(union, caller)) {
    return { ok: false, status: 403, error: "Forbidden: only the Private Data Union owner can remove Pixel IDs" };
  }
  const existing = union.pixelConfigs || [];
  const next = existing.filter((p) => p.id !== pixelEntryId);
  if (next.length === existing.length) {
    return { ok: false, status: 404, error: "Pixel entry not found" };
  }
  union.pixelConfigs = next;
  union.updatedAt = nowSec;
  store.persist();
  return {
    ok: true,
    removedId: pixelEntryId,
    pixels: next,
    consentSnippet: buildPrivateUnionPixelSnippet(next),
  };
}

function parseSimpleCsv(csvText: string): Array<Record<string, string>> {
  const lines = csvText
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return [];

  const splitCsvLine = (line: string): string[] => {
    const out: string[] = [];
    let cur = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === "," && !inQuotes) {
        out.push(cur.trim());
        cur = "";
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };

  const headers = splitCsvLine(lines[0]).map(normalizeKey);
  const rows: Array<Record<string, string>> = [];
  for (let i = 1; i < lines.length && rows.length < MAX_PIXEL_IMPORT_ROWS; i++) {
    const vals = splitCsvLine(lines[i]);
    const row: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      const k = headers[c];
      if (!k || k === "__proto__" || k === "constructor" || k === "prototype") continue;
      if (vals[c] !== undefined && vals[c] !== "") {
        row[k] = vals[c];
      }
    }
    rows.push(row);
  }
  return rows;
}

export interface PixelImportResult {
  ok: true;
  unionId: string;
  network: string;
  decoupled: true;
  piiFields: 0;
  importedCount: number;
  rejectedPiiRows: number;
  skippedInvalidRows: number;
  piiFieldsShredded: string[];
  trackerIdsStripped: string[];
  receiptHash: string;
}

/**
 * Decouples PII and ad-network click/cookie IDs from pixel event exports (Meta, Google Ads, GA4,
 * X, TikTok, Reddit, Snap, LinkedIn, or custom JSON/CSV) before ingesting strictly zero-PII
 * aggregate cohort signals into a Public Data Union.
 */
export function importDecoupledPixelDataToPublicUnion(params: {
  store: FtdpStore;
  unionId: string;
  callerPublisherId: string;
  rawBody: Record<string, unknown>;
  nowSec: number;
}): PixelImportResult | { ok: false; status: number; error: string } {
  const { store, callerPublisherId, rawBody, nowSec } = params;
  const canonicalUnionId = resolveCanonicalUnionId(params.unionId);
  const ag = ensureAgenticState(store);
  const profile = Object.hasOwn(ag.unionCatalog, canonicalUnionId) ? ag.unionCatalog[canonicalUnionId] : undefined;
  if (!profile) {
    return { ok: false, status: 404, error: `Unknown public Data Union: ${params.unionId}` };
  }

  if (rawBody.consentAttested !== true) {
    return {
      ok: false,
      status: 400,
      error: "consentAttested: true is required to confirm these events were lawfully collected",
    };
  }

  const netRaw = String(rawBody.network || "custom").trim().toLowerCase();
  const network = Object.hasOwn(PIXEL_NETWORK_SPECS, netRaw) ? netRaw : "custom";

  let rawRows: Array<Record<string, unknown>> = [];
  if (Array.isArray(rawBody.rows)) {
    rawRows = rawBody.rows
      .slice(0, MAX_PIXEL_IMPORT_ROWS)
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object" && !Array.isArray(r)));
  } else if (typeof rawBody.csvText === "string" && rawBody.csvText.trim()) {
    if (Buffer.byteLength(rawBody.csvText, "utf8") > MAX_CSV_BYTES) {
      return { ok: false, status: 413, error: "csvText exceeds 256 KB limit" };
    }
    rawRows = parseSimpleCsv(rawBody.csvText);
  } else {
    return { ok: false, status: 400, error: "Provide rows (JSON array) or csvText (header + CSV lines)" };
  }

  if (rawRows.length === 0) {
    return { ok: false, status: 400, error: "No valid rows found to import" };
  }

  const shreddedSet = new Set<string>();
  const trackerStripSet = new Set<string>();
  let importedCount = 0;
  let rejectedPiiRows = 0;
  let skippedInvalidRows = 0;
  let totalWeightAdded = 0;

  if (!Object.hasOwn(ag.signals, canonicalUnionId)) ag.signals[canonicalUnionId] = [];
  if (!Object.hasOwn(ag.publisherSignalCounts, canonicalUnionId)) ag.publisherSignalCounts[canonicalUnionId] = {};

  const pixelHashSecret = getOrInitEpochNoiseSecret(store);
  for (const row of rawRows) {
    let rawTopic = "";
    let rawEvent = "";
    let rawStage = "";
    let rawChannel = "";
    let rawDevice = "";
    let rawRegion = "";
    let rawWeight: unknown = 1;
    let visitorHashSeed = "";

    for (const [k, v] of Object.entries(row)) {
      const nk = normalizeKey(k);
      if (!nk || nk === "__proto__" || nk === "constructor" || nk === "prototype") continue;
      if (PII_SHRED_KEYS.has(nk)) {
        shreddedSet.add(nk);
        continue;
      }
      if (TRACKER_STRIP_KEYS.has(nk)) {
        trackerStripSet.add(nk);
        continue;
      }
      if (VISITOR_HASH_KEYS.has(nk)) {
        shreddedSet.add(nk);
        if (v !== undefined && v !== null && String(v).trim()) {
          visitorHashSeed = String(v).trim();
        }
        continue;
      }
      if (nk === "topic" || nk === "category" || nk === "content_category" || nk === "vertical") {
        rawTopic = String(v ?? "");
      } else if (nk === "event" || nk === "event_name" || nk === "eventname" || nk === "action") {
        rawEvent = String(v ?? "");
      } else if (nk === "stage" || nk === "intent_stage" || nk === "intentstage") {
        rawStage = String(v ?? "");
      } else if (nk === "traffic_channel" || nk === "trafficchannel" || nk === "channel" || nk === "utm_source" || nk === "source" || nk === "medium") {
        if (!rawChannel) rawChannel = String(v ?? "");
      } else if (nk === "device_class" || nk === "deviceclass" || nk === "device") {
        rawDevice = String(v ?? "");
      } else if (nk === "region" || nk === "country" || nk === "geo") {
        rawRegion = String(v ?? "");
      } else if (nk === "count" || nk === "weight" || nk === "events") {
        rawWeight = v;
      } else if (nk !== "timestamp" && nk !== "event_time" && nk !== "date" && nk !== "url" && nk !== "page_url" && nk !== "referrer") {
        // Drop unrecognized keys silently; record url/referrer as stripped if present
      } else if (nk === "url" || nk === "page_url" || nk === "referrer") {
        trackerStripSet.add(nk);
      }
    }

    // Fail-closed scan on every retained free-text value before normalizing
    const piiHit = scanForRawPii(
      {
        topic: rawTopic,
        event: rawEvent,
        stage: rawStage,
        channel: rawChannel,
        device: rawDevice,
        region: rawRegion,
      },
      "pixel_import"
    );
    if (piiHit) {
      rejectedPiiRows += 1;
      continue;
    }

    const category = normalizeTopic(rawTopic || rawEvent || "general-web");
    const engagementBucket = mapEventToIntentStage(rawEvent, rawStage);
    const trafficChannel = normalizeChannel(rawChannel);
    const deviceClass = normalizeDevice(rawDevice);
    const regionNorm = rawRegion ? normalizeRegionCohort(rawRegion) : undefined;
    if (rawRegion && regionNorm === null) {
      skippedInvalidRows += 1;
      continue;
    }
    const wNum = Number(rawWeight);
    const weight = Number.isFinite(wNum) ? Math.max(1, Math.min(25, Math.floor(wNum))) : 1;

    const contributorIdHash = visitorHashSeed
      ? `0x${crypto
          .createHmac("sha256", pixelHashSecret)
          .update(`${canonicalUnionId}:pixel_visitor:${visitorHashSeed}`, "utf8")
          .digest("hex")}`
      : undefined;

    const signalId = `pxs_${crypto.randomBytes(8).toString("hex")}`;
    ag.signals[canonicalUnionId].push({
      signalId,
      unionId: canonicalUnionId,
      publisherId: callerPublisherId,
      category,
      engagementBucket,
      ...(trafficChannel ? { trafficChannel } : {}),
      ...(deviceClass ? { deviceClass } : {}),
      ...(typeof regionNorm === "string" ? { region: regionNorm } : {}),
      weight,
      consentGranted: true,
      piiFields: 0,
      metadata: {
        source: "pixel_import",
        pixelNetwork: network,
        decoupled: true,
        ...(contributorIdHash ? { contributorIdHash } : {}),
      },
      receivedAt: nowSec,
    });
    importedCount += 1;
    totalWeightAdded += weight;
  }

  if (importedCount === 0) {
    return {
      ok: false,
      status: 400,
      error:
        rejectedPiiRows > 0
          ? `pii_forbidden: all ${rejectedPiiRows} row(s) contained embedded PII in retained text fields`
          : "No valid rows could be imported after validation",
    };
  }

  capUnionSignals(ag.signals[canonicalUnionId], MAX_UNION_SIGNALS);
  const pubCounts = ag.publisherSignalCounts[canonicalUnionId];
  pubCounts[callerPublisherId] =
    (Object.hasOwn(pubCounts, callerPublisherId) ? pubCounts[callerPublisherId] : 0) + totalWeightAdded;
  profile.stats.signalCount += totalWeightAdded;
  profile.stats.lastSignalAt = nowSec;
  store.persist();

  const piiFieldsShredded = Array.from(shreddedSet).sort();
  const trackerIdsStripped = Array.from(trackerStripSet).sort();
  const receiptHash = `0x${crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        unionId: canonicalUnionId,
        network,
        callerPublisherId,
        importedCount,
        rejectedPiiRows,
        piiFieldsShredded,
        trackerIdsStripped,
        nowSec,
      }),
      "utf8"
    )
    .digest("hex")}`;

  return {
    ok: true,
    unionId: canonicalUnionId,
    network,
    decoupled: true,
    piiFields: 0,
    importedCount,
    rejectedPiiRows,
    skippedInvalidRows,
    piiFieldsShredded,
    trackerIdsStripped,
    receiptHash,
  };
}
