import crypto from "crypto";
import { FtdpStore } from "../store";
import { ensureAgenticState, pruneAgenticMap } from "./agenticStore";
import { getCompliancePlanStatus } from "./complianceBilling";
import {
  VALID_COMPLIANCE_PURPOSES,
  VALID_JURISDICTIONS,
} from "./complianceProofs";
import { sha256HexPrefixed } from "./forceRevoke";
import { scrubSensitiveText } from "./livingHistory";
import { stableJson } from "./receipts";
import { assertSafeExternalUrl, safeOutboundFetch, SafeFetchOptions } from "./ssrfGuard";

export const HEADER_CONSENT_PROOF = "X-FTDP-Consent-Proof";
export const HEADER_FTDP_RECEIPT = "X-FTDP-Receipt";
export const HEADER_FTDP_MANIFEST = "X-FTDP-Manifest";

export const MAX_REVOCATION_CHAINS = 5_000;
export const MAX_PROCESSORS_PER_CHAIN = 100;
const HEX32_RE = /^0x[0-9a-f]{64}$/i;
const PROCESSOR_ID_RE = /^[a-z0-9][a-z0-9_-]{1,39}$/;

export interface SubProcessorDeclaration {
  id: string;
  name: string;
  role: "crm" | "esp" | "sms" | "commerce" | "cms" | "automation" | "analytics" | "ads" | "ai";
  supportsSignedAck: boolean;
}

export interface StoredManifestConfig {
  deploymentId: string;
  domain: string;
  policyVersion: string;
  policyHash: string;
  allowedPurposes: string[];
  jurisdictions: string[];
  subProcessors: SubProcessorDeclaration[];
  revocationSlaSeconds: number;
  tier: "free-community" | "growth-usdc" | "enterprise-usdc";
  updatedAtIso: string;
}

export interface ProcessorRevocationAck {
  processorId: string;
  processorName: string;
  status: "pending" | "acked" | "failed";
  ackedAtSec?: number;
  deltaSeconds?: number;
  ackHash?: string;
  verifiedBy: "webhook_response" | "signed_callback" | "write_token" | "owner_self_attested" | "operator" | "pending";
}

export interface StoredRevocationChain {
  revocationProofHash: string;
  deploymentId: string;
  subjectHash: string;
  revokedAtSec: number;
  revokedTimestampIso: string;
  processors: ProcessorRevocationAck[];
  groth16EpochId: string | null;
  certificateStatus: "pending" | "partial" | "complete" | "no_processors_declared";
  piiFields: 0;
}

const DEFAULT_SUB_PROCESSORS: SubProcessorDeclaration[] = [
  { id: "hubspot", name: "HubSpot", role: "crm", supportsSignedAck: true },
  { id: "klaviyo", name: "Klaviyo", role: "esp", supportsSignedAck: true },
  { id: "mailchimp", name: "Mailchimp", role: "esp", supportsSignedAck: true },
  { id: "sendgrid", name: "SendGrid", role: "esp", supportsSignedAck: true },
  { id: "twilio", name: "Twilio", role: "sms", supportsSignedAck: true },
];

const VALID_ROLES = new Set<string>([
  "crm", "esp", "sms", "commerce", "cms", "automation", "analytics", "ads", "ai",
]);

/**
 * Two-plan Compliance Suite pricing: Pay-As-You-Go ($0.01/record, first 20k/mo free) + Enterprise (150k+/mo custom).
 */
export function getComplianceTiers() {
  return {
    currency: "USDC",
    zeroUtilityTokens: true,
    freeMonthlyRecords: 20_000,
    paygMaxMonthlyRecords: 150_000,
    pricePerRecordUsd: 0.01,
    enterpriseContactEmail: "unstoppablecodeventurestudio@gmail.com",
    creditPacks: [
      { id: "pack-200", amountUsd: 200, recordsIncluded: 20_000, pricePerRecordUsd: 0.01, expires: false },
      { id: "pack-2000", amountUsd: 2_000, recordsIncluded: 200_000, pricePerRecordUsd: 0.01, expires: false },
    ],
    philosophy:
      "First 20,000 consent records every month are free forever — then $0.01/record via prepaid $200 or $2,000 USDC/Stripe credit packs (never expire). Over 150,000 records/mo? Contact us for custom Enterprise pricing.",
    tiers: [
      {
        id: "payg-consent",
        legacyId: "free-community",
        name: "Pay-As-You-Go",
        priceMonthlyUsdc: 0,
        pricePerRecordUsd: 0.01,
        foreverFree: true,
        freeMonthlyRecords: 20_000,
        maxMonthlyRecords: 150_000,
        monthlyReceiptsIncluded: 20_000,
        annualReceiptsIncluded: 240_000,
        quotaPeriod: "month",
        creditPacks: [
          { id: "pack-200", amountUsd: 200, recordsIncluded: 20_000 },
          { id: "pack-2000", amountUsd: 2_000, recordsIncluded: 200_000 },
        ],
        features: [
          "First 20,000 opt-ins / month free forever",
          "$0.01 per additional record (20,001–150,000 / month)",
          "Prepaid $200 (20k) or $2,000 (200k) USDC or Stripe credit packs — never expire",
          "/.well-known/ftdp-consent.json manifest generator & verifier",
          "Open-Loop Suppression feed (?format=suppression) & real-time Send-Gate",
          "WordPress, Shopify, HubSpot, Klaviyo, Mailchimp, SendGrid, Twilio & Zapier plugins",
        ],
      },
      {
        id: "enterprise-custom",
        legacyId: "enterprise-usdc",
        name: "Enterprise",
        priceMonthlyUsdc: null,
        customPricing: true,
        minMonthlyRecords: 150_001,
        foreverFree: false,
        quotaPeriod: "month",
        contactEmail: "unstoppablecodeventurestudio@gmail.com",
        contactUrl: "mailto:unstoppablecodeventurestudio@gmail.com?subject=FTDP%20Enterprise%20Consent%20(150%2C000%2B%20records%2Fmo)",
        features: [
          "Over 150,000 opt-ins / month — custom volume pricing",
          "Dedicated SLA & custom invoicing (ACH / Wire / Card / USDC)",
          "Managed Blind Email Relay & custom sub-processor Deletion Certificates (up to 50)",
          "Dedicated Groth16 + Arweave Turbo + Solana Memo audit packs",
          "EU AI Act Article 53 training lineage certificates",
          "Federated read/verify DefraDB replica & priority engineering support",
        ],
      },
    ],
  };
}

/**
 * Standard Post-SSL HTTP / SMTP Outbound Headers (`X-FTDP-Consent-Proof`, `X-FTDP-Receipt`, `X-FTDP-Manifest`).
 */
export function buildPostSslHeaders(params: {
  consentProofHash?: string | null;
  receiptId?: string | null;
  manifestHash?: string | null;
}): Record<string, string> {
  const out: Record<string, string> = {};
  if (params.consentProofHash && HEX32_RE.test(params.consentProofHash.trim())) {
    out[HEADER_CONSENT_PROOF] = params.consentProofHash.trim().toLowerCase();
  }
  if (params.receiptId && /^[a-zA-Z0-9_.:-]{4,120}$/.test(params.receiptId.trim())) {
    out[HEADER_FTDP_RECEIPT] = params.receiptId.trim();
  }
  if (params.manifestHash && HEX32_RE.test(params.manifestHash.trim())) {
    out[HEADER_FTDP_MANIFEST] = params.manifestHash.trim().toLowerCase();
  }
  return out;
}

function normalizeDomainHost(raw: string): string {
  const cleaned = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .split("/")[0]
    .split("?")[0]
    .split("#")[0]
    .split(":")[0]
    .replace(/\.+$/, "");
  if (!cleaned || cleaned.length > 180 || !/^[a-z0-9.-]+$/.test(cleaned)) return "";
  return cleaned;
}

export function buildDomainConsentManifest(params: {
  store: FtdpStore;
  deploymentId: string;
  apiBaseUrl: string;
  nowSec?: number;
}) {
  const { store, deploymentId, apiBaseUrl, nowSec = Math.floor(Date.now() / 1000) } = params;
  const cleanApi = apiBaseUrl.replace(/\/+$/, "");
  const dep = Object.hasOwn(store.state.deployments, deploymentId)
    ? store.state.deployments[deploymentId]
    : undefined;
  const ag = ensureAgenticState(store);
  const cfg =
    ag.complianceManifests && Object.hasOwn(ag.complianceManifests, deploymentId)
      ? ag.complianceManifests[deploymentId]
      : undefined;

  const domain = cfg?.domain || normalizeDomainHost(dep?.name || "") || "example.com";
  const policyVersion = cfg?.policyVersion || "2026-04";
  const policyHash =
    cfg?.policyHash && HEX32_RE.test(cfg.policyHash)
      ? cfg.policyHash.toLowerCase()
      : sha256HexPrefixed(`ftdp:policy:${deploymentId}:${policyVersion}`);
  const allowedPurposes = cfg?.allowedPurposes?.length
    ? cfg.allowedPurposes
    : [...VALID_COMPLIANCE_PURPOSES];
  const jurisdictions = cfg?.jurisdictions?.length
    ? cfg.jurisdictions
    : [...VALID_JURISDICTIONS];
  const subProcessors = cfg?.subProcessors?.length
    ? cfg.subProcessors
    : [];
  const revocationSlaSeconds = cfg?.revocationSlaSeconds ?? 60;
  // Derive tier strictly server-side from active compliance subscription (never trust client-supplied tier)
  const tier: StoredManifestConfig["tier"] = getCompliancePlanStatus(store, deploymentId, nowSec).activePlan.id;
  const updatedAtIso = cfg?.updatedAtIso || new Date((dep?.createdAt || nowSec) * 1000).toISOString();

  const manifest = {
    schema: "ftdp-consent-manifest.v1" as const,
    domain,
    deploymentId,
    tier,
    policyVersion,
    policyHash,
    allowedPurposes,
    jurisdictions,
    subProcessors,
    revocationSlaSeconds,
    headers: [HEADER_CONSENT_PROOF, HEADER_FTDP_RECEIPT, HEADER_FTDP_MANIFEST],
    zeroPiiPublicProofs: true as const,
    endpoints: {
      ftdpNode: cleanApi,
      verifyProof: `${cleanApi}/v1/compliance/proofs/{consentProofHash}/verify`,
      verifyRevocationCert: `${cleanApi}/v1/compliance/revocations/{revocationProofHash}/certificate`,
      forceRevokePrepare: `${cleanApi}/v1/consent/force-revoke/prepare`,
      suppressionFeed: `${cleanApi}/v1/compliance/deployments/${encodeURIComponent(deploymentId)}/smart-contacts?format=suppression`,
    },
    updatedAtIso,
  };
  const manifestHash = sha256HexPrefixed(stableJson(manifest));
  return { manifest, manifestHash, wellKnownPath: "/.well-known/ftdp-consent.json" };
}

export function upsertDomainConsentManifest(params: {
  store: FtdpStore;
  deploymentId: string;
  rawBody: unknown;
  nowSec: number;
  apiBaseUrl: string;
}):
  | { ok: true; manifest: Record<string, unknown>; manifestHash: string; wellKnownPath: string }
  | { ok: false; status: number; error: string } {
  const { store, deploymentId, rawBody, nowSec, apiBaseUrl } = params;
  if (!Object.hasOwn(store.state.deployments, deploymentId)) {
    return { ok: false, status: 404, error: "Deployment not found" };
  }
  const obj =
    rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
      ? (rawBody as Record<string, unknown>)
      : {};

  const ag = ensureAgenticState(store);
  if (!ag.complianceManifests) ag.complianceManifests = {};
  const existing = Object.hasOwn(ag.complianceManifests, deploymentId)
    ? ag.complianceManifests[deploymentId]
    : undefined;
  const planStatus = getCompliancePlanStatus(store, deploymentId, nowSec);
  const maxSubProcessors = planStatus.activePlan.maxSubProcessors;

  const domain =
    typeof obj.domain === "string"
      ? normalizeDomainHost(obj.domain)
      : existing?.domain || "example.com";
  if (!domain) {
    return { ok: false, status: 400, error: "Invalid domain hostname" };
  }
  const policyVersion =
    typeof obj.policyVersion === "string" && obj.policyVersion.trim()
      ? scrubSensitiveText(obj.policyVersion.trim(), 32)
      : existing?.policyVersion || "2026-04";
  const policyHash =
    typeof obj.policyHash === "string" && HEX32_RE.test(obj.policyHash.trim())
      ? obj.policyHash.trim().toLowerCase()
      : existing?.policyHash || sha256HexPrefixed(`ftdp:policy:${deploymentId}:${policyVersion}`);

  const purposeSet = new Set<string>(VALID_COMPLIANCE_PURPOSES);
  const allowedPurposes = Array.isArray(obj.allowedPurposes)
    ? Array.from(new Set(obj.allowedPurposes.map((p) => String(p).trim().toLowerCase()).filter((p) => purposeSet.has(p))))
    : existing?.allowedPurposes || ["marketing_email", "analytics"];
  if (allowedPurposes.length === 0) {
    return { ok: false, status: 400, error: "allowedPurposes must contain at least one valid purpose" };
  }

  const jurSet = new Set<string>(VALID_JURISDICTIONS);
  const jurisdictions = Array.isArray(obj.jurisdictions)
    ? Array.from(new Set(obj.jurisdictions.map((j) => String(j).trim().toUpperCase()).filter((j) => jurSet.has(j))))
    : existing?.jurisdictions || ["GDPR", "CCPA", "TCPA"];

  let subProcessors: SubProcessorDeclaration[] = existing?.subProcessors || [];
  if (Array.isArray(obj.subProcessors)) {
    const parsedSubs: SubProcessorDeclaration[] = [];
    const seenIds = new Set<string>();
    for (const item of obj.subProcessors) {
      if (!item || typeof item !== "object") continue;
      const r = item as Record<string, unknown>;
      const id = String(r.id || "").trim().toLowerCase();
      const name = scrubSensitiveText(String(r.name || id).trim(), 48);
      const role = String(r.role || "crm").trim().toLowerCase();
      if (!PROCESSOR_ID_RE.test(id)) {
        return {
          ok: false,
          status: 400,
          error: `Invalid sub-processor id "${id.slice(0, 24)}" (lowercase alphanumeric slug, 2-40 chars required)`,
        };
      }
      if (!name) {
        return { ok: false, status: 400, error: `Sub-processor "${id}" requires a non-empty name` };
      }
      if (seenIds.has(id)) continue;
      seenIds.add(id);
      parsedSubs.push({
        id,
        name,
        role: (VALID_ROLES.has(role) ? role : "crm") as SubProcessorDeclaration["role"],
        supportsSignedAck: r.supportsSignedAck !== false,
      });
    }
    if (parsedSubs.length > maxSubProcessors) {
      return {
        ok: false,
        status: 402,
        error: `${planStatus.activePlan.name} allows up to ${maxSubProcessors} declared sub-processors (received ${parsedSubs.length}). Upgrade plan to declare more.`,
      };
    }
    subProcessors = parsedSubs;
  }

  const rawSla = Number(obj.revocationSlaSeconds);
  const revocationSlaSeconds =
    Number.isFinite(rawSla) && rawSla >= 5 && rawSla <= 86_400
      ? Math.floor(rawSla)
      : existing?.revocationSlaSeconds ?? 60;

  // Derive manifest tier strictly from active subscription (ignore client-supplied tier)
  const tier: StoredManifestConfig["tier"] = planStatus.activePlan.id;

  ag.complianceManifests[deploymentId] = {
    deploymentId,
    domain,
    policyVersion,
    policyHash,
    allowedPurposes,
    jurisdictions,
    subProcessors,
    revocationSlaSeconds,
    tier,
    updatedAtIso: new Date(nowSec * 1000).toISOString(),
  };
  store.persist();

  const built = buildDomainConsentManifest({ store, deploymentId, apiBaseUrl, nowSec });
  return { ok: true, ...built };
}

export function validateConsentManifestObject(
  raw: unknown,
  expectedDomain?: string,
  source: "remote" | "inline" = "remote"
) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { valid: false as const, reason: "Manifest must be a JSON object" };
  }
  const m = raw as Record<string, unknown>;
  if (m.schema !== "ftdp-consent-manifest.v1") {
    return { valid: false as const, reason: "schema must equal ftdp-consent-manifest.v1" };
  }
  const domain = normalizeDomainHost(String(m.domain || ""));
  if (!domain) {
    return { valid: false as const, reason: "Invalid or missing domain" };
  }
  if (expectedDomain) {
    const exp = normalizeDomainHost(expectedDomain);
    if (exp && domain !== exp && domain !== exp.replace(/^www\./, "") && exp !== `www.${domain}`) {
      return { valid: false as const, reason: `Domain mismatch: manifest declares ${domain}, expected ${exp}` };
    }
  }
  const policyHash = String(m.policyHash || "").trim().toLowerCase();
  if (!HEX32_RE.test(policyHash)) {
    return { valid: false as const, reason: "policyHash must be a 0x-prefixed SHA-256 hash" };
  }
  if (m.zeroPiiPublicProofs !== true) {
    return { valid: false as const, reason: "zeroPiiPublicProofs must be true" };
  }
  const endpoints = m.endpoints && typeof m.endpoints === "object" ? (m.endpoints as Record<string, unknown>) : {};
  const ftdpNode = String(endpoints.ftdpNode || "").trim();
  let parsedNodeUrl: URL;
  try {
    parsedNodeUrl = new URL(ftdpNode);
  } catch {
    return { valid: false as const, reason: "endpoints.ftdpNode must be a valid https:// URL" };
  }
  if (
    parsedNodeUrl.protocol !== "https:" ||
    !parsedNodeUrl.hostname ||
    parsedNodeUrl.username ||
    parsedNodeUrl.password
  ) {
    return { valid: false as const, reason: "endpoints.ftdpNode must use https:// without embedded credentials" };
  }
  const subProcessors = Array.isArray(m.subProcessors) ? m.subProcessors : [];
  const manifestHash = sha256HexPrefixed(stableJson(m));
  return {
    valid: true as const,
    domain,
    deploymentId: String(m.deploymentId || ""),
    tier: String(m.tier || "free-community"),
    policyVersion: String(m.policyVersion || ""),
    policyHash,
    allowedPurposes: Array.isArray(m.allowedPurposes) ? m.allowedPurposes : [],
    jurisdictions: Array.isArray(m.jurisdictions) ? m.jurisdictions : [],
    subProcessorCount: subProcessors.length,
    subProcessors,
    revocationSlaSeconds: Number(m.revocationSlaSeconds || 60),
    ftdpNode,
    manifestHash,
    verificationSource: source,
    padlockStatus: source === "inline" ? ("unverified_inline" as const) : ("verified_permission" as const),
    ...(source === "inline"
      ? { note: "Inline manifest schema is valid, but domain hosting at /.well-known/ftdp-consent.json was not verified." }
      : {}),
  };
}

export async function verifyRemoteOrInlineManifest(
  rawBody: unknown,
  fetchOpts?: Pick<SafeFetchOptions, "lookupAll" | "fetchImpl" | "timeoutMs">
) {
  const obj =
    rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
      ? (rawBody as Record<string, unknown>)
      : {};
  if (obj.manifest) {
    return validateConsentManifestObject(
      obj.manifest,
      typeof obj.expectedDomain === "string" ? obj.expectedDomain : undefined,
      "inline"
    );
  }
  const domain = normalizeDomainHost(String(obj.domain || ""));
  if (!domain) {
    return { valid: false as const, reason: "Provide a valid domain hostname or inline manifest object" };
  }
  const targetUrl = `https://${domain}/.well-known/ftdp-consent.json`;
  try {
    await assertSafeExternalUrl(targetUrl, fetchOpts?.lookupAll);
    const res = await safeOutboundFetch(targetUrl, {
      method: "GET",
      headers: { Accept: "application/json" },
      timeoutMs: fetchOpts?.timeoutMs ?? 4000,
      lookupAll: fetchOpts?.lookupAll,
      fetchImpl: fetchOpts?.fetchImpl,
    });
    if (!res.ok) {
      return { valid: false as const, reason: `No manifest at ${targetUrl} (HTTP ${res.status})` };
    }
    const text = await res.text();
    if (text.length > 65_536) {
      return { valid: false as const, reason: "Manifest exceeds 64 KB limit" };
    }
    const parsed = JSON.parse(text);
    return validateConsentManifestObject(parsed, domain);
  } catch (err) {
    return { valid: false as const, reason: err instanceof Error ? err.message : "Could not fetch manifest" };
  }
}

function recomputeCertificateStatus(chain: StoredRevocationChain): StoredRevocationChain["certificateStatus"] {
  if (chain.processors.length === 0) return "no_processors_declared";
  const ackedCount = chain.processors.filter((p) => p.status === "acked").length;
  if (ackedCount === chain.processors.length) return "complete";
  if (ackedCount > 0) return "partial";
  return "pending";
}

export function initRevocationChain(params: {
  store: FtdpStore;
  deploymentId: string;
  subjectHash: string;
  revocationProofHash: string;
  revokedTimestampIso: string;
  nowSec: number;
}): StoredRevocationChain {
  const ag = ensureAgenticState(params.store);
  if (!ag.revocationChains) ag.revocationChains = {};

  const existing = Object.hasOwn(ag.revocationChains, params.revocationProofHash)
    ? ag.revocationChains[params.revocationProofHash]
    : undefined;
  if (existing) return existing;

  const declared =
    ag.complianceManifests && Object.hasOwn(ag.complianceManifests, params.deploymentId)
      ? ag.complianceManifests[params.deploymentId]?.subProcessors || []
      : [];
  const processors: ProcessorRevocationAck[] = declared.map((sp) => ({
    processorId: sp.id,
    processorName: sp.name,
    status: "pending",
    verifiedBy: "pending",
  }));

  const chain: StoredRevocationChain = {
    revocationProofHash: params.revocationProofHash,
    deploymentId: params.deploymentId,
    subjectHash: params.subjectHash,
    revokedAtSec: params.nowSec,
    revokedTimestampIso: params.revokedTimestampIso,
    processors,
    groth16EpochId: null,
    certificateStatus: recomputeCertificateStatus({
      revocationProofHash: params.revocationProofHash,
      deploymentId: params.deploymentId,
      subjectHash: params.subjectHash,
      revokedAtSec: params.nowSec,
      revokedTimestampIso: params.revokedTimestampIso,
      processors,
      groth16EpochId: null,
      certificateStatus: "pending",
      piiFields: 0,
    }),
    piiFields: 0,
  };
  ag.revocationChains[params.revocationProofHash] = chain;
  pruneAgenticMap(ag.revocationChains, MAX_REVOCATION_CHAINS, (c) => c.revokedAtSec);
  params.store.persist();
  return chain;
}

export function recordProcessorRevocationAck(params: {
  store: FtdpStore;
  revocationProofHash: string;
  processorId: string;
  processorName?: string;
  status?: "acked" | "failed";
  ackHash?: string;
  nowSec: number;
  verifiedBy: ProcessorRevocationAck["verifiedBy"];
}):
  | { ok: true; chain: StoredRevocationChain; ack: ProcessorRevocationAck }
  | { ok: false; status: number; error: string } {
  const hash = params.revocationProofHash.trim().toLowerCase();
  const procId = params.processorId.trim().toLowerCase();
  if (!PROCESSOR_ID_RE.test(procId)) {
    return { ok: false, status: 400, error: "Invalid processorId (lowercase alphanumeric slug required)" };
  }
  const ag = ensureAgenticState(params.store);
  const chain =
    ag.revocationChains && Object.hasOwn(ag.revocationChains, hash)
      ? ag.revocationChains[hash]
      : undefined;
  if (!chain) {
    return { ok: false, status: 404, error: "Revocation proof hash not found" };
  }
  const status = params.status === "failed" ? "failed" : "acked";
  const deltaSeconds = Math.max(0, params.nowSec - chain.revokedAtSec);
  const ackHash =
    params.ackHash && HEX32_RE.test(params.ackHash.trim())
      ? params.ackHash.trim().toLowerCase()
      : sha256HexPrefixed(`ftdp:proc-ack:v1|${hash}|${procId}|${status}|${params.nowSec}`);

  const name = scrubSensitiveText(params.processorName || procId, 48) || procId;
  const idx = chain.processors.findIndex((p) => p.processorId === procId);
  if (idx < 0 && chain.processors.length >= MAX_PROCESSORS_PER_CHAIN) {
    return {
      ok: false,
      status: 400,
      error: `Maximum sub-processor entries (${MAX_PROCESSORS_PER_CHAIN}) reached for this revocation certificate`,
    };
  }
  const ack: ProcessorRevocationAck = {
    processorId: procId,
    processorName: idx >= 0 ? chain.processors[idx].processorName : name,
    status,
    ackedAtSec: params.nowSec,
    deltaSeconds,
    ackHash,
    verifiedBy: params.verifiedBy,
  };
  if (idx >= 0) chain.processors[idx] = ack;
  else chain.processors.push(ack);
  chain.certificateStatus = recomputeCertificateStatus(chain);
  params.store.persist();
  return { ok: true, chain, ack };
}

export function attachGroth16EpochToRevocationChains(store: FtdpStore, deploymentId: string, epochId: string) {
  const ag = ensureAgenticState(store);
  if (!ag.revocationChains) return;
  let dirty = false;
  for (const chain of Object.values(ag.revocationChains)) {
    if (chain.deploymentId === deploymentId && !chain.groth16EpochId) {
      chain.groth16EpochId = epochId;
      dirty = true;
    }
  }
  if (dirty) store.persist();
}

export function buildDeletionCertificate(store: FtdpStore, revocationProofHash: string) {
  const hash = revocationProofHash.trim().toLowerCase();
  const ag = ensureAgenticState(store);
  const chain =
    ag.revocationChains && Object.hasOwn(ag.revocationChains, hash)
      ? ag.revocationChains[hash]
      : undefined;
  if (!chain) {
    return { ok: false as const, status: 404, error: "Deletion certificate not found for this revocationProofHash" };
  }
  const summaryLines = chain.processors.map((p) =>
    p.status === "acked"
      ? `${p.processorName} acked at T+${p.deltaSeconds ?? 0}s`
      : p.status === "failed"
      ? `${p.processorName} failed ack`
      : `${p.processorName} pending`
  );
  if (chain.groth16EpochId) {
    summaryLines.push(`Groth16 excluded in epoch ${chain.groth16EpochId}`);
  }
  const payload = {
    schema: "ftdp-deletion-certificate.v1" as const,
    revocationProofHash: chain.revocationProofHash,
    deploymentId: chain.deploymentId,
    subjectHash: chain.subjectHash,
    revokedTimestampIso: chain.revokedTimestampIso,
    certificateStatus: chain.certificateStatus,
    groth16EpochId: chain.groth16EpochId,
    processors: chain.processors,
    timeline: summaryLines,
    piiFields: 0 as const,
  };
  const certificateDigest = sha256HexPrefixed(stableJson(payload));
  return {
    ok: true as const,
    certificate: { ...payload, certificateDigest },
  };
}

export function getSuggestedDefaultSubProcessors(): SubProcessorDeclaration[] {
  return DEFAULT_SUB_PROCESSORS;
}

export function computeSyntheticManifestHashForTest(seed: string): string {
  return `0x${crypto.createHash("sha256").update(seed, "utf8").digest("hex")}`;
}
