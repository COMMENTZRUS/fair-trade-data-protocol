import dns from "dns";
import net from "net";

export interface SafeFetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  /** Optional DNS lookup override for deterministic unit testing */
  lookupAll?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
  /** Optional fetch implementation override for unit testing */
  fetchImpl?: typeof fetch;
}

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata.google.internal",
  "metadata.goog",
  "169.254.169.254",
]);

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmark
  if (a >= 224) return true; // multicast / reserved
  return false;
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const version = net.isIP(ip);
  if (version === 4) return isPrivateIpv4(ip);
  if (version === 6) {
    if (ip === "::" || ip === "::1") return true;
    // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
    if (ip.startsWith("::ffff:")) {
      const tail = ip.slice("::ffff:".length);
      if (net.isIP(tail) === 4) return isPrivateIpv4(tail);
      const hexParts = tail.split(":");
      if (hexParts.length === 2) {
        const hi = parseInt(hexParts[0], 16);
        const lo = parseInt(hexParts[1], 16);
        if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
          const v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
          return isPrivateIpv4(v4);
        }
      }
      return true;
    }
    // Unique local (fc00::/7) & link-local (fe80::/10) & multicast (ff00::/8)
    const firstHextet = parseInt(ip.split(":")[0] || "0", 16);
    if (Number.isNaN(firstHextet)) return true;
    if ((firstHextet & 0xfe00) === 0xfc00) return true; // fc00::/7
    if ((firstHextet & 0xffc0) === 0xfe80) return true; // fe80::/10
    if ((firstHextet & 0xff00) === 0xff00) return true; // ff00::/8
    return false;
  }
  return true;
}

/**
 * Validates that an outbound URL (webhook target or BYO LLM baseUrl) is strictly HTTPS,
 * contains no embedded credentials, targets no private/loopback/metadata hostname,
 * and resolves exclusively to public IPs via DNS lookup.
 */
export async function assertSafeExternalUrl(
  rawUrl: string,
  lookupAll?: (hostname: string) => Promise<Array<{ address: string; family: number }>>
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid outbound URL");
  }

  if (parsed.protocol !== "https:") {
    throw new Error("SSRF guard: outbound URLs must use https://");
  }
  if (parsed.username || parsed.password) {
    throw new Error("SSRF guard: embedded URL credentials are forbidden");
  }

  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (
    !host ||
    BLOCKED_HOSTNAMES.has(host) ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".localhost")
  ) {
    throw new Error(`SSRF guard: blocked hostname "${host}"`);
  }

  // Literal IP check
  const bareHost = host.replace(/^\[|\]$/g, "");
  if (net.isIP(bareHost) !== 0) {
    if (isPrivateOrReservedIp(bareHost)) {
      throw new Error(`SSRF guard: blocked private or reserved IP "${bareHost}"`);
    }
    return parsed;
  }

  // DNS resolution check (rejects DNS rebinding / split-horizon private targets)
  const resolver =
    lookupAll ??
    (async (h: string) => {
      const records = await dns.promises.lookup(h, { all: true, verbatim: true });
      return records.map((r) => ({ address: r.address, family: r.family }));
    });

  let resolved: Array<{ address: string; family: number }>;
  try {
    resolved = await resolver(host);
  } catch (err) {
    throw new Error(`SSRF guard: DNS resolution failed for "${host}": ${err instanceof Error ? err.message : String(err)}`);
  }

  if (!Array.isArray(resolved) || resolved.length === 0) {
    throw new Error(`SSRF guard: no DNS records found for "${host}"`);
  }
  for (const rec of resolved) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error(`SSRF guard: hostname "${host}" resolved to private/reserved IP ${rec.address}`);
    }
  }
  return parsed;
}

/**
 * Performs an SSRF-hardened outbound HTTP request with DNS validation and `redirect: "error"`.
 */
export async function safeOutboundFetch(rawUrl: string, opts: SafeFetchOptions = {}): Promise<Response> {
  const safeUrl = await assertSafeExternalUrl(rawUrl, opts.lookupAll);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), opts.timeoutMs ?? 8000);
  const doFetch = opts.fetchImpl ?? fetch;

  try {
    return await doFetch(safeUrl.toString(), {
      method: opts.method ?? "POST",
      headers: opts.headers,
      body: opts.body,
      redirect: "error",
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
}
