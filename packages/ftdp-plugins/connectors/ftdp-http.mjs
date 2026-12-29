/**
 * Shared HTTPS + SSRF + redirect-blocking + timeout fetch helper for FTDP marketing connectors.
 */
import net from "node:net";

function isBlockedIpv4(ip) {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a >= 224) return true;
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
  if (bytes.subarray(0, 8).every((b) => b === 0)) return true;
  if (bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b) {
    if (bytes.subarray(4, 12).every((b) => b === 0)) return true;
    if (bytes[4] === 0x00 && bytes[5] === 0x01) return true;
  }
  if (bytes[0] === 0x20 && bytes[1] === 0x02) return true;
  if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0x80) return true;
  if ((bytes[0] & 0xfe) === 0xfc) return true;
  if (bytes[0] === 0xff) return true;
  return false;
}

export function validateFtdpEndpoint(raw, allowLocalDev = process.env.FTDP_ALLOW_LOCAL_DEV === "1") {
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

export function assertValidFtdpEndpoint(raw, allowLocalDev) {
  const clean = validateFtdpEndpoint(raw, allowLocalDev);
  if (!clean) {
    throw new Error("FTDP_ENDPOINT must be a valid public https:// URL (no credentials, query, fragment, private IP, or metadata host).");
  }
  return clean;
}

export async function safeFetch(url, init = {}, timeoutMs = 12_000) {
  return fetch(url, {
    ...init,
    redirect: "error",
    signal: init.signal ?? AbortSignal.timeout(timeoutMs),
  });
}
