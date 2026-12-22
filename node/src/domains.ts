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

export function normalizeDomain(input: string): string {
  return normalizeDomainInput(input);
}

export function matchesDomain(hostname: string, verifiedDomain: string): boolean {
  const host = hostname.toLowerCase();
  const domain = verifiedDomain.toLowerCase();
  return host === domain || host.endsWith(`.${domain}`);
}

export function createDomainChallenge(deploymentId: string, rawDomain: string): DomainVerificationRecord {
  const domain = normalizeDomain(rawDomain);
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
  domains: DomainVerificationRecord[]
): boolean {
  const verifiedDomains = domains.filter((d) => d.verified);
  if (verifiedDomains.length === 0) return true; // No verified domain lock configured yet
  if (!originHeader) return true; // Non-browser server-to-server call

  try {
    const host = new URL(originHeader).hostname.toLowerCase();
    const allowLocalhost =
      process.env.NODE_ENV !== "production" || process.env.FTDP_ALLOW_LOCALHOST_ORIGINS === "true";
    if (allowLocalhost && (host === "localhost" || host === "127.0.0.1")) return true;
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
  const host = parsed.hostname.toLowerCase();
  const isLocalHttp = parsed.protocol === "http:" && (host === "localhost" || host === "127.0.0.1");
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
