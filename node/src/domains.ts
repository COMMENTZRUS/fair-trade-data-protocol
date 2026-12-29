import crypto from "crypto";
import dns from "dns";
import { normalizeDomainInput } from "@ftdp/sdk";

export interface DomainVerificationRecord {
  domain: string;
  deploymentId: string;
  txtHost: string;
  txtValue: string;
  verified: boolean;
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
