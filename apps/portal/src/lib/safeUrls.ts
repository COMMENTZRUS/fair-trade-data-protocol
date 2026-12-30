/**
 * Strict URL allowlist validators & timeout-guarded fetch helper for FTDP Portal.
 * Prevents unanchored substring/query-param spoofing (e.g. `?cluster=custom` or `@host`).
 */

const ARWEAVE_TX_ID_RE = /^\/[A-Za-z0-9_-]{43}$/;
const SOLSCAN_TX_PATH_RE = /^\/tx\/[1-9A-HJ-NP-Za-km-z]{64,96}$/;

export function isSafeArweaveUrl(url: unknown): url is string {
  if (typeof url !== "string") return false;
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" &&
      parsed.hostname === "arweave.net" &&
      !parsed.username &&
      !parsed.password &&
      !parsed.port &&
      !parsed.search &&
      !parsed.hash &&
      ARWEAVE_TX_ID_RE.test(parsed.pathname)
    );
  } catch {
    return false;
  }
}

export function isSafeSolscanUrl(url: unknown): url is string {
  if (typeof url !== "string") return false;
  try {
    const parsed = new URL(url);
    if (
      parsed.protocol !== "https:" ||
      parsed.hostname !== "solscan.io" ||
      parsed.username ||
      parsed.password ||
      parsed.port ||
      parsed.hash ||
      !SOLSCAN_TX_PATH_RE.test(parsed.pathname)
    ) {
      return false;
    }
    if (!parsed.search) return true;
    const keys = Array.from(parsed.searchParams.keys());
    const cluster = parsed.searchParams.get("cluster");
    return keys.length === 1 && keys[0] === "cluster" && (cluster === "devnet" || cluster === "testnet");
  } catch {
    return false;
  }
}

export function isSafeNodeBaseUrl(url: unknown): url is string {
  if (typeof url !== "string") return false;
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password) return false;
    const isLocal =
      parsed.hostname === "localhost" ||
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "[::1]";
    return parsed.protocol === "https:" || (parsed.protocol === "http:" && isLocal);
  } catch {
    return false;
  }
}

export async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 8_000
): Promise<Response> {
  const isRelativePath = url.startsWith("/") && !url.startsWith("//");
  if (!isRelativePath && !isSafeNodeBaseUrl(url)) {
    throw new Error("Refusing request to invalid or insecure URL.");
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: init.signal ?? controller.signal });
  } finally {
    clearTimeout(timer);
  }
}
