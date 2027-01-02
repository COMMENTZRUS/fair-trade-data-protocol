import crypto from "crypto";
import { bls12_381 } from "@noble/curves/bls12-381";
import { DefraClient } from "../defraClient";
import { EncryptedPiiEnvelope, PiiEnvelopeCrypto } from "../piiCrypto";
import { FtdpStore } from "../store";
import { ensureAgenticState, pruneAgenticMap } from "./agenticStore";
import { isConsentRevoked, sha256HexPrefixed } from "./forceRevoke";
import { getFtdpGroth16Keypair, proveFtdpEpochGroth16 } from "./groth16Prover";
import { scrubSensitiveText } from "./livingHistory";
import { scanForRawPii } from "./piiGuard";
import { CANONICAL_TOPIC_SLUG_RE } from "./privacyMath";
import {
  computeSchemaHash,
  FtdpConsentReceipt,
  issueConsentReceipt,
  stableJson,
} from "./receipts";
import {
  computeRisc0ReceiptClaim,
  Groth16Proof,
  resolvePinnedImageId,
  verifyGroth16PairingProof,
} from "./risc0Verifier";
import { computeVerifyingKeyDigest, isSolanaAnchorConfigured, publishSolanaEpochAnchor } from "./solanaAnchor";
import { attachGroth16EpochToRevocationChains } from "./postSsl";
import { consumeComplianceReceiptQuota } from "./complianceBilling";
import { resolveConsentDisclosure } from "./regionalConsentText";

const ENV_MAX_COMPLIANCE_CONSENTS = Number(process.env.FTDP_MAX_COMPLIANCE_CONSENTS || "10000000");
export const MAX_COMPLIANCE_CONSENTS =
  Number.isFinite(ENV_MAX_COMPLIANCE_CONSENTS) && ENV_MAX_COMPLIANCE_CONSENTS >= 10_000
    ? Math.floor(ENV_MAX_COMPLIANCE_CONSENTS)
    : 10_000_000;
export const MAX_COMPLIANCE_EPOCHS = 500;

export const VALID_COMPLIANCE_PURPOSES = [
  "marketing_email",
  "transactional_sms",
  "marketing_sms",
  "voice_call",
  "surveys",
  "analytics",
  "ai_training",
  "product_updates",
  "ad_personalization",
  "data_union",
] as const;

export const VALID_JURISDICTIONS = ["GDPR", "CCPA", "TCPA", "EU_AI_ACT", "GLOBAL"] as const;
export const VALID_LEGAL_BASES = ["explicit_opt_in", "contract", "legitimate_interest"] as const;
export const VALID_OPT_IN_METHODS = ["checkbox_form", "banner_accept", "double_opt_in", "api"] as const;
export const VALID_CHANNELS = ["email", "sms", "voice", "web"] as const;

export type CompliancePurpose = (typeof VALID_COMPLIANCE_PURPOSES)[number];
export type ComplianceJurisdiction = (typeof VALID_JURISDICTIONS)[number];
export type ComplianceLegalBasis = (typeof VALID_LEGAL_BASES)[number];
export type ComplianceOptInMethod = (typeof VALID_OPT_IN_METHODS)[number];
export type ComplianceChannel = (typeof VALID_CHANNELS)[number];
export type SmartContactExportFormat =
  | "json"
  | "csv"
  | "hubspot"
  | "klaviyo"
  | "mailchimp"
  | "zapier"
  | "suppression";

const PURPOSE_SET = new Set<string>(VALID_COMPLIANCE_PURPOSES);
const JURISDICTION_SET = new Set<string>(VALID_JURISDICTIONS);
const LEGAL_BASIS_SET = new Set<string>(VALID_LEGAL_BASES);
const OPT_IN_METHOD_SET = new Set<string>(VALID_OPT_IN_METHODS);
const CHANNEL_SET = new Set<string>(VALID_CHANNELS);
const HEX32_RE = /^0x[0-9a-f]{64}$/i;
const HEX32_OPT_PREFIX_RE = /^(?:0x)?[0-9a-f]{64}$/i;
const EMAIL_BASIC_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const E164_PHONE_RE = /^\+[1-9]\d{6,14}$/;
const COMPLIANCE_AAD_SUFFIX = "compliance-contact";
const BLS_FR_ORDER = bls12_381.fields.Fr.ORDER;

function modBlsFr(n: bigint): bigint {
  return ((n % BLS_FR_ORDER) + BLS_FR_ORDER) % BLS_FR_ORDER;
}

/**
 * Shared write-auth gate for compliance opt-in / revocation endpoints (`C4`).
 * Accepts node operator API key, authorized deployment owner/session, or matching
 * per-deployment `x-ftdp-write-token`.
 */
export function verifyComplianceWriteAuth(params: {
  store: FtdpStore;
  deploymentId: string;
  headers: Record<string, string | string[] | undefined>;
  hasValidApiKey: boolean;
  isOwnerOrOperator: boolean;
}): { ok: true } | { ok: false; status: 401 | 403; error: string } {
  if (params.hasValidApiKey || params.isOwnerOrOperator) return { ok: true };
  const rawToken = params.headers["x-ftdp-write-token"];
  const writeToken = typeof rawToken === "string" ? rawToken.trim() : "";
  if (writeToken && params.store.verifyDeploymentWriteToken(params.deploymentId, writeToken)) {
    return { ok: true };
  }
  return {
    ok: false,
    status: writeToken ? 403 : 401,
    error: writeToken
      ? "Invalid x-ftdp-write-token for this deployment"
      : "Authentication required: provide deployment x-ftdp-write-token, owner Bearer JWT, or operator API key",
  };
}

/**
 * Prunes ONLY non-tombstone revoked compliance records when hitting capacity so active
 * compliance records and pre-emptive opt-out tombstones are never silently evicted.
 */
function pruneRevokedComplianceConsents(
  map: Record<string, StoredComplianceConsent>,
  maxEntries: number
): boolean {
  if (Object.keys(map).length < maxEntries) return true;
  const evictable = Object.entries(map)
    .filter(([, rec]) => rec.status === "revoked" && !rec.isTombstone)
    .sort((a, b) => (a[1].revokedAt || a[1].createdAt) - (b[1].revokedAt || b[1].createdAt));
  for (const [k] of evictable) {
    delete map[k];
    if (Object.keys(map).length < maxEntries) return true;
  }
  return false;
}

export interface StoredComplianceConsent {
  consentId: string;
  deploymentId: string;
  subjectHash: string;
  purposes: CompliancePurpose[];
  jurisdiction: ComplianceJurisdiction;
  policyVersion: string;
  policyHash: string;
  listSlug: string;
  legalBasis: ComplianceLegalBasis;
  optInMethod: ComplianceOptInMethod;
  consentTimestampIso: string;
  consentTimestampSec: number;
  consentProofHash: string;
  merkleLeafHash: string;
  snippetVersion: string;
  status: "active" | "revoked";
  channel?: ComplianceChannel;
  quietHoursTimezone?: string;
  reassignedNumberCheckedAt?: string;
  detectedCountry?: string;
  detectedRegion?: string;
  regionSource?: "explicit" | "cdn_header" | "channel_default" | "default";
  consentTextVersion?: string;
  consentTextLanguage?: string;
  consentTextSnapshot?: string;
  consentTextHash?: string;
  statutoryReferences?: string[];
  revokedAt?: number;
  revokedTimestampIso?: string;
  revokedReason?: string;
  revocationProofHash?: string;
  revocationTextVersion?: string;
  revocationTextSnapshot?: string;
  revocationTextHash?: string;
  /** Optional owner-only AES-256-GCM encrypted contact payload (`email`, `name`); permanently deleted on revocation */
  contactEnvelope?: EncryptedPiiEnvelope;
  defraSyncStatus: "synced" | "local-only";
  isTombstone?: boolean;
  createdAt: number;
}

export interface ComplianceAuditEpochStatement {
  schema: "ftdp-compliance-audit-epoch.v1";
  deploymentId: string;
  epochId: string;
  consentMerkleRoot: string;
  revocationMerkleRoot: string;
  activeConsentedCount: number;
  revokedExcludedCount: number;
  jurisdictions: string[];
  purposes: string[];
  piiFields: 0;
  timestamp: number;
}

export interface StoredComplianceEpoch {
  epochId: string;
  deploymentId: string;
  statement: ComplianceAuditEpochStatement;
  /** Sorted leaf hashes committed in `consentMerkleRoot` for public Merkle inclusion checks */
  activeLeafHashes: string[];
  journalDigest: string;
  imageId: string;
  claimDigest: string;
  outputDigest: string;
  splitClaim: [string, string];
  groth16Proof: Groth16Proof;
  groth16PublicInputs: string[];
  proofBytesHex: string;
  proofByteLength: number;
  vkDigest: string;
  receipt: FtdpConsentReceipt;
  arweaveTxId?: string | null;
  arweaveUrl?: string | null;
  revocationArweaveTxId?: string | null;
  revocationArweaveUrl?: string | null;
  solanaTxSignature?: string | null;
  solanaExplorerUrl?: string | null;
  anchorStatus?: "anchored" | "cached" | "unconfigured" | "skipped";
  defraSyncStatus?: "synced" | "local-only";
  createdAt: number;
}

function sha256Pair(leftHex: string, rightHex: string): string {
  return sha256HexPrefixed(`node:${leftHex.toLowerCase()}:${rightHex.toLowerCase()}`);
}

export function computeComplianceMerkleRoot(leafHashes: string[]): string {
  const sorted = Array.from(new Set(leafHashes.map((h) => h.toLowerCase()))).sort();
  if (sorted.length === 0) return sha256HexPrefixed("ftdp:empty-compliance-tree");
  let level = sorted.map((h) => sha256HexPrefixed(`leaf:${h}`));
  while (level.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const a = level[i];
      const b = i + 1 < level.length ? level[i + 1] : a;
      next.push(sha256Pair(a, b));
    }
    level = next;
  }
  return level[0];
}

export function computeComplianceMerkleInclusionProof(
  allLeafHashes: string[],
  targetLeafHash: string
): { included: boolean; root: string; proof: Array<{ sibling: string; position: "left" | "right" }> } {
  const sorted = Array.from(new Set(allLeafHashes.map((h) => h.toLowerCase()))).sort();
  const target = targetLeafHash.toLowerCase();
  let idx = sorted.indexOf(target);
  const root = computeComplianceMerkleRoot(sorted);
  if (idx === -1) return { included: false, root, proof: [] };

  let level = sorted.map((h) => sha256HexPrefixed(`leaf:${h}`));
  const proof: Array<{ sibling: string; position: "left" | "right" }> = [];
  while (level.length > 1) {
    const isRight = idx % 2 === 1;
    const siblingIdx = isRight ? idx - 1 : idx + 1 < level.length ? idx + 1 : idx;
    proof.push({ sibling: level[siblingIdx], position: isRight ? "left" : "right" });
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const a = level[i];
      const b = i + 1 < level.length ? level[i + 1] : a;
      next.push(sha256Pair(a, b));
    }
    level = next;
    idx = Math.floor(idx / 2);
  }
  return { included: true, root, proof };
}

function escapeCsvCell(value: unknown): string {
  const raw = String(value ?? "");
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

export function normalizeE164Phone(raw: string): string | null {
  const cleaned = raw.trim().replace(/[\s().-]+/g, "");
  if (!cleaned) return null;
  const candidate = cleaned.startsWith("+") ? cleaned : /^\d{10}$/.test(cleaned) ? `+1${cleaned}` : `+${cleaned}`;
  return E164_PHONE_RE.test(candidate) ? candidate : null;
}

export function formatCompliancePhoneHash(deploymentId: string, e164Phone: string): string {
  return sha256HexPrefixed(`${deploymentId}:phone:${e164Phone.trim()}`);
}

function formatComplianceContactHash(deploymentId: string, identifier: string): string {
  return sha256HexPrefixed(`${deploymentId}:contact:${identifier.trim().toLowerCase()}`);
}

function sanitizePurposeList(raw: unknown): CompliancePurpose[] {
  if (!Array.isArray(raw) || raw.length === 0) return ["marketing_email"];
  const picked = Array.from(
    new Set(
      raw
        .map((v) => String(v || "").trim().toLowerCase())
        .filter((v) => PURPOSE_SET.has(v))
    )
  ).sort() as CompliancePurpose[];
  return picked;
}

function isConsentEffectivelyRevoked(store: FtdpStore, c: StoredComplianceConsent): boolean {
  if (c.status === "revoked") return true;
  return isConsentRevoked(store, { uidHash: c.subjectHash });
}

function computeProofHashForOptIn(params: {
  deploymentId: string;
  subjectHash: string;
  purposes: string[];
  policyVersion: string;
  policyHash: string;
  jurisdiction: string;
  consentTimestampIso: string;
}): string {
  const sorted = [...params.purposes].sort();
  return sha256HexPrefixed(
    `ftdp:compliance-optin:v1|${params.deploymentId}|${params.subjectHash}|${sorted.join(",")}|${params.policyVersion}|${params.policyHash}|${params.jurisdiction}|${params.consentTimestampIso}`
  );
}

export async function recordComplianceOptIn(params: {
  store: FtdpStore;
  piiCrypto: PiiEnvelopeCrypto;
  defraClient?: DefraClient;
  rawBody: unknown;
  headers?: Record<string, string | string[] | undefined>;
  nowSec: number;
  apiBaseUrl: string;
}): Promise<
  | {
      ok: true;
      status: 201;
      consent: Omit<StoredComplianceConsent, "contactEnvelope">;
      verifyUrl: string;
    }
  | { ok: false; status: number; error: string }
> {
  const { store, piiCrypto, defraClient, rawBody, nowSec, apiBaseUrl } = params;
  const obj = rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
    ? (rawBody as Record<string, unknown>)
    : {};

  const deploymentId = typeof obj.deploymentId === "string" ? obj.deploymentId.trim() : "";
  if (!deploymentId || !Object.hasOwn(store.state.deployments, deploymentId)) {
    return { ok: false, status: 404, error: "Deployment not found" };
  }

  const subjectHash = typeof obj.subjectHash === "string" ? obj.subjectHash.trim().toLowerCase() : "";
  if (!HEX32_RE.test(subjectHash)) {
    return { ok: false, status: 400, error: "subjectHash must be a 0x-prefixed 64-hex SHA-256 digest" };
  }

  const purposes = sanitizePurposeList(obj.purposes);
  if (purposes.length === 0) {
    return {
      ok: false,
      status: 400,
      error: `purposes must include at least one valid value: ${VALID_COMPLIANCE_PURPOSES.join(", ")}`,
    };
  }

  const rawChannelPre = typeof obj.channel === "string" ? obj.channel.trim().toLowerCase() : "";
  const disclosure = resolveConsentDisclosure({
    explicitJurisdiction: typeof obj.jurisdiction === "string" ? obj.jurisdiction : undefined,
    headers: params.headers,
    channel: rawChannelPre,
    purposes,
    customOptInText: typeof obj.consentTextSnapshot === "string" ? obj.consentTextSnapshot : undefined,
    customTextVersion: typeof obj.consentTextVersion === "string" ? obj.consentTextVersion : undefined,
  });
  if (!disclosure.ok) return disclosure;
  const jurisdiction: ComplianceJurisdiction = disclosure.jurisdiction;

  const policyVersionRaw = typeof obj.policyVersion === "string" ? obj.policyVersion.trim() : "2026-04";
  const piiPolicyHit = scanForRawPii({ label: policyVersionRaw }, "complianceOptIn.policyVersion");
  if (piiPolicyHit) {
    return { ok: false, status: 400, error: `pii_forbidden: ${piiPolicyHit.reason} in policyVersion` };
  }
  const policyVersion = scrubSensitiveText(policyVersionRaw, 32) || "2026-04";

  const listSlugRaw = typeof obj.listSlug === "string" ? obj.listSlug.trim().toLowerCase() : "default-contacts";
  if (!CANONICAL_TOPIC_SLUG_RE.test(listSlugRaw)) {
    return { ok: false, status: 400, error: "listSlug must be a lowercase alphanumeric slug (e.g. newsletter-eu)" };
  }
  const listSlug = listSlugRaw;

  const legalRaw = typeof obj.legalBasis === "string" ? obj.legalBasis.trim().toLowerCase() : "explicit_opt_in";
  const legalBasis: ComplianceLegalBasis = LEGAL_BASIS_SET.has(legalRaw)
    ? (legalRaw as ComplianceLegalBasis)
    : "explicit_opt_in";

  const methodRaw = typeof obj.optInMethod === "string" ? obj.optInMethod.trim().toLowerCase() : "api";
  const optInMethod: ComplianceOptInMethod = OPT_IN_METHOD_SET.has(methodRaw)
    ? (methodRaw as ComplianceOptInMethod)
    : "api";

  const policyHashRaw = typeof obj.policyHash === "string" ? obj.policyHash.trim().toLowerCase() : "";
  const policyHash = HEX32_RE.test(policyHashRaw)
    ? policyHashRaw
    : sha256HexPrefixed(`ftdp:policy:${deploymentId}:${policyVersion}`);

  const suppliedIso =
    typeof obj.consentTimestampIso === "string" && !Number.isNaN(Date.parse(obj.consentTimestampIso))
      ? new Date(Date.parse(obj.consentTimestampIso)).toISOString()
      : new Date(nowSec * 1000).toISOString();
  const tsMs = Date.parse(suppliedIso);
  // Reject future-dated or wildly stale timestamps (>5m ahead or >5y old)
  const clampedIso =
    tsMs > nowSec * 1000 + 5 * 60_000 || tsMs < nowSec * 1000 - 5 * 365 * 86_400_000
      ? new Date(nowSec * 1000).toISOString()
      : suppliedIso;
  const consentTimestampSec = Math.floor(Date.parse(clampedIso) / 1000);

  const canonicalProofHash = computeProofHashForOptIn({
    deploymentId,
    subjectHash,
    purposes,
    policyVersion,
    policyHash,
    jurisdiction,
    consentTimestampIso: clampedIso,
  });

  // Never allow client to supply a mismatched proof hash for a different statement
  const clientProofHash = typeof obj.consentProofHash === "string" ? obj.consentProofHash.trim().toLowerCase() : "";
  if (clientProofHash && HEX32_RE.test(clientProofHash) && clientProofHash !== canonicalProofHash) {
    return { ok: false, status: 400, error: "consentProofHash does not match canonical opt-in statement digest" };
  }

  // Optional owner-only contact payload encrypted into AES-256-GCM envelope
  // Note: encrypted contactEnvelope stays inline for schema compatibility; bound by deploymentId + uidHash AAD.
  // Production operators migrating to isolated vault storage should back up ftdp-state.json with 0o600 permissions.
  let contactEnvelope: EncryptedPiiEnvelope | undefined;
  if (obj.contactPayload && typeof obj.contactPayload === "object" && !Array.isArray(obj.contactPayload)) {
    const cp = obj.contactPayload as Record<string, unknown>;
    const cleanContact: Record<string, string> = {};
    if (typeof cp.email === "string" && cp.email.trim()) {
      const em = cp.email.trim().toLowerCase();
      if (!EMAIL_BASIC_RE.test(em) || em.length > 160) {
        return { ok: false, status: 400, error: "Invalid contactPayload.email format" };
      }
      const expectedSubjectHash = formatComplianceContactHash(deploymentId, em);
      if (expectedSubjectHash.toLowerCase() !== subjectHash) {
        return {
          ok: false,
          status: 400,
          error: "contactPayload.email does not hash to subjectHash for this deployment",
        };
      }
      cleanContact.email = em;
    }
    if (typeof cp.name === "string" && cp.name.trim()) {
      cleanContact.name = scrubSensitiveText(cp.name.trim(), 80);
    }
    if (typeof cp.phone === "string" && cp.phone.trim()) {
      const e164 = normalizeE164Phone(cp.phone);
      if (!e164) {
        return { ok: false, status: 400, error: "Invalid contactPayload.phone format (expected E.164 e.g. +14155550199)" };
      }
      const expectedPhoneHash = formatCompliancePhoneHash(deploymentId, e164);
      if (!cleanContact.email) {
        if (expectedPhoneHash.toLowerCase() !== subjectHash) {
          return {
            ok: false,
            status: 400,
            error: "contactPayload.phone does not hash to subjectHash for this deployment",
          };
        }
      } else if (expectedPhoneHash.toLowerCase() !== subjectHash && cp.allowSecondaryPhone !== true) {
        // Require explicit opt-in flag when storing a secondary phone that does not derive subjectHash
        return {
          ok: false,
          status: 400,
          error: "contactPayload.phone does not hash to subjectHash (pass allowSecondaryPhone: true to bind phone alongside email)",
        };
      }
      cleanContact.phone = e164;
    }
    if (Object.keys(cleanContact).length > 0) {
      contactEnvelope = piiCrypto.encrypt(deploymentId, cleanContact, COMPLIANCE_AAD_SUFFIX, {
        uidHash: subjectHash,
      });
    }
  }

  const merkleLeafHash = sha256HexPrefixed(
    stableJson({
      deploymentId,
      subjectHash,
      purposes,
      policyVersion,
      policyHash,
      jurisdiction,
      consentTimestampIso: clampedIso,
      consentProofHash: canonicalProofHash,
    })
  );

  // Guard public consent metadata with zero-PII scanner
  const publicScan = scanForRawPii(
    {
      deploymentId,
      subjectHash,
      purposes,
      jurisdiction,
      policyVersion,
      policyHash,
      listSlug,
      legalBasis,
      optInMethod,
      consentTimestampIso: clampedIso,
      consentProofHash: canonicalProofHash,
      merkleLeafHash,
    },
    "complianceOptIn"
  );
  if (publicScan) {
    return { ok: false, status: 400, error: `pii_forbidden: ${publicScan.reason} in ${publicScan.field}` };
  }

  const rawTz = typeof obj.quietHoursTimezone === "string" ? obj.quietHoursTimezone.trim() : "";
  let quietHoursTimezone: string | undefined;
  if (rawTz) {
    if (!/^[A-Za-z0-9_+\-/]{1,48}$/.test(rawTz) || getLocalHourForTimezone(nowSec, rawTz) === null) {
      return { ok: false, status: 400, error: "Invalid quietHoursTimezone (expected valid IANA timezone e.g. America/New_York)" };
    }
    quietHoursTimezone = rawTz;
  }

  const ag = ensureAgenticState(store);
  if (store.usesSqlComplianceConsents()) {
    const activeCount = await store.countActiveComplianceConsentsAsync();
    if (activeCount >= MAX_COMPLIANCE_CONSENTS) {
      return {
        ok: false,
        status: 429,
        error: "Compliance consent registry capacity reached; archive old revoked records before adding new consents",
      };
    }
  } else {
    if (!ag.complianceConsents) ag.complianceConsents = {};
    if (!pruneRevokedComplianceConsents(ag.complianceConsents, MAX_COMPLIANCE_CONSENTS)) {
      return {
        ok: false,
        status: 429,
        error: "Compliance consent registry capacity reached; archive old revoked records before adding new consents",
      };
    }
  }
  const quota = consumeComplianceReceiptQuota(store, deploymentId, nowSec);
  if (!quota.ok) {
    return { ok: false, status: quota.status, error: quota.message };
  }

  let defraSyncStatus: "synced" | "local-only" = "local-only";
  if (defraClient) {
    try {
      await defraClient.upsertConsentState({
        deploymentId,
        uidHash: subjectHash,
        flags: String(purposes.length),
        updatedAt: nowSec,
      });
      defraSyncStatus = "synced";
    } catch {
      defraSyncStatus = "local-only";
    }
  }

  const consentId = `cns_${crypto.randomBytes(8).toString("hex")}`;
  const snippetVersion = typeof obj.snippetVersion === "string" ? scrubSensitiveText(obj.snippetVersion, 16) : "1.7.0";
  const rawChannel = typeof obj.channel === "string" ? obj.channel.trim().toLowerCase() : "";
  const channel: ComplianceChannel | undefined = CHANNEL_SET.has(rawChannel)
    ? (rawChannel as ComplianceChannel)
    : undefined;
  const reassignedNumberCheckedAt =
    typeof obj.reassignedNumberCheckedAt === "string" && !Number.isNaN(Date.parse(obj.reassignedNumberCheckedAt))
      ? new Date(Date.parse(obj.reassignedNumberCheckedAt)).toISOString()
      : undefined;
  const record: StoredComplianceConsent = {
    consentId,
    deploymentId,
    subjectHash,
    purposes,
    jurisdiction,
    policyVersion,
    policyHash,
    listSlug,
    legalBasis,
    optInMethod,
    consentTimestampIso: clampedIso,
    consentTimestampSec,
    consentProofHash: canonicalProofHash,
    merkleLeafHash,
    snippetVersion,
    status: "active",
    ...(channel ? { channel } : {}),
    ...(quietHoursTimezone ? { quietHoursTimezone } : {}),
    ...(reassignedNumberCheckedAt ? { reassignedNumberCheckedAt } : {}),
    ...(disclosure.detectedCountry ? { detectedCountry: disclosure.detectedCountry } : {}),
    ...(disclosure.detectedRegion ? { detectedRegion: disclosure.detectedRegion } : {}),
    regionSource: disclosure.regionSource,
    consentTextVersion: disclosure.version,
    consentTextLanguage: disclosure.language,
    consentTextSnapshot: disclosure.optInText,
    consentTextHash: disclosure.optInTextHash,
    statutoryReferences: disclosure.statutoryReferences,
    contactEnvelope,
    defraSyncStatus,
    createdAt: nowSec,
  };

  await store.upsertComplianceConsentAsync(record);
  store.persist();

  const { contactEnvelope: _hidden, ...safe } = record;
  const cleanApi = apiBaseUrl.replace(/\/+$/, "");
  return {
    ok: true,
    status: 201,
    consent: safe,
    verifyUrl: `${cleanApi}/v1/compliance/proofs/${canonicalProofHash}/verify`,
  };
}

export function recordComplianceRevocation(params: {
  store: FtdpStore;
  rawBody: unknown;
  headers?: Record<string, string | string[] | undefined>;
  nowSec: number;
}):
  | {
      ok: true;
      status: 200;
      deploymentId: string;
      subjectHash: string;
      jurisdiction: ComplianceJurisdiction;
      revocationRecorded: true;
      revocationProofHash: string;
      revokedTimestampIso: string;
      revocationTextVersion: string;
      revocationTextSnapshot: string;
      revocationTextHash: string;
      statutoryReferences: string[];
    }
  | { ok: false; status: number; error: string } {
  const { store, rawBody, nowSec } = params;
  const obj = rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
    ? (rawBody as Record<string, unknown>)
    : {};

  const deploymentId = typeof obj.deploymentId === "string" ? obj.deploymentId.trim() : "";
  if (!deploymentId || !Object.hasOwn(store.state.deployments, deploymentId)) {
    return { ok: false, status: 404, error: "Deployment not found" };
  }

  let subjectHash = typeof obj.subjectHash === "string" ? obj.subjectHash.trim().toLowerCase() : "";
  // Convenience: if caller sends raw email or phone directly to API, hash immediately and discard raw value
  if (!HEX32_RE.test(subjectHash) && typeof obj.email === "string" && EMAIL_BASIC_RE.test(obj.email.trim())) {
    subjectHash = formatComplianceContactHash(deploymentId, obj.email);
  }
  if (!HEX32_RE.test(subjectHash) && typeof obj.phone === "string" && obj.phone.trim()) {
    const e164 = normalizeE164Phone(obj.phone);
    if (e164) subjectHash = formatCompliancePhoneHash(deploymentId, e164);
  }
  if (!HEX32_RE.test(subjectHash)) {
    return { ok: false, status: 400, error: "subjectHash (0x + 64 hex), valid email, or E.164 phone is required" };
  }

  const rawChannelPre = typeof obj.channel === "string" ? obj.channel.trim().toLowerCase() : "";
  const revDisclosure = resolveConsentDisclosure({
    explicitJurisdiction: typeof obj.jurisdiction === "string" ? obj.jurisdiction : undefined,
    headers: params.headers,
    channel: rawChannelPre,
    customOptOutText: typeof obj.revocationTextSnapshot === "string" ? obj.revocationTextSnapshot : undefined,
    customTextVersion: typeof obj.revocationTextVersion === "string" ? obj.revocationTextVersion : undefined,
  });
  if (!revDisclosure.ok) return revDisclosure;
  const jurisdiction: ComplianceJurisdiction = revDisclosure.jurisdiction;
  const reason = scrubSensitiveText(typeof obj.reason === "string" ? obj.reason : "user_opt_out", 120) || "user_opt_out";
  const revokedTimestampIso = new Date(nowSec * 1000).toISOString();
  const revocationProofHash = sha256HexPrefixed(
    `ftdp:compliance-revoke:v1|${deploymentId}|${subjectHash}|${jurisdiction}|${revokedTimestampIso}|${revDisclosure.optOutTextHash}`
  );

  const existingMatches = store.listComplianceConsentsByDeploymentAndSubject(deploymentId, subjectHash);
  const { modified, tombstone, response } = computeComplianceRevocation({
    deploymentId,
    subjectHash,
    jurisdiction,
    reason,
    revokedTimestampIso,
    revocationProofHash,
    revDisclosure,
    nowSec,
    matches: existingMatches,
  });
  for (const c of modified) {
    store.upsertComplianceConsent(c);
  }
  if (tombstone) {
    if (!store.usesSqlComplianceConsents()) {
      const ag = ensureAgenticState(store);
      if (!ag.complianceConsents) ag.complianceConsents = {};
      if (!pruneRevokedComplianceConsents(ag.complianceConsents, MAX_COMPLIANCE_CONSENTS)) {
        return {
          ok: false,
          status: 429,
          error: "Compliance consent registry capacity reached",
        };
      }
    }
    store.upsertComplianceConsent(tombstone);
  }
  if (!store.usesSqlComplianceConsents()) {
    store.persist();
  }
  // Return uniform response (no erasedEnvelopes / revokedCount membership oracle!)
  return response;
}

function computeComplianceRevocation(params: {
  deploymentId: string;
  subjectHash: string;
  jurisdiction: ComplianceJurisdiction;
  reason: string;
  revokedTimestampIso: string;
  revocationProofHash: string;
  revDisclosure: {
    version: string;
    optOutText: string;
    optOutTextHash: string;
    statutoryReferences: string[];
  };
  nowSec: number;
  matches: StoredComplianceConsent[];
}) {
  const {
    deploymentId,
    subjectHash,
    jurisdiction,
    reason,
    revokedTimestampIso,
    revocationProofHash,
    revDisclosure,
    nowSec,
    matches,
  } = params;
  let matchedCount = 0;
  let newlyRevokedCount = 0;
  let existingRevoked: StoredComplianceConsent | null = null;
  const modified: StoredComplianceConsent[] = [];

  for (const c of matches) {
    if (c.deploymentId !== deploymentId || c.subjectHash.toLowerCase() !== subjectHash) continue;
    matchedCount += 1;
    let dirty = false;
    if (c.contactEnvelope) {
      delete c.contactEnvelope; // GDPR Art. 17 cryptographic erasure
      dirty = true;
    }
    if (c.status === "revoked" && c.revocationProofHash && c.revokedTimestampIso) {
      if (!existingRevoked || (c.revokedAt || 0) < (existingRevoked.revokedAt || Number.MAX_SAFE_INTEGER)) {
        existingRevoked = c;
      }
      if (dirty) modified.push(c);
      continue; // Idempotent: preserve original revocation timestamp + hash pair
    }
    c.status = "revoked";
    c.revokedAt = nowSec;
    c.revokedTimestampIso = revokedTimestampIso;
    c.revokedReason = reason;
    c.revocationProofHash = revocationProofHash;
    c.revocationTextVersion = revDisclosure.version;
    c.revocationTextSnapshot = revDisclosure.optOutText;
    c.revocationTextHash = revDisclosure.optOutTextHash;
    newlyRevokedCount += 1;
    modified.push(c);
  }

  let effectiveJurisdiction = jurisdiction;
  let effectiveProofHash = revocationProofHash;
  let effectiveTimestampIso = revokedTimestampIso;
  let effectiveTextVersion = revDisclosure.version;
  let effectiveTextSnapshot = revDisclosure.optOutText;
  let effectiveTextHash = revDisclosure.optOutTextHash;
  let effectiveStatutoryRefs = revDisclosure.statutoryReferences;

  // Repeat revocation with no newly revoked active record is strictly idempotent (keeps timestamp + hash consistent)
  if (matchedCount > 0 && newlyRevokedCount === 0 && existingRevoked) {
    effectiveJurisdiction = existingRevoked.jurisdiction;
    effectiveProofHash = existingRevoked.revocationProofHash!;
    effectiveTimestampIso = existingRevoked.revokedTimestampIso!;
    effectiveTextVersion = existingRevoked.revocationTextVersion || revDisclosure.version;
    effectiveTextSnapshot = existingRevoked.revocationTextSnapshot || revDisclosure.optOutText;
    effectiveTextHash = existingRevoked.revocationTextHash || revDisclosure.optOutTextHash;
    effectiveStatutoryRefs = existingRevoked.statutoryReferences || revDisclosure.statutoryReferences;
  }

  let tombstone: StoredComplianceConsent | null = null;
  // Insert zero-PII tombstone revocation if subject had no prior opt-in record (pre-emptive opt-out / Do-Not-Sell)
  if (matchedCount === 0) {
    const tombId = `rev_${crypto.randomBytes(8).toString("hex")}`;
    tombstone = {
      consentId: tombId,
      deploymentId,
      subjectHash,
      purposes: [],
      jurisdiction,
      policyVersion: "revocation-tombstone",
      policyHash: sha256HexPrefixed(`ftdp:tombstone:${deploymentId}`),
      listSlug: "revocations",
      legalBasis: "explicit_opt_in",
      optInMethod: "api",
      consentTimestampIso: revokedTimestampIso,
      consentTimestampSec: nowSec,
      consentProofHash: revocationProofHash,
      merkleLeafHash: sha256HexPrefixed(`tomb:${deploymentId}:${subjectHash}:${revokedTimestampIso}`),
      snippetVersion: "1.7.0",
      status: "revoked",
      revokedAt: nowSec,
      revokedTimestampIso,
      revokedReason: reason,
      revocationProofHash,
      revocationTextVersion: revDisclosure.version,
      revocationTextSnapshot: revDisclosure.optOutText,
      revocationTextHash: revDisclosure.optOutTextHash,
      statutoryReferences: revDisclosure.statutoryReferences,
      defraSyncStatus: "local-only",
      isTombstone: true,
      createdAt: nowSec,
    };
  }

  return {
    modified,
    tombstone,
    response: {
      ok: true as const,
      status: 200 as const,
      deploymentId,
      subjectHash,
      jurisdiction: effectiveJurisdiction,
      revocationRecorded: true as const,
      revocationProofHash: effectiveProofHash,
      revokedTimestampIso: effectiveTimestampIso,
      revocationTextVersion: effectiveTextVersion,
      revocationTextSnapshot: effectiveTextSnapshot,
      revocationTextHash: effectiveTextHash,
      statutoryReferences: effectiveStatutoryRefs,
    },
  };
}

export async function recordComplianceRevocationAsync(params: {
  store: FtdpStore;
  rawBody: unknown;
  headers?: Record<string, string | string[] | undefined>;
  nowSec: number;
}): Promise<ReturnType<typeof recordComplianceRevocation>> {
  const { store, rawBody, nowSec } = params;
  const obj = rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
    ? (rawBody as Record<string, unknown>)
    : {};
  const deploymentId = typeof obj.deploymentId === "string" ? obj.deploymentId.trim() : "";
  if (!deploymentId || !Object.hasOwn(store.state.deployments, deploymentId)) {
    return { ok: false, status: 404, error: "Deployment not found" };
  }
  let subjectHash = typeof obj.subjectHash === "string" ? obj.subjectHash.trim().toLowerCase() : "";
  if (!HEX32_RE.test(subjectHash) && typeof obj.email === "string" && EMAIL_BASIC_RE.test(obj.email.trim())) {
    subjectHash = formatComplianceContactHash(deploymentId, obj.email);
  }
  if (!HEX32_RE.test(subjectHash) && typeof obj.phone === "string" && obj.phone.trim()) {
    const e164 = normalizeE164Phone(obj.phone);
    if (e164) subjectHash = formatCompliancePhoneHash(deploymentId, e164);
  }
  if (!HEX32_RE.test(subjectHash)) {
    return { ok: false, status: 400, error: "subjectHash (0x + 64 hex), valid email, or E.164 phone is required" };
  }
  const rawChannelPre = typeof obj.channel === "string" ? obj.channel.trim().toLowerCase() : "";
  const revDisclosure = resolveConsentDisclosure({
    explicitJurisdiction: typeof obj.jurisdiction === "string" ? obj.jurisdiction : undefined,
    headers: params.headers,
    channel: rawChannelPre,
    customOptOutText: typeof obj.revocationTextSnapshot === "string" ? obj.revocationTextSnapshot : undefined,
    customTextVersion: typeof obj.revocationTextVersion === "string" ? obj.revocationTextVersion : undefined,
  });
  if (!revDisclosure.ok) return revDisclosure;
  const jurisdiction: ComplianceJurisdiction = revDisclosure.jurisdiction;
  const reason = scrubSensitiveText(typeof obj.reason === "string" ? obj.reason : "user_opt_out", 120) || "user_opt_out";
  const revokedTimestampIso = new Date(nowSec * 1000).toISOString();
  const revocationProofHash = sha256HexPrefixed(
    `ftdp:compliance-revoke:v1|${deploymentId}|${subjectHash}|${jurisdiction}|${revokedTimestampIso}|${revDisclosure.optOutTextHash}`
  );
  const existingMatches = await store.listComplianceConsentsByDeploymentAndSubjectAsync(deploymentId, subjectHash);
  const { modified, tombstone, response } = computeComplianceRevocation({
    deploymentId,
    subjectHash,
    jurisdiction,
    reason,
    revokedTimestampIso,
    revocationProofHash,
    revDisclosure,
    nowSec,
    matches: existingMatches,
  });
  for (const c of modified) {
    await store.upsertComplianceConsentAsync(c);
  }
  if (tombstone) {
    if (!store.usesSqlComplianceConsents()) {
      const ag = ensureAgenticState(store);
      if (!ag.complianceConsents) ag.complianceConsents = {};
      if (!pruneRevokedComplianceConsents(ag.complianceConsents, MAX_COMPLIANCE_CONSENTS)) {
        return { ok: false, status: 429, error: "Compliance consent registry capacity reached" };
      }
    }
    await store.upsertComplianceConsentAsync(tombstone);
  }
  if (!store.usesSqlComplianceConsents()) {
    store.persist();
  }
  return response;
}

function getDeploymentConsentRecords(store: FtdpStore, deploymentId: string): StoredComplianceConsent[] {
  return store.listComplianceConsentsByDeployment(deploymentId);
}

async function getDeploymentConsentRecordsAsync(
  store: FtdpStore,
  deploymentId: string
): Promise<StoredComplianceConsent[]> {
  return store.listComplianceConsentsByDeploymentAsync(deploymentId);
}

function getLatestEpochForDeployment(store: FtdpStore, deploymentId: string): StoredComplianceEpoch | null {
  const ag = ensureAgenticState(store);
  const matching = Object.values(ag.complianceEpochs || {})
    .filter((e) => e.deploymentId === deploymentId)
    .sort((a, b) => b.createdAt - a.createdAt);
  return matching[0] || null;
}

export function getComplianceDeploymentOverview(
  store: FtdpStore,
  deploymentId: string,
  apiBaseUrl: string,
  preloadedRecords?: StoredComplianceConsent[]
) {
  const all = preloadedRecords ?? getDeploymentConsentRecords(store, deploymentId);
  const active = all.filter((c) => !c.isTombstone && !isConsentEffectivelyRevoked(store, c));
  const revoked = all.filter((c) => isConsentEffectivelyRevoked(store, c));

  const listMap = new Map<string, { listSlug: string; activeCount: number; revokedCount: number }>();
  const byJurisdiction: Record<string, number> = {};
  const byPurpose: Record<string, number> = {};

  for (const c of all) {
    if (c.isTombstone) continue;
    const isRev = isConsentEffectivelyRevoked(store, c);
    const cur = listMap.get(c.listSlug) || { listSlug: c.listSlug, activeCount: 0, revokedCount: 0 };
    if (isRev) cur.revokedCount += 1;
    else cur.activeCount += 1;
    listMap.set(c.listSlug, cur);
    if (!isRev) {
      const curJur = Object.hasOwn(byJurisdiction, c.jurisdiction) ? byJurisdiction[c.jurisdiction] : 0;
      byJurisdiction[c.jurisdiction] = curJur + 1;
      for (const p of c.purposes) {
        const curPur = Object.hasOwn(byPurpose, p) ? byPurpose[p] : 0;
        byPurpose[p] = curPur + 1;
      }
    }
  }

  const ag = ensureAgenticState(store);
  const epochs = Object.values(ag.complianceEpochs || {})
    .filter((e) => e.deploymentId === deploymentId)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 10)
    .map((e) => ({
      epochId: e.epochId,
      consentMerkleRoot: e.statement.consentMerkleRoot,
      revocationMerkleRoot: e.statement.revocationMerkleRoot,
      activeConsentedCount: e.statement.activeConsentedCount,
      revokedExcludedCount: e.statement.revokedExcludedCount,
      proofByteLength: e.proofByteLength,
      claimDigest: e.claimDigest,
      vkDigest: e.vkDigest,
      receiptId: e.receipt.receiptId,
      arweaveUrl: e.arweaveUrl || null,
      revocationArweaveUrl: e.revocationArweaveUrl || null,
      solanaExplorerUrl: e.solanaExplorerUrl || null,
      anchorStatus: e.anchorStatus || "unconfigured",
      defraSyncStatus: e.defraSyncStatus || "local-only",
      verifyUrl: `${apiBaseUrl.replace(/\/+$/, "")}/v1/compliance/epochs/${e.epochId}/verify`,
      createdAt: e.createdAt,
    }));

  const consentMerkleRoot = computeComplianceMerkleRoot(active.map((c) => c.merkleLeafHash));
  const revocationMerkleRoot = computeComplianceMerkleRoot(revoked.map((c) => c.subjectHash));

  return {
    deploymentId,
    totals: {
      totalConsents: all.filter((c) => !c.isTombstone).length,
      activeConsents: active.length,
      revokedConsents: revoked.length,
      erasedEnvelopes: revoked.filter((c) => !c.contactEnvelope).length,
    },
    consentMerkleRoot,
    revocationMerkleRoot,
    smartContactLists: Array.from(listMap.values()).sort((a, b) => b.activeCount - a.activeCount),
    byJurisdiction,
    byPurpose,
    readiness: {
      gdprReady: true,
      ccpaReady: true,
      euAiActReady: epochs.length > 0,
      zeroPiiPublicProofs: true,
    },
    epochs,
  };
}

export function exportSmartContactList(params: {
  store: FtdpStore;
  piiCrypto: PiiEnvelopeCrypto;
  deploymentId: string;
  listSlug?: string;
  purpose?: string;
  jurisdiction?: string;
  format?: SmartContactExportFormat;
  apiBaseUrl: string;
  preloadedRecords?: StoredComplianceConsent[];
}) {
  const { store, piiCrypto, deploymentId, listSlug, purpose, jurisdiction, format = "json", apiBaseUrl, preloadedRecords } = params;
  const cleanApi = apiBaseUrl.replace(/\/+$/, "");
  const all = preloadedRecords ?? getDeploymentConsentRecords(store, deploymentId);
  const latestEpoch = getLatestEpochForDeployment(store, deploymentId);

  const filterList = (listSlug || "").trim().toLowerCase();
  const filterPurpose = (purpose || "").trim().toLowerCase();
  const filterJur = (jurisdiction || "").trim().toUpperCase();

  let excludedRevokedCount = 0;
  const contacts: Array<Record<string, unknown>> = [];

  for (const c of all) {
    if (c.isTombstone) {
      excludedRevokedCount += 1;
      continue;
    }
    if (isConsentEffectivelyRevoked(store, c)) {
      excludedRevokedCount += 1;
      continue;
    }
    if (filterList && c.listSlug !== filterList) continue;
    if (filterPurpose && !c.purposes.includes(filterPurpose as CompliancePurpose)) continue;
    if (filterJur && c.jurisdiction !== filterJur) continue;

    let email: string | undefined;
    let name: string | undefined;
    let phone: string | undefined;
    if (c.contactEnvelope) {
      try {
        const dec = piiCrypto.decrypt(
          deploymentId,
          c.contactEnvelope.piiCiphertext,
          c.contactEnvelope.kmsKeyVersion,
          COMPLIANCE_AAD_SUFFIX,
          { uidHash: c.subjectHash }
        );
        if (typeof dec.email === "string") email = dec.email;
        if (typeof dec.name === "string") name = dec.name;
        if (typeof dec.phone === "string") phone = dec.phone;
      } catch {
        // Key mismatch leaves email omitted rather than failing export
      }
    }

    contacts.push({
      consentId: c.consentId,
      subjectHash: c.subjectHash,
      ...(email ? { email } : {}),
      ...(name ? { name } : {}),
      ...(phone ? { phone } : {}),
      listSlug: c.listSlug,
      purposes: c.purposes,
      jurisdiction: c.jurisdiction,
      legalBasis: c.legalBasis,
      policyVersion: c.policyVersion,
      policyHash: c.policyHash,
      consentTimestampIso: c.consentTimestampIso,
      consentProofHash: c.consentProofHash,
      merkleLeafHash: c.merkleLeafHash,
      latestEpochId: latestEpoch?.epochId || null,
      consentMerkleRoot: latestEpoch?.statement.consentMerkleRoot || null,
      groth16Verified: Boolean(latestEpoch),
      verifyUrl: `${cleanApi}/v1/compliance/proofs/${c.consentProofHash}/verify`,
    });
  }

  if (format === "csv") {
    const header = [
      "email",
      "name",
      "subjectHash",
      "listSlug",
      "purposes",
      "jurisdiction",
      "legalBasis",
      "policyVersion",
      "consentTimestampIso",
      "consentProofHash",
      "verifyUrl",
    ].join(",");
    const lines = contacts.map((row) =>
      [
        escapeCsvCell(row.email || ""),
        escapeCsvCell(row.name || ""),
        escapeCsvCell(row.subjectHash),
        escapeCsvCell(row.listSlug),
        escapeCsvCell(Array.isArray(row.purposes) ? row.purposes.join("|") : ""),
        escapeCsvCell(row.jurisdiction),
        escapeCsvCell(row.legalBasis),
        escapeCsvCell(row.policyVersion),
        escapeCsvCell(row.consentTimestampIso),
        escapeCsvCell(row.consentProofHash),
        escapeCsvCell(row.verifyUrl),
      ].join(",")
    );
    return { format: "csv" as const, body: [header, ...lines].join("\n"), count: contacts.length, excludedRevokedCount };
  }

  if (format === "hubspot") {
    return {
      format: "hubspot" as const,
      deploymentId,
      autoCompliant: true,
      excludedRevokedCount,
      inputs: contacts.map((c) => ({
        properties: {
          email: c.email || "",
          firstname: c.name || "",
          ftdp_subject_hash: c.subjectHash,
          ftdp_consent_timestamp: c.consentTimestampIso,
          ftdp_consent_proof_hash: c.consentProofHash,
          ftdp_policy_version: c.policyVersion,
          ftdp_jurisdiction: c.jurisdiction,
          ftdp_verify_url: c.verifyUrl,
        },
      })),
    };
  }

  if (format === "klaviyo") {
    return {
      format: "klaviyo" as const,
      deploymentId,
      autoCompliant: true,
      excludedRevokedCount,
      data: contacts.map((c) => ({
        type: "profile",
        attributes: {
          email: c.email || undefined,
          first_name: c.name || undefined,
          properties: {
            ftdp_subject_hash: c.subjectHash,
            ftdp_consent_timestamp: c.consentTimestampIso,
            ftdp_consent_proof_hash: c.consentProofHash,
            ftdp_policy_version: c.policyVersion,
            ftdp_purposes: c.purposes,
            ftdp_jurisdiction: c.jurisdiction,
            ftdp_verify_url: c.verifyUrl,
          },
        },
      })),
    };
  }

  if (format === "mailchimp") {
    return {
      format: "mailchimp" as const,
      deploymentId,
      autoCompliant: true,
      excludedRevokedCount,
      members: contacts.map((c) => ({
        email_address: c.email || "",
        status: "subscribed",
        timestamp_opt: c.consentTimestampIso,
        merge_fields: {
          FNAME: c.name || "",
          FTDP_PROOF: String(c.consentProofHash || "").slice(0, 26),
        },
        tags: [String(c.listSlug), `ftdp:${c.jurisdiction}`],
      })),
    };
  }

  if (format === "suppression") {
    const suppressed: Array<Record<string, unknown>> = [];
    for (const c of all) {
      if (!isConsentEffectivelyRevoked(store, c)) continue;
      if (filterList && c.listSlug !== filterList && !c.isTombstone) continue;
      if (filterJur && c.jurisdiction !== filterJur) continue;
      suppressed.push({
        subjectHash: c.subjectHash,
        decision: "block",
        revokedReason: c.revokedReason || "user_opt_out",
        jurisdiction: c.jurisdiction,
        revokedTimestampIso: c.revokedTimestampIso || c.consentTimestampIso,
        revocationProofHash: c.revocationProofHash || c.consentProofHash,
        isTombstone: Boolean(c.isTombstone),
      });
    }
    return {
      format: "suppression" as const,
      mode: "open_loop_blacklist" as const,
      deploymentId,
      autoCompliant: true,
      count: suppressed.length,
      piiFields: 0 as const,
      suppressed,
    };
  }

  if (format === "zapier") {
    return {
      format: "zapier" as const,
      mode: "closed_loop_whitelist" as const,
      deploymentId,
      autoCompliant: true,
      excludedRevokedCount,
      items: contacts.map((c) => ({
        id: c.consentId,
        email: c.email || "",
        name: c.name || "",
        subject_hash: c.subjectHash,
        list_slug: c.listSlug,
        purposes: Array.isArray(c.purposes) ? c.purposes.join(",") : "",
        jurisdiction: c.jurisdiction,
        legal_basis: c.legalBasis,
        policy_version: c.policyVersion,
        consent_timestamp_iso: c.consentTimestampIso,
        consent_proof_hash: c.consentProofHash,
        groth16_verified: c.groth16Verified,
        verify_url: c.verifyUrl,
      })),
    };
  }

  return {
    format: "json" as const,
    deploymentId,
    autoCompliant: true,
    count: contacts.length,
    excludedRevokedCount,
    latestEpochId: latestEpoch?.epochId || null,
    consentMerkleRoot: latestEpoch?.statement.consentMerkleRoot || null,
    contacts,
  };
}

export async function proveComplianceEpoch(params: {
  store: FtdpStore;
  deploymentId: string;
  signingSecret: string;
  nowSec: number;
  apiBaseUrl: string;
  defraClient?: DefraClient;
  fetchImpl?: typeof fetch;
  allowBypassCooldown?: boolean;
}) {
  const {
    store,
    deploymentId,
    signingSecret,
    nowSec,
    apiBaseUrl,
    defraClient,
    fetchImpl,
    allowBypassCooldown = false,
  } = params;
  const all = await getDeploymentConsentRecordsAsync(store, deploymentId);
  const active = all.filter((c) => !c.isTombstone && !isConsentEffectivelyRevoked(store, c));
  const revoked = all.filter((c) => isConsentEffectivelyRevoked(store, c));

  const activeLeafHashes = active.map((c) => c.merkleLeafHash);
  const consentMerkleRoot = computeComplianceMerkleRoot(activeLeafHashes);
  const revocationMerkleRoot = computeComplianceMerkleRoot(revoked.map((c) => c.subjectHash));

  const jurisdictions = Array.from(new Set(active.map((c) => c.jurisdiction))).sort();
  const purposes = Array.from(new Set(active.flatMap((c) => c.purposes))).sort();

  const epochId = `cmp_${crypto.randomBytes(8).toString("hex")}`;
  const statement: ComplianceAuditEpochStatement = {
    schema: "ftdp-compliance-audit-epoch.v1",
    deploymentId,
    epochId,
    consentMerkleRoot,
    revocationMerkleRoot,
    activeConsentedCount: active.length,
    revokedExcludedCount: revoked.length,
    jurisdictions,
    purposes,
    piiFields: 0,
    timestamp: nowSec,
  };

  const journalDigest = sha256HexPrefixed(stableJson(statement));
  const imageId = resolvePinnedImageId();
  const claim = computeRisc0ReceiptClaim({ imageId, journalDigest });
  const kp = getFtdpGroth16Keypair();
  const generated = proveFtdpEpochGroth16({
    splitClaim: claim.splitClaim,
    piiFields: 0,
    epochSaltHex: crypto.createHash("sha256").update(epochId, "utf8").digest("hex"),
    keypair: kp,
  });

  const receipt = issueConsentReceipt({
    unionId: `compliance:${deploymentId.slice(0, 24)}`,
    contributorCount: active.length,
    consentRoot: consentMerkleRoot,
    schemaHash: computeSchemaHash({ schema: statement.schema, purposes, jurisdictions }),
    timestamp: nowSec,
    licenseType: "x402_query",
    signingSecret,
  });

  const ag = ensureAgenticState(store);
  const vkDigest = computeVerifyingKeyDigest(kp.vk);
  let arweaveTxId: string | null = null;
  let arweaveUrl: string | null = null;
  let revocationArweaveTxId: string | null = null;
  let revocationArweaveUrl: string | null = null;
  let solanaTxSignature: string | null = null;
  let solanaExplorerUrl: string | null = null;
  let anchorStatus: StoredComplianceEpoch["anchorStatus"] = "unconfigured";

  // Dedicated per-compliance-epoch Solana SPL Memo v2 + Arweave Turbo anchor (zero PII; never clobbers union anchor)
  if (isSolanaAnchorConfigured(process.env)) {
    const rawMinInterval = Number(process.env.FTDP_SOLANA_ANCHOR_MIN_INTERVAL_MS ?? "60000");
    const minIntervalSec =
      Number.isFinite(rawMinInterval) && rawMinInterval >= 0 ? Math.ceil(rawMinInterval / 1000) : 60;
    const rawDepDailyCap = Number(process.env.FTDP_COMPLIANCE_ANCHOR_DAILY_CAP ?? "20");
    const depDailyCap = Number.isFinite(rawDepDailyCap) && rawDepDailyCap >= 0 ? Math.floor(rawDepDailyCap) : 20;
    const dayKey = new Date(nowSec * 1000).toISOString().slice(0, 10);
    const depAnchoredEpochs = Object.values(ag.complianceEpochs || {}).filter(
      (e) => e.deploymentId === deploymentId && e.anchorStatus === "anchored"
    );
    const lastAnchoredAt = depAnchoredEpochs.reduce((max, e) => Math.max(max, e.createdAt || 0), 0);
    const depAnchoredToday = depAnchoredEpochs.filter(
      (e) => new Date((e.createdAt || 0) * 1000).toISOString().slice(0, 10) === dayKey
    ).length;
    const cooldownBlocked =
      !allowBypassCooldown &&
      minIntervalSec > 0 &&
      lastAnchoredAt > 0 &&
      nowSec - lastAnchoredAt < minIntervalSec;
    const dailyCapBlocked =
      !allowBypassCooldown &&
      depDailyCap > 0 &&
      depAnchoredToday >= depDailyCap;

    if (cooldownBlocked || dailyCapBlocked) {
      anchorStatus = "skipped";
    } else {
      try {
        const anchored = await publishSolanaEpochAnchor({
          store,
          networkDigest: journalDigest,
          pinnedImageId: imageId,
          groth16VkDigest: vkDigest,
          unionCount: 1,
          nowSec,
          consentRevocationRoot: revocationMerkleRoot,
          revokedCount: revoked.length,
          epochReceiptPayload: {
            schema: "ftdp-union-epoch-receipt.v1",
            version: 1,
            networkDigest: journalDigest,
            pinnedImageId: imageId,
            groth16VkDigest: vkDigest,
            consentRevocationRoot: revocationMerkleRoot,
            revokedCount: revoked.length,
            unionCount: 1,
            piiFields: 0,
            zeroPiiGuaranteed: true,
            timestamp: nowSec,
            unions: [
              {
                unionId: `compliance:${deploymentId.slice(0, 24)}`,
                consentRoot: consentMerkleRoot,
                schemaHash: receipt.schemaHash,
                consentRevocationRoot: revocationMerkleRoot,
                revokedExcludedCount: revoked.length,
                signalCount: active.length,
                piiFields: 0,
                claimDigest: claim.claimDigest,
                journalDigest,
                outputDigest: claim.outputDigest,
                imageId,
                proofMode: "risc0-groth16-verified",
                groth16Verified: true,
              },
            ],
          },
          revocationRootPayload: {
            schema: "ftdp-consent-revocation-root.v1",
            version: 1,
            piiFields: 0,
            networkDigest: journalDigest,
            consentRevocationRoot: revocationMerkleRoot,
            revokedCount: revoked.length,
            timestamp: nowSec,
          },
          upgradeMissingArweave: true,
          persistGlobalAnchor: false,
          force: allowBypassCooldown,
          fetchImpl,
        });
        if (anchored.ok) {
          arweaveTxId = anchored.anchor.arweaveTxId || null;
          arweaveUrl = anchored.anchor.arweaveUrl || null;
          revocationArweaveTxId = anchored.anchor.revocationArweaveTxId || null;
          revocationArweaveUrl = anchored.anchor.revocationArweaveUrl || null;
          solanaTxSignature = anchored.anchor.txSignature || null;
          solanaExplorerUrl = anchored.anchor.explorerUrl || null;
          anchorStatus = anchored.skipped ? "cached" : "anchored";
        } else {
          anchorStatus = "skipped";
        }
      } catch {
        anchorStatus = "skipped";
      }
    }
  }

  // Replicate ONLY zero-PII compliance epoch summary to federated DefraDB peers (never contact envelopes!)
  let defraSyncStatus: StoredComplianceEpoch["defraSyncStatus"] = "local-only";
  if (defraClient) {
    try {
      await defraClient.createAnonRecord({
        meta: {
          recordId: epochId,
          deploymentId,
          uidHash: consentMerkleRoot,
          dataId: "compliance-epoch",
          schemaVersion: "1.0.0",
          timestamp: nowSec,
          source: "serverApi",
        },
        flags: String(active.length),
        anon: {
          event: "compliance_epoch_proved",
          epochId,
          consentMerkleRoot,
          revocationMerkleRoot,
          activeConsentedCount: active.length,
          revokedExcludedCount: revoked.length,
          jurisdictions,
          purposes,
          piiFields: 0,
        },
      });
      defraSyncStatus = "synced";
    } catch {
      defraSyncStatus = "local-only";
    }
  }

  const epoch: StoredComplianceEpoch = {
    epochId,
    deploymentId,
    statement,
    activeLeafHashes,
    journalDigest,
    imageId,
    claimDigest: claim.claimDigest,
    outputDigest: claim.outputDigest,
    splitClaim: claim.splitClaim,
    groth16Proof: generated.proof,
    groth16PublicInputs: generated.publicInputs,
    proofBytesHex: generated.proofBytesHex,
    proofByteLength: generated.proofByteLength,
    vkDigest,
    receipt,
    arweaveTxId,
    arweaveUrl,
    revocationArweaveTxId,
    revocationArweaveUrl,
    solanaTxSignature,
    solanaExplorerUrl,
    anchorStatus,
    defraSyncStatus,
    createdAt: nowSec,
  };

  if (!ag.complianceEpochs) ag.complianceEpochs = {};
  ag.complianceEpochs[epochId] = epoch;
  pruneAgenticMap(ag.complianceEpochs, MAX_COMPLIANCE_EPOCHS, (e) => e.createdAt);
  attachGroth16EpochToRevocationChains(store, deploymentId, epochId);
  store.persist();

  const cleanApi = apiBaseUrl.replace(/\/+$/, "");
  return {
    epoch,
    verifyUrl: `${cleanApi}/v1/compliance/epochs/${epochId}/verify`,
  };
}

export function verifyComplianceEpochPublic(store: FtdpStore, epochId: string) {
  const ag = ensureAgenticState(store);
  const stored = ag.complianceEpochs && Object.hasOwn(ag.complianceEpochs, epochId)
    ? ag.complianceEpochs[epochId]
    : undefined;
  if (!stored) {
    return { ok: false as const, status: 404, error: "Compliance epoch not found" };
  }

  const pinnedImageId = resolvePinnedImageId();
  const recomputedJournal = sha256HexPrefixed(stableJson(stored.statement));
  const recomputedClaim = computeRisc0ReceiptClaim({
    imageId: pinnedImageId,
    journalDigest: recomputedJournal,
  });
  let publicInputsMatched = false;
  let parsedPublicInputs: bigint[] = [];
  try {
    if (Array.isArray(stored.groth16PublicInputs) && stored.groth16PublicInputs.length === 3) {
      parsedPublicInputs = stored.groth16PublicInputs.map((x) => BigInt(x));
      const expectedC0 = modBlsFr(BigInt(recomputedClaim.splitClaim[0]));
      const expectedC1 = modBlsFr(BigInt(recomputedClaim.splitClaim[1]));
      const expectedProd = modBlsFr(expectedC0 * expectedC1);
      publicInputsMatched =
        parsedPublicInputs[0] === expectedC0 &&
        parsedPublicInputs[1] === expectedC1 &&
        parsedPublicInputs[2] === expectedProd;
    }
  } catch {
    publicInputsMatched = false;
  }
  const claimMatched =
    stored.imageId.toLowerCase() === pinnedImageId.toLowerCase() &&
    recomputedJournal === stored.journalDigest &&
    recomputedClaim.claimDigest.toLowerCase() === stored.claimDigest.toLowerCase() &&
    publicInputsMatched;

  const kp = getFtdpGroth16Keypair();
  const pairingCheck = publicInputsMatched
    ? verifyGroth16PairingProof({
        vk: kp.vk,
        proof: stored.groth16Proof,
        publicInputs: parsedPublicInputs,
      })
    : { valid: false, reason: "groth16PublicInputs do not match recomputed claim.splitClaim" };
  const zeroPii = stored.statement.piiFields === 0;
  const valid = claimMatched && pairingCheck.valid && zeroPii;

  return {
    ok: true as const,
    result: {
      epochId: stored.epochId,
      deploymentId: stored.deploymentId,
      valid,
      groth16Verified: pairingCheck.valid,
      claimMatched,
      piiFields: 0 as const,
      statement: stored.statement,
      proofByteLength: stored.proofByteLength,
      vkDigest: stored.vkDigest,
      imageId: stored.imageId,
      claimDigest: stored.claimDigest,
      receiptId: stored.receipt.receiptId,
      arweaveUrl: stored.arweaveUrl || null,
      revocationArweaveUrl: stored.revocationArweaveUrl || null,
      solanaExplorerUrl: stored.solanaExplorerUrl || null,
      anchorStatus: stored.anchorStatus || "unconfigured",
      defraSyncStatus: stored.defraSyncStatus || "local-only",
      ...(pairingCheck.reason ? { reason: pairingCheck.reason } : {}),
    },
  };
}

export function verifyConsentProofPublic(
  store: FtdpStore,
  consentProofHash: string,
  preloaded?: StoredComplianceConsent | null
) {
  const cleanHash = consentProofHash.trim().toLowerCase();
  const found =
    preloaded !== undefined
      ? preloaded
      : store.findComplianceConsentByProofHash(cleanHash === consentProofHash ? consentProofHash : consentProofHash.trim());
  if (!found) {
    return { ok: false as const, status: 404, error: "Consent proof hash not found" };
  }

  const revokedNow = isConsentEffectivelyRevoked(store, found);
  const latestEpoch = getLatestEpochForDeployment(store, found.deploymentId);
  const inclusion = latestEpoch
    ? computeComplianceMerkleInclusionProof(latestEpoch.activeLeafHashes, found.merkleLeafHash)
    : null;

  return {
    ok: true as const,
    result: {
      consentId: found.consentId,
      deploymentId: found.deploymentId,
      status: revokedNow ? "revoked" : "active",
      erased: revokedNow && !found.contactEnvelope,
      piiFields: 0 as const,
      subjectHash: found.subjectHash,
      purposes: found.purposes,
      jurisdiction: found.jurisdiction,
      legalBasis: found.legalBasis,
      policyVersion: found.policyVersion,
      policyHash: found.policyHash,
      consentTimestampIso: found.consentTimestampIso,
      consentProofHash: found.consentProofHash,
      merkleLeafHash: found.merkleLeafHash,
      regionSource: found.regionSource || "explicit",
      consentTextVersion: found.consentTextVersion || null,
      consentTextLanguage: found.consentTextLanguage || "en",
      consentTextSnapshot: found.consentTextSnapshot || null,
      consentTextHash: found.consentTextHash || null,
      statutoryReferences: found.statutoryReferences || [],
      revokedTimestampIso: found.revokedTimestampIso || null,
      revocationProofHash: found.revocationProofHash || null,
      revocationTextVersion: found.revocationTextVersion || null,
      revocationTextSnapshot: found.revocationTextSnapshot || null,
      revocationTextHash: found.revocationTextHash || null,
      latestEpoch: latestEpoch
        ? {
            epochId: latestEpoch.epochId,
            consentMerkleRoot: latestEpoch.statement.consentMerkleRoot,
            includedInActiveTree: Boolean(inclusion?.included),
            proofSteps: inclusion?.proof.length || 0,
            merkleProof: inclusion?.proof || [],
          }
        : null,
    },
  };
}

export function simulateComplianceProof(rawBody: unknown, nowSec: number) {
  const obj = rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
    ? (rawBody as Record<string, unknown>)
    : {};
  const jurisdictionRaw = typeof obj.jurisdiction === "string" ? obj.jurisdiction.trim().toUpperCase() : "GDPR";
  const jurisdiction = JURISDICTION_SET.has(jurisdictionRaw) ? jurisdictionRaw : "GDPR";
  const rawContacts = Array.isArray(obj.contacts) ? obj.contacts.slice(0, 50) : [];

  const activeLeaves: string[] = [];
  const revokedHashes: string[] = [];
  const activeContacts: Array<{ subjectHash: string; purposes: string[]; revoked: boolean }> = [];

  for (const item of rawContacts) {
    const rec = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
    let subjectHash = "";
    if (typeof rec.subjectHash === "string" && HEX32_OPT_PREFIX_RE.test(rec.subjectHash.trim())) {
      const norm = rec.subjectHash.trim().toLowerCase();
      subjectHash = norm.startsWith("0x") ? norm : `0x${norm}`;
    } else {
      const idSeed = typeof rec.email === "string" && rec.email.trim()
        ? rec.email.trim().toLowerCase()
        : `sim-user-${activeContacts.length}`;
      subjectHash = sha256HexPrefixed(`sim-compliance:contact:${idSeed}`);
    }
    const revoked = Boolean(rec.revoked);
    const purposes = sanitizePurposeList(rec.purposes);
    if (revoked) {
      revokedHashes.push(subjectHash);
    } else {
      activeLeaves.push(sha256HexPrefixed(`leaf:${subjectHash}:${purposes.join(",")}:${jurisdiction}`));
    }
    activeContacts.push({ subjectHash, purposes, revoked });
  }

  const consentMerkleRoot = computeComplianceMerkleRoot(activeLeaves);
  const revocationMerkleRoot = computeComplianceMerkleRoot(revokedHashes);
  const epochId = `sim_${crypto.randomBytes(6).toString("hex")}`;
  const statement: ComplianceAuditEpochStatement = {
    schema: "ftdp-compliance-audit-epoch.v1",
    deploymentId: "sandbox-simulator",
    epochId,
    consentMerkleRoot,
    revocationMerkleRoot,
    activeConsentedCount: activeLeaves.length,
    revokedExcludedCount: revokedHashes.length,
    jurisdictions: [jurisdiction],
    purposes: Array.from(new Set(activeContacts.flatMap((c) => c.purposes))).sort(),
    piiFields: 0,
    timestamp: nowSec,
  };

  const journalDigest = sha256HexPrefixed(stableJson(statement));
  const imageId = resolvePinnedImageId();
  const claim = computeRisc0ReceiptClaim({ imageId, journalDigest });
  const kp = getFtdpGroth16Keypair();
  const generated = proveFtdpEpochGroth16({
    splitClaim: claim.splitClaim,
    piiFields: 0,
    epochSaltHex: crypto.createHash("sha256").update(epochId, "utf8").digest("hex"),
    keypair: kp,
  });
  const pairingCheck = verifyGroth16PairingProof({
    vk: kp.vk,
    proof: generated.proof,
    publicInputs: generated.publicInputs.map((x) => BigInt(x)),
  });

  return {
    simulated: true,
    valid: pairingCheck.valid,
    groth16Verified: pairingCheck.valid,
    piiFields: 0 as const,
    statement,
    claimDigest: claim.claimDigest,
    journalDigest,
    imageId,
    vkDigest: computeVerifyingKeyDigest(kp.vk),
    proofByteLength: generated.proofByteLength,
  };
}

export function getActiveConsentsForBlindRelay(params: {
  store: FtdpStore;
  piiCrypto: PiiEnvelopeCrypto;
  deploymentId: string;
  listSlug?: string;
  purpose: CompliancePurpose;
  maxRecipients?: number;
  preloadedRecords?: StoredComplianceConsent[];
}): Array<{ subjectHash: string; consentProofHash: string; email?: string }> {
  const { store, piiCrypto, deploymentId, listSlug, purpose, maxRecipients = 1000, preloadedRecords } = params;
  const all = preloadedRecords ?? getDeploymentConsentRecords(store, deploymentId);
  const filterList = (listSlug || "").trim().toLowerCase();
  const seen = new Set<string>();
  const out: Array<{ subjectHash: string; consentProofHash: string; email?: string }> = [];

  for (const c of all) {
    if (out.length >= maxRecipients) break;
    if (c.isTombstone || isConsentEffectivelyRevoked(store, c)) continue;
    if (filterList && c.listSlug !== filterList) continue;
    if (!c.purposes.includes(purpose)) continue;
    if (seen.has(c.subjectHash)) continue;
    seen.add(c.subjectHash);

    let email: string | undefined;
    if (c.contactEnvelope) {
      try {
        const dec = piiCrypto.decrypt(
          deploymentId,
          c.contactEnvelope.piiCiphertext,
          c.contactEnvelope.kmsKeyVersion,
          COMPLIANCE_AAD_SUFFIX,
          { uidHash: c.subjectHash }
        );
        if (typeof dec.email === "string" && EMAIL_BASIC_RE.test(dec.email)) {
          email = dec.email;
        }
      } catch {
        // Leave email omitted; offer still queues cleanly by subjectHash
      }
    }
    out.push({ subjectHash: c.subjectHash, consentProofHash: c.consentProofHash, email });
  }
  return out;
}

function getLocalHourForTimezone(nowSec: number, timezone: string): number | null {
  try {
    const formatted = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hour: "numeric",
      hour12: false,
    }).format(new Date(nowSec * 1000));
    const hr = Number(formatted);
    return Number.isInteger(hr) && hr >= 0 && hr <= 24 ? hr % 24 : null;
  } catch {
    return null;
  }
}

/**
 * Real-time ESP/dialer Send-Gate (`POST /v1/compliance/check`).
 * Supports Closed-Loop Whitelist (allow ONLY active opted-in hashes) and
 * Open-Loop Blacklist (allow unless revoked/tombstoned/Solana Force-Revoked),
 * plus TCPA 8 AM - 9 PM local quiet-hours enforcement for `marketing_sms` and `voice_call`.
 */
export function checkSendGate(params: {
  store: FtdpStore;
  rawBody: unknown;
  nowSec: number;
  apiBaseUrl: string;
  preloadedRecords?: StoredComplianceConsent[];
}):
  | {
      ok: true;
      status: 200;
      deploymentId: string;
      mode: "whitelist" | "blacklist";
      purpose: CompliancePurpose;
      checkedCount: number;
      totalSubmitted: number;
      truncated: boolean;
      allowedCount: number;
      blockedCount: number;
      results: Array<{
        subjectHash: string;
        decision: "allow" | "block";
        reason: string;
        consentProofHash?: string;
        verifyUrl?: string;
      }>;
    }
  | { ok: false; status: number; error: string } {
  const { store, rawBody, nowSec, apiBaseUrl } = params;
  const cleanApi = apiBaseUrl.replace(/\/+$/, "");
  const obj =
    rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
      ? (rawBody as Record<string, unknown>)
      : {};

  const deploymentId = typeof obj.deploymentId === "string" ? obj.deploymentId.trim() : "";
  if (!deploymentId || !Object.hasOwn(store.state.deployments, deploymentId)) {
    return { ok: false, status: 404, error: "Deployment not found" };
  }

  const modeRaw = typeof obj.mode === "string" ? obj.mode.trim().toLowerCase() : "whitelist";
  const mode: "whitelist" | "blacklist" = modeRaw === "blacklist" ? "blacklist" : "whitelist";

  const purposeRaw = typeof obj.purpose === "string" ? obj.purpose.trim().toLowerCase() : "marketing_email";
  if (!PURPOSE_SET.has(purposeRaw)) {
    return {
      ok: false,
      status: 400,
      error: `Invalid purpose. Expected one of: ${VALID_COMPLIANCE_PURPOSES.join(", ")}`,
    };
  }
  const purpose = purposeRaw as CompliancePurpose;

  const rawList: unknown[] = Array.isArray(obj.subjectHashes)
    ? obj.subjectHashes
    : typeof obj.subjectHash === "string"
    ? [obj.subjectHash]
    : [];
  const validHashes = rawList
    .map((h) => String(h || "").trim().toLowerCase())
    .filter((h) => HEX32_RE.test(h));
  const truncated = validHashes.length > 500;
  const hashes = validHashes.slice(0, 500);
  if (hashes.length === 0) {
    return { ok: false, status: 400, error: "Provide at least one valid 0x-prefixed SHA-256 subjectHash" };
  }

  const isTcpaTimedPurpose = purpose === "marketing_sms" || purpose === "voice_call";
  let requestTzHour: number | null = null;
  if (typeof obj.quietHoursTimezone === "string" && obj.quietHoursTimezone.trim()) {
    const tz = obj.quietHoursTimezone.trim();
    const resolved = getLocalHourForTimezone(nowSec, tz);
    if (resolved === null) {
      return {
        ok: false,
        status: 400,
        error: "Invalid quietHoursTimezone (expected valid IANA timezone e.g. America/New_York)",
      };
    }
    requestTzHour = resolved;
  }
  let requestRecipientHour: number | null = null;
  if (typeof obj.recipientHour === "number" && Number.isFinite(obj.recipientHour)) {
    const parsedHr = Math.floor(obj.recipientHour);
    if (parsedHr < 0 || parsedHr > 23) {
      return { ok: false, status: 400, error: "recipientHour must be between 0 and 23" };
    }
    requestRecipientHour = parsedHr;
  }

  const records =
    params.preloadedRecords ??
    store.listComplianceConsentsBySubjectHashes(hashes).filter((c) => c.deploymentId === deploymentId);
  const byHash = new Map<string, StoredComplianceConsent[]>();
  for (const c of records) {
    const bucket = byHash.get(c.subjectHash) || [];
    bucket.push(c);
    byHash.set(c.subjectHash, bucket);
  }

  let allowedCount = 0;
  let blockedCount = 0;
  const results = hashes.map((h) => {
    const matches = byHash.get(h) || [];
    const globalForceRevoked = isConsentRevoked(store, { uidHash: h });
    const anyRevoked = globalForceRevoked || matches.some((c) => isConsentEffectivelyRevoked(store, c));

    if (anyRevoked) {
      blockedCount += 1;
      const revRec = matches.find((c) => c.status === "revoked");
      return {
        subjectHash: h,
        decision: "block" as const,
        reason: globalForceRevoked
          ? "solana_force_revoked"
          : revRec?.revokedReason || "revoked_opt_out",
      };
    }

    const activeForPurpose = matches.find((c) => !c.isTombstone && c.purposes.includes(purpose));
    if (mode === "whitelist" && !activeForPurpose) {
      blockedCount += 1;
      return {
        subjectHash: h,
        decision: "block" as const,
        reason: matches.length > 0 ? "purpose_not_consented" : "no_opt_in_proof",
      };
    }

    // TCPA quiet hours (8 AM - 9 PM local time for marketing SMS / voice calls).
    // Never let caller-supplied recipientHour override a recipient's stored timezone,
    // and fail closed when the recipient's local hour is unknown or invalid.
    if (isTcpaTimedPurpose) {
      let hr: number | null = null;
      if (activeForPurpose?.quietHoursTimezone) {
        hr = getLocalHourForTimezone(nowSec, activeForPurpose.quietHoursTimezone);
        if (hr === null) {
          blockedCount += 1;
          return {
            subjectHash: h,
            decision: "block" as const,
            reason: "tcpa_quiet_hours_unknown_timezone",
          };
        }
      } else if (requestTzHour !== null) {
        hr = requestTzHour;
      } else if (requestRecipientHour !== null) {
        hr = requestRecipientHour;
      }
      if (hr === null) {
        blockedCount += 1;
        return {
          subjectHash: h,
          decision: "block" as const,
          reason: "tcpa_timezone_required",
        };
      }
      if (hr < 8 || hr >= 21) {
        blockedCount += 1;
        return {
          subjectHash: h,
          decision: "block" as const,
          reason: "tcpa_quiet_hours",
        };
      }
    }

    allowedCount += 1;
    return {
      subjectHash: h,
      decision: "allow" as const,
      reason: mode === "whitelist" ? "verified_opt_in" : "no_suppression_found",
      ...(activeForPurpose
        ? {
            consentProofHash: activeForPurpose.consentProofHash,
            verifyUrl: `${cleanApi}/v1/compliance/proofs/${activeForPurpose.consentProofHash}/verify`,
          }
        : {}),
    };
  });

  return {
    ok: true,
    status: 200,
    deploymentId,
    mode,
    purpose,
    checkedCount: results.length,
    totalSubmitted: validHashes.length,
    truncated,
    allowedCount,
    blockedCount,
    results,
  };
}

export function buildCompliancePluginTemplates(deploymentId: string, apiBaseUrl: string) {
  const cleanApi = apiBaseUrl.replace(/\/+$/, "");
  return {
    deploymentId,
    postSslConcept: "HTTPS encrypts form submission in transit; FTDP governs what happens after the form.",
    plugins: [
      {
        id: "hubspot",
        name: "HubSpot",
        category: "CRM & Marketing Lists",
        mode: "closed_loop_whitelist",
        pullUrl: `${cleanApi}/v1/compliance/deployments/${deploymentId}/smart-contacts?format=hubspot`,
        suppressionUrl: `${cleanApi}/v1/compliance/deployments/${deploymentId}/smart-contacts?format=suppression`,
        endpointTarget: "POST https://api.hubapi.com/crm/v3/objects/contacts/batch/upsert",
        webhookEvents: ["compliance.opt_in_recorded", "compliance.revoked"],
      },
      {
        id: "klaviyo",
        name: "Klaviyo",
        category: "Email & SMS Flows",
        mode: "closed_loop_whitelist",
        pullUrl: `${cleanApi}/v1/compliance/deployments/${deploymentId}/smart-contacts?format=klaviyo`,
        suppressionUrl: `${cleanApi}/v1/compliance/deployments/${deploymentId}/smart-contacts?format=suppression`,
        endpointTarget: "POST https://a.klaviyo.com/api/profile-bulk-import-jobs/",
        webhookEvents: ["compliance.opt_in_recorded", "compliance.revoked"],
      },
      {
        id: "mailchimp",
        name: "Mailchimp",
        category: "Newsletters & Audiences",
        mode: "closed_loop_whitelist",
        pullUrl: `${cleanApi}/v1/compliance/deployments/${deploymentId}/smart-contacts?format=mailchimp`,
        suppressionUrl: `${cleanApi}/v1/compliance/deployments/${deploymentId}/smart-contacts?format=suppression`,
        endpointTarget: "POST https://<dc>.api.mailchimp.com/3.0/lists/<list_id>",
        webhookEvents: ["compliance.opt_in_recorded", "compliance.revoked"],
      },
      {
        id: "zapier",
        name: "Zapier",
        category: "No-Code Automation (7,000+ Apps)",
        mode: "both",
        pullUrl: `${cleanApi}/v1/compliance/deployments/${deploymentId}/smart-contacts?format=zapier`,
        sendGateUrl: `${cleanApi}/v1/compliance/check`,
        webhookEvents: ["compliance.opt_in_recorded", "compliance.revoked", "compliance.blind_campaign_sent"],
      },
      {
        id: "sendgrid",
        name: "SendGrid",
        category: "Transactional & Batch Email",
        mode: "open_loop_blacklist",
        sendGateUrl: `${cleanApi}/v1/compliance/check`,
        suppressionUrl: `${cleanApi}/v1/compliance/deployments/${deploymentId}/smart-contacts?format=suppression`,
        webhookEvents: ["compliance.revoked"],
      },
      {
        id: "twilio",
        name: "Twilio",
        category: "TCPA SMS & Voice Send-Gate",
        mode: "closed_loop_whitelist",
        sendGateUrl: `${cleanApi}/v1/compliance/check`,
        supportsQuietHours: true,
        supportsReassignedNumberRevoke: true,
        webhookEvents: ["compliance.opt_in_recorded", "compliance.revoked"],
      },
      {
        id: "shopify",
        name: "Shopify",
        category: "Checkout Consent Widget",
        templatePath: "packages/ftdp-plugins/shopify/ftdp-consent-checkout.liquid",
      },
      {
        id: "wordpress",
        name: "WordPress",
        category: "1-Click Site Plugin",
        templatePath: "packages/ftdp-plugins/wordpress/ftdp-compliance-plugin.php",
      },
    ],
  };
}

export function lookupCrossSiteOptIns(params: {
  store: FtdpStore;
  subjectHashes: string[];
  apiBaseUrl: string;
  preloadedRecords?: StoredComplianceConsent[];
}) {
  const cleanApi = params.apiBaseUrl.replace(/\/+$/, "");
  const cleanHashes = new Set(
    params.subjectHashes
      .map((h) => String(h || "").trim().toLowerCase())
      .filter((h) => HEX32_RE.test(h))
  );
  if (cleanHashes.size === 0) return [];
  const matched =
    params.preloadedRecords ?? params.store.listComplianceConsentsBySubjectHashes(Array.from(cleanHashes));
  const items: Array<Record<string, unknown>> = [];
  for (const c of matched) {
    if (c.isTombstone || !cleanHashes.has(c.subjectHash.toLowerCase())) continue;
    const dep = Object.hasOwn(params.store.state.deployments, c.deploymentId)
      ? params.store.state.deployments[c.deploymentId]
      : undefined;
    items.push({
      consentId: c.consentId,
      deploymentId: c.deploymentId,
      subjectHash: c.subjectHash,
      siteName: dep?.name || c.deploymentId,
      listSlug: c.listSlug,
      purposes: c.purposes,
      jurisdiction: c.jurisdiction,
      channel: c.channel || "web",
      status: isConsentEffectivelyRevoked(params.store, c) ? "revoked" : "active",
      consentTimestampIso: c.consentTimestampIso,
      revokedTimestampIso: c.revokedTimestampIso || null,
      consentProofHash: c.consentProofHash,
      verifyUrl: `${cleanApi}/v1/compliance/proofs/${c.consentProofHash}/verify`,
    });
  }
  return items.sort((a, b) =>
    String(b.consentTimestampIso || "").localeCompare(String(a.consentTimestampIso || ""))
  );
}

export async function getComplianceDeploymentOverviewAsync(
  store: FtdpStore,
  deploymentId: string,
  apiBaseUrl: string
) {
  const all = await getDeploymentConsentRecordsAsync(store, deploymentId);
  return getComplianceDeploymentOverview(store, deploymentId, apiBaseUrl, all);
}

export async function exportSmartContactListAsync(
  params: Parameters<typeof exportSmartContactList>[0]
) {
  const all = await getDeploymentConsentRecordsAsync(params.store, params.deploymentId);
  return exportSmartContactList({ ...params, preloadedRecords: all });
}

export async function verifyConsentProofPublicAsync(store: FtdpStore, consentProofHash: string) {
  const found = await store.findComplianceConsentByProofHashAsync(consentProofHash.trim());
  return verifyConsentProofPublic(store, consentProofHash, found);
}

export async function getActiveConsentsForBlindRelayAsync(
  params: Parameters<typeof getActiveConsentsForBlindRelay>[0]
) {
  const all = await getDeploymentConsentRecordsAsync(params.store, params.deploymentId);
  return getActiveConsentsForBlindRelay({ ...params, preloadedRecords: all });
}

export async function checkSendGateAsync(params: Parameters<typeof checkSendGate>[0]) {
  const obj =
    params.rawBody && typeof params.rawBody === "object" && !Array.isArray(params.rawBody)
      ? (params.rawBody as Record<string, unknown>)
      : {};
  const deploymentId = typeof obj.deploymentId === "string" ? obj.deploymentId.trim() : "";
  const rawList: unknown[] = Array.isArray(obj.subjectHashes)
    ? obj.subjectHashes
    : typeof obj.subjectHash === "string"
    ? [obj.subjectHash]
    : [];
  const hashes = rawList
    .map((h) => String(h || "").trim().toLowerCase())
    .filter((h) => HEX32_RE.test(h))
    .slice(0, 500);
  if (deploymentId && hashes.length > 0) {
    const preloaded = (await params.store.listComplianceConsentsBySubjectHashesAsync(hashes)).filter(
      (c) => c.deploymentId === deploymentId
    );
    return checkSendGate({ ...params, preloadedRecords: preloaded });
  }
  return checkSendGate(params);
}

export async function lookupCrossSiteOptInsAsync(
  params: Parameters<typeof lookupCrossSiteOptIns>[0]
) {
  const cleanHashes = Array.from(
    new Set(
      params.subjectHashes
        .map((h) => String(h || "").trim().toLowerCase())
        .filter((h) => HEX32_RE.test(h))
    )
  );
  if (cleanHashes.length === 0) return [];
  const preloaded = await params.store.listComplianceConsentsBySubjectHashesAsync(cleanHashes);
  return lookupCrossSiteOptIns({ ...params, preloadedRecords: preloaded });
}
