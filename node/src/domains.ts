import crypto from "crypto";
import dns from "dns";
import { normalizeDomainInput } from "@ftdp/sdk";
import { safeOutboundFetch, SafeFetchOptions } from "./agentic/ssrfGuard";

export interface DomainVerificationRecord {
  domain: string;
  deploymentId: string;
  txtHost: string;
  txtValue: string;
  verified: boolean;
  verifiedVia?: "dns-txt" | "html-meta";
  createdAt: number;
  verifiedAt?: number;
}

export type TxtResolver = (hostname: string) => Promise<string[][]>;

export const SHARED_PUBLIC_SUFFIXES = new Set([
  "github.io",
  "vercel.app",
  "netlify.app",
  "pages.dev",
  "onrender.com",
  "up.railway.app",
  "railway.app",
  "cloudfront.net",
  "amazonaws.com",
  "azurewebsites.net",
  "web.app",
  "firebaseapp.com",
  "fly.dev",
  "workers.dev",
  "herokuapp.com",
  "surge.sh",
  "glitch.me",
  "replit.app",
  "blogspot.com",
  "wordpress.com",
  "substack.com",
  "notion.site",
  "myshopify.com",
]);

export function isSharedPublicSuffix(domain: string): boolean {
  const norm = domain.trim().toLowerCase().replace(/\.$/, "");
  return SHARED_PUBLIC_SUFFIXES.has(norm);
}

export function normalizeDomain(input: string): string {
  return normalizeDomainInput(input);
}

export function matchesDomain(hostname: string, verifiedDomain: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  const domain = verifiedDomain.toLowerCase().replace(/\.$/, "");
  if (!domain || isSharedPublicSuffix(domain)) return false;
  return host === domain || host.endsWith(`.${domain}`);
}

export function createDomainChallenge(deploymentId: string, rawDomain: string): DomainVerificationRecord {
  const domain = normalizeDomain(rawDomain);
  if (isSharedPublicSuffix(domain)) {
    throw new Error(`Invalid domain name: shared public hosting suffix "${domain}" cannot be verified`);
  }
  const token = crypto.randomBytes(16).toString("hex");
  return {
    domain,
    deploymentId,
    txtHost: `_ftdp-verify.${domain}`,
    txtValue: `ftdp-verify=${token}`,
    verified: false,
    createdAt: Math.floor(Date.now() / 1000),
  };
}

/**
 * Verifies domain ownership by querying DNS TXT records at `_ftdp-verify.<domain>`
 * (with fallback to apex `<domain>` for DNS providers that prefer root TXT records).
 * Uses exact value or token-boundary matching (never loose prefix substring matching).
 */
export async function verifyDomainTxtRecord(
  record: DomainVerificationRecord,
  resolver: TxtResolver = (host) => dns.promises.resolveTxt(host)
): Promise<{ verified: boolean; matchedHost?: string }> {
  const hostsToCheck = [record.txtHost, record.domain];
  for (const host of hostsToCheck) {
    try {
      const txtRecords = await resolver(host);
      for (const chunks of txtRecords) {
        const joined = chunks.join("").trim();
        const tokens = joined.split(/[\s;]+/);
        if (joined === record.txtValue || tokens.includes(record.txtValue)) {
          return { verified: true, matchedHost: host };
        }
      }
    } catch {
      // NXDOMAIN / ENODATA on one candidate host — try fallback
    }
  }
  return { verified: false };
}

const MAX_META_HTML_BYTES = 128 * 1024; // 128 KiB — <head> meta tag sits near top of document

export function buildMetaVerificationTag(record: DomainVerificationRecord): string {
  return `<meta name="ftdp-verify" content="${record.txtValue}">`;
}

/**
 * Extracts exact `content` values from `<meta name="ftdp-verify" content="...">` tags
 * strictly inside `<head>...</head>` after stripping comments and inert/script elements
 * (`<script>`, `<style>`, `<textarea>`, `<noscript>`), preventing body/UGC HTML injection.
 */
export function extractFtdpMetaValues(rawHtml: string): string[] {
  const sanitized = rawHtml
    .slice(0, MAX_META_HTML_BYTES)
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|textarea|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
  const headMatch = /<head\b[^>]*>([\s\S]*?)(?:<\/head>|$)/i.exec(sanitized);
  if (!headMatch) return [];
  const html = headMatch[1];
  const values: string[] = [];
  const metaTagRe = /<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
  const attrRe = /\b([a-zA-Z_:][-a-zA-Z0-9_.:]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let tagMatch: RegExpExecArray | null;
  while ((tagMatch = metaTagRe.exec(html)) !== null) {
    const tag = tagMatch[0];
    let nameVal = "";
    let contentVal: string | null = null;
    attrRe.lastIndex = 0;
    let attrMatch: RegExpExecArray | null;
    while ((attrMatch = attrRe.exec(tag)) !== null) {
      const k = attrMatch[1].toLowerCase();
      const v = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? "";
      if (k === "name") nameVal = v.trim().toLowerCase();
      else if (k === "content") contentVal = v.trim();
    }
    if (nameVal === "ftdp-verify" && contentVal !== null) {
      values.push(contentVal);
    }
  }
  return values;
}

/**
 * Verifies domain ownership by fetching `https://<domain>/` (and `https://www.<domain>/` fallback)
 * through `safeOutboundFetch` (SSRF-guarded, DNS-pinned, HTTPS-only, no redirects) and checking
 * for an exact `<meta name="ftdp-verify" content="ftdp-verify=...">` match.
 */
export async function verifyDomainHtmlMeta(
  record: DomainVerificationRecord,
  fetchOpts?: Pick<SafeFetchOptions, "lookupAll" | "fetchImpl" | "timeoutMs">
): Promise<{ verified: boolean; matchedHost?: string; matchedUrl?: string }> {
  if (!record.domain || isSharedPublicSuffix(record.domain)) {
    return { verified: false };
  }
  const hostsToCheck = record.domain.startsWith("www.")
    ? [record.domain]
    : [record.domain, `www.${record.domain}`];
  for (const host of hostsToCheck) {
    const url = `https://${host}/`;
    try {
      const res = await safeOutboundFetch(url, {
        method: "GET",
        headers: {
          Accept: "text/html,application/xhtml+xml",
          "User-Agent": "FTDP-Domain-Verifier/1.0",
        },
        timeoutMs: Math.min(fetchOpts?.timeoutMs ?? 5000, 8000),
        lookupAll: fetchOpts?.lookupAll,
        fetchImpl: fetchOpts?.fetchImpl,
      });
      if (!res.ok) continue;
      const bodyText = await res.text();
      const metaValues = extractFtdpMetaValues(bodyText);
      if (metaValues.includes(record.txtValue)) {
        return { verified: true, matchedHost: host, matchedUrl: url };
      }
    } catch {
      // Unreachable / SSRF-blocked / redirect rejected — try next candidate host
    }
  }
  return { verified: false };
}

/**
 * Checks whether an HTTP `Origin` header matches a verified domain (or subdomain of a verified domain).
 */
export function isOriginAllowedForDeployment(
  originHeader: string | undefined,
  domains: DomainVerificationRecord[],
  opts?: { excludeLocalhost?: boolean; requireOrigin?: boolean; requireVerifiedDomain?: boolean }
): boolean {
  const verifiedDomains = domains.filter((d) => d.verified && !isSharedPublicSuffix(d.domain));
  if (verifiedDomains.length === 0) {
    if (opts?.requireVerifiedDomain) return false;
    return true; // No verified domain lock configured yet (legacy non-prod mode)
  }
  if (!originHeader) {
    if (opts?.requireOrigin) return false;
    return true; // Non-browser server-to-server call
  }

  try {
    const parsed = new URL(originHeader);
    const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
    const isProd = process.env.NODE_ENV === "production" || Boolean(process.env.RAILWAY_ENVIRONMENT);
    const allowLocalhost = !opts?.excludeLocalhost && !isProd;
    if (allowLocalhost && parsed.protocol === "http:" && (host === "localhost" || host === "127.0.0.1")) {
      return true;
    }
    if (isProd && parsed.protocol !== "https:") return false;
    return verifiedDomains.some((d) => matchesDomain(host, d.domain));
  } catch {
    return false;
  }
}

/**
 * Checks whether an HTTPS `Origin` (or local dev http://localhost) matches any verified domain
 * registered across deployments (used for dynamic CORS allowlisting).
 */
export function isVerifiedOriginAcrossDeployments(
  origin: string,
  domainsByDeployment?: Record<string, DomainVerificationRecord[]>
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  const isProd = process.env.NODE_ENV === "production" || Boolean(process.env.RAILWAY_ENVIRONMENT);
  const isLocalHttp = !isProd && parsed.protocol === "http:" && (host === "localhost" || host === "127.0.0.1");
  if (parsed.protocol !== "https:" && !isLocalHttp) {
    return false;
  }
  for (const list of Object.values(domainsByDeployment || {})) {
    for (const rec of list) {
      if (!rec.verified) continue;
      if (matchesDomain(host, rec.domain)) {
        return true;
      }
    }
  }
  return false;
}
