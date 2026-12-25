import crypto from "node:crypto";

const STATIC_ASSET_RE =
  /\.(?:js|mjs|css|map|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|eot|mp4|webm|xml|txt|json)$/i;
const BOT_UA_RE =
  /bot|crawler|spider|slurp|curl|wget|python-requests|go-http-client|headlesschrome|lighthouse|pingdom|uptimerobot|dataprovider|ahrefs|semrush|bytespider|gptbot|claudebot/i;
const NGINX_COMBINED_RE =
  /^(\S+)\s+\S+\s+\S+\s+\[([^\]]+)\]\s+"([A-Z]+)\s+([^\s"]+)\s+[^"]+"\s+(\d{3})\s+\S+(?:\s+"([^"]*)"\s+"([^"]*)")?/;
const GENERIC_SEG_RE = /^(en|us|uk|www|blog|posts|articles|pages?|index|home|api|v1|v2|_next|static|\d{4})$/i;

function saltedVisitorHash(deploymentId, rawIpOrClientId, hmacKey) {
  const input = `${deploymentId}:visitor:${String(rawIpOrClientId).trim()}`;
  if (typeof hmacKey === "string" && hmacKey.trim().length > 0) {
    return (
      "0x" +
      crypto.createHmac("sha256", hmacKey.trim()).update(input, "utf8").digest("hex")
    );
  }
  return "0x" + crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

function cleanPathNoQuery(rawUrlOrPath) {
  if (typeof rawUrlOrPath !== "string" || !rawUrlOrPath.trim()) return "/";
  let stripped = rawUrlOrPath
    .trim()
    .replace(/^https?:\/\/[^/]+/i, "")
    .split("?")[0]
    .split("#")[0];
  try {
    stripped = decodeURIComponent(stripped);
  } catch {
    // Keep original path if percent-encoding is malformed
  }
  stripped = stripped
    .replace(/\b(?:sk-proj-[A-Za-z0-9_-]{12,}|sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|xoxb-[0-9A-Za-z-]{16,})/g, "[redacted]")
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, "")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]{8,})?/g, "")
    .replace(/\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g, "")
    .replace(/\b(?:[0-9a-fA-F]{1,4}:){3,7}[0-9a-fA-F]{1,4}\b/g, "")
    .replace(/\b\d{3}[-\s]?\d{2}[-\s]?\d{4}\b/g, "")
    .replace(/(?:\d[ -]*?){13,19}/g, "")
    .replace(/(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4}\b/g, "")
    .replace(/\b(?:\+?1)?\d{10}\b/g, "")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "[redacted]")
    .replace(/(?<=\/(?:reset-password|reset|verify|confirm|activate|invite|magic-link|token|unsubscribe)\/)[^/]+/gi, "[redacted]")
    .replace(/(?<=\/)[0-9a-f]{16,}(?=\/|$)/gi, "[redacted]")
    .replace(/(?<=\/)(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{24,}(?=\/|$)/g, "[redacted]")
    .replace(/\/{2,}/g, "/")
    .trim();
  if (!stripped) return "/";
  return (stripped.startsWith("/") ? stripped : `/${stripped}`).slice(0, 180);
}

function inferTopicFromPath(cleanPath) {
  const seg = cleanPath
    .split("/")
    .map((s) => s.trim())
    .find((s) => s && s !== "[redacted]" && !GENERIC_SEG_RE.test(s));
  if (!seg) return "general";
  return (
    seg
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "general"
  );
}

function classifyDeviceFromUa(ua = "") {
  const s = String(ua).toLowerCase();
  if (!s) return undefined;
  if (/ipad|tablet/.test(s)) return "tablet";
  if (/mobi|android|iphone/.test(s)) return "mobile";
  return "desktop";
}

function classifyChannelFromReferer(referer = "") {
  const s = String(referer || "").trim().toLowerCase();
  if (!s || s === "-") return "direct";
  if (/google\.|bing\.|duckduckgo\.|search\.yahoo|ecosia\.|kagi\./.test(s)) return "search";
  if (/t\.co|twitter\.|x\.com|reddit\.|linkedin\.|facebook\.|instagram\.|news\.ycombinator|threads\.net/.test(s)) {
    return "social";
  }
  if (/substack\.|beehiiv\.|mailchimp\.|newsletter/.test(s)) return "newsletter";
  return "referral";
}

function parseNginxTimestamp(raw) {
  // Format: 19/Dec/2026:08:15:42 +0000
  const m = String(raw || "").match(/^(\d{2})\/([A-Za-z]{3})\/(\d{4}):(\d{2}:\d{2}:\d{2})\s+([+-]\d{4})$/);
  if (!m) return Math.floor(Date.now() / 1000);
  const parsed = Date.parse(`${m[1]} ${m[2]} ${m[3]} ${m[4]} GMT${m[5]}`);
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : Math.floor(Date.now() / 1000);
}

function parseLineToCandidate(line, format) {
  const trimmed = line.trim();
  if (!trimmed) return null;

  // JSONL (Cloudflare Logpush or Vercel Log Drain)
  if (format === "cloudflare" || format === "vercel" || (format === "auto" && trimmed.startsWith("{"))) {
    let obj;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return null;
    }

    // Cloudflare Logpush HTTP request schema
    if (obj.ClientIP || obj.ClientRequestURI || obj.EdgeStartTimestamp) {
      const status = Number(obj.EdgeResponseStatus ?? 200);
      const method = String(obj.ClientRequestMethod || "GET").toUpperCase();
      if (method !== "GET" || status >= 400) return null;
      const rawTs = obj.EdgeStartTimestamp;
      let ts = Math.floor(Date.now() / 1000);
      if (typeof rawTs === "number") {
        ts = rawTs > 1e15 ? Math.floor(rawTs / 1e9) : rawTs > 1e12 ? Math.floor(rawTs / 1000) : Math.floor(rawTs);
      } else if (typeof rawTs === "string") {
        const parsed = Date.parse(rawTs);
        if (Number.isFinite(parsed)) ts = Math.floor(parsed / 1000);
      }
      return {
        rawVisitorId: String(obj.ClientIP || obj.RayID || ""),
        rawPath: String(obj.ClientRequestURI || obj.ClientRequestPath || "/"),
        referer: String(obj.ClientRequestReferer || ""),
        ua: String(obj.ClientRequestUserAgent || ""),
        country: typeof obj.ClientCountry === "string" ? obj.ClientCountry.toUpperCase() : undefined,
        timestamp: ts,
      };
    }

    // Vercel Log Drain JSON schema
    if (obj.proxy || obj.requestPath || obj.path) {
      const proxy = obj.proxy && typeof obj.proxy === "object" ? obj.proxy : {};
      const status = Number(proxy.statusCode ?? obj.statusCode ?? 200);
      const method = String(proxy.method ?? obj.method ?? "GET").toUpperCase();
      if (method !== "GET" || status >= 400) return null;
      const rawTs = proxy.timestamp ?? obj.timestamp;
      let ts = Math.floor(Date.now() / 1000);
      if (typeof rawTs === "number") {
        ts = rawTs > 1e12 ? Math.floor(rawTs / 1000) : Math.floor(rawTs);
      } else if (typeof rawTs === "string") {
        const parsed = Date.parse(rawTs);
        if (Number.isFinite(parsed)) ts = Math.floor(parsed / 1000);
      }
      return {
        rawVisitorId: String(proxy.clientIp || obj.clientIp || obj.id || ""),
        rawPath: String(proxy.path || obj.requestPath || obj.path || "/"),
        referer: String(proxy.referer || obj.referer || ""),
        ua: Array.isArray(proxy.userAgent) ? String(proxy.userAgent[0] || "") : String(proxy.userAgent || obj.userAgent || ""),
        country: typeof proxy.region === "string" && /^[A-Za-z]{2}$/.test(proxy.region) ? proxy.region.toUpperCase() : undefined,
        timestamp: ts,
      };
    }
    return null;
  }

  // Nginx / Apache Combined Access Log
  const m = trimmed.match(NGINX_COMBINED_RE);
  if (!m) return null;
  const [, ip, rawDate, method, rawPath, statusStr, referer = "", ua = ""] = m;
  const status = Number(statusStr);
  if (method !== "GET" || status >= 400) return null;
  return {
    rawVisitorId: ip,
    rawPath,
    referer,
    ua,
    timestamp: parseNginxTimestamp(rawDate),
  };
}

/**
 * Streaming line-by-line parser for large Nginx, Cloudflare JSONL, or Vercel JSONL log files.
 * Raw IPs, emails, JWTs, cards, SSNs, auth headers, and query strings are shredded locally — NEVER emitted.
 */
export async function parseServerLogStreamToZeroPiiRows(lineIterable, options) {
  const { deploymentId, format = "auto", maxRows = 5000, hmacKey = process.env.FTDP_IMPORT_SALT } = options;
  if (!deploymentId) throw new Error("deploymentId is required to salt visitor SHA-256 hashes");
  const cleanHmacKey = typeof hmacKey === "string" && hmacKey.trim().length > 0 ? hmacKey.trim() : "";
  if (!cleanHmacKey && !options.quiet) {
    console.warn(
      "[ftdp-import] WARNING: FTDP_IMPORT_SALT is not set; falling back to SHA-256 with public deploymentId only, which is reversible for low-entropy IPv4 addresses. Set FTDP_IMPORT_SALT for keyed HMAC pseudonymization."
    );
  }

  const rows = [];
  let totalLinesRead = 0;
  let skippedStaticOrBot = 0;
  let queryStringsStripped = 0;
  let ipsShreddedAndHashed = 0;

  for await (const line of lineIterable) {
    const lineIdx = totalLinesRead++;
    if (rows.length >= maxRows) break;
    const cand = parseLineToCandidate(line, format);
    if (!cand) continue;

    if (BOT_UA_RE.test(cand.ua || "")) {
      skippedStaticOrBot += 1;
      continue;
    }
    if (String(cand.rawPath || "").includes("?")) {
      queryStringsStripped += 1;
    }
    const cleanPath = cleanPathNoQuery(cand.rawPath);
    if (STATIC_ASSET_RE.test(cleanPath) || cleanPath.startsWith("/_next/") || cleanPath === "/favicon.ico") {
      skippedStaticOrBot += 1;
      continue;
    }

    const uidHash = saltedVisitorHash(deploymentId, cand.rawVisitorId || `line:${lineIdx}`, cleanHmacKey);
    if (cand.rawVisitorId) ipsShreddedAndHashed += 1;

    const topic = inferTopicFromPath(cleanPath);
    const deviceClass = classifyDeviceFromUa(cand.ua);
    const trafficChannel = classifyChannelFromReferer(cand.referer);
    const region = cand.country && /^[A-Z]{2}$/.test(cand.country) ? cand.country : undefined;

    rows.push({
      recordId: `log-${crypto
        .createHash("sha256")
        .update(`${deploymentId}:${uidHash}:${cand.timestamp}:${cleanPath}:${lineIdx}`)
        .digest("hex")
        .slice(0, 22)}`,
      uidHash,
      timestamp: cand.timestamp,
      event: "page_view",
      topic,
      path: cleanPath,
      trafficChannel,
      ...(deviceClass ? { deviceClass } : {}),
      ...(region ? { region } : {}),
      piiFields: 0,
    });
  }

  return {
    rows,
    stats: {
      totalLinesRead,
      emittedZeroPiiRows: rows.length,
      skippedStaticOrBot,
      queryStringsStripped,
      ipsShreddedAndHashed,
      usedSecretHmac: Boolean(cleanHmacKey),
      rawPiiTransmittedBytes: 0,
    },
  };
}

/**
 * Parses Nginx, Cloudflare JSONL, or Vercel JSONL logs locally into zero-PII FTDP rows.
 * Raw IPs, emails, auth headers, and query strings are shredded locally — NEVER emitted.
 */
export function parseServerLogsToZeroPiiRows(logText, options) {
  const { deploymentId, format = "auto", maxRows = 5000, hmacKey = process.env.FTDP_IMPORT_SALT } = options;
  if (!deploymentId) throw new Error("deploymentId is required to salt visitor SHA-256 hashes");
  const cleanHmacKey = typeof hmacKey === "string" && hmacKey.trim().length > 0 ? hmacKey.trim() : "";
  if (!cleanHmacKey && !options.quiet) {
    console.warn(
      "[ftdp-import] WARNING: FTDP_IMPORT_SALT is not set; falling back to SHA-256 with public deploymentId only, which is reversible for low-entropy IPv4 addresses. Set FTDP_IMPORT_SALT for keyed HMAC pseudonymization."
    );
  }

  const lines = String(logText || "").split(/\r?\n/);
  const rows = [];
  let skippedStaticOrBot = 0;
  let queryStringsStripped = 0;
  let ipsShreddedAndHashed = 0;

  for (let i = 0; i < lines.length && rows.length < maxRows; i++) {
    const cand = parseLineToCandidate(lines[i], format);
    if (!cand) continue;

    if (BOT_UA_RE.test(cand.ua || "")) {
      skippedStaticOrBot += 1;
      continue;
    }
    if (String(cand.rawPath || "").includes("?")) {
      queryStringsStripped += 1;
    }
    const cleanPath = cleanPathNoQuery(cand.rawPath);
    if (STATIC_ASSET_RE.test(cleanPath) || cleanPath.startsWith("/_next/") || cleanPath === "/favicon.ico") {
      skippedStaticOrBot += 1;
      continue;
    }

    const uidHash = saltedVisitorHash(deploymentId, cand.rawVisitorId || `line:${i}`, cleanHmacKey);
    if (cand.rawVisitorId) ipsShreddedAndHashed += 1;

    const topic = inferTopicFromPath(cleanPath);
    const deviceClass = classifyDeviceFromUa(cand.ua);
    const trafficChannel = classifyChannelFromReferer(cand.referer);
    const region = cand.country && /^[A-Z]{2}$/.test(cand.country) ? cand.country : undefined;

    rows.push({
      recordId: `log-${crypto
        .createHash("sha256")
        .update(`${deploymentId}:${uidHash}:${cand.timestamp}:${cleanPath}:${i}`)
        .digest("hex")
        .slice(0, 22)}`,
      uidHash,
      timestamp: cand.timestamp,
      event: "page_view",
      topic,
      path: cleanPath,
      trafficChannel,
      ...(deviceClass ? { deviceClass } : {}),
      ...(region ? { region } : {}),
      piiFields: 0,
    });
  }

  return {
    rows,
    stats: {
      totalLinesRead: lines.length,
      emittedZeroPiiRows: rows.length,
      skippedStaticOrBot,
      queryStringsStripped,
      ipsShreddedAndHashed,
      usedSecretHmac: Boolean(cleanHmacKey),
      rawPiiTransmittedBytes: 0,
    },
  };
}
