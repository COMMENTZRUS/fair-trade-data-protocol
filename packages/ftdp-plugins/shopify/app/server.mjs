/**
 * Zero-dependency Shopify Compliance Webhook & App Proxy Server for FTDP (`v2.0.0`).
 * - Verifies `X-Shopify-Hmac-Sha256` on all Shopify webhooks (timing-safe).
 * - Verifies Shopify App Proxy HMAC signatures on `/proxy/*` with duplicate-key
 *   comma joining and timestamp replay window enforcement.
 * - Keeps `FTDP_WRITE_TOKEN` strictly server-side (never exposed in Liquid HTML).
 * - Maps Shopify email/SMS marketing consent to timestamped FTDP opt-in proofs &
 *   maps unsubscribes / `customers/redact` GDPR erasure webhooks to zero-PII revocations.
 */
import crypto from "node:crypto";
import http from "node:http";
import net from "node:net";
import { pathToFileURL } from "node:url";

const MYSHOPIFY_DOMAIN_RE = /^[a-z0-9][a-z0-9-]{0,62}\.myshopify\.com$/i;
const HEX_64_RE = /^0x[0-9a-f]{64}$/i;
const UNION_ID_RE = /^[a-z0-9][a-z0-9_-]{2,63}$/i;
const PIXEL_CATEGORY_RE = /^commerce_(?:browse|search|checkout)$/;
const PIXEL_BUCKET_RE = /^(?:view|search|none|lt_50|50_149|150_499|500_plus)$/;
const MAX_CONSUMED_REVOKE_TOKENS = 5000;

export function normalizeE164Phone(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  const hasPlus = s.startsWith("+");
  let digits = s.replace(/\D/g, "");
  if (!digits) return "";
  if (!hasPlus && digits.length === 10) digits = `1${digits}`;
  const e164 = `+${digits}`;
  return /^\+[1-9]\d{6,14}$/.test(e164) ? e164 : "";
}

export function hashEmail(deploymentId, email) {
  return "0x" + crypto.createHash("sha256").update(`${deploymentId}:contact:${String(email).trim().toLowerCase()}`).digest("hex");
}

export function hashPhone(deploymentId, phone) {
  const e164 = normalizeE164Phone(phone);
  if (!e164) return "";
  return "0x" + crypto.createHash("sha256").update(`${deploymentId}:phone:${e164}`).digest("hex");
}

export function hashPostPurchaseSuppression(deploymentId, email) {
  const clean = String(email || "").trim().toLowerCase();
  if (!clean) return "";
  return "0x" + crypto.createHash("sha256").update(`${deploymentId}:post_purchase:${clean}`).digest("hex");
}

const PUBLIC_DOMAIN_RE = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const PRODUCT_HANDLE_RE = /^[a-z0-9][a-z0-9_-]{0,120}$/i;
const MAX_RETARGETING_CACHE_ENTRIES = 5000;

function normalizePublicDomain(raw) {
  const clean = String(raw || "").trim().toLowerCase().replace(/^https?:\/\//, "").split("/")[0].replace(/^www\./, "").replace(/\.+$/, "");
  if (!PUBLIC_DOMAIN_RE.test(clean)) return "";
  if (clean.endsWith(".localhost") || clean.endsWith(".local") || clean.endsWith(".internal")) return "";
  return clean;
}

function setBoundedMap(map, key, val) {
  if (!map.has(key) && map.size >= MAX_RETARGETING_CACHE_ENTRIES) {
    const first = map.keys().next().value;
    if (first !== undefined) map.delete(first);
  }
  map.set(key, val);
}

function sanitizeDropText(raw, maxLen) {
  return String(raw || "").replace(/\s+/g, " ").trim().slice(0, maxLen);
}

function normalizeShopKey(rawShop, fallbackShop = "") {
  const candidate = String(rawShop || fallbackShop || "").trim().toLowerCase().replace(/\.+$/, "");
  if (MYSHOPIFY_DOMAIN_RE.test(candidate)) return candidate;
  return "__default__";
}

function getShopMap(buckets, shopKey) {
  let m = buckets.get(shopKey);
  if (!m) {
    m = new Map();
    buckets.set(shopKey, m);
  }
  return m;
}

function resolveRetargetingDomain(config, headers = {}) {
  return normalizePublicDomain(
    config.storefrontDomain || config.retargetingDomain || config.shopDomain || headers["x-shopify-shop-domain"] || ""
  );
}

export async function handleOrderPaidSuppression(payload, config, headers = {}) {
  if (config.enableRetargetingHooks === false) {
    return { skipped: true, reason: "retargeting_hooks_disabled" };
  }
  const email = String(payload?.customer?.email || payload?.email || "").trim().toLowerCase();
  const suppressionHash = email ? hashPostPurchaseSuppression(config.deploymentId, email) : "";
  if (!suppressionHash) {
    return { skipped: true, reason: "no_customer_email" };
  }
  const domain = resolveRetargetingDomain(config, headers);
  if (!domain) {
    return { skipped: true, reason: "no_valid_public_domain" };
  }
  const ttlHoursRaw = Number(config.suppressionTtlHours ?? 720);
  const ttlHours = Number.isFinite(ttlHoursRaw) ? Math.max(1, Math.min(2160, Math.floor(ttlHoursRaw))) : 720;
  const out = await ftdpPost(config, "/v1/retargeting/suppressions", {
    domain,
    suppressedHashes: [suppressionHash],
    ttlHours,
  });
  return {
    action: "post_purchase_suppression",
    ok: out.ok,
    status: out.status,
    domain,
    suppressedHash: suppressionHash,
    ...(out.ok ? { suppressionId: out.data?.suppressionId } : { error: out.data?.error || "suppression_failed" }),
  };
}

export async function handleRestockOrPriceDrop(topic, payload, config, headers = {}, caches = {}) {
  if (config.enableRetargetingHooks === false) {
    return [];
  }
  const domain = resolveRetargetingDomain(config, headers);
  if (!domain) {
    return [];
  }
  const ttlHoursRaw = Number(config.retargetingTtlHours ?? 168);
  const ttlHours = Number.isFinite(ttlHoursRaw) ? Math.max(1, Math.min(720, Math.floor(ttlHoursRaw))) : 168;
  const variantCache = caches.variantState instanceof Map ? caches.variantState : new Map();
  const inventoryCache = caches.inventoryState instanceof Map ? caches.inventoryState : new Map();
  const actions = [];

  if (topic === "products/update") {
    const title = sanitizeDropText(payload?.title || "Product Update", 80);
    const rawHandle = String(payload?.handle || "").trim();
    const ctaUrl = PRODUCT_HANDLE_RE.test(rawHandle)
      ? `https://${domain}/products/${encodeURIComponent(rawHandle)}`
      : `https://${domain}/`;
    const variants = Array.isArray(payload?.variants) ? payload.variants.slice(0, 20) : [];
    let emittedRestock = false;
    let emittedPriceDrop = false;

    for (const v of variants) {
      const vid = String(v?.id || "").trim();
      if (!vid) continue;
      const curPrice = Number(v?.price);
      const compareAt = Number(v?.compare_at_price);
      const hasQty = typeof v?.inventory_quantity === "number" && Number.isFinite(v.inventory_quantity);
      const curQty = hasQty ? v.inventory_quantity : undefined;
      const prev = variantCache.get(vid);

      const isPriceDropFromCache =
        prev &&
        Number.isFinite(prev.price) &&
        Number.isFinite(curPrice) &&
        curPrice > 0 &&
        curPrice <= prev.price - 0.01;

      if (!emittedPriceDrop && isPriceDropFromCache) {
        emittedPriceDrop = true;
        const fromPrice = prev.price;
        const out = await ftdpPost(config, "/v1/retargeting/drops", {
          domain,
          alertType: "price_drop",
          headline: sanitizeDropText(`Price Drop: ${title}`, 120),
          bodyText: sanitizeDropText(
            `Now $${curPrice.toFixed(2)} (was $${fromPrice.toFixed(2)}) — zero email, private OfferBox alert.`,
            280
          ),
          offerUsdc: 0,
          ctaUrl,
          ttlHours,
        });
        actions.push({ action: "blind_drop", alertType: "price_drop", ok: out.ok, status: out.status, dropId: out.data?.drop?.dropId });
      }

      if (!emittedRestock && prev && typeof prev.inventoryQty === "number" && prev.inventoryQty <= 0 && typeof curQty === "number" && curQty > 0) {
        emittedRestock = true;
        const out = await ftdpPost(config, "/v1/retargeting/drops", {
          domain,
          alertType: "restock",
          headline: sanitizeDropText(`Back in Stock: ${title}`, 120),
          bodyText: sanitizeDropText(`${title} is available again — zero email, private OfferBox alert.`, 280),
          offerUsdc: 0,
          ctaUrl,
          ttlHours,
        });
        actions.push({ action: "blind_drop", alertType: "restock", ok: out.ok, status: out.status, dropId: out.data?.drop?.dropId });
      }

      setBoundedMap(variantCache, vid, {
        price: Number.isFinite(curPrice) ? curPrice : prev?.price,
        inventoryQty: curQty !== undefined ? curQty : prev?.inventoryQty,
      });
    }
  } else if (topic === "inventory_levels/update") {
    const itemId = String(payload?.inventory_item_id || "").trim();
    const locId = String(payload?.location_id || "default").trim();
    const available = Number(payload?.available);
    if (itemId && Number.isFinite(available)) {
      const cacheKey = `${itemId}:${locId}`;
      const prevQty = inventoryCache.get(cacheKey);
      if (typeof prevQty === "number" && prevQty <= 0 && available > 0) {
        let meta = null;
        if (typeof config.resolveProductDropMeta === "function") {
          meta = await config.resolveProductDropMeta({ inventoryItemId: itemId, locationId: locId, available }).catch(() => null);
        }
        const title = sanitizeDropText(meta?.title || "Restocked Item", 80);
        const rawHandle = String(meta?.handle || "").trim();
        const ctaUrl =
          typeof meta?.ctaUrl === "string" && meta.ctaUrl.startsWith(`https://${domain}/`)
            ? meta.ctaUrl
            : PRODUCT_HANDLE_RE.test(rawHandle)
              ? `https://${domain}/products/${encodeURIComponent(rawHandle)}`
              : `https://${domain}/`;
        const out = await ftdpPost(config, "/v1/retargeting/drops", {
          domain,
          alertType: "restock",
          headline: sanitizeDropText(`Back in Stock: ${title}`, 120),
          bodyText: sanitizeDropText(`${title} is back in stock — zero email, private OfferBox alert.`, 280),
          offerUsdc: 0,
          ctaUrl,
          ttlHours,
        });
        actions.push({ action: "blind_drop", alertType: "restock", ok: out.ok, status: out.status, dropId: out.data?.drop?.dropId });
      }
      setBoundedMap(inventoryCache, cacheKey, available);
    }
  }

  return actions;
}

function isBlockedIpv4(ip) {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function expandIpv6ToBytes(rawIp) {
  let ip = rawIp.toLowerCase();
  const lastColon = ip.lastIndexOf(":");
  if (lastColon !== -1 && ip.includes(".")) {
    const v4 = ip.slice(lastColon + 1).split(".").map(Number);
    if (v4.length !== 4 || v4.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const h1 = ((v4[0] << 8) | v4[1]).toString(16);
    const h2 = ((v4[2] << 8) | v4[3]).toString(16);
    ip = `${ip.slice(0, lastColon)}:${h1}:${h2}`;
  }
  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":").filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 ? missing !== 0 : missing < 0) return null;
  const groups = halves.length === 2 ? [...left, ...Array(missing).fill("0"), ...right] : left;
  if (groups.length !== 8) return null;
  const bytes = Buffer.alloc(16);
  for (let i = 0; i < 8; i++) {
    const val = parseInt(groups[i], 16);
    if (!Number.isInteger(val) || val < 0 || val > 0xffff) return null;
    bytes.writeUInt16BE(val, i * 2);
  }
  return bytes;
}

function isBlockedIpv6(ip) {
  const bytes = expandIpv6ToBytes(ip);
  if (!bytes) return true;
  // ::/96, ::ffff:0:0/96, ::ffff:0:0:0/96 (unspecified, loopback, IPv4-compatible/mapped/translated)
  if (bytes.subarray(0, 8).every((b) => b === 0)) return true;
  // NAT64 well-known 64:ff9b::/96 and local-use 64:ff9b:1::/48
  if (bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b) {
    if (bytes.subarray(4, 12).every((b) => b === 0)) return true;
    if (bytes[4] === 0x00 && bytes[5] === 0x01) return true;
  }
  // 6to4 2002::/16, link-local fe80::/10, ULA fc00::/7, multicast ff00::/8
  if (bytes[0] === 0x20 && bytes[1] === 0x02) return true;
  if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0x80) return true;
  if ((bytes[0] & 0xfe) === 0xfc) return true;
  if (bytes[0] === 0xff) return true;
  return false;
}

export function validateFtdpEndpoint(raw, allowLocalDev = false) {
  const candidate = String(raw || "").trim().replace(/\/+$/, "");
  if (!candidate) return "";
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return "";
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return "";
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!host) return "";
  const isLocal = host === "localhost" || host === "127.0.0.1" || host === "::1";
  const isBlockedHostname =
    host === "metadata" ||
    host === "metadata.google.internal" ||
    /\.(localhost|local|internal|lan)$/.test(host);
  const isBlockedIp =
    (net.isIPv4(host) && isBlockedIpv4(host)) ||
    (net.isIPv6(host) && isBlockedIpv6(host));

  if (parsed.protocol === "https:") {
    if (isBlockedHostname) return "";
    if (isLocal) return allowLocalDev ? candidate : "";
    if (isBlockedIp) return "";
    if (!net.isIP(host) && !host.includes(".")) return "";
    return candidate;
  }
  if (allowLocalDev && parsed.protocol === "http:" && isLocal) {
    return candidate;
  }
  return "";
}

export function validateShopDomain(rawShop, configuredShop = "") {
  const cfg = String(configuredShop || "").trim().toLowerCase().replace(/\.+$/, "");
  if (MYSHOPIFY_DOMAIN_RE.test(cfg)) {
    return cfg;
  }
  const candidate = String(rawShop || "").trim().toLowerCase().replace(/\.+$/, "");
  if (MYSHOPIFY_DOMAIN_RE.test(candidate)) {
    return candidate;
  }
  return "store.myshopify.com";
}

export function verifyShopifyWebhookHmac(rawBody, hmacHeader, secret) {
  if (!hmacHeader || !secret) return false;
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("base64");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(String(hmacHeader).trim(), "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function verifyShopifyAppProxySignature(queryParams, secret, options = {}) {
  if (!secret) return false;
  const params = new URLSearchParams(queryParams);
  const signature = params.get("signature");
  if (!signature || !/^[0-9a-f]{64}$/i.test(signature)) return false;

  const nowSec = typeof options.nowSec === "number" ? options.nowSec : Math.floor(Date.now() / 1000);
  const maxSkewSec = typeof options.maxSkewSec === "number" ? options.maxSkewSec : 300;
  const rawTs = params.get("timestamp");
  if (!rawTs || !/^\d{9,12}$/.test(rawTs)) return false;
  const ts = Number(rawTs);
  if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > maxSkewSec) return false;

  const grouped = new Map();
  for (const [k, v] of params.entries()) {
    if (k === "signature") continue;
    const arr = grouped.get(k) || [];
    arr.push(v);
    grouped.set(k, arr);
  }
  const sorted = Array.from(grouped.keys())
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((k) => `${k}=${grouped.get(k).join(",")}`)
    .join("");
  const expected = crypto.createHmac("sha256", secret).update(sorted).digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signature.toLowerCase(), "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function createRevokeConfirmationToken({ subjectHash, secret, reason = "shopify_app_proxy_opt_out", ttlSec = 1800, nowSec = Math.floor(Date.now() / 1000) }) {
  const cleanHash = String(subjectHash || "").trim().toLowerCase();
  if (!HEX_64_RE.test(cleanHash) || !secret) {
    throw new Error("Valid subjectHash and secret required to mint revocation confirmation token");
  }
  const payload = {
    h: cleanHash,
    r: String(reason || "shopify_app_proxy_opt_out").slice(0, 80),
    exp: nowSec + Math.max(60, Math.floor(ttlSec)),
    n: crypto.randomBytes(12).toString("hex"),
  };
  const b64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(`ftdp:shopify-revoke:v1|${b64}`).digest("hex");
  return `${b64}.${sig}`;
}

export function verifyRevokeConfirmationToken(token, secret, { nowSec = Math.floor(Date.now() / 1000), consumedSet = null } = {}) {
  if (!token || !secret || typeof token !== "string") return { ok: false, error: "Invalid confirmation token" };
  const dotIdx = token.indexOf(".");
  if (dotIdx <= 0) return { ok: false, error: "Malformed confirmation token" };
  const b64 = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1).toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sig)) return { ok: false, error: "Malformed token signature" };
  const expected = crypto.createHmac("sha256", secret).update(`ftdp:shopify-revoke:v1|${b64}`).digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(sig, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, error: "Invalid confirmation token signature" };
  }
  let data;
  try {
    data = JSON.parse(Buffer.from(b64, "base64url").toString("utf8"));
  } catch {
    return { ok: false, error: "Invalid confirmation token payload" };
  }
  if (!data || !HEX_64_RE.test(String(data.h || "")) || typeof data.n !== "string" || typeof data.exp !== "number") {
    return { ok: false, error: "Invalid confirmation token claims" };
  }
  if (data.exp < nowSec) {
    return { ok: false, error: "Confirmation token expired" };
  }
  if (consumedSet instanceof Map) {
    if (consumedSet.has(data.n)) {
      return { ok: false, error: "Confirmation token already used" };
    }
    if (consumedSet.size >= MAX_CONSUMED_REVOKE_TOKENS) {
      for (const [k, exp] of consumedSet.entries()) {
        if (exp < nowSec) consumedSet.delete(k);
      }
      if (consumedSet.size >= MAX_CONSUMED_REVOKE_TOKENS) {
        const firstKey = consumedSet.keys().next().value;
        if (firstKey !== undefined) consumedSet.delete(firstKey);
      }
    }
    consumedSet.set(data.n, data.exp);
  }
  return {
    ok: true,
    subjectHash: String(data.h).toLowerCase(),
    reason: String(data.r || "shopify_app_proxy_opt_out").slice(0, 80),
    nonce: data.n,
  };
}

const VALID_JURISDICTIONS = new Set(["GDPR", "CCPA", "TCPA", "EU_AI_ACT", "GLOBAL"]);
const EU_EEA_UK_COUNTRIES = new Set([
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT",
  "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE", "IS", "LI", "NO", "GB", "UK", "CH",
]);
const US_PRIVACY_STATES = new Set(["CA", "CO", "CT", "VA", "UT", "TX", "OR", "FL", "MT", "NJ", "NH"]);

export function detectJurisdictionFromRequest({ headers = {}, channel = "email", customer = null, explicit = "" } = {}) {
  const cleanExplicit = String(explicit || "").trim().toUpperCase();
  if (cleanExplicit && cleanExplicit !== "AUTO" && VALID_JURISDICTIONS.has(cleanExplicit)) {
    return { jurisdiction: cleanExplicit, country: "", region: "", source: "explicit" };
  }
  const getHeader = (name) => {
    const raw = headers[name.toLowerCase()] ?? headers[name];
    return typeof raw === "string" ? raw.trim() : Array.isArray(raw) && raw[0] ? String(raw[0]).trim() : "";
  };

  let country = "";
  let region = "";
  let source = "default";

  for (const h of ["cf-ipcountry", "x-vercel-ip-country", "cloudfront-viewer-country", "x-shopify-country"]) {
    const val = getHeader(h).toUpperCase();
    if (val && val !== "XX" && /^[A-Z]{2}$/.test(val)) {
      country = val;
      source = "cdn_header";
      break;
    }
  }
  for (const h of ["x-vercel-ip-country-region", "cf-region-code", "cloudfront-viewer-country-region"]) {
    const val = getHeader(h).toUpperCase();
    if (val && /^[A-Z0-9-]{1,6}$/.test(val)) {
      region = val;
      break;
    }
  }
  if (!country && customer?.default_address?.country_code) {
    country = String(customer.default_address.country_code).trim().toUpperCase().slice(0, 2);
    region = String(customer.default_address.province_code || "").trim().toUpperCase().slice(0, 6);
    source = "shopify_customer_address";
  }

  const ch = String(channel || "email").trim().toLowerCase();
  if (country) {
    if (EU_EEA_UK_COUNTRIES.has(country)) {
      return { jurisdiction: "GDPR", country, region, source };
    }
    if (country === "US") {
      if (ch === "sms" || ch === "voice") {
        return { jurisdiction: "TCPA", country, region, source };
      }
      if (region && US_PRIVACY_STATES.has(region)) {
        return { jurisdiction: "CCPA", country, region, source };
      }
      return { jurisdiction: "GLOBAL", country, region, source };
    }
  }

  const acceptLang = getHeader("accept-language").toLowerCase();
  if (acceptLang) {
    const primary = acceptLang.split(",")[0].trim();
    if (/^(de|fr|es|it|nl|pl|sv|da|fi|pt|cs|hu|ro|bg|el|hr|sk|sl|et|lv|lt|ga|mt|en-gb)\b/.test(primary)) {
      return { jurisdiction: "GDPR", country: "", region: "", source: "accept_language" };
    }
    if (/^en-us\b/.test(primary) && (ch === "sms" || ch === "voice")) {
      return { jurisdiction: "TCPA", country: "", region: "", source: "accept_language" };
    }
  }

  return {
    jurisdiction: ch === "sms" || ch === "voice" ? "TCPA" : "GLOBAL",
    country,
    region,
    source: "default",
  };
}

async function ftdpPost(config, path, payload, extraHeaders = {}) {
  const safeBase = validateFtdpEndpoint(config.endpoint, Boolean(config.allowLocalDev));
  if (!safeBase) {
    return { ok: false, status: 500, data: { error: "FTDP_ENDPOINT must be a valid public https:// URL" } };
  }
  const fetchImpl = config.fetchImpl || globalThis.fetch;
  const headers = { "Content-Type": "application/json", ...extraHeaders };
  if (config.writeToken) headers["x-ftdp-write-token"] = config.writeToken;
  if (config.agentKey) headers["x-ftdp-agent-key"] = config.agentKey;
  const res = await fetchImpl(`${safeBase}${path}`, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(12_000),
    headers,
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

export async function handleCustomerConsentSync(customer, config, headers = {}) {
  const actions = [];
  const email = typeof customer?.email === "string" ? customer.email.trim().toLowerCase() : "";
  const phone = normalizeE164Phone(customer?.phone || customer?.sms_marketing_consent?.phone || "");
  const name = [customer?.first_name, customer?.last_name].filter(Boolean).join(" ").trim();
  const listSlug = config.defaultListSlug || "shopify-buyers";
  const policyVersion = config.policyVersion || "2026-04";
  const emailGeo = detectJurisdictionFromRequest({ headers, channel: "email", customer, explicit: config.defaultJurisdiction || "AUTO" });
  const smsGeo = detectJurisdictionFromRequest({ headers, channel: "sms", customer, explicit: config.defaultJurisdiction || "AUTO" });

  const emailState = customer?.email_marketing_consent?.state;
  if (email && emailState === "subscribed") {
    const subjectHash = hashEmail(config.deploymentId, email);
    const out = await ftdpPost(config, "/v1/compliance/opt-ins", {
      deploymentId: config.deploymentId,
      subjectHash,
      purposes: ["marketing_email"],
      jurisdiction: emailGeo.jurisdiction,
      channel: "email",
      policyVersion,
      listSlug,
      optInMethod: "checkbox_form",
      snippetVersion: "1.8.0",
      contactPayload: { email, ...(name ? { name } : {}) },
    });
    actions.push({ channel: "email", action: "opt_in", jurisdiction: emailGeo.jurisdiction, ok: out.ok, subjectHash, consentProofHash: out.data?.consent?.consentProofHash });
  } else if (email && (emailState === "unsubscribed" || emailState === "redacted")) {
    const subjectHash = hashEmail(config.deploymentId, email);
    const out = await ftdpPost(config, "/v1/compliance/revocations", {
      deploymentId: config.deploymentId,
      subjectHash,
      jurisdiction: emailGeo.jurisdiction,
      reason: `shopify_email_${emailState}`,
    });
    actions.push({ channel: "email", action: "revoke", jurisdiction: emailGeo.jurisdiction, ok: out.ok, subjectHash, revocationProofHash: out.data?.revocationProofHash });
  }

  const smsState = customer?.sms_marketing_consent?.state;
  if (phone && smsState === "subscribed") {
    const subjectHash = hashPhone(config.deploymentId, phone);
    const out = await ftdpPost(config, "/v1/compliance/opt-ins", {
      deploymentId: config.deploymentId,
      subjectHash,
      purposes: ["marketing_sms"],
      jurisdiction: smsGeo.jurisdiction,
      channel: "sms",
      policyVersion,
      listSlug: `${listSlug}-sms`,
      optInMethod: "checkbox_form",
      snippetVersion: "1.8.0",
      contactPayload: { phone },
    });
    actions.push({ channel: "sms", action: "opt_in", jurisdiction: smsGeo.jurisdiction, ok: out.ok, subjectHash, consentProofHash: out.data?.consent?.consentProofHash });
  } else if (phone && (smsState === "unsubscribed" || smsState === "redacted")) {
    const subjectHash = hashPhone(config.deploymentId, phone);
    const out = await ftdpPost(config, "/v1/compliance/revocations", {
      deploymentId: config.deploymentId,
      subjectHash,
      jurisdiction: smsGeo.jurisdiction,
      reason: `shopify_sms_${smsState}`,
    });
    actions.push({ channel: "sms", action: "revoke", jurisdiction: smsGeo.jurisdiction, ok: out.ok, subjectHash, revocationProofHash: out.data?.revocationProofHash });
  }

  return actions;
}

export async function handleCustomerRedact(payload, config, headers = {}) {
  const actions = [];
  const email = payload?.customer?.email;
  const phone = payload?.customer?.phone;
  const emailGeo = detectJurisdictionFromRequest({ headers, channel: "email", customer: payload?.customer, explicit: config.defaultJurisdiction || "AUTO" });
  const smsGeo = detectJurisdictionFromRequest({ headers, channel: "sms", customer: payload?.customer, explicit: config.defaultJurisdiction || "AUTO" });
  if (email) {
    const subjectHash = hashEmail(config.deploymentId, email);
    const out = await ftdpPost(config, "/v1/compliance/revocations", {
      deploymentId: config.deploymentId,
      subjectHash,
      jurisdiction: emailGeo.jurisdiction,
      reason: "shopify_customers_redact",
    });
    actions.push({ channel: "email", action: "redact", jurisdiction: emailGeo.jurisdiction, ok: out.ok, subjectHash });
  }
  if (phone) {
    const subjectHash = hashPhone(config.deploymentId, phone);
    if (subjectHash) {
      const out = await ftdpPost(config, "/v1/compliance/revocations", {
        deploymentId: config.deploymentId,
        subjectHash,
        jurisdiction: smsGeo.jurisdiction,
        reason: "shopify_customers_redact",
      });
      actions.push({ channel: "sms", action: "redact", jurisdiction: smsGeo.jurisdiction, ok: out.ok, subjectHash });
    }
  }
  return actions;
}

function readRawBody(req, maxBytes = 1_048_576) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        const err = new Error("Payload too large");
        err.status = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function parseJsonBody(raw) {
  try {
    return { ok: true, value: JSON.parse(raw.toString("utf8") || "{}") };
  } catch {
    return { ok: false, value: null };
  }
}

function sendJson(res, status, obj, extraHeaders = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", ...extraHeaders });
  res.end(body);
}

export function createShopifyComplianceServer(config) {
  const consumedRevokeTokensByShop = new Map();
  const variantStateByShop = new Map();
  const inventoryStateByShop = new Map();
  const revokeSecret = config.revokeTokenSecret || config.shopifyApiSecret;

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://shopify.local");
      if (url.pathname === "/health" && req.method === "GET") {
        return sendJson(res, 200, { ok: true, service: "ftdp-shopify-compliance", version: "2.0.0" });
      }

      if (url.pathname === "/proxy/legal-text" && req.method === "GET") {
        const cleanEp = validateFtdpEndpoint(config.endpoint, Boolean(config.allowLocalDev));
        if (!cleanEp) return sendJson(res, 500, { error: "Invalid FTDP_ENDPOINT configuration" });
        const channel = url.searchParams.get("channel") || "email";
        const detected = detectJurisdictionFromRequest({
          headers: req.headers,
          channel,
          explicit: url.searchParams.get("jurisdiction") || config.defaultJurisdiction || "AUTO",
        });
        return sendJson(
          res,
          200,
          {
            detected,
            legalTextUrl: `${cleanEp}/v1/compliance/legal-text?jurisdiction=${encodeURIComponent(detected.jurisdiction)}&channel=${encodeURIComponent(channel)}`,
          },
          { "X-FTDP-Detected-Region": detected.jurisdiction }
        );
      }

      if ((url.pathname === "/.well-known/ftdp-consent.json" || url.pathname === "/proxy/manifest") && req.method === "GET") {
        const cleanEp = validateFtdpEndpoint(config.endpoint, Boolean(config.allowLocalDev));
        if (!cleanEp) return sendJson(res, 500, { error: "Invalid FTDP_ENDPOINT configuration" });
        const policyVersion = config.policyVersion || "2026-04";
        const policyHash = "0x" + crypto.createHash("sha256").update(`ftdp:policy:${config.deploymentId}:${policyVersion}`).digest("hex");
        const domain = validateShopDomain(url.searchParams.get("shop"), config.shopDomain);
        return sendJson(res, 200, {
          schema: "ftdp-consent-manifest.v1",
          domain,
          deploymentId: config.deploymentId,
          tier: "free-community",
          policyVersion,
          policyHash,
          allowedPurposes: ["marketing_email", "marketing_sms", "analytics"],
          jurisdictions: ["GDPR", "CCPA", "TCPA", "EU_AI_ACT", "GLOBAL"],
          subProcessors: [{ id: "shopify", name: "Shopify", role: "commerce", supportsSignedAck: true }],
          revocationSlaSeconds: 60,
          headers: ["X-FTDP-Consent-Proof", "X-FTDP-Receipt", "X-FTDP-Manifest"],
          zeroPiiPublicProofs: true,
          endpoints: {
            ftdpNode: cleanEp,
            verifyProof: `${cleanEp}/v1/compliance/proofs/{consentProofHash}/verify`,
            verifyRevocationCert: `${cleanEp}/v1/compliance/revocations/{revocationProofHash}/certificate`,
            forceRevokePrepare: `${cleanEp}/v1/consent/force-revoke/prepare`,
            legalText: `${cleanEp}/v1/compliance/legal-text`,
          },
          updatedAtIso: new Date().toISOString(),
        });
      }

      if (req.method === "POST" && (url.pathname === "/webhooks/shopify" || url.pathname === "/webhooks/shopify/compliance")) {
        const raw = await readRawBody(req);
        const hmac = req.headers["x-shopify-hmac-sha256"];
        if (!verifyShopifyWebhookHmac(raw, hmac, config.shopifyApiSecret)) {
          return sendJson(res, 401, { error: "Invalid Shopify webhook HMAC" });
        }
        const topic = String(req.headers["x-shopify-topic"] || "");
        const parsedPayload = parseJsonBody(raw);
        if (!parsedPayload.ok || !parsedPayload.value || typeof parsedPayload.value !== "object" || Array.isArray(parsedPayload.value)) {
          return sendJson(res, 400, { error: "Invalid JSON payload" });
        }
        const payload = parsedPayload.value;

        if (topic === "customers/create" || topic === "customers/update") {
          const actions = await handleCustomerConsentSync(payload, config, req.headers);
          return sendJson(res, 200, { ok: true, topic, actions });
        }
        if (topic === "orders/paid") {
          const actions = [];
          if (payload?.customer && (payload.customer.email_marketing_consent || payload.customer.sms_marketing_consent)) {
            const consentActions = await handleCustomerConsentSync(payload.customer, config, req.headers);
            actions.push(...consentActions);
          }
          const suppression = await handleOrderPaidSuppression(payload, config, req.headers);
          if (!suppression.skipped) actions.push(suppression);
          return sendJson(res, 200, { ok: true, topic, handled: true, actions });
        }
        if (topic === "products/update" || topic === "inventory_levels/update") {
          const shopKey = normalizeShopKey(req.headers["x-shopify-shop-domain"], config.shopDomain);
          const actions = await handleRestockOrPriceDrop(topic, payload, config, req.headers, {
            variantState: getShopMap(variantStateByShop, shopKey),
            inventoryState: getShopMap(inventoryStateByShop, shopKey),
          });
          return sendJson(res, 200, { ok: true, topic, handled: true, actions });
        }
        if (topic === "customers/redact") {
          const actions = await handleCustomerRedact(payload, config, req.headers);
          return sendJson(res, 200, { ok: true, topic, actions });
        }
        if (topic === "customers/data_request") {
          const subjectHashes = [];
          if (payload?.customer?.email) subjectHashes.push(hashEmail(config.deploymentId, payload.customer.email));
          if (payload?.customer?.phone) {
            const ph = hashPhone(config.deploymentId, payload.customer.phone);
            if (ph) subjectHashes.push(ph);
          }
          return sendJson(res, 200, {
            ok: true,
            topic,
            handled: true,
            storageModel: "zero_pii_proxy",
            localPiiStored: false,
            subjectHashes,
            note: "This proxy stores no raw customer records locally; query FTDP deployment owner API for encrypted consent proofs.",
          });
        }
        if (topic === "shop/redact") {
          const shopKey = normalizeShopKey(req.headers["x-shopify-shop-domain"] || payload?.shop_domain, config.shopDomain);
          const shouldClear =
            !config.shopDomain || shopKey === normalizeShopKey(config.shopDomain);
          if (shouldClear) {
            consumedRevokeTokensByShop.delete(shopKey);
            variantStateByShop.delete(shopKey);
            inventoryStateByShop.delete(shopKey);
          }
          return sendJson(res, 200, {
            ok: true,
            topic,
            handled: true,
            clearedLocalState: shouldClear,
            localPiiStored: false,
          });
        }
        return sendJson(res, 200, { ok: true, topic, handled: true });
      }

      if (req.method === "POST" && url.pathname === "/admin/tcpa-check") {
        const expectedToken = String(config.adminToken || "").trim();
        if (!expectedToken) {
          return sendJson(res, 503, { error: "FTDP_ADMIN_TOKEN is not configured on this server" });
        }
        const providedToken = String(req.headers["x-ftdp-admin-token"] || "").trim();
        const a = Buffer.from(providedToken, "utf8");
        const b = Buffer.from(expectedToken, "utf8");
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
          return sendJson(res, 401, { error: "Invalid X-FTDP-Admin-Token" });
        }
        const raw = await readRawBody(req);
        const parsedBody = parseJsonBody(raw);
        if (!parsedBody.ok || !parsedBody.value || typeof parsedBody.value !== "object" || Array.isArray(parsedBody.value)) {
          return sendJson(res, 400, { error: "Invalid JSON payload" });
        }
        const body = parsedBody.value;
        const allowedPurposes = new Set(["marketing_sms", "voice_call", "marketing_email"]);
        const purpose = allowedPurposes.has(String(body.purpose || "")) ? String(body.purpose) : "marketing_sms";
        const mode = body.mode === "blacklist" ? "blacklist" : "whitelist";
        const quietHoursTimezone = typeof body.quietHoursTimezone === "string" ? body.quietHoursTimezone.trim().slice(0, 64) : "";
        const rawPhones = Array.isArray(body.phones) ? body.phones : [];
        const rawEmails = Array.isArray(body.emails) ? body.emails : [];
        const subjectHashes = [];
        const invalidCount = { phones: 0, emails: 0 };
        for (const p of rawPhones) {
          const ph = hashPhone(config.deploymentId, p);
          if (ph) subjectHashes.push(ph);
          else invalidCount.phones += 1;
        }
        for (const e of rawEmails) {
          const em = String(e || "").trim();
          if (em && em.includes("@")) subjectHashes.push(hashEmail(config.deploymentId, em));
          else invalidCount.emails += 1;
        }
        if (subjectHashes.length === 0) {
          return sendJson(res, 400, { error: "Provide at least one valid E.164 phone or email in phones[]/emails[]", invalidCount });
        }
        if (subjectHashes.length > 500) {
          return sendJson(res, 400, { error: "Maximum 500 contacts per TCPA check batch" });
        }
        const uniqueHashes = Array.from(new Set(subjectHashes));
        const out = await ftdpPost(config, "/v1/compliance/check", {
          deploymentId: config.deploymentId,
          mode,
          purpose,
          subjectHashes: uniqueHashes,
          ...(quietHoursTimezone ? { quietHoursTimezone } : {}),
        });
        if (!out.ok) return sendJson(res, out.status || 502, out.data);
        return sendJson(res, 200, {
          ok: true,
          mode,
          purpose,
          checkedCount: uniqueHashes.length,
          invalidCount,
          zeroPiiTransmitted: true,
          ...out.data,
        });
      }

      if (req.method === "POST" && url.pathname.startsWith("/proxy/")) {
        if (!verifyShopifyAppProxySignature(url.search, config.shopifyApiSecret, { nowSec: config.nowSec })) {
          return sendJson(res, 401, { error: "Invalid Shopify App Proxy signature" });
        }
        const raw = await readRawBody(req);
        const parsedBody = parseJsonBody(raw);
        if (!parsedBody.ok || !parsedBody.value || typeof parsedBody.value !== "object" || Array.isArray(parsedBody.value)) {
          return sendJson(res, 400, { error: "Invalid JSON payload" });
        }
        const body = parsedBody.value;

        if (url.pathname === "/proxy/pixel-signal") {
          const unionId = String(body.unionId || "").trim();
          const category = String(body.category || "").trim();
          const engagementBucket = String(body.engagementBucket || "").trim();
          if (
            body.consentGranted !== true ||
            body.piiFields !== 0 ||
            !UNION_ID_RE.test(unionId) ||
            !PIXEL_CATEGORY_RE.test(category) ||
            !PIXEL_BUCKET_RE.test(engagementBucket)
          ) {
            return sendJson(res, 400, { error: "Invalid zero-PII pixel signal payload" });
          }
          const out = await ftdpPost(config, `/v1/unions/${encodeURIComponent(unionId)}/signals`, {
            unionId,
            deploymentId: config.deploymentId,
            publisherId: "shopify-store",
            category,
            engagementBucket,
            consentGranted: true,
            piiFields: 0,
          });
          if (!out.ok) return sendJson(res, out.status || 502, out.data);
          return sendJson(res, 202, { ok: true, accepted: true });
        }

        if (url.pathname === "/proxy/opt-in") {
          const results = {};
          const emailGeo = detectJurisdictionFromRequest({
            headers: req.headers,
            channel: "email",
            explicit: body.jurisdiction || config.defaultJurisdiction || "AUTO",
          });
          const smsGeo = detectJurisdictionFromRequest({
            headers: req.headers,
            channel: "sms",
            explicit: body.jurisdiction || config.defaultJurisdiction || "AUTO",
          });
          if (body.emailConsent === true && body.email) {
            const out = await ftdpPost(config, "/v1/compliance/opt-ins", {
              deploymentId: config.deploymentId,
              subjectHash: hashEmail(config.deploymentId, body.email),
              purposes: ["marketing_email"],
              jurisdiction: emailGeo.jurisdiction,
              channel: "email",
              policyVersion: body.policyVersion || config.policyVersion || "2026-04",
              listSlug: body.listSlug || config.defaultListSlug || "shopify-buyers",
              optInMethod: "checkbox_form",
              snippetVersion: "1.8.0",
              contactPayload: { email: String(body.email).trim().toLowerCase() },
            });
            if (!out.ok) return sendJson(res, out.status || 502, out.data);
            results.email = out.data;
          }
          if (body.smsConsent === true && body.phone) {
            const e164 = normalizeE164Phone(body.phone);
            const pHash = e164 ? hashPhone(config.deploymentId, e164) : "";
            if (pHash) {
              const out = await ftdpPost(config, "/v1/compliance/opt-ins", {
                deploymentId: config.deploymentId,
                subjectHash: pHash,
                purposes: ["marketing_sms"],
                jurisdiction: smsGeo.jurisdiction,
                channel: "sms",
                quietHoursTimezone: body.quietHoursTimezone || undefined,
                policyVersion: body.policyVersion || config.policyVersion || "2026-04",
                listSlug: `${body.listSlug || config.defaultListSlug || "shopify-buyers"}-sms`,
                optInMethod: "checkbox_form",
                snippetVersion: "1.8.0",
                contactPayload: { phone: e164 },
              });
              if (!out.ok) return sendJson(res, out.status || 502, out.data);
              results.sms = out.data;
            }
          }
          const primaryProof = results.email?.consent?.consentProofHash || results.sms?.consent?.consentProofHash;
          const primaryJur = results.email ? emailGeo.jurisdiction : smsGeo.jurisdiction;
          if (!primaryProof) return sendJson(res, 400, { error: "Provide an explicitly consented email or SMS number" });
          return sendJson(
            res,
            201,
            { ok: true, consentProofHash: primaryProof, jurisdiction: primaryJur },
            { "X-FTDP-Detected-Region": primaryJur, "X-FTDP-Consent-Proof": primaryProof }
          );
        }

        if (url.pathname === "/proxy/revoke") {
          const revGeo = detectJurisdictionFromRequest({
            headers: req.headers,
            channel: body.phone && !body.email ? "sms" : "email",
            explicit: body.jurisdiction || config.defaultJurisdiction || "AUTO",
          });
          if (body.confirmToken) {
            const shopKey = normalizeShopKey(url.searchParams.get("shop"), config.shopDomain);
            const consumedRevokeTokens = getShopMap(consumedRevokeTokensByShop, shopKey);
            const check = verifyRevokeConfirmationToken(String(body.confirmToken), revokeSecret, {
              nowSec: config.nowSec,
              consumedSet: consumedRevokeTokens,
            });
            if (!check.ok) {
              return sendJson(res, 403, { error: check.error });
            }
            let out;
            try {
              out = await ftdpPost(config, "/v1/compliance/revocations", {
                deploymentId: config.deploymentId,
                subjectHash: check.subjectHash,
                jurisdiction: revGeo.jurisdiction,
                reason: check.reason,
              });
            } catch (err) {
              consumedRevokeTokens.delete(check.nonce);
              throw err;
            }
            if (!out.ok) {
              consumedRevokeTokens.delete(check.nonce);
              return sendJson(res, out.status || 502, out.data);
            }
            return sendJson(
              res,
              200,
              { ok: true, revoked: true, jurisdiction: revGeo.jurisdiction, revocationProofHash: out.data?.revocationProofHash },
              { "X-FTDP-Detected-Region": revGeo.jurisdiction }
            );
          }

          const subjectHash = body.email
            ? hashEmail(config.deploymentId, body.email)
            : body.phone
            ? hashPhone(config.deploymentId, body.phone)
            : "";
          if (!subjectHash) return sendJson(res, 400, { error: "Provide email or phone to revoke" });

          if (typeof config.onRevokeConfirmationRequested !== "function") {
            return sendJson(
              res,
              503,
              { error: "Revocation confirmation delivery is not configured on this server." },
              { "X-FTDP-Detected-Region": revGeo.jurisdiction }
            );
          }

          const token = createRevokeConfirmationToken({
            subjectHash,
            secret: revokeSecret,
            reason: "shopify_app_proxy_opt_out",
            nowSec: config.nowSec,
          });
          await config.onRevokeConfirmationRequested({
            channel: body.email ? "email" : "sms",
            destination: body.email ? String(body.email).trim().toLowerCase() : normalizeE164Phone(body.phone),
            subjectHash,
            confirmToken: token,
            jurisdiction: revGeo.jurisdiction,
          });
          // Never erase without verified ownership; return generic 202 anti-enumeration status.
          return sendJson(
            res,
            202,
            {
              ok: true,
              pendingConfirmation: true,
              message: "If a matching record exists, confirm the revocation link sent to your contact address before erasure completes.",
            },
            { "X-FTDP-Detected-Region": revGeo.jurisdiction }
          );
        }
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      if (err && typeof err === "object" && err.status === 413) {
        return sendJson(res, 413, { error: "Payload too large" });
      }
      sendJson(res, 500, { error: "Internal server error" });
    }
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const port = Number(process.env.PORT || "8787");
  if (!process.env.FTDP_REVOKE_TOKEN_SECRET) {
    console.warn("[ftdp-shopify] Warning: FTDP_REVOKE_TOKEN_SECRET is unset; falling back to SHOPIFY_API_SECRET for revoke confirmation tokens.");
  }
  console.warn("[ftdp-shopify] Warning: onRevokeConfirmationRequested callback is not configured in standalone mode; unconfirmed POST /proxy/revoke requests will return HTTP 503.");
  const enableRetargetingHooks = process.env.FTDP_ENABLE_RETARGETING_HOOKS !== "false";
  const storefrontDomain = process.env.FTDP_STOREFRONT_DOMAIN || process.env.FTDP_RETARGETING_DOMAIN || "";
  if (enableRetargetingHooks && !storefrontDomain) {
    console.warn("[ftdp-shopify] Warning: FTDP_STOREFRONT_DOMAIN / FTDP_RETARGETING_DOMAIN is unset; retargeting hooks will fall back to *.myshopify.com which may not match a custom storefront domain.");
  }
  const srv = createShopifyComplianceServer({
    shopifyApiSecret: process.env.SHOPIFY_API_SECRET || "",
    revokeTokenSecret: process.env.FTDP_REVOKE_TOKEN_SECRET || "",
    shopDomain: process.env.SHOPIFY_SHOP_DOMAIN || process.env.SHOP_DOMAIN || "",
    endpoint: process.env.FTDP_ENDPOINT || "https://ftdp-node-production.up.railway.app",
    deploymentId: process.env.FTDP_DEPLOYMENT_ID || "",
    writeToken: process.env.FTDP_WRITE_TOKEN || "",
    agentKey: process.env.FTDP_AGENT_KEY || "",
    adminToken: process.env.FTDP_ADMIN_TOKEN || "",
    policyVersion: process.env.FTDP_POLICY_VERSION || "2026-04",
    defaultListSlug: process.env.FTDP_DEFAULT_LIST_SLUG || "shopify-buyers",
    defaultJurisdiction: process.env.FTDP_DEFAULT_JURISDICTION || "AUTO",
    storefrontDomain,
    retargetingDomain: process.env.FTDP_RETARGETING_DOMAIN || "",
    enableRetargetingHooks,
    retargetingTtlHours: Number(process.env.FTDP_RETARGETING_TTL_HOURS || "168"),
    suppressionTtlHours: Number(process.env.FTDP_SUPPRESSION_TTL_HOURS || "720"),
  });
  srv.listen(port, () => console.log(`FTDP Shopify Compliance server listening on :${port}`));
}
