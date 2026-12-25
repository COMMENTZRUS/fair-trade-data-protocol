import dns from "dns";
import https from "https";
import net from "net";

export interface SafeFetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  /** Optional explicit allowlist of non-443 HTTPS destination ports */
  allowedPorts?: number[];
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
  const [a, b, c] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmark
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // multicast / reserved
  return false;
}

/**
 * Expands any valid IPv6 address (including shorthand `::` and embedded IPv4)
 * into an 8-element array of 16-bit unsigned integers. Returns null if malformed.
 */
function parseIpv6Hextets(raw: string): number[] | null {
  const ip = raw.split("%")[0].trim().toLowerCase();
  const halves = ip.split("::");
  if (halves.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(":");
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.includes(".")) {
        if (i !== tokens.length - 1 || net.isIP(tok) !== 4) return null;
        const p = tok.split(".").map((n) => Number(n));
        out.push(((p[0] & 0xff) << 8) | (p[1] & 0xff));
        out.push(((p[2] & 0xff) << 8) | (p[3] & 0xff));
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        out.push(parseInt(tok, 16));
      }
    }
    return out;
  };

  const left = parseSide(halves[0]);
  if (!left) return null;
  if (halves.length === 1) {
    return left.length === 8 ? left : null;
  }
  const right = parseSide(halves[1]);
  if (!right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function hextetsToIpv4(hi: number, lo: number): string {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  const version = net.isIP(ip);
  if (version === 4) return isPrivateIpv4(ip);
  if (version === 6) {
    const h = parseIpv6Hextets(ip);
    if (!h) return true;
    const allZeroPrefix6 = h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0;
    // ::/128 unspecified & ::1/128 loopback
    if (allZeroPrefix6 && h[5] === 0 && h[6] === 0 && (h[7] === 0 || h[7] === 1)) return true;
    // ::ffff:0:0/96 IPv4-mapped IPv6
    if (allZeroPrefix6 && h[5] === 0xffff) {
      return isPrivateIpv4(hextetsToIpv4(h[6], h[7]));
    }
    // ::/96 deprecated IPv4-compatible IPv6
    if (allZeroPrefix6 && h[5] === 0) {
      return isPrivateIpv4(hextetsToIpv4(h[6], h[7]));
    }
    // 64:ff9b::/96 (NAT64 well-known) & 64:ff9b:1::/48 (NAT64 local-use)
    if (h[0] === 0x0064 && h[1] === 0xff9b) {
      if (h[2] === 0x0001) return true; // local-use NAT64
      if (h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
        return isPrivateIpv4(hextetsToIpv4(h[6], h[7]));
      }
      return true;
    }
    // 100::/64 discard-only
    if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true;
    // 2001::/32 Teredo & 2001:db8::/32 documentation & 2001:2::/48 benchmarking
    if (h[0] === 0x2001 && (h[1] === 0x0000 || h[1] === 0x0db8 || (h[1] === 0x0002 && h[2] === 0x0000))) {
      return true;
    }
    // 2002::/16 6to4 (embedded IPv4 in h[1], h[2])
    if (h[0] === 0x2002) {
      return isPrivateIpv4(hextetsToIpv4(h[1], h[2]));
    }
    // fc00::/7 Unique Local Address (ULA)
    if ((h[0] & 0xfe00) === 0xfc00) return true;
    // fe80::/10 link-local
    if ((h[0] & 0xffc0) === 0xfe80) return true;
    // fec0::/10 deprecated site-local
    if ((h[0] & 0xffc0) === 0xfec0) return true;
    // ff00::/8 multicast
    if ((h[0] & 0xff00) === 0xff00) return true;
    return false;
  }
  return true;
}

async function resolveAndValidateExternalUrl(
  rawUrl: string,
  lookupAll?: (hostname: string) => Promise<Array<{ address: string; family: number }>>,
  allowedPorts?: number[]
): Promise<{ parsed: URL; pinnedIp: string; pinnedFamily: 4 | 6 }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid outbound URL");
  }

  if (parsed.protocol !== "https:") {
    throw new Error("SSRF guard: outbound URLs must use https://");
  }
  const destPort = parsed.port ? Number(parsed.port) : 443;
  const envPorts = (process.env.FTDP_SSRF_ALLOWED_PORTS || "")
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n > 0 && n <= 65535);
  const permittedPorts = new Set<number>([443, ...(allowedPorts || []), ...envPorts]);
  if (!Number.isInteger(destPort) || !permittedPorts.has(destPort)) {
    throw new Error(`SSRF guard: outbound port ${parsed.port || destPort} is not permitted (only 443 allowed)`);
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
  const literalVersion = net.isIP(bareHost);
  if (literalVersion !== 0) {
    if (isPrivateOrReservedIp(bareHost)) {
      throw new Error(`SSRF guard: blocked private or reserved IP "${bareHost}"`);
    }
    return { parsed, pinnedIp: bareHost, pinnedFamily: literalVersion === 6 ? 6 : 4 };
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
  const first = resolved[0];
  return {
    parsed,
    pinnedIp: first.address,
    pinnedFamily: first.family === 6 ? 6 : 4,
  };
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
  const { parsed } = await resolveAndValidateExternalUrl(rawUrl, lookupAll);
  return parsed;
}

/**
 * Performs an SSRF-hardened outbound HTTPS request with DNS-pinned socket connection
 * (closing DNS rebinding TOCTOU) and strict redirect rejection.
 */
export async function safeOutboundFetch(rawUrl: string, opts: SafeFetchOptions = {}): Promise<Response> {
  const { parsed: safeUrl, pinnedIp, pinnedFamily } = await resolveAndValidateExternalUrl(
    rawUrl,
    opts.lookupAll,
    opts.allowedPorts
  );
  const timeoutMs = opts.timeoutMs ?? 8000;

  if (opts.fetchImpl) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await opts.fetchImpl(safeUrl.toString(), {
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

  // Native HTTPS request pinned to the already-validated IP with SNI/TLS hostname verification
  return await new Promise<Response>((resolve, reject) => {
    let settled = false;
    let deadlineTimer: NodeJS.Timeout | undefined;
    const clearDeadline = () => {
      if (deadlineTimer) {
        clearTimeout(deadlineTimer);
        deadlineTimer = undefined;
      }
    };
    const safeResolve = (res: Response) => {
      if (settled) return;
      settled = true;
      clearDeadline();
      resolve(res);
    };
    const safeReject = (err: unknown) => {
      if (settled) return;
      settled = true;
      clearDeadline();
      reject(err);
    };

    const req = https.request(
      {
        protocol: "https:",
        hostname: safeUrl.hostname,
        port: safeUrl.port ? Number(safeUrl.port) : 443,
        path: `${safeUrl.pathname}${safeUrl.search}`,
        method: opts.method ?? "POST",
        headers: opts.headers,
        servername: net.isIP(safeUrl.hostname.replace(/^\[|\]$/g, "")) === 0 ? safeUrl.hostname : undefined,
        lookup: ((
          _hostname: string,
          lookupOpts: dns.LookupOptions | number,
          cb: (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void
        ) => {
          if (typeof lookupOpts === "object" && lookupOpts && lookupOpts.all) {
            cb(null, [{ address: pinnedIp, family: pinnedFamily }]);
          } else {
            cb(null, pinnedIp, pinnedFamily);
          }
        }) as unknown as typeof dns.lookup,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          res.resume();
          safeReject(new Error(`SSRF guard: redirects are forbidden (HTTP ${status})`));
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        const maxResponseBytes = 4 * 1024 * 1024; // 4 MiB cap
        res.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total > maxResponseBytes) {
            req.destroy(new Error("SSRF guard: outbound response exceeded 4 MiB limit"));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          const respHeaders = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (Array.isArray(v)) {
              for (const item of v) respHeaders.append(k, item);
            } else if (typeof v === "string") {
              respHeaders.set(k, v);
            }
          }
          const bodyBuf = Buffer.concat(chunks);
          const nullBodyStatus = status === 204 || status === 205 || status === 304;
          safeResolve(new Response(nullBodyStatus ? null : bodyBuf, { status: status || 200, headers: respHeaders }));
        });
        res.on("error", safeReject);
      }
    );
    // Wall-clock deadline guards against slow-drip responses that bypass socket idle timeout
    deadlineTimer = setTimeout(() => {
      req.destroy(new Error(`SSRF guard: outbound request exceeded ${timeoutMs}ms wall-clock deadline`));
    }, timeoutMs);
    deadlineTimer.unref?.();
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`SSRF guard: outbound request timed out after ${timeoutMs}ms`));
    });
    req.on("error", safeReject);
    if (opts.body !== undefined) {
      req.write(opts.body);
    }
    req.end();
  });
}
