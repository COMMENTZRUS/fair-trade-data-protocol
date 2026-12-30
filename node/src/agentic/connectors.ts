import crypto from "crypto";
import { FtdpStore } from "../store";
import {
  applyHistoricalImportBatchAsync,
  computeActiveFlagsMask,
  HistoricalImportSummary,
  validateHistoricalImportBatch,
} from "./historicalImport";
import { safeOutboundFetch, SafeFetchOptions } from "./ssrfGuard";

export type AnalyticsConnectorKind = "plausible" | "ga4" | "shopify";

export interface ConnectorBackfillRequest {
  connector: AnalyticsConnectorKind;
  // Plausible
  siteId?: string;
  apiKey?: string;
  baseUrl?: string;
  period?: "30d" | "6mo" | "12mo";
  // GA4
  propertyId?: string;
  accessToken?: string;
  serviceAccountJson?: string | Record<string, unknown>;
  // Shopify
  storeDomain?: string;
  // Shared
  dateRangeDays?: number;
}

export interface ConnectorBackfillResult {
  ok: true;
  connector: AnalyticsConnectorKind;
  summary: HistoricalImportSummary;
  rowsFetched: number;
  piiFieldsShredded: string[];
  credentialsStored: false;
}

export interface ConnectorBackfillError {
  ok: false;
  status: number;
  error: string;
  code?: string;
}

const GENERIC_PATH_SEG_RE = /^(en|us|uk|www|blog|posts|articles|pages?|index|home|products?|collections?|\d{4})$/i;
const GA4_PAGE_LIMIT = 10_000;
const IMPORT_CHUNK_SIZE = 500;
const DEFAULT_CONNECTOR_MAX_ROWS = 25_000;
const MAX_CONNECTOR_ROWS_CAP = 250_000;

function resolveConnectorMaxRows(): number {
  const raw = process.env.FTDP_CONNECTOR_MAX_ROWS;
  if (!raw || !raw.trim()) return DEFAULT_CONNECTOR_MAX_ROWS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_CONNECTOR_MAX_ROWS;
  return Math.max(1, Math.min(MAX_CONNECTOR_ROWS_CAP, Math.floor(parsed)));
}

function saltedVisitorHash(deploymentId: string, rawVisitorId: string): string {
  const normalized = rawVisitorId.trim().replace(/^GA\d+\.\d+\./i, "");
  return (
    "0x" +
    crypto
      .createHash("sha256")
      .update(`${deploymentId}:visitor:${normalized}`, "utf8")
      .digest("hex")
  );
}

function cleanPathNoQuery(rawPath: string | undefined): string {
  if (!rawPath || typeof rawPath !== "string") return "/";
  const stripped = rawPath
    .trim()
    .replace(/^https?:\/\/[^/]+/i, "")
    .split("?")[0]
    .split("#")[0]
    .trim();
  if (!stripped) return "/";
  return (stripped.startsWith("/") ? stripped : `/${stripped}`).slice(0, 180);
}

function inferTopicFromPathOrLabel(pathStr: string, explicitLabel?: string): string {
  const raw = (explicitLabel || "").trim();
  if (raw) {
    const slug = raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48);
    if (slug && !GENERIC_PATH_SEG_RE.test(slug)) return slug;
  }
  const seg = cleanPathNoQuery(pathStr)
    .split("/")
    .map((s) => s.trim())
    .find((s) => s && !GENERIC_PATH_SEG_RE.test(s));
  if (!seg) return "general";
  return (
    seg
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "general"
  );
}

function mapChannel(raw: string | undefined): "direct" | "search" | "social" | "newsletter" | "referral" | undefined {
  const s = (raw || "").toLowerCase();
  if (!s) return undefined;
  if (s.includes("email") || s.includes("news") || s.includes("substack") || s.includes("beehiiv")) return "newsletter";
  if (s.includes("search") || s.includes("organic") || s.includes("google") || s.includes("bing") || s.includes("duckduckgo")) {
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
  if (s.includes("direct") || s.includes("(none)") || s === "web") return "direct";
  return "referral";
}

function mapDevice(raw: string | undefined): "desktop" | "mobile" | "tablet" | undefined {
  const s = (raw || "").toLowerCase();
  if (s.includes("mobile") || s.includes("phone") || s.includes("ios") || s.includes("android")) return "mobile";
  if (s.includes("tablet") || s.includes("ipad")) return "tablet";
  if (s.includes("desktop") || s.includes("laptop") || s.includes("pc") || s.includes("mac")) return "desktop";
  return undefined;
}

function clampDays(raw: number | undefined, fallback = 90): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
  return Math.max(1, Math.min(365, Math.round(raw)));
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

/**
 * Exchanges a Google Service Account JSON key for a short-lived `analytics.readonly` OAuth2
 * bearer token using Node's native RS256 signer (zero external packages, credentials never persisted).
 */
async function exchangeGoogleServiceAccountToken(
  saRaw: string | Record<string, unknown>,
  nowSec: number,
  fetchOpts?: Pick<SafeFetchOptions, "lookupAll" | "fetchImpl" | "timeoutMs">
): Promise<string> {
  const sa =
    typeof saRaw === "string"
      ? (JSON.parse(saRaw) as Record<string, unknown>)
      : saRaw;
  const clientEmail = typeof sa.client_email === "string" ? sa.client_email.trim() : "";
  const privateKey = typeof sa.private_key === "string" ? sa.private_key : "";
  const tokenUri = "https://oauth2.googleapis.com/token";
  if (typeof sa.token_uri === "string" && sa.token_uri.trim() && sa.token_uri.trim() !== tokenUri) {
    throw new Error("SSRF guard: Google Service Account token_uri must strictly equal https://oauth2.googleapis.com/token");
  }

  if (!clientEmail || !privateKey) {
    throw new Error("Google Service Account JSON must contain client_email and private_key");
  }

  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64UrlEncode(
    JSON.stringify({
      iss: clientEmail,
      scope: "https://www.googleapis.com/auth/analytics.readonly",
      aud: tokenUri,
      iat: nowSec,
      exp: nowSec + 300,
    })
  );
  const signingInput = `${header}.${claim}`;
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(signingInput);
  signer.end();
  const sig = base64UrlEncode(signer.sign(privateKey));
  const assertion = `${signingInput}.${sig}`;

  const tokenRes = await safeOutboundFetch(tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=${encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer")}&assertion=${encodeURIComponent(assertion)}`,
    timeoutMs: fetchOpts?.timeoutMs ?? 10_000,
    lookupAll: fetchOpts?.lookupAll,
    fetchImpl: fetchOpts?.fetchImpl,
  });

  if (!tokenRes.ok) {
    throw new Error(`Google OAuth token exchange failed (HTTP ${tokenRes.status})`);
  }
  const tokenJson = (await tokenRes.json()) as { access_token?: string };
  if (!tokenJson.access_token) {
    throw new Error("Google OAuth response did not include an access_token");
  }
  return tokenJson.access_token;
}

/**
 * 1. Plausible Analytics API Connector (already zero-PII by design).
 */
async function pullPlausibleRows(
  req: ConnectorBackfillRequest,
  deploymentId: string,
  nowSec: number,
  fetchOpts?: Pick<SafeFetchOptions, "lookupAll" | "fetchImpl" | "timeoutMs">
): Promise<Array<Record<string, unknown>>> {
  const siteId = typeof req.siteId === "string" ? req.siteId.trim() : "";
  const apiKey = typeof req.apiKey === "string" ? req.apiKey.trim() : "";
  if (!siteId || !apiKey) {
    throw new Error("Plausible siteId (domain) and read-only apiKey are required");
  }

  const rawBaseUrl = typeof req.baseUrl === "string" && req.baseUrl.trim() ? req.baseUrl.trim() : "https://plausible.io";
  let parsedPlausibleBase: URL;
  try {
    parsedPlausibleBase = new URL(rawBaseUrl);
  } catch {
    throw new Error("Invalid Plausible baseUrl");
  }
  if (parsedPlausibleBase.protocol !== "https:" || parsedPlausibleBase.username || parsedPlausibleBase.password) {
    throw new Error("SSRF guard: Plausible baseUrl must be a clean https:// origin");
  }
  const baseUrl = parsedPlausibleBase.origin;
  const period = req.period === "30d" || req.period === "6mo" || req.period === "12mo" ? req.period : "6mo";
  const authHeaders = { Authorization: `Bearer ${apiKey}`, Accept: "application/json" };

  const fetchBreakdown = async (property: string, metrics: string, limit = 100) => {
    const url =
      `${baseUrl}/api/v1/stats/breakdown?site_id=${encodeURIComponent(siteId)}` +
      `&period=${encodeURIComponent(period)}&property=${encodeURIComponent(property)}` +
      `&metrics=${encodeURIComponent(metrics)}&limit=${limit}`;
    const res = await safeOutboundFetch(url, {
      method: "GET",
      headers: authHeaders,
      timeoutMs: fetchOpts?.timeoutMs ?? 10_000,
      lookupAll: fetchOpts?.lookupAll,
      fetchImpl: fetchOpts?.fetchImpl,
    });
    if (!res.ok) {
      throw new Error(`Plausible API (${property}) returned HTTP ${res.status}`);
    }
    const json = (await res.json()) as { results?: Array<Record<string, unknown>> };
    return Array.isArray(json.results) ? json.results : [];
  };

  const [pages, sources, devices, countries] = await Promise.all([
    fetchBreakdown("event:page", "visitors,pageviews,visit_duration", 120),
    fetchBreakdown("visit:source", "visitors", 20).catch(() => []),
    fetchBreakdown("visit:device", "visitors", 10).catch(() => []),
    fetchBreakdown("visit:country", "visitors", 20).catch(() => []),
  ]);

  const topChannels = sources
    .map((s) => mapChannel(String(s.source || "")))
    .filter((c): c is NonNullable<typeof c> => Boolean(c));
  const topDevices = devices
    .map((d) => mapDevice(String(d.device || "")))
    .filter((d): d is NonNullable<typeof d> => Boolean(d));
  const topRegions = countries
    .map((c) => String(c.country || "").trim().toUpperCase())
    .filter((cc) => /^[A-Z]{2}$/.test(cc));

  const periodDays = period === "12mo" ? 365 : period === "6mo" ? 180 : 30;
  const rows: Array<Record<string, unknown>> = [];

  for (let i = 0; i < pages.length && rows.length < 400; i++) {
    const p = pages[i];
    const cleanPath = cleanPathNoQuery(String(p.page || "/"));
    const topic = inferTopicFromPathOrLabel(cleanPath);
    const visitors = Math.max(1, Number(p.visitors || p.pageviews || 1));
    const avgDuration = typeof p.visit_duration === "number" && Number.isFinite(p.visit_duration) ? Math.round(p.visit_duration) : undefined;
    // Scale proportionally (1..5 representative cohort rows per top page so totals stay within 500 batch cap)
    const sampleReps = Math.min(5, Math.max(1, Math.round(Math.log2(visitors + 1))));

    for (let r = 0; r < sampleReps && rows.length < 400; r++) {
      const idx = rows.length;
      const spreadOffsetSec = Math.floor(((idx + 1) / Math.max(1, pages.length * 2)) * periodDays * 86400);
      const ts = Math.max(0, nowSec - spreadOffsetSec);
      const ch = topChannels.length > 0 ? topChannels[idx % topChannels.length] : undefined;
      const dev = topDevices.length > 0 ? topDevices[idx % topDevices.length] : undefined;
      const reg = topRegions.length > 0 ? topRegions[idx % topRegions.length] : undefined;

      rows.push({
        recordId: `plaus-${crypto
          .createHash("sha256")
          .update(`${deploymentId}:plausible:${siteId}:${period}:${cleanPath}:${r}`)
          .digest("hex")
          .slice(0, 22)}`,
        uidHash: saltedVisitorHash(deploymentId, `plausible-cohort:${siteId}:${cleanPath}:${r}`),
        syntheticCohort: true,
        timestamp: ts,
        event: avgDuration && avgDuration >= 45 ? "article_read_complete" : "page_view",
        topic,
        path: cleanPath,
        ...(ch ? { trafficChannel: ch } : {}),
        ...(dev ? { deviceClass: dev } : {}),
        ...(reg ? { region: reg } : {}),
        ...(avgDuration !== undefined ? { activeReadSeconds: Math.min(7200, avgDuration) } : {}),
        piiFields: 0,
      });
    }
  }
  return rows;
}

/**
 * 2. Google Analytics 4 (GA4) Data API Connector (zero raw emails/IPs returned by GA4 Data API).
 */
async function pullGa4Rows(
  req: ConnectorBackfillRequest,
  deploymentId: string,
  nowSec: number,
  fetchOpts?: Pick<SafeFetchOptions, "lookupAll" | "fetchImpl" | "timeoutMs">
): Promise<Array<Record<string, unknown>>> {
  const rawProp = typeof req.propertyId === "string" ? req.propertyId.trim().replace(/^properties\//i, "") : "";
  if (!/^\d{4,20}$/.test(rawProp)) {
    throw new Error("Valid numeric GA4 Property ID (e.g. 123456789) is required");
  }

  let bearerToken = typeof req.accessToken === "string" ? req.accessToken.trim() : "";
  if (!bearerToken && req.serviceAccountJson) {
    bearerToken = await exchangeGoogleServiceAccountToken(req.serviceAccountJson, nowSec, fetchOpts);
  }
  if (!bearerToken) {
    throw new Error("Provide either a Google OAuth accessToken (analytics.readonly) or Service Account JSON");
  }

  const days = clampDays(req.dateRangeDays, 90);
  const maxRows = resolveConnectorMaxRows();
  const endpoint = `https://analyticsdata.googleapis.com/v1beta/properties/${rawProp}:runReport`;
  const rows: Array<Record<string, unknown>> = [];
  let offset = 0;

  while (rows.length < maxRows) {
    const pageLimit = Math.min(GA4_PAGE_LIMIT, maxRows - rows.length);
    const reportBody = {
      dateRanges: [{ startDate: `${days}daysAgo`, endDate: "today" }],
      dimensions: [
        { name: "pagePath" },
        { name: "sessionDefaultChannelGroup" },
        { name: "deviceCategory" },
        { name: "countryId" },
        { name: "date" },
      ],
      metrics: [{ name: "screenPageViews" }, { name: "userEngagementDuration" }],
      orderBys: [
        { dimension: { dimensionName: "date" } },
        { dimension: { dimensionName: "pagePath" } },
        { dimension: { dimensionName: "sessionDefaultChannelGroup" } },
        { dimension: { dimensionName: "deviceCategory" } },
        { dimension: { dimensionName: "countryId" } },
      ],
      limit: pageLimit,
      offset,
    };

    const res = await safeOutboundFetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${bearerToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(reportBody),
      timeoutMs: fetchOpts?.timeoutMs ?? 12_000,
      lookupAll: fetchOpts?.lookupAll,
      fetchImpl: fetchOpts?.fetchImpl,
    });

    if (!res.ok) {
      throw new Error(`GA4 Data API returned HTTP ${res.status}`);
    }

    const data = (await res.json()) as {
      rowCount?: number;
      rows?: Array<{
        dimensionValues?: Array<{ value?: string }>;
        metricValues?: Array<{ value?: string }>;
      }>;
    };
    const apiRows = Array.isArray(data.rows) ? data.rows : [];
    if (apiRows.length === 0) break;

    for (let i = 0; i < apiRows.length && rows.length < maxRows; i++) {
      const globalIdx = rows.length;
      const r = apiRows[i];
      const dims = r.dimensionValues || [];
      const mets = r.metricValues || [];
      const cleanPath = cleanPathNoQuery(dims[0]?.value || "/");
      const channel = mapChannel(dims[1]?.value);
      const device = mapDevice(dims[2]?.value);
      const countryRaw = (dims[3]?.value || "").trim().toUpperCase();
      const region = /^[A-Z]{2}$/.test(countryRaw) ? countryRaw : undefined;
      const yyyymmdd = (dims[4]?.value || "").trim();
      let ts = nowSec - globalIdx * 3600;
      if (/^\d{8}$/.test(yyyymmdd)) {
        const iso = `${yyyymmdd.slice(0, 4)}-${yyyymmdd.slice(4, 6)}-${yyyymmdd.slice(6, 8)}T12:00:00Z`;
        const parsed = Date.parse(iso);
        if (Number.isFinite(parsed)) ts = Math.floor(parsed / 1000);
      }

      const views = Math.max(1, Number(mets[0]?.value || 1));
      const totalDur = Number(mets[1]?.value || 0);
      const avgReadSeconds = Number.isFinite(totalDur) && totalDur > 0 ? Math.min(7200, Math.round(totalDur / views)) : undefined;
      const topic = inferTopicFromPathOrLabel(cleanPath);

      rows.push({
        recordId: `ga4-${crypto
          .createHash("sha256")
          .update(`${deploymentId}:ga4:${rawProp}:${yyyymmdd}:${cleanPath}:${channel || ""}:${device || ""}:${region || ""}:${globalIdx}`)
          .digest("hex")
          .slice(0, 22)}`,
        uidHash: saltedVisitorHash(deploymentId, `ga4-cohort:${rawProp}:${yyyymmdd}:${cleanPath}:${globalIdx}`),
        syntheticCohort: true,
        timestamp: ts,
        event: avgReadSeconds && avgReadSeconds >= 45 ? "article_read_complete" : "page_view",
        topic,
        path: cleanPath,
        ...(channel ? { trafficChannel: channel } : {}),
        ...(device ? { deviceClass: device } : {}),
        ...(region ? { region } : {}),
        ...(avgReadSeconds !== undefined ? { activeReadSeconds: avgReadSeconds } : {}),
        piiFields: 0,
      });
    }

    offset += apiRows.length;
    if (apiRows.length < pageLimit) break;
    if (typeof data.rowCount === "number" && Number.isFinite(data.rowCount) && offset >= data.rowCount) {
      break;
    }
  }

  return rows;
}

/**
 * 3. Shopify Read-Only Admin API Connector.
 * Immediately shreds customer email, name, phone, street address, and URL query strings in memory,
 * and one-way salted SHA-256 hashes customer IDs before creating zero-PII demand cohorts.
 */
async function pullShopifyRows(
  req: ConnectorBackfillRequest,
  deploymentId: string,
  nowSec: number,
  fetchOpts?: Pick<SafeFetchOptions, "lookupAll" | "fetchImpl" | "timeoutMs">
): Promise<Array<Record<string, unknown>>> {
  const rawDomain = typeof req.storeDomain === "string" ? req.storeDomain.trim().toLowerCase() : "";
  const storeHost = rawDomain.replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/\.$/, "");
  const accessToken = typeof req.accessToken === "string" ? req.accessToken.trim() : "";
  if (
    !storeHost ||
    !/^[a-z0-9][a-z0-9-]{0,61}\.myshopify\.com$/.test(storeHost) ||
    !accessToken
  ) {
    throw new Error("Shopify storeDomain must be a valid *.myshopify.com subdomain and read-only accessToken is required");
  }

  const days = clampDays(req.dateRangeDays, 90);
  const sinceIso = new Date((nowSec - days * 86400) * 1000).toISOString();
  const fields = "id,created_at,line_items,referring_site,landing_site,source_name,shipping_address,customer";
  const url = `https://${storeHost}/admin/api/2025-01/orders.json?status=any&limit=250&created_at_min=${encodeURIComponent(sinceIso)}&fields=${fields}`;

  const res = await safeOutboundFetch(url, {
    method: "GET",
    headers: {
      "X-Shopify-Access-Token": accessToken,
      Accept: "application/json",
    },
    timeoutMs: fetchOpts?.timeoutMs ?? 12_000,
    lookupAll: fetchOpts?.lookupAll,
    fetchImpl: fetchOpts?.fetchImpl,
  });

  if (!res.ok) {
    throw new Error(`Shopify Admin API returned HTTP ${res.status}`);
  }

  const json = (await res.json()) as {
    orders?: Array<{
      id?: string | number;
      created_at?: string;
      referring_site?: string;
      landing_site?: string;
      source_name?: string;
      shipping_address?: { country_code?: string };
      customer?: { id?: string | number; orders_count?: number };
      line_items?: Array<{ product_type?: string; vendor?: string; title?: string }>;
    }>;
  };
  const orders = Array.isArray(json.orders) ? json.orders : [];
  const rows: Array<Record<string, unknown>> = [];

  for (let i = 0; i < orders.length && rows.length < 400; i++) {
    const ord = orders[i];
    const cleanLanding = cleanPathNoQuery(ord.landing_site || "/");
    const firstItem = Array.isArray(ord.line_items) && ord.line_items.length > 0 ? ord.line_items[0] : undefined;
    const topic = inferTopicFromPathOrLabel(
      cleanLanding,
      firstItem?.product_type || firstItem?.vendor || firstItem?.title
    );
    const channel = mapChannel(ord.referring_site || ord.source_name);
    const cc = (ord.shipping_address?.country_code || "").trim().toUpperCase();
    const region = /^[A-Z]{2}$/.test(cc) ? cc : undefined;
    const parsedTs = ord.created_at ? Date.parse(ord.created_at) : NaN;
    const timestamp = Number.isFinite(parsedTs) ? Math.floor(parsedTs / 1000) : nowSec - i * 3600;

    // Salted one-way SHA-256 hash of customer ID (raw name/email/address/phone are NEVER read or stored)
    const visitorSeed = ord.customer?.id ? String(ord.customer.id) : `shopify-order:${ord.id || i}`;
    const uidHash = saltedVisitorHash(deploymentId, visitorSeed);
    const isReturningReader = typeof ord.customer?.orders_count === "number" && ord.customer.orders_count > 1;

    rows.push({
      recordId: `shop-${crypto
        .createHash("sha256")
        .update(`${deploymentId}:shopify:${storeHost}:${ord.id || i}`)
        .digest("hex")
        .slice(0, 22)}`,
      uidHash,
      timestamp,
      event: "commerce_category_conversion",
      topic,
      path: cleanLanding,
      ...(channel ? { trafficChannel: channel } : {}),
      ...(region ? { region } : {}),
      ...(isReturningReader ? { isReturningReader: true } : {}),
      piiFields: 0,
    });
  }

  return rows;
}

/**
 * Executes an on-demand, zero-PII automated historical backfill from Plausible, GA4, or Shopify.
 * Credentials live ONLY in memory for this request and are NEVER persisted to disk or logs.
 */
export async function runAnalyticsConnectorBackfill(params: {
  store: FtdpStore;
  deploymentId: string;
  rawBody: unknown;
  nowSec: number;
  fetchOpts?: Pick<SafeFetchOptions, "lookupAll" | "fetchImpl" | "timeoutMs">;
}): Promise<ConnectorBackfillResult | ConnectorBackfillError> {
  const { store, deploymentId, rawBody, nowSec, fetchOpts } = params;
  const dep = store.state.deployments[deploymentId];
  if (!dep) return { ok: false, status: 404, error: "Deployment not found" };

  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return { ok: false, status: 400, error: "Connector request body must be a JSON object" };
  }
  const req = rawBody as ConnectorBackfillRequest;
  if (req.connector !== "plausible" && req.connector !== "ga4" && req.connector !== "shopify") {
    return { ok: false, status: 400, error: "connector must be one of: plausible, ga4, shopify" };
  }

  let rows: Array<Record<string, unknown>>;
  let piiFieldsShredded: string[];
  try {
    if (req.connector === "plausible") {
      rows = await pullPlausibleRows(req, deploymentId, nowSec, fetchOpts);
      piiFieldsShredded = ["query_strings"];
    } else if (req.connector === "ga4") {
      rows = await pullGa4Rows(req, deploymentId, nowSec, fetchOpts);
      piiFieldsShredded = ["query_strings", "ga_client_ids_hashed"];
    } else {
      rows = await pullShopifyRows(req, deploymentId, nowSec, fetchOpts);
      piiFieldsShredded = ["customer_email", "customer_name", "phone", "street_address", "ip_address", "query_strings"];
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isSsrf = /SSRF guard/i.test(msg);
    return {
      ok: false,
      status: isSsrf ? 400 : 502,
      code: isSsrf ? "ssrf_blocked" : "connector_upstream_error",
      error: msg,
    };
  }

  if (rows.length === 0) {
    const merkle = store.getMerkleSummary(deploymentId);
    return {
      ok: true,
      connector: req.connector,
      rowsFetched: 0,
      piiFieldsShredded,
      credentialsStored: false,
      summary: {
        accepted: true,
        deploymentId,
        sourceFormat: req.connector,
        importedCount: 0,
        skippedDuplicates: 0,
        totalDeploymentRecords: await store.getRecordCountAsync(deploymentId),
        merkleRoot: merkle.root,
        leafCount: merkle.leafCount,
        enrolledUnionIds: Object.values(store.state.unions)
          .filter((u) => u.deploymentIds.includes(deploymentId))
          .map((u) => u.id),
        piiFields: 0,
      },
    };
  }

  const activeFlagsMask = computeActiveFlagsMask(dep.flags);
  const validatedBatches: Array<ReturnType<typeof validateHistoricalImportBatch> & { ok: true }> = [];
  for (let start = 0; start < rows.length; start += IMPORT_CHUNK_SIZE) {
    const chunk = rows.slice(start, start + IMPORT_CHUNK_SIZE);
    const validated = validateHistoricalImportBatch(
      { sourceFormat: req.connector, rows: chunk },
      deploymentId,
      activeFlagsMask,
      nowSec
    );
    if (!validated.ok) {
      return {
        ok: false,
        status: 400,
        code: validated.code,
        error: validated.error,
      };
    }
    validatedBatches.push(validated);
  }

  let totalImported = 0;
  let totalSkipped = 0;
  let lastSummary: HistoricalImportSummary | undefined;
  for (const batch of validatedBatches) {
    const chunkSummary = await applyHistoricalImportBatchAsync(store, deploymentId, batch.records, req.connector);
    totalImported += chunkSummary.importedCount;
    totalSkipped += chunkSummary.skippedDuplicates;
    lastSummary = chunkSummary;
  }

  const summary: HistoricalImportSummary = {
    ...(lastSummary as HistoricalImportSummary),
    importedCount: totalImported,
    skippedDuplicates: totalSkipped,
  };
  return {
    ok: true,
    connector: req.connector,
    summary,
    rowsFetched: rows.length,
    piiFieldsShredded,
    credentialsStored: false,
  };
}
