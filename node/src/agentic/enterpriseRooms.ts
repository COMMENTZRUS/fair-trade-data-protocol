import crypto from "crypto";
import { ethers } from "ethers";
import { buildRfc6962MerkleTree, rfc6962LeafHash } from "@ftdp/da-anchor";
import { SOLANA_MAINNET_PROGRAMS, SOLANA_MAINNET_USDC_MINT } from "@ftdp/sdk";
import { FtdpStore } from "../store";
import { AuthSession, canManageDeployment } from "../auth";
import {
  DatasetPrivacyLedgerEntry,
  ensureAgenticState,
  getOrInitEpochNoiseSecret,
  pruneAgenticMap,
  StoredAgentKey,
} from "./agenticStore";
import {
  computeKeySetJaccard,
  createDeterministicByteStream,
  DEFAULT_DP_DELTA,
  epsilonDeltaToRho,
  rhoToSigmaSquared,
  saltedPrivacyKeyHash,
  sampleDiscreteGaussian,
} from "./privacyMath";
import { computeCanonicalRevocationSetRoot } from "./forceRevoke";
import {
  computeSchemaHash,
  FtdpConsentReceipt,
  issueConsentReceipt,
  signJournalDigest,
  stableJson,
} from "./receipts";
import { scanForRawPii } from "./piiGuard";
import { checkAndConsumeCrossEpochBudget } from "./x402";

export type ComplianceProfile = "US-CCPA" | "SOC2-Enterprise" | "HIPAA-DeID" | "Custom-MSA";
export type SettlementRail = "solana-usdc" | "ethereum-usdc" | "dual";
export type PrivateInviteRole = "member" | "buyer" | "both";
export type CleanRoomRole = "contributor" | "analyst" | "auditor";
export type CleanRoomAlgorithm =
  | "audience_overlap"
  | "conversion_attribution"
  | "topic_affinity_lift"
  | "ai_rag_feature_summary"
  | "engagement_benchmark";

export const ALL_CLEAN_ROOM_ALGORITHMS: readonly CleanRoomAlgorithm[] = [
  "audience_overlap",
  "conversion_attribution",
  "topic_affinity_lift",
  "ai_rag_feature_summary",
  "engagement_benchmark",
] as const;

export const COMPLIANCE_PROFILES: readonly ComplianceProfile[] = [
  "US-CCPA",
  "SOC2-Enterprise",
  "HIPAA-DeID",
  "Custom-MSA",
] as const;

const CLEAN_ROOM_ROLE_RANK: Record<CleanRoomRole, number> = {
  auditor: 1,
  analyst: 2,
  contributor: 3,
};

const MAX_PRIVATE_UNIONS_PER_OWNER = 50;
const MAX_PRIVATE_UNIONS_GLOBAL = 5000;
const MAX_CLEAN_ROOMS_PER_OWNER = 50;
const MAX_CLEAN_ROOMS_GLOBAL = 500;
const MAX_DATASETS_PER_ROOM = 10;
const MAX_ROWS_PER_UPLOAD = 2000;
const MAX_ROWS_PER_ROOM = 10000;
const MAX_ALLOWLIST_ENTRIES = 500;
const MAX_LINKED_DEPLOYMENTS = 50;
const MAX_DATASET_EPSILON_ENTRIES = 10000;
const MAX_KEY_PRIVACY_ODOMETER_ENTRIES = 100_000;
const PRIVACY_LEDGER_TTL_SEC = 90 * 86_400;
const MAX_NON_DP_JOBS_PER_ROOM = 10;
const MAX_RECEIPTS = 2000;
const MIN_PRIVATE_UNION_TOPIC_K = 20;
const MAX_PRIVATE_UNION_EPSILON_BUDGET = 6.0;
const MAX_PRIVATE_UNION_EVENTS_PER_USER_TOPIC = 3;
const ZERO_EVM_ADDRESS = "0x0000000000000000000000000000000000000000";
const ALL_ZERO_HASH = "0".repeat(64);
const EMPTY_SHA256_HASH = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

const ALLOWED_CLEAN_ROOM_ROW_KEYS = new Set([
  "keyHash",
  "uidHash",
  "segment",
  "topic",
  "converted",
  "revenueUsdc",
  "exposed",
  "dwellSeconds",
  "scrollPct",
  "returning",
]);

export interface EnterpriseCaller {
  ids: Set<string>;
  primaryId: string;
  primaryLabel: string;
  isOperator: boolean;
  session?: AuthSession | null;
  hasValidApiKey?: boolean;
  apiKeyConfigured?: boolean;
}

export interface EnterpriseInvite {
  id: string;
  role: string;
  codeHash: string;
  codePrefix: string;
  restrictedTo?: string;
  expiresAt: number;
  usedAt?: number;
  usedBy?: string;
  createdAt: number;
}

export interface PrivateDataUnionRecord {
  id: string;
  name: string;
  description: string;
  category: string;
  complianceProfile: ComplianceProfile;
  visibility: "invite_only" | "org_private";
  settlementRail: SettlementRail;
  pricePerQueryUsdc: number;
  publisherSplitBps: number;
  protocolFeeBps: number;
  requireMemberApproval: boolean;
  requireBuyerApproval: boolean;
  differentialPrivacyEnabled?: boolean;
  epsilonPerQuery?: number;
  paused: boolean;
  ownerId: string;
  ownerLabel: string;
  approvedMembers: string[];
  approvedBuyers: string[];
  deploymentIds: string[];
  /** Set when automatically provisioned for a website signup (included free on every tier). */
  autoCreatedForDeploymentId?: string;
  autoCreatedDomain?: string;
  /** Optional consent-gated ad-network Pixel IDs (visible to approved members & owner only) */
  pixelConfigs?: import("./pixelBridge").PrivateUnionPixelConfig[];
  invites: EnterpriseInvite[];
  policyHash: string;
  onChainPlan: {
    evmFactoryCall: string;
    evmRegistryCall: string;
    evmRegistryRoleMask: { member: 1; buyer: 2; both: 3 };
    solanaProgramId: string;
    solanaSettlementMint: string;
    unionIdBytes32: string;
    salt?: string;
    unionIdDerivedFromCreator?: boolean;
  };
  stats: {
    queriesCount: number;
    unbilledQueriesCount?: number;
    totalUsdc: number;
  };
  createdAt: number;
  updatedAt: number;
}

export interface HashedCleanRoomRow {
  keyHash: string;
  segment: string;
  topic: string;
  converted?: boolean;
  revenueUsdc?: number;
  exposed?: boolean;
  dwellSeconds?: number;
  scrollPct?: number;
  returning?: boolean;
}

export interface CleanRoomDataset {
  id: string;
  name: string;
  partnerId: string;
  partnerLabel: string;
  kind: "deployment" | "hashed_cohort";
  deploymentId?: string;
  rowCount: number;
  distinctKeys: number;
  topics: string[];
  hashedRows?: HashedCleanRoomRow[];
  uploadedAt: number;
}

export interface CleanRoomParticipant {
  id: string;
  label: string;
  role: CleanRoomRole;
  shareBps: number;
  addedAt: number;
}

export interface CleanRoomAuditEntry {
  id: string;
  jobId: string;
  timestamp: number;
  actorId: string;
  algorithm: CleanRoomAlgorithm;
  minCohortSize: number;
  differentialPrivacyEnabled: boolean;
  epsilonSpent: number;
  dpMechanism?: "discrete-gaussian-zcdp" | "none";
  delta?: number;
  rhoSpent?: number;
  matchedOverlap: number;
  suppressedSegments: number;
  rowsExposed: 0;
  piiFields: 0;
  resultCidHash: string;
  attestationHash: string;
  attestationSignature?: string;
  billed?: false;
  quotedPriceUsdc?: number;
  priceUsdc: number;
}

export interface DataCleanRoomRecord {
  id: string;
  name: string;
  description: string;
  template: string;
  complianceProfile: ComplianceProfile;
  settlementRail: SettlementRail;
  pricePerQueryUsdc: number;
  minCohortSize: number;
  differentialPrivacyEnabled: boolean;
  epsilonPerQuery: number;
  maxEpsilonBudget: number;
  epsilonUsed: number;
  nextJobSeq?: number;
  approvedAlgorithms: CleanRoomAlgorithm[];
  retentionHours: number;
  zeroRowExport: true;
  active: boolean;
  /** Auto-generated 256-bit room hashing salt shared with approved room members */
  hashingSalt?: string;
  ownerId: string;
  ownerLabel: string;
  participants: CleanRoomParticipant[];
  invites: EnterpriseInvite[];
  datasets: CleanRoomDataset[];
  auditLog: CleanRoomAuditEntry[];
  onChainPlan: {
    escrowContract: string;
    roomIdBytes32: string;
    policyHash: string;
    minCohortSize: number;
    maxEpsilonBps: number;
    settlementRail: SettlementRail;
    solanaProgramId: string;
    solanaSettlementMint: string;
    approvedAlgorithmHashes: Record<string, string>;
    salt?: string;
    roomIdDerivedFromCreator?: boolean;
  };
  createdAt: number;
  updatedAt: number;
}

export interface CleanRoomBlueprint {
  id: string;
  title: string;
  subtitle: string;
  industry: string;
  complianceProfile: ComplianceProfile;
  defaultAlgorithm: CleanRoomAlgorithm;
  approvedAlgorithms: CleanRoomAlgorithm[];
  defaultMinCohortSize: number;
  defaultDpEnabled: boolean;
  defaultEpsilon: number;
  maxEpsilonBudget: number;
  suggestedPriceUsdc: number;
  retentionHours: number;
  valueProp: string;
}

export const CLEAN_ROOM_BLUEPRINTS: CleanRoomBlueprint[] = [
  {
    id: "retail_media_attribution",
    title: "Retail Media & Ad Attribution",
    subtitle: "Measure closed-loop ad sales across publisher impressions & brand checkout hashes",
    industry: "Retail & CPG",
    complianceProfile: "US-CCPA",
    defaultAlgorithm: "conversion_attribution",
    approvedAlgorithms: ["conversion_attribution", "audience_overlap", "topic_affinity_lift"],
    defaultMinCohortSize: 50,
    defaultDpEnabled: true,
    defaultEpsilon: 0.5,
    maxEpsilonBudget: 5.0,
    suggestedPriceUsdc: 25,
    retentionHours: 168,
    valueProp: "Prove ROAS and incremental conversions in real time without uploading a customer list to an ad network.",
  },
  {
    id: "audience_overlap",
    title: "Cross-Publisher Audience Overlap",
    subtitle: "Compute deduplicated reach & Jaccard overlap between two media or SaaS partners",
    industry: "Media & Publishing",
    complianceProfile: "SOC2-Enterprise",
    defaultAlgorithm: "audience_overlap",
    approvedAlgorithms: ["audience_overlap", "engagement_benchmark", "topic_affinity_lift"],
    defaultMinCohortSize: 50,
    defaultDpEnabled: true,
    defaultEpsilon: 0.5,
    maxEpsilonBudget: 6.0,
    suggestedPriceUsdc: 15,
    retentionHours: 168,
    valueProp: "Find high-value shared cohorts and incremental reach while hiding any segment below your k-anonymity floor.",
  },
  {
    id: "ai_training_sandbox",
    title: "Enterprise AI & RAG Training Sandbox",
    subtitle: "Let vetted AI teams score domain readiness, topic density & human reading quality",
    industry: "AI & Enterprise SaaS",
    complianceProfile: "SOC2-Enterprise",
    defaultAlgorithm: "ai_rag_feature_summary",
    approvedAlgorithms: ["ai_rag_feature_summary", "topic_affinity_lift", "engagement_benchmark"],
    defaultMinCohortSize: 25,
    defaultDpEnabled: true,
    defaultEpsilon: 0.4,
    maxEpsilonBudget: 4.0,
    suggestedPriceUsdc: 50,
    retentionHours: 72,
    valueProp: "License verified enterprise knowledge signals with cryptographic receipts and zero raw row extraction.",
  },
  {
    id: "regulated_cohort_study",
    title: "Regulated Finance / Health Cohort Study",
    subtitle: "De-identified multi-institution benchmarking with strict k-anonymity & ε-DP budgets",
    industry: "Healthcare & Fintech",
    complianceProfile: "HIPAA-DeID",
    defaultAlgorithm: "engagement_benchmark",
    approvedAlgorithms: ["engagement_benchmark", "audience_overlap", "topic_affinity_lift"],
    defaultMinCohortSize: 100,
    defaultDpEnabled: true,
    defaultEpsilon: 0.25,
    maxEpsilonBudget: 2.0,
    suggestedPriceUsdc: 75,
    retentionHours: 24,
    valueProp: "Enforce hard mathematical privacy budgets, k >= 100 suppression, and immutable audit trails for US compliance teams.",
  },
];

const HEX64_RE = /^(?:0x)?[0-9a-fA-F]{64}$/;

export function hashInviteCode(code: string): string {
  return crypto.createHash("sha256").update(code.trim(), "utf8").digest("hex");
}

function normalizeId(raw: string): string {
  return String(raw || "").trim().toLowerCase();
}

function isNonEmptyIdentity(raw: string): boolean {
  const n = normalizeId(raw);
  return Boolean(n && n !== ZERO_EVM_ADDRESS);
}

function safeGet<T>(map: Record<string, T> | undefined, key: string): T | undefined {
  if (!map || !key || !Object.hasOwn(map, key)) return undefined;
  return map[key];
}

function pseudonymizeId(raw: string): string {
  const h = crypto.createHash("sha256").update(normalizeId(raw), "utf8").digest("hex").slice(0, 8);
  return `partner_${h}`;
}

function escapeSolidityString(val: string): string {
  return val.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/[\r\n]/g, " ");
}

function computePrivateUnionPolicyHash(union: {
  id: string;
  complianceProfile: ComplianceProfile;
  visibility: string;
  settlementRail: SettlementRail;
  pricePerQueryUsdc: number;
  requireMemberApproval: boolean;
  requireBuyerApproval: boolean;
  publisherSplitBps: number;
  paused: boolean;
}): string {
  return ethers.keccak256(ethers.toUtf8Bytes(stableJson(union)));
}

export function extractCallerIdentities(
  session: AuthSession | null,
  hasValidApiKey: boolean,
  agentKey: StoredAgentKey | null,
  apiKeyConfigured = true
): EnterpriseCaller {
  const ids = new Set<string>();
  let primaryId = "";
  let primaryLabel = "";

  if (session?.privyUserId && isNonEmptyIdentity(session.privyUserId)) {
    const v = normalizeId(session.privyUserId);
    ids.add(v);
    if (!primaryId) {
      primaryId = v;
      primaryLabel = session.verifiedWallet || pseudonymizeId(v);
    }
  }
  if (session?.verifiedWallet && isNonEmptyIdentity(session.verifiedWallet)) {
    const v = normalizeId(session.verifiedWallet);
    ids.add(v);
    if (!primaryId) {
      primaryId = v;
      primaryLabel = session.verifiedWallet;
    }
  }
  if (session?.subject && isNonEmptyIdentity(session.subject)) {
    const v = normalizeId(session.subject);
    ids.add(v);
    if (!primaryId) {
      primaryId = v;
      primaryLabel = session.verifiedWallet || pseudonymizeId(v);
    }
  }
  if (agentKey?.tenantId && isNonEmptyIdentity(agentKey.tenantId)) {
    const v = normalizeId(agentKey.tenantId);
    ids.add(v);
    if (!primaryId) {
      primaryId = v;
      primaryLabel = sanitizeLabel(agentKey.name || agentKey.tenantId, agentKey.tenantId, 64);
    }
  }
  if (hasValidApiKey) {
    ids.add("operator");
    if (!primaryId) {
      primaryId = "operator";
      primaryLabel = "FTDP Operator";
    }
  }
  return {
    ids,
    primaryId,
    primaryLabel,
    isOperator: hasValidApiKey,
    session,
    hasValidApiKey,
    apiKeyConfigured,
  };
}

function makeSlugId(prefix: string, name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return `${prefix}_${slug || "enterprise"}_${crypto.randomBytes(4).toString("hex")}`;
}

function normalizeCompliance(raw: unknown): ComplianceProfile {
  const s = typeof raw === "string" ? raw.trim() : "";
  return (COMPLIANCE_PROFILES as readonly string[]).includes(s) ? (s as ComplianceProfile) : "SOC2-Enterprise";
}

function normalizeRail(raw: unknown): SettlementRail {
  if (raw === "ethereum-usdc" || raw === "dual") return raw;
  return "solana-usdc";
}

function normalizeHex64(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!HEX64_RE.test(trimmed)) return null;
  const hex = trimmed.replace(/^0x/i, "").toLowerCase();
  if (hex === ALL_ZERO_HASH || hex === EMPTY_SHA256_HASH) return null;
  return hex;
}

function sanitizeLabel(raw: unknown, fallback: string, maxLen = 80): string {
  const s = typeof raw === "string" ? raw.trim().replace(/[<>]/g, "") : "";
  return (s || fallback).slice(0, maxLen);
}

function assertCleanMetadata(label: string, value: string): string | null {
  const hit = scanForRawPii(value, label);
  if (hit) {
    return `Field "${label}" rejected by zero-PII guard: ${hit.reason}.`;
  }
  return null;
}

function assertZeroRawPiiInRow(row: Record<string, unknown>, index: number): string | null {
  for (const [key, value] of Object.entries(row)) {
    if (!ALLOWED_CLEAN_ROOM_ROW_KEYS.has(key)) {
      return `Row ${index}: unexpected field "${key}" rejected. Only allowlisted zero-PII clean-room fields are permitted.`;
    }
    if (value !== null && value !== undefined && typeof value === "object") {
      return `Row ${index}: nested objects or arrays in "${key}" are rejected fail-closed.`;
    }
  }
  const hit = scanForRawPii(row, `row[${index}]`, 0, ALLOWED_CLEAN_ROOM_ROW_KEYS);
  if (hit) {
    return `Row ${index}: ${hit.reason} (${hit.field}). Hash identifiers locally with SHA-256 before uploading.`;
  }
  return null;
}

function callerHasAccess(caller: { ids: Set<string>; isOperator: boolean }, target: string): boolean {
  if (caller.isOperator) return true;
  if (!isNonEmptyIdentity(target)) return false;
  return caller.ids.has(normalizeId(target));
}

function callerInList(caller: { ids: Set<string>; isOperator: boolean }, list: string[]): boolean {
  if (caller.isOperator) return true;
  for (const entry of list) {
    if (isNonEmptyIdentity(entry) && caller.ids.has(normalizeId(entry))) return true;
  }
  return false;
}

function callerCanManageDeployment(
  dep: Parameters<typeof canManageDeployment>[0],
  caller: EnterpriseCaller
): boolean {
  if (caller.isOperator) return true;
  const authCheck = canManageDeployment(
    dep,
    caller.session ?? null,
    Boolean(caller.hasValidApiKey),
    caller.apiKeyConfigured ?? true
  );
  return authCheck.allowed;
}

function sanitizeInviteForView(inv: EnterpriseInvite) {
  return {
    id: inv.id,
    role: inv.role,
    codePrefix: inv.codePrefix,
    ...(inv.restrictedTo ? { restrictedTo: pseudonymizeId(inv.restrictedTo) } : {}),
    expiresAt: inv.expiresAt,
    usedAt: inv.usedAt || null,
    usedBy: inv.usedBy ? pseudonymizeId(inv.usedBy) : null,
    createdAt: inv.createdAt,
  };
}

function normalizeParticipantShares(room: DataCleanRoomRecord): void {
  const contributors = room.participants.filter((p) => p.role === "contributor");
  if (contributors.length === 0) return;
  const baseShare = Math.floor(10000 / contributors.length);
  let remainder = 10000 - baseShare * contributors.length;
  for (const p of room.participants) {
    if (p.role === "contributor") {
      p.shareBps = baseShare + (remainder > 0 ? 1 : 0);
      if (remainder > 0) remainder -= 1;
    } else {
      p.shareBps = 0;
    }
  }
}

function findCallerEvmAddress(caller: EnterpriseCaller): string | null {
  const wallet = caller.session?.verifiedWallet;
  if (wallet && ethers.isAddress(wallet)) {
    const norm = ethers.getAddress(wallet);
    if (norm.toLowerCase() !== ZERO_EVM_ADDRESS) return norm;
  }
  for (const id of caller.ids) {
    if (ethers.isAddress(id)) {
      const norm = ethers.getAddress(id);
      if (norm.toLowerCase() !== ZERO_EVM_ADDRESS) return norm;
    }
  }
  return null;
}

function resolveOrGenerateSalt(raw: unknown): { ok: true; salt: string } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === "") {
    return { ok: true, salt: ethers.hexlify(crypto.randomBytes(32)) };
  }
  if (typeof raw !== "string") {
    return { ok: false, error: "salt must be a 0x-prefixed 32-byte hex string." };
  }
  const trimmed = raw.trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(trimmed)) {
    return { ok: false, error: "salt must be a 0x-prefixed 32-byte hex string (66 chars)." };
  }
  return { ok: true, salt: trimmed.toLowerCase() };
}

function isRevokedConsentFlags(flags: unknown): boolean {
  if (flags === 0 || flags === 0n) return true;
  if (typeof flags === "string") {
    const trimmed = flags.trim();
    if (/^\d+$/.test(trimmed)) {
      try {
        return BigInt(trimmed) === 0n;
      } catch {
        return false;
      }
    }
  }
  return false;
}

function pruneExpiredRoomDatasets(room: DataCleanRoomRecord, nowSec: number): boolean {
  const ttlSec = Math.max(1, room.retentionHours) * 3600;
  const before = room.datasets.length;
  room.datasets = room.datasets.filter((ds) => ds.uploadedAt + ttlSec > nowSec);
  return room.datasets.length !== before;
}

export function pruneAllExpiredCleanRoomDatasets(store: FtdpStore, nowSec: number): number {
  const ag = ensureAgenticState(store);
  let removed = 0;
  for (const room of Object.values(ag.cleanRooms || {})) {
    const before = room.datasets.length;
    if (pruneExpiredRoomDatasets(room, nowSec)) {
      removed += before - room.datasets.length;
      room.updatedAt = nowSec;
    }
  }
  if (removed > 0) {
    store.persist();
  }
  return removed;
}

export function sanitizePrivateUnionForCaller(
  union: PrivateDataUnionRecord,
  caller: { ids: Set<string>; isOperator: boolean }
) {
  const isOwner = callerHasAccess(caller, union.ownerId);
  const isMember = isOwner || callerInList(caller, union.approvedMembers);
  const isBuyer = isOwner || callerInList(caller, union.approvedBuyers);

  const { salt: _unionSalt, ...publicOnChainPlan } = union.onChainPlan;
  return {
    id: union.id,
    name: union.name,
    description: union.description,
    category: union.category,
    complianceProfile: union.complianceProfile,
    visibility: union.visibility,
    settlementRail: union.settlementRail,
    pricePerQueryUsdc: union.pricePerQueryUsdc,
    publisherSplitBps: union.publisherSplitBps,
    protocolFeeBps: union.protocolFeeBps,
    requireMemberApproval: union.requireMemberApproval,
    requireBuyerApproval: union.requireBuyerApproval,
    paused: union.paused,
    ownerLabel: isOwner ? union.ownerLabel : pseudonymizeId(union.ownerId),
    policyHash: union.policyHash,
    memberCount: union.approvedMembers.length,
    buyerCount: union.approvedBuyers.length,
    deploymentCount: union.deploymentIds.length,
    pixelCount: union.pixelConfigs?.length || 0,
    pixelNetworks: Array.from(new Set((union.pixelConfigs || []).map((p) => p.network))),
    myRole: isOwner ? "owner" : isMember && isBuyer ? "both" : isMember ? "member" : isBuyer ? "buyer" : "none",
    onChainPlan: isOwner ? union.onChainPlan : publicOnChainPlan,
    stats: union.stats,
    autoCreated: Boolean(union.autoCreatedForDeploymentId),
    createdAt: union.createdAt,
    updatedAt: union.updatedAt,
    ...(isMember ? { pixelConfigs: union.pixelConfigs || [] } : {}),
    ...(isOwner
      ? {
          ownerId: union.ownerId,
          ...(union.autoCreatedForDeploymentId
            ? { autoCreatedForDeploymentId: union.autoCreatedForDeploymentId }
            : {}),
          ...(union.autoCreatedDomain ? { autoCreatedDomain: union.autoCreatedDomain } : {}),
          approvedMembers: union.approvedMembers,
          approvedBuyers: union.approvedBuyers,
          deploymentIds: union.deploymentIds,
          invites: union.invites.map(sanitizeInviteForView),
        }
      : {}),
  };
}

// =============================================================================
// 1. PRIVATE DATA UNIONS (PERMISSIONED / INVITE-ONLY)
// =============================================================================

export function createPrivateUnion(
  store: FtdpStore,
  caller: EnterpriseCaller,
  body: Record<string, unknown>,
  nowSec: number
): { ok: true; union: PrivateDataUnionRecord } | { ok: false; status: number; error: string } {
  const name = sanitizeLabel(body.name, "", 100);
  if (name.length < 3) return { ok: false, status: 400, error: "Union name must be at least 3 characters." };

  const description = sanitizeLabel(
    body.description,
    "Permissioned, invite-only FTDP Data Union settled in USDC with zero raw PII exposed.",
    360
  );
  const category = sanitizeLabel(body.category, "enterprise-private", 48);

  const piiErr =
    assertCleanMetadata("name", name) ||
    assertCleanMetadata("description", description) ||
    assertCleanMetadata("category", category);
  if (piiErr) return { ok: false, status: 400, error: piiErr };

  const ag = ensureAgenticState(store);
  const allUnions = Object.values(ag.privateUnions || {});
  if (allUnions.length >= MAX_PRIVATE_UNIONS_GLOBAL) {
    return { ok: false, status: 429, error: "Global Private Data Union capacity reached." };
  }
  const ownCount = allUnions.filter(
    (u) => !u.autoCreatedForDeploymentId && callerHasAccess(caller, u.ownerId)
  ).length;
  if (!caller.isOperator && ownCount >= MAX_PRIVATE_UNIONS_PER_OWNER) {
    return { ok: false, status: 429, error: `Maximum ${MAX_PRIVATE_UNIONS_PER_OWNER} Private Data Unions per account.` };
  }

  const complianceProfile = normalizeCompliance(body.complianceProfile);
  const visibility = body.visibility === "org_private" ? "org_private" : "invite_only";
  const settlementRail = normalizeRail(body.settlementRail);

  const rawPrice = Number(body.pricePerQueryUsdc ?? 5);
  if (!Number.isFinite(rawPrice) || rawPrice < 0.01 || rawPrice > 10000) {
    return { ok: false, status: 400, error: "pricePerQueryUsdc must be between 0.01 and 10,000 USDC." };
  }
  const pricePerQueryUsdc = Number(rawPrice.toFixed(4));

  const rawSplit = Number(body.publisherSplitBps ?? 9650);
  const publisherSplitBps = Number.isFinite(rawSplit) ? Math.min(9900, Math.max(5000, Math.round(rawSplit))) : 9650;
  const protocolFeeBps = 10000 - publisherSplitBps;
  if (complianceProfile === "HIPAA-DeID" && body.differentialPrivacyEnabled === false) {
    return {
      ok: false,
      status: 400,
      error: "HIPAA-DeID Private Data Unions require differentialPrivacyEnabled=true.",
    };
  }
  const dpEnabled = complianceProfile === "HIPAA-DeID" ? true : body.differentialPrivacyEnabled !== false;
  const epsRaw = Number(body.epsilonPerQuery ?? 0.5);
  const epsilonPerQuery = Number.isFinite(epsRaw)
    ? Math.min(3.0, Math.max(0.1, Number(epsRaw.toFixed(2))))
    : 0.5;

  // org_private always forces strict member & buyer approval
  const requireMemberApproval = visibility === "org_private" ? true : body.requireMemberApproval !== false;
  const requireBuyerApproval = visibility === "org_private" ? true : body.requireBuyerApproval !== false;

  const id = makeSlugId("pdu", name);
  const saltRes = resolveOrGenerateSalt(body.salt);
  if (!saltRes.ok) return { ok: false, status: 400, error: saltRes.error };
  const creatorEvm = findCallerEvmAddress(caller);
  const unionIdDerivedFromCreator = Boolean(creatorEvm);
  const unionIdBytes32 = creatorEvm
    ? ethers.solidityPackedKeccak256(["address", "bytes32"], [creatorEvm, saltRes.salt])
    : ethers.keccak256(ethers.toUtf8Bytes(`ftdp:private-union:${id}`));
  const policyHash = computePrivateUnionPolicyHash({
    id,
    complianceProfile,
    visibility,
    settlementRail,
    pricePerQueryUsdc,
    requireMemberApproval,
    requireBuyerApproval,
    publisherSplitBps,
    paused: false,
  });

  const deploymentIds: string[] = [];
  if (Array.isArray(body.deploymentIds)) {
    const seen = new Set<string>();
    for (const d of body.deploymentIds) {
      if (typeof d !== "string" || seen.has(d)) continue;
      const dep = safeGet(store.state.deployments, d);
      if (dep && callerCanManageDeployment(dep, caller)) {
        seen.add(d);
        deploymentIds.push(d);
        if (deploymentIds.length >= MAX_LINKED_DEPLOYMENTS) break;
      }
    }
  }

  const safeSolName = escapeSolidityString(name);
  const union: PrivateDataUnionRecord = {
    id,
    name,
    description,
    category,
    complianceProfile,
    visibility,
    settlementRail,
    pricePerQueryUsdc,
    publisherSplitBps,
    protocolFeeBps,
    requireMemberApproval,
    requireBuyerApproval,
    differentialPrivacyEnabled: dpEnabled,
    epsilonPerQuery,
    paused: false,
    ownerId: caller.primaryId,
    ownerLabel: caller.primaryLabel,
    approvedMembers: [caller.primaryId],
    approvedBuyers: [caller.primaryId],
    deploymentIds,
    invites: [],
    policyHash,
    onChainPlan: {
      evmFactoryCall: `DataUnionFactory.createAdminDataUnion("${id}", "${safeSolName}", admin, [address(0), USDC], address(0), 0)`,
      evmRegistryCall: `PrivateDataUnionRegistry.registerPrivateUnion(${saltRes.salt}, splitterAddr, ${policyHash}, ${requireMemberApproval}, ${requireBuyerApproval})`,
      evmRegistryRoleMask: { member: 1, buyer: 2, both: 3 },
      solanaProgramId: SOLANA_MAINNET_PROGRAMS.adminUnion.programId,
      solanaSettlementMint: SOLANA_MAINNET_USDC_MINT,
      unionIdBytes32,
      salt: saltRes.salt,
      unionIdDerivedFromCreator,
    },
    stats: { queriesCount: 0, unbilledQueriesCount: 0, totalUsdc: 0 },
    createdAt: nowSec,
    updatedAt: nowSec,
  };

  ag.privateUnions![id] = union;
  store.persist();
  return { ok: true, union };
}

export interface AutoPrivateUnionOptions {
  domain?: string;
  category?: string;
  session?: AuthSession | null;
  nowSec?: number;
}

/**
 * Idempotently provisions a dedicated, invite-only Private Data Union for a website deployment.
 * Included on every tier (including Free Community Tier) with zero fees or utility tokens.
 */
export function ensureDeploymentPrivateUnion(
  store: FtdpStore,
  dep: {
    id: string;
    name: string;
    organizationId?: string;
    adminAddress?: string;
    ownerPrivyId?: string;
    ownerVerifiedWallet?: string;
    payoutRail?: string;
    privateUnionAutoDeleted?: boolean;
  },
  opts: AutoPrivateUnionOptions = {}
): { union: PrivateDataUnionRecord; created: boolean; changed: boolean } | null {
  if (!dep?.id || dep.privateUnionAutoDeleted) return null;
  const ag = ensureAgenticState(store);
  const allUnions = ag.privateUnions || {};

  const cleanDomain =
    typeof opts.domain === "string" && opts.domain.trim()
      ? opts.domain.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").slice(0, 120)
      : undefined;
  const safeDomain = cleanDomain && !scanForRawPii(cleanDomain, "domain") ? cleanDomain : undefined;

  const existing = Object.values(allUnions).find((u) => u.autoCreatedForDeploymentId === dep.id);
  if (existing) {
    let changed = false;
    if (!existing.deploymentIds.includes(dep.id)) {
      existing.deploymentIds.push(dep.id);
      changed = true;
    }
    if (safeDomain && !existing.autoCreatedDomain) {
      existing.autoCreatedDomain = safeDomain;
      changed = true;
    }
    if (changed) existing.updatedAt = opts.nowSec ?? Math.floor(Date.now() / 1000);
    return { union: existing, created: false, changed };
  }

  if (Object.keys(allUnions).length >= MAX_PRIVATE_UNIONS_GLOBAL) {
    return null;
  }

  const depHex = dep.id.toLowerCase().replace(/^0x/, "");
  const shortId = `pdu_site_${depHex.slice(0, 16)}`;
  const id = !Object.hasOwn(allUnions, shortId) ? shortId : `pdu_site_${depHex}`;
  if (Object.hasOwn(allUnions, id)) {
    return { union: allUnions[id], created: false, changed: false };
  }

  // Match extractCallerIdentities() priority so the owner immediately sees & controls the union
  const session = opts.session ?? null;
  const candidates: string[] = [];
  const pushCandidate = (raw?: string | null) => {
    if (!raw || typeof raw !== "string") return;
    const norm = normalizeId(raw);
    if (!isNonEmptyIdentity(norm) || norm === ZERO_EVM_ADDRESS) return;
    if (!candidates.includes(norm)) candidates.push(norm);
  };
  pushCandidate(dep.ownerPrivyId);
  pushCandidate(session?.privyUserId);
  pushCandidate(dep.ownerVerifiedWallet);
  pushCandidate(session?.verifiedWallet);
  pushCandidate(dep.adminAddress);
  pushCandidate(session?.subject);

  const ownerId = candidates[0] || "operator";
  const ownerWallet =
    candidates.find((c) => ethers.isAddress(c)) ||
    (dep.ownerVerifiedWallet && dep.ownerVerifiedWallet.toLowerCase() !== ZERO_EVM_ADDRESS
      ? normalizeId(dep.ownerVerifiedWallet)
      : undefined);
  const ownerLabel = ownerWallet
    ? ethers.isAddress(ownerWallet)
      ? ethers.getAddress(ownerWallet)
      : ownerWallet
    : ownerId === "operator"
    ? "Operator"
    : pseudonymizeId(ownerId);

  const approvedSet = new Set<string>([ownerId]);
  if (ownerWallet) approvedSet.add(ownerWallet);
  const approvedList = Array.from(approvedSet);

  const rawSiteLabel = sanitizeLabel(dep.name, safeDomain || `Website ${depHex.slice(0, 8)}`, 72);
  const siteLabel =
    rawSiteLabel.length >= 2 && !scanForRawPii(rawSiteLabel, "name")
      ? rawSiteLabel
      : safeDomain || `Website ${depHex.slice(0, 8)}`;
  const name = `${siteLabel} Private Data Union`.slice(0, 100);
  const description = sanitizeLabel(
    `Private, invite-only Data Union automatically created for ${siteLabel} (Free Community Tier included). Zero raw PII exposed; ready for consent-gated Pixel IDs and partner invites.`,
    "Private, invite-only FTDP Data Union automatically provisioned for this website.",
    360
  );
  const rawCategory = sanitizeLabel(opts.category, "website-private", 48);
  const category = !scanForRawPii(rawCategory, "category") ? rawCategory : "website-private";

  const complianceProfile: ComplianceProfile = "US-CCPA";
  const visibility = "invite_only" as const;
  const settlementRail: SettlementRail =
    dep.payoutRail === "ethereum-usdc" ? "ethereum-usdc" : "solana-usdc";
  const pricePerQueryUsdc = 5;
  const publisherSplitBps = 9650;
  const protocolFeeBps = 350;
  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);

  const salt = ethers.hexlify(crypto.randomBytes(32)).toLowerCase();
  const creatorEvm = ownerWallet && ethers.isAddress(ownerWallet) ? ethers.getAddress(ownerWallet) : null;
  const unionIdDerivedFromCreator = Boolean(creatorEvm);
  const unionIdBytes32 = creatorEvm
    ? ethers.solidityPackedKeccak256(["address", "bytes32"], [creatorEvm, salt])
    : ethers.keccak256(ethers.toUtf8Bytes(`ftdp:private-union:${id}`));
  const policyHash = computePrivateUnionPolicyHash({
    id,
    complianceProfile,
    visibility,
    settlementRail,
    pricePerQueryUsdc,
    requireMemberApproval: true,
    requireBuyerApproval: true,
    publisherSplitBps,
    paused: false,
  });

  const safeSolName = escapeSolidityString(name);
  const union: PrivateDataUnionRecord = {
    id,
    name,
    description,
    category,
    complianceProfile,
    visibility,
    settlementRail,
    pricePerQueryUsdc,
    publisherSplitBps,
    protocolFeeBps,
    requireMemberApproval: true,
    requireBuyerApproval: true,
    differentialPrivacyEnabled: true,
    epsilonPerQuery: 0.5,
    paused: false,
    ownerId,
    ownerLabel,
    approvedMembers: [...approvedList],
    approvedBuyers: [...approvedList],
    deploymentIds: [dep.id],
    autoCreatedForDeploymentId: dep.id,
    ...(safeDomain ? { autoCreatedDomain: safeDomain } : {}),
    invites: [],
    policyHash,
    onChainPlan: {
      evmFactoryCall: `DataUnionFactory.createAdminDataUnion("${id}", "${safeSolName}", admin, [address(0), USDC], address(0), 0)`,
      evmRegistryCall: `PrivateDataUnionRegistry.registerPrivateUnion(${salt}, splitterAddr, ${policyHash}, true, true)`,
      evmRegistryRoleMask: { member: 1, buyer: 2, both: 3 },
      solanaProgramId: SOLANA_MAINNET_PROGRAMS.adminUnion.programId,
      solanaSettlementMint: SOLANA_MAINNET_USDC_MINT,
      unionIdBytes32,
      salt,
      unionIdDerivedFromCreator,
    },
    stats: { queriesCount: 0, unbilledQueriesCount: 0, totalUsdc: 0 },
    createdAt: nowSec,
    updatedAt: nowSec,
  };

  ag.privateUnions![id] = union;
  return { union, created: true, changed: true };
}

export function listPrivateUnionsForCaller(
  store: FtdpStore,
  caller: { ids: Set<string>; isOperator: boolean }
) {
  const ag = ensureAgenticState(store);
  return Object.values(ag.privateUnions || {})
    .filter(
      (u) =>
        callerHasAccess(caller, u.ownerId) ||
        callerInList(caller, u.approvedMembers) ||
        callerInList(caller, u.approvedBuyers)
    )
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((u) => sanitizePrivateUnionForCaller(u, caller));
}

export function getPrivateUnionForCaller(
  store: FtdpStore,
  unionId: string,
  caller: { ids: Set<string>; isOperator: boolean }
) {
  const ag = ensureAgenticState(store);
  const union = safeGet(ag.privateUnions, unionId);
  if (!union) return { ok: false as const, status: 404, error: "Private Data Union not found" };
  const allowed =
    callerHasAccess(caller, union.ownerId) ||
    callerInList(caller, union.approvedMembers) ||
    callerInList(caller, union.approvedBuyers);
  if (!allowed) return { ok: false as const, status: 403, error: "Forbidden: private union access requires approval or invite" };
  return { ok: true as const, union, view: sanitizePrivateUnionForCaller(union, caller) };
}

export function createPrivateUnionInvite(
  store: FtdpStore,
  unionId: string,
  caller: { ids: Set<string>; isOperator: boolean },
  body: Record<string, unknown>,
  nowSec: number
) {
  const ag = ensureAgenticState(store);
  const union = safeGet(ag.privateUnions, unionId);
  if (!union) return { ok: false as const, status: 404, error: "Private Data Union not found" };
  if (!callerHasAccess(caller, union.ownerId)) {
    return { ok: false as const, status: 403, error: "Forbidden: only the union admin can issue invites" };
  }

  let role: PrivateInviteRole = "buyer";
  if (body.role !== undefined) {
    if (body.role === "member" || body.role === "buyer" || body.role === "both") {
      role = body.role;
    } else {
      return { ok: false as const, status: 400, error: 'Invalid invite role. Must be "member", "buyer", or "both".' };
    }
  }

  const ttlHoursRaw = body.expiresInHours === undefined ? 168 : Number(body.expiresInHours);
  if (!Number.isFinite(ttlHoursRaw) || ttlHoursRaw <= 0 || ttlHoursRaw > 720) {
    return { ok: false as const, status: 400, error: "expiresInHours must be a finite number between 1 and 720." };
  }

  const restrictedTo =
    typeof body.restrictedTo === "string" && isNonEmptyIdentity(body.restrictedTo)
      ? normalizeId(body.restrictedTo)
      : undefined;

  const invId = `inv_${crypto.randomBytes(6).toString("hex")}`;
  const rawCode = `ftdp_inv_${crypto.randomBytes(24).toString("base64url")}`;
  const invite: EnterpriseInvite = {
    id: invId,
    role,
    codeHash: hashInviteCode(rawCode),
    codePrefix: `ftdp_inv_••••${invId.slice(-6)}`,
    ...(restrictedTo ? { restrictedTo } : {}),
    expiresAt: nowSec + Math.round(ttlHoursRaw * 3600),
    createdAt: nowSec,
  };
  // Prefer keeping unexpired/unused invites when capping list at 200
  union.invites.unshift(invite);
  if (union.invites.length > 200) {
    const activeInv = union.invites.filter((i) => !i.usedAt && nowSec < i.expiresAt);
    const archivedInv = union.invites.filter((i) => i.usedAt || nowSec >= i.expiresAt);
    union.invites = [...activeInv, ...archivedInv].slice(0, 200);
  }
  union.updatedAt = nowSec;
  store.persist();

  const restrictedEvm = restrictedTo && ethers.isAddress(restrictedTo) ? ethers.getAddress(restrictedTo) : null;
  const onChainInviteHash = restrictedEvm
    ? ethers.keccak256(
        ethers.AbiCoder.defaultAbiCoder().encode(
          ["bytes32", "address", "string"],
          [union.onChainPlan.unionIdBytes32, restrictedEvm, rawCode]
        )
      )
    : null;

  return {
    ok: true as const,
    inviteCode: rawCode,
    invite: sanitizeInviteForView(invite),
    onChainInviteHash,
  };
}

export function joinPrivateUnionWithInvite(
  store: FtdpStore,
  unionId: string,
  caller: { ids: Set<string>; primaryId: string; isOperator: boolean },
  inviteCode: string,
  nowSec: number
) {
  const ag = ensureAgenticState(store);
  const union = safeGet(ag.privateUnions, unionId);
  if (!union) return { ok: false as const, status: 404, error: "Private Data Union not found" };
  if (union.paused) return { ok: false as const, status: 403, error: "Private Data Union is currently paused" };

  const trimmed = String(inviteCode || "").trim();
  if (!trimmed.startsWith("ftdp_inv_")) {
    return { ok: false as const, status: 400, error: "Invalid invite code format" };
  }
  const codeHash = hashInviteCode(trimmed);
  const invBuf = Buffer.from(codeHash, "hex");
  const match = union.invites.find((inv) => {
    const targetBuf = Buffer.from(inv.codeHash, "hex");
    return targetBuf.length === invBuf.length && crypto.timingSafeEqual(targetBuf, invBuf);
  });
  if (!match) return { ok: false as const, status: 403, error: "Invalid invite code for this private union" };
  if (match.usedAt) return { ok: false as const, status: 409, error: "Invite code has already been used" };
  if (nowSec >= match.expiresAt) return { ok: false as const, status: 410, error: "Invite code has expired" };
  if (match.restrictedTo && !caller.ids.has(match.restrictedTo)) {
    return { ok: false as const, status: 403, error: "Invite code is restricted to a different identity" };
  }

  const alreadyMember = callerInList(caller, union.approvedMembers);
  const alreadyBuyer = callerInList(caller, union.approvedBuyers);
  const redundantRole =
    (match.role === "member" && alreadyMember) ||
    (match.role === "buyer" && alreadyBuyer) ||
    (match.role === "both" && alreadyMember && alreadyBuyer);
  if (redundantRole) {
    return { ok: false as const, status: 409, error: "Already holds requested role(s). Invite was NOT consumed." };
  }

  const needsMemberAdd =
    (match.role === "member" || match.role === "both") && !union.approvedMembers.includes(caller.primaryId);
  const needsBuyerAdd =
    (match.role === "buyer" || match.role === "both") && !union.approvedBuyers.includes(caller.primaryId);
  if (needsMemberAdd && union.approvedMembers.length >= MAX_ALLOWLIST_ENTRIES) {
    return { ok: false as const, status: 400, error: `Maximum ${MAX_ALLOWLIST_ENTRIES} approved members reached.` };
  }
  if (needsBuyerAdd && union.approvedBuyers.length >= MAX_ALLOWLIST_ENTRIES) {
    return { ok: false as const, status: 400, error: `Maximum ${MAX_ALLOWLIST_ENTRIES} approved buyers reached.` };
  }

  match.usedAt = nowSec;
  match.usedBy = caller.primaryId;

  if (needsMemberAdd) union.approvedMembers.push(caller.primaryId);
  if (needsBuyerAdd) union.approvedBuyers.push(caller.primaryId);
  union.updatedAt = nowSec;
  store.persist();

  return { ok: true as const, union: sanitizePrivateUnionForCaller(union, caller) };
}

export function deletePrivateUnion(
  store: FtdpStore,
  unionId: string,
  caller: { ids: Set<string>; isOperator: boolean }
): { ok: true; id: string } | { ok: false; status: number; error: string } {
  const ag = ensureAgenticState(store);
  const union = safeGet(ag.privateUnions, unionId);
  if (!union) return { ok: false, status: 404, error: "Private Data Union not found" };
  if (!callerHasAccess(caller, union.ownerId)) {
    return { ok: false, status: 403, error: "Forbidden: only the union owner or operator can delete this union" };
  }
  if (union.autoCreatedForDeploymentId) {
    const dep = safeGet(store.state.deployments, union.autoCreatedForDeploymentId) as
      | (Record<string, unknown> & { privateUnionAutoDeleted?: boolean })
      | undefined;
    if (dep) {
      dep.privateUnionAutoDeleted = true;
    }
  }
  delete ag.privateUnions![unionId];
  store.persist();
  return { ok: true, id: unionId };
}

export function updatePrivateUnionAllowlist(
  store: FtdpStore,
  unionId: string,
  caller: EnterpriseCaller,
  body: Record<string, unknown>,
  nowSec: number
) {
  const ag = ensureAgenticState(store);
  const union = safeGet(ag.privateUnions, unionId);
  if (!union) return { ok: false as const, status: 404, error: "Private Data Union not found" };
  if (!callerHasAccess(caller, union.ownerId)) {
    return { ok: false as const, status: 403, error: "Forbidden: only the union admin can update allowlists" };
  }

  if (typeof body.paused === "boolean") union.paused = body.paused;
  if (typeof body.addMember === "string" && isNonEmptyIdentity(body.addMember)) {
    const id = normalizeId(body.addMember);
    if (!union.approvedMembers.includes(id)) {
      if (union.approvedMembers.length >= MAX_ALLOWLIST_ENTRIES) {
        return { ok: false as const, status: 400, error: `Maximum ${MAX_ALLOWLIST_ENTRIES} approved members per private union.` };
      }
      union.approvedMembers.push(id);
    }
  }
  if (typeof body.removeMember === "string" && isNonEmptyIdentity(body.removeMember)) {
    const id = normalizeId(body.removeMember);
    if (id === normalizeId(union.ownerId)) {
      return { ok: false as const, status: 400, error: "Cannot remove the union owner from the member allowlist." };
    }
    union.approvedMembers = union.approvedMembers.filter((m) => m !== id);
  }
  if (typeof body.addBuyer === "string" && isNonEmptyIdentity(body.addBuyer)) {
    const id = normalizeId(body.addBuyer);
    if (!union.approvedBuyers.includes(id)) {
      if (union.approvedBuyers.length >= MAX_ALLOWLIST_ENTRIES) {
        return { ok: false as const, status: 400, error: `Maximum ${MAX_ALLOWLIST_ENTRIES} approved buyers per private union.` };
      }
      union.approvedBuyers.push(id);
    }
  }
  if (typeof body.removeBuyer === "string" && isNonEmptyIdentity(body.removeBuyer)) {
    const id = normalizeId(body.removeBuyer);
    if (id === normalizeId(union.ownerId)) {
      return { ok: false as const, status: 400, error: "Cannot remove the union owner from the buyer allowlist." };
    }
    union.approvedBuyers = union.approvedBuyers.filter((b) => b !== id);
  }
  if (typeof body.addDeploymentId === "string" && body.addDeploymentId.trim()) {
    const depId = body.addDeploymentId.trim();
    const dep = safeGet(store.state.deployments, depId);
    if (!dep) return { ok: false as const, status: 404, error: "Referenced FTDP deployment not found." };
    if (!callerCanManageDeployment(dep, caller)) {
      return { ok: false as const, status: 403, error: "Forbidden: you do not own that deployment." };
    }
    if (!union.deploymentIds.includes(depId)) {
      if (union.deploymentIds.length >= MAX_LINKED_DEPLOYMENTS) {
        return { ok: false as const, status: 400, error: `Maximum ${MAX_LINKED_DEPLOYMENTS} linked deployments per private union.` };
      }
      union.deploymentIds.push(depId);
    }
  }
  if (typeof body.removeDeploymentId === "string") {
    union.deploymentIds = union.deploymentIds.filter((d) => d !== body.removeDeploymentId);
  }

  union.policyHash = computePrivateUnionPolicyHash({
    id: union.id,
    complianceProfile: union.complianceProfile,
    visibility: union.visibility,
    settlementRail: union.settlementRail,
    pricePerQueryUsdc: union.pricePerQueryUsdc,
    requireMemberApproval: union.requireMemberApproval,
    requireBuyerApproval: union.requireBuyerApproval,
    publisherSplitBps: union.publisherSplitBps,
    paused: union.paused,
  });
  union.updatedAt = nowSec;
  store.persist();
  return { ok: true as const, union: sanitizePrivateUnionForCaller(union, caller) };
}

export function queryPrivateUnion(
  store: FtdpStore,
  unionId: string,
  caller: { ids: Set<string>; primaryId: string; isOperator: boolean },
  signingSecret: string,
  nowSec: number
): { ok: true; payload: Record<string, unknown>; receipt: FtdpConsentReceipt } | { ok: false; status: number; error: string } {
  const ag = ensureAgenticState(store);
  if (ag.killSwitch?.active) {
    return { ok: false, status: 503, error: "kill_switch_active: agentic & private-union queries are temporarily halted." };
  }
  const union = safeGet(ag.privateUnions, unionId);
  if (!union) return { ok: false, status: 404, error: "Private Data Union not found" };
  if (union.paused) {
    return { ok: false, status: 403, error: "Private Data Union is paused by its administrator." };
  }

  const requiresAllowlist = union.visibility === "org_private" || union.requireBuyerApproval;
  const canQuery =
    callerHasAccess(caller, union.ownerId) ||
    !requiresAllowlist ||
    callerInList(caller, union.approvedBuyers);
  if (!canQuery) {
    return { ok: false, status: 403, error: "Forbidden: caller is not on this Private Data Union's buyer allowlist." };
  }

  const epochId = Math.floor(nowSec / 3600);
  const effectiveK =
    union.complianceProfile === "HIPAA-DeID" ? Math.max(100, MIN_PRIVATE_UNION_TOPIC_K) : MIN_PRIVATE_UNION_TOPIC_K;
  const dpEnabled = union.complianceProfile === "HIPAA-DeID" ? true : union.differentialPrivacyEnabled !== false;
  const epsilon = typeof union.epsilonPerQuery === "number" && Number.isFinite(union.epsilonPerQuery)
    ? Math.min(3.0, Math.max(0.1, union.epsilonPerQuery))
    : 0.5;
  const rhoSpent = dpEnabled ? epsilonDeltaToRho(epsilon, DEFAULT_DP_DELTA) : 0;

  // Enforce rolling 7-day cross-epoch budget per caller/union so hourly re-sampling cannot average away noise
  const crossBudget = checkAndConsumeCrossEpochBudget(store, {
    unionId: union.id,
    buyerKey: caller.primaryId,
    nowSec,
    strict: true,
    dryRun: true,
  });
  if (!crossBudget.allowed) {
    return {
      ok: false,
      status: 429,
      error: `${crossBudget.error || "cross_epoch_privacy_budget_exhausted"}: retry after ${crossBudget.retryAfterSec}s`,
    };
  }

  // Enforce cumulative per-union epsilon cap across epochs (tracked in datasetEpsilonUsage)
  if (!ag.datasetEpsilonUsage) ag.datasetEpsilonUsage = {};
  const pduBudgetKey = `pdu:${union.id}`;
  const rawPduUsage = Object.hasOwn(ag.datasetEpsilonUsage, pduBudgetKey)
    ? ag.datasetEpsilonUsage[pduBudgetKey]
    : undefined;
  const pduSpent =
    typeof rawPduUsage === "number"
      ? rawPduUsage
      : rawPduUsage && typeof rawPduUsage === "object" && typeof rawPduUsage.spent === "number"
        ? rawPduUsage.spent
        : 0;
  const pduMaxBudget = union.complianceProfile === "HIPAA-DeID" ? 2.0 : MAX_PRIVATE_UNION_EPSILON_BUDGET;
  if (!ag.privateUnionEpochSnapshots) ag.privateUnionEpochSnapshots = {};
  const snapshotKey = `${union.id}:${epochId}`;
  const cachedSnapshot = Object.hasOwn(ag.privateUnionEpochSnapshots, snapshotKey)
    ? ag.privateUnionEpochSnapshots[snapshotKey]
    : undefined;
  if (!cachedSnapshot && dpEnabled && pduSpent + epsilon > pduMaxBudget + 1e-9) {
    return {
      ok: false,
      status: 429,
      error: `private_union_privacy_budget_exhausted: cumulative ε (${pduSpent.toFixed(2)} / ${pduMaxBudget.toFixed(2)}) reached.`,
    };
  }

  let totalEvents = 0;
  let topTopics: Array<{ topic: string; events: number }> = [];
  let revRoot = "";
  let consentRoot = "";
  const schema = {
    unionId: union.id,
    complianceProfile: union.complianceProfile,
    piiFields: 0,
    totalEvents: "integer",
    topTopics: "array<{topic, events}>",
  };
  const schemaHash = computeSchemaHash(schema);

  if (cachedSnapshot) {
    const cached = JSON.parse(JSON.stringify(cachedSnapshot.payload)) as Record<string, unknown>;
    totalEvents = typeof cached.totalEvents === "number" ? cached.totalEvents : 0;
    topTopics = Array.isArray(cached.topTopics) ? (cached.topTopics as Array<{ topic: string; events: number }>) : [];
    consentRoot = typeof cached.consentRoot === "string" ? cached.consentRoot : ALL_ZERO_HASH;
    revRoot = typeof cached.revocationRoot === "string" ? cached.revocationRoot : ALL_ZERO_HASH;
  } else {
    const revokedHashes = new Set<string>();
    for (const r of ag.forcedRevocations || []) {
      const rUnion = String(r.unionId || "").trim();
      if (rUnion && rUnion !== "*" && rUnion !== union.id) continue;
      if (r.consentHash) revokedHashes.add(String(r.consentHash).toLowerCase());
      if (r.userPubkeyHash) revokedHashes.add(String(r.userPubkeyHash).toLowerCase());
    }

    const topicCounts: Record<string, number> = Object.create(null);
    const topicUsers = new Map<string, Set<string>>();
    const userTopicCounts = new Map<string, number>();
    const allUsers = new Set<string>();
    const depRoots: string[] = [];

    for (const depId of union.deploymentIds) {
      const dep = safeGet(store.state.deployments, depId);
      if (!dep) continue;
      depRoots.push(store.buildConsentTree(depId).root);
      const depUserFlags = store.state.userFlags[depId];
      for (const chunk of store.iterateAnonRecords(depId, { batchSize: 1000 })) {
        for (const r of chunk) {
          const uidHashLower = String(r.meta.uidHash || "").trim().toLowerCase();
          if (!uidHashLower) continue; // Never substitute recordId/timestamp (prevents empty-uidHash k inflation)
          if (revokedHashes.has(uidHashLower)) continue;
          if (isRevokedConsentFlags(r.flags)) continue;
          if (depUserFlags && Object.hasOwn(depUserFlags, uidHashLower) && isRevokedConsentFlags(depUserFlags[uidHashLower])) {
            continue;
          }
          const topic = typeof r.anon.topic === "string" && r.anon.topic.trim() ? r.anon.topic.trim() : "general";
          const actorKey = uidHashLower;
          const utKey = `${actorKey}:${topic}`;
          const priorUt = userTopicCounts.get(utKey) || 0;
          if (priorUt >= MAX_PRIVATE_UNION_EVENTS_PER_USER_TOPIC) continue;
          userTopicCounts.set(utKey, priorUt + 1);

          totalEvents += 1;
          allUsers.add(actorKey);
          topicCounts[topic] = (topicCounts[topic] || 0) + 1;
          let uSet = topicUsers.get(topic);
          if (!uSet) {
            uSet = new Set<string>();
            topicUsers.set(topic, uSet);
          }
          uSet.add(actorKey);
        }
      }
    }

    // Enforce k-anonymity minimum on BOTH events AND distinct users per topic bucket
    let otherCount = 0;
    const otherUsers = new Set<string>();
    const safeEntries: Array<{ topic: string; events: number }> = [];
    for (const [topic, events] of Object.entries(topicCounts)) {
      const users = topicUsers.get(topic) || new Set<string>();
      if (events < effectiveK || users.size < effectiveK) {
        otherCount += events;
        for (const u of users) otherUsers.add(u);
      } else {
        safeEntries.push({ topic, events });
      }
    }
    safeEntries.sort((a, b) => b.events - a.events);
    if (safeEntries.length > 12) {
      for (const extra of safeEntries.splice(12)) {
        otherCount += extra.events;
        const users = topicUsers.get(extra.topic);
        if (users) for (const u of users) otherUsers.add(u);
      }
    }
    // Complementary suppression so totalEvents - sum(topTopics) never reveals a small otherCount < k
    while (
      otherCount > 0 &&
      (otherCount < effectiveK || otherUsers.size < effectiveK) &&
      safeEntries.length > 0
    ) {
      const smallest = safeEntries.pop()!;
      otherCount += smallest.events;
      const users = topicUsers.get(smallest.topic);
      if (users) for (const u of users) otherUsers.add(u);
    }
    topTopics = [...safeEntries];
    if (otherCount >= effectiveK && otherUsers.size >= effectiveK) {
      topTopics.push({ topic: "other_aggregated", events: otherCount });
    }

    if (dpEnabled && topTopics.length > 0) {
      const stream = createDeterministicByteStream(getOrInitEpochNoiseSecret(store), `pdu:${union.id}:${epochId}`);
      // Apply Math.SQRT2 replace/swap adjacency factor (consistent with x402.ts & clean-room PSI jobs)
      const sigmaSq = rhoToSigmaSquared(
        rhoSpent / Math.max(1, topTopics.length),
        MAX_PRIVATE_UNION_EVENTS_PER_USER_TOPIC * Math.SQRT2
      );
      topTopics = topTopics
        .map((entry) => ({
          topic: entry.topic,
          events: Math.max(0, entry.events + sampleDiscreteGaussian(sigmaSq, stream)),
        }))
        .filter((entry) => entry.events > 0)
        .sort((a, b) => b.events - a.events || a.topic.localeCompare(b.topic));
      totalEvents = topTopics.reduce((acc, entry) => acc + entry.events, 0);
    } else if (
      topTopics.length === 0 &&
      (allUsers.size < effectiveK || otherCount < effectiveK)
    ) {
      totalEvents = 0;
    } else {
      totalEvents = topTopics.reduce((acc, entry) => acc + entry.events, 0);
    }

    revRoot = computeCanonicalRevocationSetRoot(Array.from(revokedHashes));
    const topicsDigest = ethers.keccak256(ethers.toUtf8Bytes(stableJson(topTopics)));
    consentRoot = ethers.keccak256(
      ethers.toUtf8Bytes(
        stableJson({
          unionId: union.id,
          deploymentRoots: depRoots.sort(),
          revocationRoot: revRoot,
          topicsDigest,
          totalEvents,
        })
      )
    );

    // Prune ONLY strictly older epochs; never evict active current-epoch frozen snapshots
    for (const [k, snap] of Object.entries(ag.privateUnionEpochSnapshots)) {
      if (snap.epochId < epochId) {
        delete ag.privateUnionEpochSnapshots[k];
      }
    }
    ag.privateUnionEpochSnapshots[snapshotKey] = {
      key: snapshotKey,
      unionId: union.id,
      epochId,
      createdAt: nowSec,
      payload: {
        totalEvents,
        topTopics: JSON.parse(JSON.stringify(topTopics)),
        consentRoot,
        revocationRoot: revRoot,
      },
    };
    if (dpEnabled) {
      ag.datasetEpsilonUsage[pduBudgetKey] = {
        spent: Number((pduSpent + epsilon).toFixed(4)),
        maxBudget: pduMaxBudget,
        dpRequired: true,
        updatedAt: nowSec,
      };
    }
  }
  checkAndConsumeCrossEpochBudget(store, {
    unionId: union.id,
    buyerKey: caller.primaryId,
    nowSec,
    strict: true,
    dryRun: false,
  });
  // Plain POST /v1/private-unions/:id/query does not collect an x402 payment proof;
  // issue a clearly typed unbilled private_union_query receipt (amountUsdc: 0) in a separate bounded map.
  const receipt = issueConsentReceipt({
    unionId: union.id,
    contributorCount: Math.max(union.approvedMembers.length, union.deploymentIds.length),
    consentRoot,
    schemaHash,
    timestamp: nowSec,
    licenseType: "private_union_query",
    signingSecret,
    buyerActorId: caller.primaryId,
    amountUsdc: 0,
  });
  if (!ag.privateUnionReceipts) ag.privateUnionReceipts = {};
  ag.privateUnionReceipts[receipt.receiptId] = receipt;
  pruneAgenticMap(ag.privateUnionReceipts, MAX_RECEIPTS, (r) => r.timestamp);

  union.stats.queriesCount += 1;
  union.stats.unbilledQueriesCount = (union.stats.unbilledQueriesCount || 0) + 1;
  union.updatedAt = nowSec;
  store.persist();

  const publisherShareUsdc = Number(((union.pricePerQueryUsdc * union.publisherSplitBps) / 10000).toFixed(4));
  const protocolFeeUsdc = Number((union.pricePerQueryUsdc - publisherShareUsdc).toFixed(4));

  return {
    ok: true,
    receipt,
    payload: {
      unionId: union.id,
      name: union.name,
      complianceProfile: union.complianceProfile,
      permissioned: true,
      billed: false,
      piiFields: 0,
      rowsExposed: 0,
      totalEvents,
      contributorCount: union.approvedMembers.length,
      linkedDeployments: union.deploymentIds.length,
      topTopics:
        topTopics.length > 0
          ? topTopics
          : [
              { topic: "enterprise-research", events: 0 },
              { topic: "no-events-yet-link-deployment", events: 0 },
            ],
      settlement: {
        rail: union.settlementRail,
        priceUsdc: union.pricePerQueryUsdc,
        quotedPublisherShareUsdc: publisherShareUsdc,
        quotedProtocolFeeUsdc: protocolFeeUsdc,
        publisherSplitPct: Number((union.publisherSplitBps / 100).toFixed(2)),
      },
      privacyGuarantees: {
        mechanism: dpEnabled ? "discrete-gaussian-zcdp" : "none",
        epochId,
        kThreshold: effectiveK,
        maxEventsPerUserTopic: MAX_PRIVATE_UNION_EVENTS_PER_USER_TOPIC,
        epsilon: dpEnabled ? epsilon : 0,
        delta: DEFAULT_DP_DELTA,
        rhoSpent,
      },
      queriedAt: nowSec,
    },
  };
}

// =============================================================================
// 2. ENTERPRISE DATA CLEAN ROOMS (PSI + k-ANONYMITY + DISCRETE GAUSSIAN zCDP)
// =============================================================================

function deterministicSeededHash(seed: string): string {
  return crypto.createHash("sha256").update(seed, "utf8").digest("hex");
}

function buildSyntheticCleanRoomDatasets(): CleanRoomDataset[] {
  const segments = [
    { name: "outdoor-runners", topic: "running-shoes", count: 420, overlapRate: 0.44, convRate: 0.14, avgRev: 148 },
    { name: "home-buyers-q4", topic: "real-estate", count: 310, overlapRate: 0.38, convRate: 0.08, avgRev: 320 },
    { name: "ev-shoppers", topic: "electric-vehicles", count: 240, overlapRate: 0.36, convRate: 0.11, avgRev: 215 },
    { name: "fintech-founders", topic: "b2b-saas", count: 165, overlapRate: 0.42, convRate: 0.19, avgRev: 290 },
    { name: "luxury-watch-collectors", topic: "luxury-goods", count: 62, overlapRate: 0.34, convRate: 0.16, avgRev: 680 },
    { name: "rare-oncology-researchers", topic: "specialty-health", count: 28, overlapRate: 0.39, convRate: 0.09, avgRev: 195 },
    { name: "vip-private-aviation", topic: "private-travel", count: 15, overlapRate: 0.4, convRate: 0.2, avgRev: 940 },
  ];

  const brandRows: HashedCleanRoomRow[] = [];
  const publisherRows: HashedCleanRoomRow[] = [];
  let keyCounter = 0;

  for (const seg of segments) {
    const overlapCount = Math.round(seg.count * seg.overlapRate);
    for (let i = 0; i < seg.count; i++) {
      const kHash = deterministicSeededHash(`ftdp:demo-cleanroom:shared:${seg.name}:${i}`);
      const isOverlap = i < overlapCount;
      const converted = i % Math.max(1, Math.round(1 / seg.convRate)) === 0;
      brandRows.push({
        keyHash: kHash,
        segment: seg.name,
        topic: seg.topic,
        converted,
        revenueUsdc: converted ? seg.avgRev : 0,
        exposed: isOverlap,
        dwellSeconds: 42 + ((keyCounter * 7) % 80),
        scrollPct: 58 + ((keyCounter * 5) % 40),
        returning: i % 3 === 0,
      });

      if (isOverlap) {
        publisherRows.push({
          keyHash: kHash,
          segment: seg.name,
          topic: seg.topic,
          exposed: true,
          dwellSeconds: 65 + ((keyCounter * 11) % 110),
          scrollPct: 72 + ((keyCounter * 3) % 27),
          returning: i % 2 === 0,
        });
      }
      keyCounter += 1;
    }

    const pubOnly = Math.round(seg.count * 0.65);
    for (let j = 0; j < pubOnly; j++) {
      const pHash = deterministicSeededHash(`ftdp:demo-cleanroom:pubonly:${seg.name}:${j}`);
      publisherRows.push({
        keyHash: pHash,
        segment: seg.name,
        topic: seg.topic,
        exposed: false,
        dwellSeconds: 38 + ((j * 9) % 75),
        scrollPct: 52 + ((j * 4) % 43),
        returning: j % 4 === 0,
      });
    }
  }

  return [
    {
      id: "ds_demo_brand_crm",
      name: "US Retail Brand First-Party CRM (SHA-256 Hashed)",
      partnerId: "partner_brand",
      partnerLabel: "Retail Brand Partner (Synthetic Demo)",
      kind: "hashed_cohort",
      rowCount: brandRows.length,
      distinctKeys: brandRows.length,
      topics: segments.map((s) => s.topic),
      hashedRows: brandRows,
      uploadedAt: 1735689600,
    },
    {
      id: "ds_demo_publisher_network",
      name: "Fair Trade Publisher Media Network (SHA-256 Hashed)",
      partnerId: "partner_publisher",
      partnerLabel: "Publisher Network Partner (Synthetic Demo)",
      kind: "hashed_cohort",
      rowCount: publisherRows.length,
      distinctKeys: publisherRows.length,
      topics: segments.map((s) => s.topic),
      hashedRows: publisherRows,
      uploadedAt: 1735689600,
    },
  ];
}

// Memoized once at module load to eliminate 2,046 SHA-256 hashes per /simulate request
const CACHED_SYNTHETIC_DATASETS: CleanRoomDataset[] = buildSyntheticCleanRoomDatasets();

function materializeDeploymentDataset(store: FtdpStore, ds: CleanRoomDataset): HashedCleanRoomRow[] {
  if (Array.isArray(ds.hashedRows) && ds.hashedRows.length > 0) return ds.hashedRows;
  if (ds.kind === "deployment" && ds.deploymentId) {
    const ag = ensureAgenticState(store);
    const revokedHashes = new Set<string>();
    for (const r of ag.forcedRevocations || []) {
      if (r.consentHash) revokedHashes.add(String(r.consentHash).toLowerCase());
      if (r.userPubkeyHash) revokedHashes.add(String(r.userPubkeyHash).toLowerCase());
    }
    const depUserFlags = store.state.userFlags[ds.deploymentId];
    const recs = store.getRecentAnonRecords(ds.deploymentId, { limit: MAX_ROWS_PER_ROOM });
    const out: HashedCleanRoomRow[] = [];
    for (const r of recs) {
      const uidHashLower = String(r.meta.uidHash || "").toLowerCase();
      if (revokedHashes.has(uidHashLower)) continue;
      if (isRevokedConsentFlags(r.flags)) continue;
      if (depUserFlags && Object.hasOwn(depUserFlags, uidHashLower) && isRevokedConsentFlags(depUserFlags[uidHashLower])) {
        continue;
      }
      const keyHash = normalizeHex64(r.meta.uidHash) || deterministicSeededHash(r.meta.uidHash || r.meta.recordId);
      const topic = typeof r.anon.topic === "string" && r.anon.topic.trim() ? r.anon.topic.trim() : "general";
      out.push({
        keyHash,
        segment: topic,
        topic,
        exposed: true,
        converted: Boolean(r.anon.event === "purchase" || r.anon.event === "form_submit"),
        revenueUsdc: typeof r.anon.value === "number" && Number.isFinite(r.anon.value) ? Math.max(0, r.anon.value) : 0,
        dwellSeconds: typeof r.anon.activeReadSeconds === "number" ? Math.max(0, r.anon.activeReadSeconds) : 35,
        scrollPct: typeof r.anon.maxScrollPct === "number" ? Math.min(100, Math.max(0, r.anon.maxScrollPct)) : 60,
        returning: Boolean(r.anon.isReturningReader),
      });
    }
    return out;
  }
  return [];
}

function aggregateRowsByKey(rows: HashedCleanRoomRow[]): Map<string, HashedCleanRoomRow> {
  const map = new Map<string, HashedCleanRoomRow>();
  for (const row of rows) {
    const existing = map.get(row.keyHash);
    if (!existing) {
      map.set(row.keyHash, { ...row });
    } else {
      existing.converted = Boolean(existing.converted || row.converted);
      existing.revenueUsdc = (existing.revenueUsdc ?? 0) + (row.revenueUsdc ?? 0);
      existing.exposed = Boolean(existing.exposed || row.exposed);
      existing.returning = Boolean(existing.returning || row.returning);
      if (typeof row.dwellSeconds === "number") {
        existing.dwellSeconds = typeof existing.dwellSeconds === "number"
          ? (existing.dwellSeconds + row.dwellSeconds) / 2
          : row.dwellSeconds;
      }
      if (typeof row.scrollPct === "number") {
        existing.scrollPct = typeof existing.scrollPct === "number"
          ? Math.max(existing.scrollPct, row.scrollPct)
          : row.scrollPct;
      }
    }
  }
  return map;
}

export interface CleanRoomComputeOutput {
  roomId: string;
  algorithm: CleanRoomAlgorithm;
  rowsExposed: 0;
  piiFields: 0;
  minCohortSize: number;
  differentialPrivacy: {
    enabled: boolean;
    epsilonSpent: number;
    mechanism: "discrete-gaussian-zcdp" | "none";
    delta: number;
    rhoSpent: number;
  };
  partners: Array<{
    partnerId: string;
    partnerLabel: string;
    distinctRecords: number;
    sharePct: number;
    payoutUsdc: number;
    quotedPayoutUsdc?: number;
  }>;
  summary: {
    totalUniquePartnerA: number;
    totalUniquePartnerB: number;
    matchedOverlap: number;
    overlapPctOfA: number;
    overlapPctOfB: number;
    jaccardIndexPct: number;
    incrementalReach: number;
    suppressedSegmentsCount: number;
    attributedRevenueUsdc?: number;
    conversionLiftPct?: number;
    estimatedRoas?: number;
    avgDwellSeconds?: number;
    avgScrollPct?: number;
    returningRatePct?: number;
    readinessScore?: number;
  };
  segments: Array<{
    segment: string;
    topic: string;
    matchedCount: number | null;
    partnerACount: number | null;
    partnerBCount: number | null;
    conversionRatePct: number | null;
    affinityIndex: number | null;
    avgDwellSeconds: number | null;
    suppressed: boolean;
    suppressionReason?: "below_k_anonymity_threshold" | "complementary_suppression";
  }>;
  settlement: {
    billed?: false;
    priceUsdc: number;
    publisherPoolUsdc: number;
    foundationFeeUsdc: number;
    quotedPriceUsdc?: number;
    quotedPublisherPoolUsdc?: number;
    quotedFoundationFeeUsdc?: number;
    splitRatio: "96.5% Partners / 3.5% Foundation";
  };
  attestation: {
    datasetsRoot: string;
    resultCidHash: string;
    attestationHash: string;
    attestationSignature?: string;
    verifiedAt: number;
  };
}

function computeSingleDatasetMerkleRootHex(dataset: CleanRoomDataset, rows: HashedCleanRoomRow[]): string {
  const rowDigests = rows.map((r) =>
    rfc6962LeafHash(
      Buffer.from(
        stableJson({
          keyHash: r.keyHash,
          segment: r.segment,
          topic: r.topic,
          converted: Boolean(r.converted),
          revenueUsdc: r.revenueUsdc ?? 0,
          exposed: Boolean(r.exposed),
          dwellSeconds: r.dwellSeconds ?? 0,
          scrollPct: r.scrollPct ?? 0,
          returning: Boolean(r.returning),
        }),
        "utf8"
      )
    )
  );
  if (rowDigests.length > 0) {
    return buildRfc6962MerkleTree(rowDigests).rootHex;
  }
  return rfc6962LeafHash(Buffer.from(`empty:${dataset.id}`, "utf8")).toString("hex");
}

function buildDatasetRowsMerkleRoot(datasets: Array<{ dataset: CleanRoomDataset; rows: HashedCleanRoomRow[] }>): string {
  const leaves = datasets.map((d) => Buffer.from(computeSingleDatasetMerkleRootHex(d.dataset, d.rows), "hex"));
  return `0x${buildRfc6962MerkleTree(leaves).rootHex}`;
}

export function executeCleanRoomAlgorithm(params: {
  roomId: string;
  datasets: Array<{ dataset: CleanRoomDataset; rows: HashedCleanRoomRow[] }>;
  algorithm: CleanRoomAlgorithm;
  minCohortSize: number;
  differentialPrivacyEnabled: boolean;
  epsilon: number;
  priceUsdc: number;
  nowSec: number;
  signingSecret?: string;
  noiseSecret?: string;
  dpSeed?: string;
}): CleanRoomComputeOutput {
  const {
    roomId,
    datasets,
    algorithm,
    minCohortSize,
    differentialPrivacyEnabled,
    epsilon,
    priceUsdc,
    nowSec,
    signingSecret,
    noiseSecret,
    dpSeed,
  } = params;
  const dsA = datasets[0];
  const dsB = datasets[1];

  const mapA = aggregateRowsByKey(dsA.rows);
  const mapB = aggregateRowsByKey(dsB.rows);

  const datasetsRoot = buildDatasetRowsMerkleRoot(datasets);
  // Zero-concentrated differential privacy (zCDP) budget split dynamically across the actual
  // count of released scalars (12 summary stats + 6 per unsuppressed segment) with sqrt(2)
  // replace/swap adjacency sensitivity using exact integer Discrete Gaussian noise (CKS20).
  const jobRho = differentialPrivacyEnabled ? epsilonDeltaToRho(epsilon, DEFAULT_DP_DELTA) : 0;
  const dpStream = differentialPrivacyEnabled && noiseSecret
    ? createDeterministicByteStream(
        noiseSecret,
        dpSeed || `dcr:${roomId}:${Math.floor(nowSec / 3600)}:${algorithm}:${datasetsRoot}`
      )
    : undefined;

  const segAgg = new Map<
    string,
    {
      segment: string;
      topic: string;
      aCount: number;
      bCount: number;
      matched: number;
      matchedConverted: number;
      dwellSum: number;
      dwellCount: number;
    }
  >();

  const touchSeg = (seg: string, topic: string) => {
    const key = JSON.stringify([seg, topic]);
    let e = segAgg.get(key);
    if (!e) {
      e = {
        segment: seg,
        topic,
        aCount: 0,
        bCount: 0,
        matched: 0,
        matchedConverted: 0,
        dwellSum: 0,
        dwellCount: 0,
      };
      segAgg.set(key, e);
    }
    return e;
  };

  let rawOverlap = 0;
  let exposedConv = 0;
  let controlConv = 0;
  let controlCount = 0;
  let totalRevenue = 0;
  let totalDwellSum = 0;
  let totalDwellN = 0;
  let totalScrollSum = 0;
  let totalScrollN = 0;
  let totalReturningN = 0;

  for (const [k, rowA] of mapA.entries()) {
    const entry = touchSeg(rowA.segment || rowA.topic || "general", rowA.topic || "general");
    entry.aCount += 1;
    const rowB = mapB.get(k);
    if (rowB) {
      rawOverlap += 1;
      entry.matched += 1;
      if (rowA.converted) {
        exposedConv += 1;
        entry.matchedConverted += 1;
        const clippedRev = Math.min(1000, Math.max(0, rowA.revenueUsdc ?? 0));
        totalRevenue += clippedRev;
      }
      const d = rowB.dwellSeconds ?? rowA.dwellSeconds;
      if (typeof d === "number" && Number.isFinite(d)) {
        const clippedDwell = Math.min(600, Math.max(0, d));
        entry.dwellSum += clippedDwell;
        entry.dwellCount += 1;
        totalDwellSum += clippedDwell;
        totalDwellN += 1;
      }
      const s = rowB.scrollPct ?? rowA.scrollPct;
      if (typeof s === "number" && Number.isFinite(s)) {
        const clippedScroll = Math.min(100, Math.max(0, s));
        totalScrollSum += clippedScroll;
        totalScrollN += 1;
      }
      if (rowB.returning || rowA.returning) {
        totalReturningN += 1;
      }
    } else {
      controlCount += 1;
      if (rowA.converted) {
        controlConv += 1;
      }
    }
  }

  for (const [, rowB] of mapB.entries()) {
    const entry = touchSeg(rowB.segment || rowB.topic || "general", rowB.topic || "general");
    entry.bCount += 1;
  }

  const totalA = mapA.size;
  const totalB = mapB.size;

  // Determine suppressed cohorts FIRST (primary k-anonymity + complementary suppression)
  // so zCDP rhoPerStat divides across the exact released scalar count (12 + 6 * unsuppressedCount).
  const rawEntries = Array.from(segAgg.values());
  const suppressionMap = new Map<typeof rawEntries[number], "below_k_anonymity_threshold">();
  for (const s of rawEntries) {
    if (s.matched < minCohortSize) {
      suppressionMap.set(s, "below_k_anonymity_threshold");
    }
  }
  if (suppressionMap.size === 1 && rawEntries.length > 1) {
    const nextSmallest = rawEntries
      .filter((s) => !suppressionMap.has(s))
      .sort((a, b) => a.matched - b.matched)[0];
    if (nextSmallest) {
      suppressionMap.set(nextSmallest, "below_k_anonymity_threshold");
    }
  }
  if (!differentialPrivacyEnabled && suppressionMap.size >= 2) {
    let suppressedSum = 0;
    for (const s of suppressionMap.keys()) suppressedSum += s.matched;
    const candidates = rawEntries
      .filter((s) => !suppressionMap.has(s))
      .sort((a, b) => a.matched - b.matched);
    for (const cand of candidates) {
      if (suppressedSum >= 2 * minCohortSize) break;
      suppressionMap.set(cand, "below_k_anonymity_threshold");
      suppressedSum += cand.matched;
    }
  }

  const unsuppressedCount = rawEntries.length - suppressionMap.size;
  const totalReleasedScalars = 12 + 6 * Math.max(0, unsuppressedCount);
  const rhoPerStat = jobRho / Math.max(12, totalReleasedScalars);
  const addNoise = (val: number, sensitivity = 1) =>
    differentialPrivacyEnabled
      ? Math.max(0, val + sampleDiscreteGaussian(rhoToSigmaSquared(rhoPerStat, sensitivity * Math.SQRT2), dpStream))
      : val;
  const addFloatNoise = (val: number, sensitivity = 1) =>
    differentialPrivacyEnabled
      ? Math.max(0, val + sampleDiscreteGaussian(rhoToSigmaSquared(rhoPerStat, sensitivity * Math.SQRT2), dpStream))
      : val;

  // All public totals & percentages MUST derive strictly from post-processed noisy counts (zero raw leaks)
  const overlapSuppressed = rawOverlap < minCohortSize;
  const noisyTotalA = addNoise(totalA);
  const noisyTotalB = addNoise(totalB);
  const displayedOverlap = overlapSuppressed ? 0 : addNoise(rawOverlap);
  const noisyUnion = Math.max(1, noisyTotalA + noisyTotalB - displayedOverlap);
  const noisyBaseOverlapRate = displayedOverlap / Math.max(1, noisyTotalA);

  const unsuppressedSegments: CleanRoomComputeOutput["segments"] = [];
  const suppressedSegments: CleanRoomComputeOutput["segments"] = [];

  for (const s of rawEntries) {
    const reason = suppressionMap.get(s);
    if (reason) {
      suppressedSegments.push({
        segment: `suppressed_cohort_${suppressedSegments.length + 1}`,
        topic: "suppressed",
        matchedCount: null,
        partnerACount: null,
        partnerBCount: null,
        conversionRatePct: null,
        affinityIndex: null,
        avgDwellSeconds: null,
        suppressed: true,
        suppressionReason: "below_k_anonymity_threshold",
      });
      continue;
    }
    const noisyMatched = Math.max(0, addNoise(s.matched));
    const noisyA = Math.max(0, addNoise(s.aCount));
    const noisyB = Math.max(0, addNoise(s.bCount));
    const noisyMatchedConv = Math.min(noisyMatched, Math.max(0, addNoise(s.matchedConverted)));
    const noisyDwellSum = addFloatNoise(s.dwellSum, 600);
    const noisyDwellN = addNoise(s.dwellCount);
    const segOverlapRate = noisyMatched / Math.max(1, noisyA);
    // In non-DP mode, suppress exact partner residuals (aCount-matched, bCount-matched, matchedConverted)
    const suppressNonDpResiduals = !differentialPrivacyEnabled;
    unsuppressedSegments.push({
      segment: s.segment,
      topic: s.topic,
      matchedCount: noisyMatched,
      partnerACount: suppressNonDpResiduals ? null : noisyA,
      partnerBCount: suppressNonDpResiduals ? null : noisyB,
      conversionRatePct: suppressNonDpResiduals
        ? null
        : Number(((noisyMatchedConv / Math.max(1, noisyMatched)) * 100).toFixed(1)),
      affinityIndex: suppressNonDpResiduals
        ? null
        : Math.round((segOverlapRate / Math.max(0.01, noisyBaseOverlapRate)) * 100),
      avgDwellSeconds:
        s.dwellCount >= minCohortSize && noisyDwellN > 0
          ? Math.min(600, Math.round(noisyDwellSum / noisyDwellN))
          : null,
      suppressed: false,
    });
  }

  // Sort unsuppressed segments strictly by NOISY matched count (never true order)
  unsuppressedSegments.sort((a, b) => (b.matchedCount ?? 0) - (a.matchedCount ?? 0));
  const segments = [...unsuppressedSegments, ...suppressedSegments];
  const suppressedSegmentsCount = suppressedSegments.length;

  // All summary metrics strictly zeroed if rawOverlap < k; otherwise computed from clipped & DP-noised aggregates
  const noisyExposedConv = overlapSuppressed ? 0 : Math.min(displayedOverlap, addNoise(exposedConv));
  const noisyControlCount = addNoise(controlCount);
  const noisyControlConv = Math.min(noisyControlCount, addNoise(controlConv));
  const exposedRate = overlapSuppressed ? 0 : noisyExposedConv / Math.max(1, displayedOverlap);
  const controlRate = noisyControlConv / Math.max(1, noisyControlCount);
  const liftPct =
    overlapSuppressed || controlRate <= 0
      ? 0
      : Number((((exposedRate - controlRate) / controlRate) * 100).toFixed(1));
  const noisyRevenue = overlapSuppressed ? 0 : Math.round(addFloatNoise(totalRevenue, 1000));
  const avgDwell =
    overlapSuppressed || totalDwellN < minCohortSize
      ? 0
      : Math.min(600, Math.round(addFloatNoise(totalDwellSum, 600) / Math.max(1, addNoise(totalDwellN))));
  const avgScroll =
    overlapSuppressed || totalScrollN < minCohortSize
      ? 0
      : Math.min(100, Math.round(addFloatNoise(totalScrollSum, 100) / Math.max(1, addNoise(totalScrollN))));
  const returningRate = overlapSuppressed
    ? 0
    : Number(((Math.min(displayedOverlap, addNoise(totalReturningN)) / Math.max(1, displayedOverlap)) * 100).toFixed(1));

  const publisherPoolUsdc = Number(((priceUsdc * 9650) / 10000).toFixed(4));
  const foundationFeeUsdc = Number((priceUsdc - publisherPoolUsdc).toFixed(4));

  // Derive partner share & payout strictly from post-processed noisy totals (zero exact record leakage)
  const totalNoisyPartnerRows = Math.max(1, noisyTotalA + noisyTotalB);
  const shareA = noisyTotalA / totalNoisyPartnerRows;
  const payoutA = Number((publisherPoolUsdc * shareA).toFixed(4));
  const partners = [
    {
      partnerId: dsA.dataset.partnerId,
      partnerLabel: dsA.dataset.partnerLabel,
      distinctRecords: noisyTotalA,
      sharePct: Number((shareA * 100).toFixed(1)),
      payoutUsdc: payoutA,
      quotedPayoutUsdc: payoutA,
    },
    {
      partnerId: dsB.dataset.partnerId,
      partnerLabel: dsB.dataset.partnerLabel,
      distinctRecords: noisyTotalB,
      sharePct: Number(((1 - shareA) * 100).toFixed(1)),
      payoutUsdc: Number((publisherPoolUsdc - payoutA).toFixed(4)),
      quotedPayoutUsdc: Number((publisherPoolUsdc - payoutA).toFixed(4)),
    },
  ];

  const summary: CleanRoomComputeOutput["summary"] = {
    totalUniquePartnerA: noisyTotalA,
    totalUniquePartnerB: noisyTotalB,
    matchedOverlap: displayedOverlap,
    overlapPctOfA: overlapSuppressed ? 0 : Number(((displayedOverlap / Math.max(1, noisyTotalA)) * 100).toFixed(1)),
    overlapPctOfB: overlapSuppressed ? 0 : Number(((displayedOverlap / Math.max(1, noisyTotalB)) * 100).toFixed(1)),
    jaccardIndexPct: overlapSuppressed ? 0 : Number(((displayedOverlap / noisyUnion) * 100).toFixed(1)),
    incrementalReach:
      overlapSuppressed || !differentialPrivacyEnabled ? 0 : Math.max(0, noisyTotalB - displayedOverlap),
    suppressedSegmentsCount,
    ...(algorithm === "conversion_attribution" || algorithm === "audience_overlap"
      ? {
          attributedRevenueUsdc: noisyRevenue,
          conversionLiftPct: differentialPrivacyEnabled ? liftPct : 0,
          estimatedRoas: overlapSuppressed ? 0 : Number((noisyRevenue / Math.max(1, priceUsdc * 40)).toFixed(2)),
        }
      : {}),
    avgDwellSeconds: avgDwell,
    avgScrollPct: avgScroll,
    returningRatePct: returningRate,
    readinessScore: overlapSuppressed
      ? 0
      : Math.min(99, Math.round(62 + (avgScroll / 100) * 24 + (returningRate / 100) * 13)),
  };

  const roomIdBytes32 = ethers.keccak256(ethers.toUtf8Bytes(`ftdp:clean-room:${roomId}`));
  const dpBlock: CleanRoomComputeOutput["differentialPrivacy"] = {
    enabled: differentialPrivacyEnabled,
    epsilonSpent: differentialPrivacyEnabled ? epsilon : 0,
    mechanism: differentialPrivacyEnabled ? "discrete-gaussian-zcdp" : "none",
    delta: DEFAULT_DP_DELTA,
    rhoSpent: jobRho,
  };
  const canonicalPayload = stableJson({
    roomId,
    algorithm,
    minCohortSize,
    differentialPrivacy: dpBlock,
    partners,
    settlement: { priceUsdc, publisherPoolUsdc, foundationFeeUsdc },
    summary,
    segments,
    verifiedAt: nowSec,
    piiFields: 0,
    rowsExposed: 0,
  });
  const resultCidHash = ethers.keccak256(ethers.toUtf8Bytes(canonicalPayload));
  const attestationHash = ethers.solidityPackedKeccak256(
    ["bytes32", "bytes32", "bytes32"],
    [roomIdBytes32, datasetsRoot, resultCidHash]
  );
  const attestationSignature = signingSecret ? signJournalDigest(attestationHash, signingSecret) : undefined;

  return {
    roomId,
    algorithm,
    rowsExposed: 0,
    piiFields: 0,
    minCohortSize,
    differentialPrivacy: dpBlock,
    partners,
    summary,
    segments,
    settlement: {
      billed: false,
      priceUsdc,
      publisherPoolUsdc,
      foundationFeeUsdc,
      quotedPriceUsdc: priceUsdc,
      quotedPublisherPoolUsdc: publisherPoolUsdc,
      quotedFoundationFeeUsdc: foundationFeeUsdc,
      splitRatio: "96.5% Partners / 3.5% Foundation",
    },
    attestation: {
      datasetsRoot,
      resultCidHash,
      attestationHash,
      ...(attestationSignature ? { attestationSignature } : {}),
      verifiedAt: nowSec,
    },
  };
}

export function simulateCleanRoomJob(params: Record<string, unknown>, nowSec: number): CleanRoomComputeOutput {
  const algoRaw = typeof params.algorithm === "string" ? params.algorithm.trim() : "audience_overlap";
  const algorithm: CleanRoomAlgorithm = (ALL_CLEAN_ROOM_ALGORITHMS as readonly string[]).includes(algoRaw)
    ? (algoRaw as CleanRoomAlgorithm)
    : "audience_overlap";
  const kRaw = Number(params.minCohortSize ?? 50);
  const minCohortSize = Number.isFinite(kRaw) ? Math.min(250, Math.max(10, Math.round(kRaw))) : 50;
  const dpEnabled = params.differentialPrivacyEnabled !== false;
  const epsRaw = Number(params.epsilon ?? 0.5);
  const epsilon = Number.isFinite(epsRaw) ? Math.min(3.0, Math.max(0.1, Number(epsRaw.toFixed(2)))) : 0.5;
  const priceRaw = Number(params.priceUsdc ?? 25);
  const priceUsdc = Number.isFinite(priceRaw) ? Math.min(5000, Math.max(1, Number(priceRaw.toFixed(2)))) : 25;

  const demoDatasets = CACHED_SYNTHETIC_DATASETS.map((ds) => ({
    dataset: ds,
    rows: ds.hashedRows || [],
  }));

  return executeCleanRoomAlgorithm({
    roomId: "demo_sandbox_retail_media",
    datasets: demoDatasets,
    algorithm,
    minCohortSize,
    differentialPrivacyEnabled: dpEnabled,
    epsilon,
    priceUsdc,
    nowSec,
  });
}

export function sanitizeCleanRoomForCaller(
  room: DataCleanRoomRecord,
  caller: { ids: Set<string>; isOperator: boolean }
) {
  const isOwner = callerHasAccess(caller, room.ownerId);
  const myParticipant = room.participants.find((p) => caller.ids.has(normalizeId(p.id)));
  const myRole = isOwner ? "admin" : myParticipant?.role || "none";
  const showIdentities = isOwner || myRole === "auditor";
  const showHashingSalt = isOwner || myRole === "contributor";
  const { salt: _roomSalt, ...publicRoomOnChainPlan } = room.onChainPlan;

  return {
    id: room.id,
    name: room.name,
    description: room.description,
    template: room.template,
    complianceProfile: room.complianceProfile,
    settlementRail: room.settlementRail,
    pricePerQueryUsdc: room.pricePerQueryUsdc,
    minCohortSize: room.minCohortSize,
    differentialPrivacyEnabled: room.differentialPrivacyEnabled,
    epsilonPerQuery: room.epsilonPerQuery,
    maxEpsilonBudget: room.maxEpsilonBudget,
    epsilonUsed: Number(room.epsilonUsed.toFixed(3)),
    epsilonRemaining: Number(Math.max(0, room.maxEpsilonBudget - room.epsilonUsed).toFixed(3)),
    approvedAlgorithms: room.approvedAlgorithms,
    retentionHours: room.retentionHours,
    zeroRowExport: true,
    active: room.active,
    ...(showHashingSalt && room.hashingSalt ? { hashingSalt: room.hashingSalt } : {}),
    ownerLabel: isOwner ? room.ownerLabel : pseudonymizeId(room.ownerId),
    myRole,
    participantCount: room.participants.length,
    datasetCount: room.datasets.length,
    auditCount: room.auditLog.length,
    participants: room.participants.map((p) => ({
      id: showIdentities || caller.ids.has(normalizeId(p.id)) ? p.id : pseudonymizeId(p.id),
      label: showIdentities || caller.ids.has(normalizeId(p.id)) ? p.label : pseudonymizeId(p.id),
      role: p.role,
      shareBps: p.shareBps,
      addedAt: p.addedAt,
    })),
    // NEVER return raw hashedRows in GET room views!
    datasets: room.datasets.map(({ hashedRows: _rows, ...meta }) => meta),
    onChainPlan: isOwner ? room.onChainPlan : publicRoomOnChainPlan,
    createdAt: room.createdAt,
    updatedAt: room.updatedAt,
    ...(isOwner ? { invites: room.invites.map(sanitizeInviteForView) } : {}),
  };
}

export function sanitizeCleanRoomAuditForCaller(
  room: DataCleanRoomRecord,
  caller: { ids: Set<string>; isOperator: boolean }
) {
  const isOwner = callerHasAccess(caller, room.ownerId);
  const myParticipant = room.participants.find((p) => caller.ids.has(normalizeId(p.id)));
  const showFull = isOwner || myParticipant?.role === "auditor";
  return room.auditLog.map((e) => ({
    ...e,
    actorId: showFull || caller.ids.has(normalizeId(e.actorId)) ? e.actorId : pseudonymizeId(e.actorId),
  }));
}

export function createCleanRoom(
  store: FtdpStore,
  caller: EnterpriseCaller,
  body: Record<string, unknown>,
  nowSec: number
): { ok: true; room: DataCleanRoomRecord } | { ok: false; status: number; error: string } {
  const name = sanitizeLabel(body.name, "", 100);
  if (name.length < 3) return { ok: false, status: 400, error: "Clean Room name must be at least 3 characters." };

  const templateId = typeof body.template === "string" ? body.template.trim() : "retail_media_attribution";
  const bp = CLEAN_ROOM_BLUEPRINTS.find((b) => b.id === templateId) || CLEAN_ROOM_BLUEPRINTS[0];
  const description = sanitizeLabel(body.description, bp.subtitle, 360);

  const piiErr = assertCleanMetadata("name", name) || assertCleanMetadata("description", description);
  if (piiErr) return { ok: false, status: 400, error: piiErr };

  const ag = ensureAgenticState(store);
  const allRooms = Object.values(ag.cleanRooms || {});
  if (allRooms.length >= MAX_CLEAN_ROOMS_GLOBAL) {
    return { ok: false, status: 429, error: "Global Data Clean Room capacity reached." };
  }
  const ownCount = allRooms.filter((r) => callerHasAccess(caller, r.ownerId)).length;
  if (!caller.isOperator && ownCount >= MAX_CLEAN_ROOMS_PER_OWNER) {
    return { ok: false, status: 429, error: `Maximum ${MAX_CLEAN_ROOMS_PER_OWNER} Data Clean Rooms per account.` };
  }

  const complianceProfile = normalizeCompliance(body.complianceProfile || bp.complianceProfile);
  const settlementRail = normalizeRail(body.settlementRail);

  const minKFloor =
    complianceProfile === "HIPAA-DeID"
      ? 100
      : complianceProfile === "US-CCPA" || complianceProfile === "SOC2-Enterprise"
      ? 25
      : 10;

  const kRaw = Number(body.minCohortSize ?? bp.defaultMinCohortSize);
  if (!Number.isFinite(kRaw) || kRaw < minKFloor) {
    return {
      ok: false,
      status: 400,
      error: `Minimum k-anonymity cohort size for ${complianceProfile} must be at least ${minKFloor}.`,
    };
  }
  const minCohortSize = Math.min(10000, Math.round(kRaw));

  let dpEnabled = body.differentialPrivacyEnabled !== undefined ? Boolean(body.differentialPrivacyEnabled) : bp.defaultDpEnabled;
  if (complianceProfile === "HIPAA-DeID" && !dpEnabled) {
    return {
      ok: false,
      status: 400,
      error: "HIPAA-DeID clean rooms require differentialPrivacyEnabled=true.",
    };
  }
  if (complianceProfile === "HIPAA-DeID") dpEnabled = true;

  const epsMaxPerQuery = complianceProfile === "HIPAA-DeID" ? 0.5 : 5;
  const epsRaw = Number(body.epsilonPerQuery ?? bp.defaultEpsilon);
  const epsilonPerQuery = Number.isFinite(epsRaw)
    ? Math.min(epsMaxPerQuery, Math.max(0.05, Number(epsRaw.toFixed(2))))
    : bp.defaultEpsilon;

  // Cap maxEpsilonBudget at 6.5 (aligns with DataCleanRoomEscrow uint32 maxEpsilonBps <= 65000) and 2.0 for HIPAA-DeID
  const maxBudgetCap = complianceProfile === "HIPAA-DeID" ? 2.0 : 6.5;
  const budgetRaw = Number(body.maxEpsilonBudget ?? bp.maxEpsilonBudget);
  const maxEpsilonBudget = Number.isFinite(budgetRaw)
    ? Math.max(epsilonPerQuery, Math.min(maxBudgetCap, Number(budgetRaw.toFixed(2))))
    : Math.min(maxBudgetCap, bp.maxEpsilonBudget);

  if (body.pricePerQueryUsdc !== undefined) {
    const p = Number(body.pricePerQueryUsdc);
    if (!Number.isFinite(p) || p < 1 || p > 10000) {
      return { ok: false, status: 400, error: "pricePerQueryUsdc must be a finite number between 1 and 10,000 USDC." };
    }
  }
  const priceRaw = Number(body.pricePerQueryUsdc ?? bp.suggestedPriceUsdc);
  const pricePerQueryUsdc =
    Number.isFinite(priceRaw) && priceRaw >= 1 && priceRaw <= 10000
      ? Number(priceRaw.toFixed(2))
      : bp.suggestedPriceUsdc;

  if (body.retentionHours !== undefined) {
    const rh = Number(body.retentionHours);
    if (!Number.isFinite(rh) || rh < 1 || rh > 8760) {
      return { ok: false, status: 400, error: "retentionHours must be a finite number between 1 and 8,760 hours." };
    }
  }
  const retentionRaw = Number(body.retentionHours ?? bp.retentionHours);
  const retentionHours = Number.isFinite(retentionRaw)
    ? Math.min(8760, Math.max(1, Math.round(retentionRaw)))
    : bp.retentionHours;

  const rawAlgos = Array.isArray(body.approvedAlgorithms) ? body.approvedAlgorithms : bp.approvedAlgorithms;
  const approvedAlgorithms = Array.from(
    new Set(
      rawAlgos.filter(
        (a): a is CleanRoomAlgorithm =>
          typeof a === "string" && (ALL_CLEAN_ROOM_ALGORITHMS as readonly string[]).includes(a)
      )
    )
  );
  if (approvedAlgorithms.length === 0) {
    return { ok: false, status: 400, error: "Select at least one approved clean-room algorithm." };
  }

  const id = makeSlugId("dcr", name);
  const saltRes = resolveOrGenerateSalt(body.salt);
  if (!saltRes.ok) return { ok: false, status: 400, error: saltRes.error };
  const creatorEvm = findCallerEvmAddress(caller);
  const roomIdDerivedFromCreator = Boolean(creatorEvm);
  const roomIdBytes32 = creatorEvm
    ? ethers.solidityPackedKeccak256(["address", "bytes32"], [creatorEvm, saltRes.salt])
    : ethers.keccak256(ethers.toUtf8Bytes(`ftdp:clean-room:${id}`));
  const policyHash = ethers.keccak256(
    ethers.toUtf8Bytes(
      stableJson({
        id,
        complianceProfile,
        minCohortSize,
        dpEnabled,
        epsilonPerQuery,
        maxEpsilonBudget,
        retentionHours,
        pricePerQueryUsdc,
        approvedAlgorithms,
      })
    )
  );
  const approvedAlgorithmHashes: Record<string, string> = {};
  for (const algo of approvedAlgorithms) {
    approvedAlgorithmHashes[algo] = ethers.keccak256(ethers.toUtf8Bytes(`algo:${algo}:v1`));
  }

  const room: DataCleanRoomRecord = {
    id,
    name,
    description,
    template: bp.id,
    complianceProfile,
    settlementRail,
    pricePerQueryUsdc,
    minCohortSize,
    differentialPrivacyEnabled: dpEnabled,
    epsilonPerQuery,
    maxEpsilonBudget,
    epsilonUsed: 0,
    nextJobSeq: 1,
    approvedAlgorithms,
    retentionHours,
    zeroRowExport: true,
    active: true,
    // Per-room random salt isolates uploaded hashedRows across rooms (preventing cross-room row linking).
    // Cross-room keyPrivacyOdometer links re-uploads that share the same pre-room keyHash (e.g. deployment uidHash).
    hashingSalt: `ftdp_salt_${crypto.randomBytes(16).toString("hex")}`,
    ownerId: caller.primaryId,
    ownerLabel: caller.primaryLabel,
    participants: [
      { id: caller.primaryId, label: caller.primaryLabel, role: "contributor", shareBps: 10000, addedAt: nowSec },
    ],
    invites: [],
    datasets: [],
    auditLog: [],
    onChainPlan: {
      escrowContract: "DataCleanRoomEscrow.sol",
      roomIdBytes32,
      policyHash,
      minCohortSize,
      // uint32 maxEpsilonBps <= 65000 (6.5 epsilon cap)
      maxEpsilonBps: dpEnabled ? Math.min(65000, Math.round(maxEpsilonBudget * 10000)) : 0,
      settlementRail,
      solanaProgramId: SOLANA_MAINNET_PROGRAMS.adminUnion.programId,
      solanaSettlementMint: SOLANA_MAINNET_USDC_MINT,
      approvedAlgorithmHashes,
      salt: saltRes.salt,
      roomIdDerivedFromCreator,
    },
    createdAt: nowSec,
    updatedAt: nowSec,
  };

  ag.cleanRooms![id] = room;
  store.persist();
  return { ok: true, room };
}

export function listCleanRoomsForCaller(store: FtdpStore, caller: { ids: Set<string>; isOperator: boolean }) {
  const ag = ensureAgenticState(store);
  return Object.values(ag.cleanRooms || {})
    .filter((r) => callerHasAccess(caller, r.ownerId) || r.participants.some((p) => caller.ids.has(normalizeId(p.id))))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((r) => sanitizeCleanRoomForCaller(r, caller));
}

export function getCleanRoomForCaller(
  store: FtdpStore,
  roomId: string,
  caller: { ids: Set<string>; isOperator: boolean },
  nowSec?: number
) {
  const ag = ensureAgenticState(store);
  const room = safeGet(ag.cleanRooms, roomId);
  if (!room) return { ok: false as const, status: 404, error: "Data Clean Room not found" };
  const allowed =
    callerHasAccess(caller, room.ownerId) || room.participants.some((p) => caller.ids.has(normalizeId(p.id)));
  if (!allowed) return { ok: false as const, status: 403, error: "Forbidden: clean room membership required" };
  if (nowSec !== undefined && pruneExpiredRoomDatasets(room, nowSec)) {
    store.persist();
  }
  return { ok: true as const, room, view: sanitizeCleanRoomForCaller(room, caller) };
}

export function addCleanRoomDataset(
  store: FtdpStore,
  roomId: string,
  caller: EnterpriseCaller,
  body: Record<string, unknown>,
  nowSec: number
): { ok: true; dataset: Omit<CleanRoomDataset, "hashedRows"> } | { ok: false; status: number; error: string } {
  const found = getCleanRoomForCaller(store, roomId, caller, nowSec);
  if (!found.ok) return found;
  const room = found.room;
  if (!room.active) return { ok: false, status: 403, error: "Data Clean Room is currently paused." };

  const isContributor =
    callerHasAccess(caller, room.ownerId) ||
    room.participants.some((p) => caller.ids.has(normalizeId(p.id)) && p.role === "contributor");
  if (!isContributor) {
    return { ok: false, status: 403, error: "Forbidden: contributor or room admin role required to attach datasets" };
  }
  if (room.datasets.length >= MAX_DATASETS_PER_ROOM) {
    return { ok: false, status: 400, error: `Maximum ${MAX_DATASETS_PER_ROOM} datasets per Clean Room.` };
  }

  const name = sanitizeLabel(body.name, "Partner Hashed Dataset", 100);
  const partnerLabel = sanitizeLabel(body.partnerLabel, caller.primaryLabel, 80);
  const metaErr = assertCleanMetadata("name", name) || assertCleanMetadata("partnerLabel", partnerLabel);
  if (metaErr) return { ok: false, status: 400, error: metaErr };

  if (typeof body.deploymentId === "string" && body.deploymentId.trim()) {
    const depId = body.deploymentId.trim();
    const dep = safeGet(store.state.deployments, depId);
    if (!dep || !callerCanManageDeployment(dep, caller)) {
      return { ok: false, status: 404, error: "Referenced FTDP deployment not found or not accessible." };
    }
    const depCount = store.getRecordCount(depId);
    const existingRows = room.datasets.reduce((acc, d) => acc + (d.hashedRows?.length ?? d.rowCount ?? 0), 0);
    if (existingRows + depCount > MAX_ROWS_PER_ROOM) {
      return {
        ok: false,
        status: 400,
        error: `Room row capacity (${MAX_ROWS_PER_ROOM}) exceeded. Remove old datasets first.`,
      };
    }
    const recs = store.getRecentAnonRecords(depId, { limit: MAX_ROWS_PER_ROOM });
    const keys = new Set(recs.map((r) => r.meta.uidHash.toLowerCase()));
    const topics = Array.from(
      new Set(recs.map((r) => (typeof r.anon.topic === "string" ? r.anon.topic : "general")))
    ).slice(0, 20);
    const dataset: CleanRoomDataset = {
      id: `ds_${crypto.randomBytes(6).toString("hex")}`,
      name,
      partnerId: caller.primaryId,
      partnerLabel,
      kind: "deployment",
      deploymentId: depId,
      rowCount: depCount,
      distinctKeys: keys.size,
      topics,
      uploadedAt: nowSec,
    };
    room.datasets.push(dataset);
    room.updatedAt = nowSec;
    store.persist();
    return { ok: true, dataset };
  }

  const rawRows = body.hashedRows;
  if (!Array.isArray(rawRows) || rawRows.length === 0) {
    return { ok: false, status: 400, error: "Provide either deploymentId or a non-empty hashedRows array." };
  }
  if (rawRows.length > MAX_ROWS_PER_UPLOAD) {
    return { ok: false, status: 400, error: `Maximum ${MAX_ROWS_PER_UPLOAD} hashed rows per API upload batch.` };
  }
  const existingRows = room.datasets.reduce((acc, d) => acc + (d.hashedRows?.length ?? d.rowCount ?? 0), 0);
  if (existingRows + rawRows.length > MAX_ROWS_PER_ROOM) {
    return {
      ok: false,
      status: 400,
      error: `Room hashed-row capacity (${MAX_ROWS_PER_ROOM}) exceeded. Remove old datasets first.`,
    };
  }

  const validatedRows: HashedCleanRoomRow[] = [];
  const distinctKeys = new Set<string>();
  const topicSet = new Set<string>();

  for (let i = 0; i < rawRows.length; i++) {
    const item = rawRows[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, status: 400, error: `Row ${i} must be an object.` };
    }
    const rowObj = item as Record<string, unknown>;
    const piiErr = assertZeroRawPiiInRow(rowObj, i);
    if (piiErr) return { ok: false, status: 400, error: piiErr };

    const keyHash = normalizeHex64(rowObj.keyHash ?? rowObj.uidHash);
    if (!keyHash) {
      return {
        ok: false,
        status: 400,
        error: `Row ${i}: keyHash must be a valid non-trivial 64-character SHA-256 hex digest (hash identifiers in the browser before uploading).`,
      };
    }
    const segment = sanitizeLabel(rowObj.segment, "general", 64);
    const topic = sanitizeLabel(rowObj.topic, segment, 64);
    distinctKeys.add(keyHash);
    topicSet.add(topic);

    validatedRows.push({
      keyHash,
      segment,
      topic,
      ...(typeof rowObj.converted === "boolean" ? { converted: rowObj.converted } : {}),
      ...(typeof rowObj.revenueUsdc === "number" && Number.isFinite(rowObj.revenueUsdc)
        ? { revenueUsdc: Math.min(100000, Math.max(0, rowObj.revenueUsdc)) }
        : {}),
      ...(typeof rowObj.exposed === "boolean" ? { exposed: rowObj.exposed } : {}),
      ...(typeof rowObj.dwellSeconds === "number" && Number.isFinite(rowObj.dwellSeconds)
        ? { dwellSeconds: Math.min(86400, Math.max(0, rowObj.dwellSeconds)) }
        : {}),
      ...(typeof rowObj.scrollPct === "number" && Number.isFinite(rowObj.scrollPct)
        ? { scrollPct: Math.min(100, Math.max(0, rowObj.scrollPct)) }
        : {}),
      ...(typeof rowObj.returning === "boolean" ? { returning: rowObj.returning } : {}),
    });
  }

  // Secondary fast-reject upload filter (Primary hard lock: cross-room salted per-key privacy odometer runs before every job).
  // Rejects both near-duplicate delta probes (0.90 < Jaccard < 1.0) AND padded re-uploads that drop 1+ rows and add dummy rows to duck under 0.90 Jaccard.
  const deltaSizeCap = Math.max(5, Math.floor(room.minCohortSize / 2));
  for (const existingDs of room.datasets) {
    if (existingDs.kind !== "hashed_cohort" || !Array.isArray(existingDs.hashedRows)) continue;
    if (!caller.ids.has(normalizeId(existingDs.partnerId))) continue;
    const existingKeys = new Set(existingDs.hashedRows.map((r) => r.keyHash));
    const jaccard = computeKeySetJaccard(distinctKeys, existingKeys);
    const sizeDiff = Math.abs(distinctKeys.size - existingKeys.size);
    if (jaccard > 0.9 && jaccard < 1.0 && sizeDiff <= deltaSizeCap) {
      return {
        ok: false,
        status: 409,
        error: `delta_probe_rejected: uploaded cohort overlaps ${(jaccard * 100).toFixed(1)}% with an existing dataset from the same partner (Δ=${sizeDiff} keys). Near-duplicate perturbation probes are blocked.`,
      };
    }
    if (existingKeys.size >= Math.max(20, room.minCohortSize) && distinctKeys.size > existingKeys.size * 1.5) {
      let retainedCount = 0;
      for (const k of existingKeys) {
        if (distinctKeys.has(k)) retainedCount += 1;
      }
      const retentionRatio = retainedCount / existingKeys.size;
      if (retentionRatio >= 0.85 && retainedCount < existingKeys.size) {
        return {
          ok: false,
          status: 409,
          error: `padded_reupload_rejected: uploaded cohort retains ${(retentionRatio * 100).toFixed(1)}% of an existing dataset while inflating batch size from ${existingKeys.size} to ${distinctKeys.size} keys.`,
        };
      }
    }
  }

  const dataset: CleanRoomDataset = {
    id: `ds_${crypto.randomBytes(6).toString("hex")}`,
    name,
    partnerId: caller.primaryId,
    partnerLabel,
    kind: "hashed_cohort",
    rowCount: validatedRows.length,
    distinctKeys: distinctKeys.size,
    topics: Array.from(topicSet).slice(0, 20),
    hashedRows: validatedRows,
    uploadedAt: nowSec,
  };
  room.datasets.push(dataset);
  room.updatedAt = nowSec;
  store.persist();

  const { hashedRows: _hidden, ...meta } = dataset;
  return { ok: true, dataset: meta };
}

export function toggleCleanRoomStatus(
  store: FtdpStore,
  roomId: string,
  caller: { ids: Set<string>; isOperator: boolean },
  active: boolean,
  nowSec: number
) {
  const ag = ensureAgenticState(store);
  const room = safeGet(ag.cleanRooms, roomId);
  if (!room) return { ok: false as const, status: 404, error: "Data Clean Room not found" };
  if (!callerHasAccess(caller, room.ownerId)) {
    return { ok: false as const, status: 403, error: "Forbidden: only the room admin can pause or resume this room" };
  }
  room.active = active;
  room.updatedAt = nowSec;
  store.persist();
  return { ok: true as const, room: sanitizeCleanRoomForCaller(room, caller) };
}

export function deleteCleanRoom(
  store: FtdpStore,
  roomId: string,
  caller: { ids: Set<string>; isOperator: boolean }
): { ok: true; id: string } | { ok: false; status: number; error: string } {
  const ag = ensureAgenticState(store);
  const room = safeGet(ag.cleanRooms, roomId);
  if (!room) return { ok: false, status: 404, error: "Data Clean Room not found" };
  if (!callerHasAccess(caller, room.ownerId)) {
    return { ok: false, status: 403, error: "Forbidden: only the room admin or operator can delete this room" };
  }
  delete ag.cleanRooms![roomId];
  store.persist();
  return { ok: true, id: roomId };
}

export function deleteCleanRoomDataset(
  store: FtdpStore,
  roomId: string,
  datasetId: string,
  caller: { ids: Set<string>; isOperator: boolean },
  nowSec: number
) {
  const ag = ensureAgenticState(store);
  const room = safeGet(ag.cleanRooms, roomId);
  if (!room) return { ok: false as const, status: 404, error: "Data Clean Room not found" };
  const idx = room.datasets.findIndex((d) => d.id === datasetId);
  if (idx === -1) return { ok: false as const, status: 404, error: "Dataset not found" };
  const ds = room.datasets[idx];
  if (!callerHasAccess(caller, room.ownerId) && !callerHasAccess(caller, ds.partnerId)) {
    return { ok: false as const, status: 403, error: "Forbidden: only the dataset owner or room admin can delete a dataset" };
  }
  room.datasets.splice(idx, 1);
  room.updatedAt = nowSec;
  store.persist();
  return { ok: true as const, room: sanitizeCleanRoomForCaller(room, caller) };
}

export function removeCleanRoomParticipant(
  store: FtdpStore,
  roomId: string,
  participantId: string,
  caller: { ids: Set<string>; isOperator: boolean },
  nowSec: number
) {
  const ag = ensureAgenticState(store);
  const room = safeGet(ag.cleanRooms, roomId);
  if (!room) return { ok: false as const, status: 404, error: "Data Clean Room not found" };
  if (!callerHasAccess(caller, room.ownerId)) {
    return { ok: false as const, status: 403, error: "Forbidden: only the room admin can remove participants" };
  }
  const targetNorm = normalizeId(participantId);
  if (targetNorm === normalizeId(room.ownerId)) {
    return { ok: false as const, status: 400, error: "Cannot remove the room owner." };
  }
  const before = room.participants.length;
  room.participants = room.participants.filter((p) => normalizeId(p.id) !== targetNorm);
  if (room.participants.length === before) {
    return { ok: false as const, status: 404, error: "Participant not found" };
  }
  // Remove datasets uploaded by the removed participant so revoked members' cohorts cannot be queried further
  room.datasets = room.datasets.filter((d) => normalizeId(d.partnerId) !== targetNorm);
  normalizeParticipantShares(room);
  room.updatedAt = nowSec;
  store.persist();
  return { ok: true as const, room: sanitizeCleanRoomForCaller(room, caller) };
}

export function createCleanRoomInvite(
  store: FtdpStore,
  roomId: string,
  caller: { ids: Set<string>; isOperator: boolean },
  body: Record<string, unknown>,
  nowSec: number
) {
  const ag = ensureAgenticState(store);
  const room = safeGet(ag.cleanRooms, roomId);
  if (!room) return { ok: false as const, status: 404, error: "Data Clean Room not found" };
  if (!callerHasAccess(caller, room.ownerId)) {
    return { ok: false as const, status: 403, error: "Forbidden: only the room admin can invite partners" };
  }

  let role: CleanRoomRole = "auditor";
  if (body.role !== undefined) {
    if (body.role === "contributor" || body.role === "analyst" || body.role === "auditor") {
      role = body.role;
    } else {
      return { ok: false as const, status: 400, error: 'Invalid invite role. Must be "contributor", "analyst", or "auditor".' };
    }
  }

  const ttlHoursRaw = body.expiresInHours === undefined ? 168 : Number(body.expiresInHours);
  if (!Number.isFinite(ttlHoursRaw) || ttlHoursRaw <= 0 || ttlHoursRaw > 720) {
    return { ok: false as const, status: 400, error: "expiresInHours must be a finite number between 1 and 720." };
  }

  const restrictedTo =
    typeof body.restrictedTo === "string" && isNonEmptyIdentity(body.restrictedTo)
      ? normalizeId(body.restrictedTo)
      : undefined;

  const invId = `dinv_${crypto.randomBytes(6).toString("hex")}`;
  const rawCode = `ftdp_dcr_${crypto.randomBytes(24).toString("base64url")}`;
  const invite: EnterpriseInvite = {
    id: invId,
    role,
    codeHash: hashInviteCode(rawCode),
    codePrefix: `ftdp_dcr_••••${invId.slice(-6)}`,
    ...(restrictedTo ? { restrictedTo } : {}),
    expiresAt: nowSec + Math.round(ttlHoursRaw * 3600),
    createdAt: nowSec,
  };
  room.invites.unshift(invite);
  if (room.invites.length > 200) {
    const activeInv = room.invites.filter((i) => !i.usedAt && nowSec < i.expiresAt);
    const archivedInv = room.invites.filter((i) => i.usedAt || nowSec >= i.expiresAt);
    room.invites = [...activeInv, ...archivedInv].slice(0, 200);
  }
  room.updatedAt = nowSec;
  store.persist();
  return { ok: true as const, inviteCode: rawCode, invite: sanitizeInviteForView(invite) };
}

export function joinCleanRoomWithInvite(
  store: FtdpStore,
  roomId: string,
  caller: { ids: Set<string>; primaryId: string; primaryLabel: string; isOperator: boolean },
  inviteCode: string,
  nowSec: number
) {
  const ag = ensureAgenticState(store);
  const room = safeGet(ag.cleanRooms, roomId);
  if (!room) return { ok: false as const, status: 404, error: "Data Clean Room not found" };
  if (!room.active) return { ok: false as const, status: 403, error: "Data Clean Room is paused" };

  const trimmed = String(inviteCode || "").trim();
  if (!trimmed.startsWith("ftdp_dcr_")) {
    return { ok: false as const, status: 400, error: "Invalid clean room invite code format" };
  }
  const codeHash = hashInviteCode(trimmed);
  const invBuf = Buffer.from(codeHash, "hex");
  const match = room.invites.find((inv) => {
    const targetBuf = Buffer.from(inv.codeHash, "hex");
    return targetBuf.length === invBuf.length && crypto.timingSafeEqual(targetBuf, invBuf);
  });
  if (!match) return { ok: false as const, status: 403, error: "Invalid invite code for this clean room" };
  if (match.usedAt) return { ok: false as const, status: 409, error: "Invite code already redeemed" };
  if (nowSec >= match.expiresAt) return { ok: false as const, status: 410, error: "Invite code expired" };
  if (match.restrictedTo && !caller.ids.has(match.restrictedTo)) {
    return { ok: false as const, status: 403, error: "Invite code is restricted to a different identity" };
  }

  const inviteRole = match.role as CleanRoomRole;
  const existing = room.participants.find((p) => caller.ids.has(normalizeId(p.id)));
  if (existing) {
    if (CLEAN_ROOM_ROLE_RANK[inviteRole] <= CLEAN_ROOM_ROLE_RANK[existing.role]) {
      return {
        ok: false as const,
        status: 409,
        error: `Already a participant with role "${existing.role}". Invite was NOT consumed.`,
      };
    }
    existing.role = inviteRole;
  } else {
    room.participants.push({
      id: caller.primaryId,
      label: caller.primaryLabel,
      role: inviteRole,
      shareBps: 0,
      addedAt: nowSec,
    });
  }

  match.usedAt = nowSec;
  match.usedBy = caller.primaryId;
  normalizeParticipantShares(room);
  room.updatedAt = nowSec;
  store.persist();
  return { ok: true as const, room: sanitizeCleanRoomForCaller(room, caller) };
}

export function runCleanRoomJob(
  store: FtdpStore,
  roomId: string,
  caller: { ids: Set<string>; primaryId: string; isOperator: boolean },
  body: Record<string, unknown>,
  nowSec: number,
  signingSecret?: string
): { ok: true; result: CleanRoomComputeOutput; auditEntry: CleanRoomAuditEntry } | { ok: false; status: number; error: string } {
  const ag = ensureAgenticState(store);
  if (ag.killSwitch?.active) {
    return { ok: false, status: 503, error: "kill_switch_active: clean-room execution is temporarily halted." };
  }
  const found = getCleanRoomForCaller(store, roomId, caller, nowSec);
  if (!found.ok) return found;
  const room = found.room;
  if (!room.active) return { ok: false, status: 403, error: "Data Clean Room is currently paused." };

  const isAnalystOrAdmin =
    callerHasAccess(caller, room.ownerId) ||
    room.participants.some((p) => caller.ids.has(normalizeId(p.id)) && p.role === "analyst");
  if (!isAnalystOrAdmin) {
    return {
      ok: false,
      status: 403,
      error: "Forbidden: room admin or analyst role required to execute clean-room jobs.",
    };
  }

  const algorithm = typeof body.algorithm === "string" ? body.algorithm.trim() : room.approvedAlgorithms[0];
  if (!room.approvedAlgorithms.includes(algorithm as CleanRoomAlgorithm)) {
    return {
      ok: false,
      status: 403,
      error: `Algorithm "${algorithm}" is not on this clean room's approved allowlist.`,
    };
  }

  // Require at least 2 distinct partner datasets (blocks 1-dataset self-join & squatting)
  let selectedDatasets: CleanRoomDataset[] = [];
  if (body.datasetIds !== undefined) {
    if (!Array.isArray(body.datasetIds) || body.datasetIds.length !== 2) {
      return { ok: false, status: 400, error: "datasetIds must be an array of exactly two distinct dataset IDs." };
    }
    const [idA, idB] = body.datasetIds;
    const dsA = room.datasets.find((d) => d.id === idA);
    const dsB = room.datasets.find((d) => d.id === idB);
    if (!dsA || !dsB || dsA.id === dsB.id) {
      return { ok: false, status: 400, error: "datasetIds must specify two distinct attached datasets." };
    }
    selectedDatasets = [dsA, dsB];
  } else {
    const first = room.datasets[0];
    const second = first ? room.datasets.find((d) => d.partnerId !== first.partnerId) : undefined;
    if (first && second) {
      selectedDatasets = [first, second];
    }
  }

  if (selectedDatasets.length < 2 || selectedDatasets[0].partnerId === selectedDatasets[1].partnerId) {
    return {
      ok: false,
      status: 400,
      error: "Attach datasets from at least two distinct partners before running a clean-room job.",
    };
  }

  const materialized = selectedDatasets.map((ds) => ({
    dataset: ds,
    rows: materializeDeploymentDataset(store, ds),
  }));
  if (materialized[0].rows.length === 0 || materialized[1].rows.length === 0) {
    return { ok: false, status: 400, error: "Both selected partner datasets must contain at least one record." };
  }

  // Track cumulative DP privacy ledger by BOTH content Merkle root AND deploymentId
  const usage = ag.datasetEpsilonUsage!;
  const readLedgerEntry = (key: string): DatasetPrivacyLedgerEntry | null => {
    if (!Object.hasOwn(usage, key)) return null;
    const raw = usage[key];
    if (typeof raw === "number") {
      return { spent: raw, maxBudget: room.maxEpsilonBudget, dpRequired: true, updatedAt: 0 };
    }
    if (raw && typeof raw === "object" && typeof raw.spent === "number") {
      return raw;
    }
    return null;
  };
  const datasetLedgerKeys = new Set<string>();
  for (const m of materialized) {
    const contentRootHex = computeSingleDatasetMerkleRootHex(m.dataset, m.rows);
    datasetLedgerKeys.add(`hash:${contentRootHex}`);
    if (m.dataset.deploymentId) {
      datasetLedgerKeys.add(`dep:${m.dataset.deploymentId}`);
    }
  }

  // Per-individual salted key privacy odometer (closes 1-row perturbation & cross-room re-upload attacks)
  const noiseSecret = getOrInitEpochNoiseSecret(store);
  if (!ag.keyPrivacyOdometer) ag.keyPrivacyOdometer = {};
  const keyOdometer = ag.keyPrivacyOdometer;
  const saltedKeySet = new Set<string>();
  for (const m of materialized) {
    for (const row of m.rows) {
      if (row.keyHash) saltedKeySet.add(saltedPrivacyKeyHash(noiseSecret, row.keyHash));
    }
  }
  const jobRho = room.differentialPrivacyEnabled ? epsilonDeltaToRho(room.epsilonPerQuery, DEFAULT_DP_DELTA) : 0;

  // Enforce non-DP query cap and no DP -> non-DP downgrade on previously DP-queried datasets OR individual keys
  if (!room.differentialPrivacyEnabled) {
    const nonDpJobsRun = room.auditLog.filter((a) => !a.differentialPrivacyEnabled).length;
    if (nonDpJobsRun >= MAX_NON_DP_JOBS_PER_ROOM) {
      return {
        ok: false,
        status: 429,
        error: `non_dp_query_limit_reached: non-DP clean rooms are capped at ${MAX_NON_DP_JOBS_PER_ROOM} jobs to prevent repeated differencing.`,
      };
    }
    for (const key of datasetLedgerKeys) {
      const existing = readLedgerEntry(key);
      if (existing?.dpRequired) {
        return {
          ok: false,
          status: 403,
          error: `dp_downgrade_forbidden: dataset (${key.slice(0, 16)}) was previously queried under differential privacy and cannot be queried with differentialPrivacyEnabled=false.`,
        };
      }
      if ((existing?.nonDpJobsRun || 0) >= MAX_NON_DP_JOBS_PER_ROOM) {
        return {
          ok: false,
          status: 429,
          error: `non_dp_query_limit_reached: dataset (${key.slice(0, 16)}) has reached the cross-room cap of ${MAX_NON_DP_JOBS_PER_ROOM} non-DP jobs.`,
        };
      }
    }
    for (const sKey of saltedKeySet) {
      const existingKeyEntry = Object.hasOwn(keyOdometer, sKey) ? keyOdometer[sKey] : undefined;
      if (existingKeyEntry?.dpRequired) {
        return {
          ok: false,
          status: 403,
          error: "dp_downgrade_forbidden: one or more individual records were previously queried under differential privacy and cannot be queried with differentialPrivacyEnabled=false.",
        };
      }
    }
  }

  // Enforce room epsilon budget AND monotonic cumulative per-dataset/deployment & per-key ceilings
  const effectiveMaxByKey = new Map<string, number>();
  if (room.differentialPrivacyEnabled) {
    if (room.epsilonUsed + room.epsilonPerQuery > room.maxEpsilonBudget + 1e-9) {
      return {
        ok: false,
        status: 429,
        error: `privacy_budget_exhausted: ε budget (${room.epsilonUsed.toFixed(2)} / ${room.maxEpsilonBudget.toFixed(2)}) exhausted.`,
      };
    }
    for (const key of datasetLedgerKeys) {
      const existing = readLedgerEntry(key);
      const effectiveMaxBudget = existing
        ? Math.min(existing.maxBudget, room.maxEpsilonBudget)
        : room.maxEpsilonBudget;
      effectiveMaxByKey.set(key, effectiveMaxBudget);
      const spentSoFar = existing ? existing.spent : 0;
      if (spentSoFar + room.epsilonPerQuery > effectiveMaxBudget + 1e-9) {
        return {
          ok: false,
          status: 429,
          error: `dataset_privacy_budget_exhausted: dataset (${key.slice(0, 16)}) reached cumulative ε limit (${effectiveMaxBudget.toFixed(2)}).`,
        };
      }
    }
    for (const sKey of saltedKeySet) {
      const existingKeyEntry = Object.hasOwn(keyOdometer, sKey) ? keyOdometer[sKey] : undefined;
      const effectiveKeyMaxEps = existingKeyEntry
        ? Math.min(existingKeyEntry.maxEpsilon, room.maxEpsilonBudget)
        : room.maxEpsilonBudget;
      const keySpentSoFar = existingKeyEntry ? existingKeyEntry.epsilonSpent : 0;
      if (keySpentSoFar + room.epsilonPerQuery > effectiveKeyMaxEps + 1e-9) {
        return {
          ok: false,
          status: 429,
          error: `individual_privacy_budget_exhausted: one or more individual records reached their cumulative privacy budget (ε ≤ ${effectiveKeyMaxEps.toFixed(2)}).`,
        };
      }
    }
  }

  // Compact ONLY expired entries (>90 days inactive) before failing closed to prevent permanent node-wide DoS
  let newDatasetEntries = 0;
  for (const key of datasetLedgerKeys) {
    if (!Object.hasOwn(usage, key)) newDatasetEntries += 1;
  }
  if (Object.keys(usage).length + newDatasetEntries > MAX_DATASET_EPSILON_ENTRIES) {
    for (const [k, v] of Object.entries(usage)) {
      const updatedAt = typeof v === "number" ? 0 : (v?.updatedAt || 0);
      if (updatedAt > 0 && nowSec - updatedAt > PRIVACY_LEDGER_TTL_SEC) {
        delete usage[k];
      }
    }
    if (Object.keys(usage).length + newDatasetEntries > MAX_DATASET_EPSILON_ENTRIES) {
      return {
        ok: false,
        status: 429,
        error: "privacy_ledger_capacity_reached: dataset epsilon ledger is full; refusing to evict active DP records.",
      };
    }
  }
  let newKeyEntries = 0;
  for (const sKey of saltedKeySet) {
    if (!Object.hasOwn(keyOdometer, sKey)) newKeyEntries += 1;
  }
  if (Object.keys(keyOdometer).length + newKeyEntries > MAX_KEY_PRIVACY_ODOMETER_ENTRIES) {
    for (const [k, v] of Object.entries(keyOdometer)) {
      if (v?.updatedAt > 0 && nowSec - v.updatedAt > PRIVACY_LEDGER_TTL_SEC) {
        delete keyOdometer[k];
      }
    }
    if (Object.keys(keyOdometer).length + newKeyEntries > MAX_KEY_PRIVACY_ODOMETER_ENTRIES) {
      return {
        ok: false,
        status: 429,
        error: "privacy_ledger_capacity_reached: individual key privacy odometer is full; refusing to evict active DP records.",
      };
    }
  }

  const result = executeCleanRoomAlgorithm({
    roomId: room.id,
    datasets: materialized,
    algorithm: algorithm as CleanRoomAlgorithm,
    minCohortSize: room.minCohortSize,
    differentialPrivacyEnabled: room.differentialPrivacyEnabled,
    epsilon: room.epsilonPerQuery,
    priceUsdc: room.pricePerQueryUsdc,
    nowSec,
    signingSecret,
    noiseSecret,
  });

  if (room.differentialPrivacyEnabled) {
    room.epsilonUsed = Number((room.epsilonUsed + room.epsilonPerQuery).toFixed(4));
    for (const key of datasetLedgerKeys) {
      const existing = readLedgerEntry(key);
      const effectiveMaxBudget = effectiveMaxByKey.get(key) ?? room.maxEpsilonBudget;
      usage[key] = {
        spent: Number(((existing?.spent || 0) + room.epsilonPerQuery).toFixed(4)),
        maxBudget: effectiveMaxBudget,
        dpRequired: true,
        updatedAt: nowSec,
      };
    }
    for (const sKey of saltedKeySet) {
      const existingKeyEntry = Object.hasOwn(keyOdometer, sKey) ? keyOdometer[sKey] : undefined;
      keyOdometer[sKey] = {
        rhoSpent: (existingKeyEntry?.rhoSpent || 0) + jobRho,
        epsilonSpent: Number(((existingKeyEntry?.epsilonSpent || 0) + room.epsilonPerQuery).toFixed(4)),
        maxEpsilon: existingKeyEntry
          ? Math.min(existingKeyEntry.maxEpsilon, room.maxEpsilonBudget)
          : room.maxEpsilonBudget,
        dpRequired: true,
        updatedAt: nowSec,
      };
    }
  } else {
    // Track cross-room non-DP job counts & odometer timestamps so creating new rooms cannot bypass the 10-job cap
    for (const key of datasetLedgerKeys) {
      const existing = readLedgerEntry(key);
      if (!existing) {
        usage[key] = {
          spent: 0,
          maxBudget: room.maxEpsilonBudget,
          dpRequired: false,
          nonDpJobsRun: 1,
          updatedAt: nowSec,
        };
      } else {
        usage[key] = {
          ...existing,
          nonDpJobsRun: (existing.nonDpJobsRun || 0) + 1,
          updatedAt: nowSec,
        };
      }
    }
    for (const sKey of saltedKeySet) {
      if (!Object.hasOwn(keyOdometer, sKey)) {
        keyOdometer[sKey] = {
          rhoSpent: 0,
          epsilonSpent: 0,
          maxEpsilon: room.maxEpsilonBudget,
          dpRequired: false,
          updatedAt: nowSec,
        };
      }
    }
  }

  const seq = room.nextJobSeq || room.auditLog.length + 1;
  room.nextJobSeq = seq + 1;
  const auditEntry: CleanRoomAuditEntry = {
    id: `aud_${crypto.randomBytes(6).toString("hex")}`,
    jobId: `job_${seq}`,
    timestamp: nowSec,
    actorId: caller.primaryId,
    algorithm: algorithm as CleanRoomAlgorithm,
    minCohortSize: room.minCohortSize,
    differentialPrivacyEnabled: room.differentialPrivacyEnabled,
    epsilonSpent: room.differentialPrivacyEnabled ? room.epsilonPerQuery : 0,
    dpMechanism: result.differentialPrivacy.mechanism,
    delta: result.differentialPrivacy.delta,
    rhoSpent: result.differentialPrivacy.rhoSpent,
    matchedOverlap: result.summary.matchedOverlap,
    suppressedSegments: result.summary.suppressedSegmentsCount,
    rowsExposed: 0,
    piiFields: 0,
    resultCidHash: result.attestation.resultCidHash,
    attestationHash: result.attestation.attestationHash,
    ...(result.attestation.attestationSignature ? { attestationSignature: result.attestation.attestationSignature } : {}),
    billed: false,
    quotedPriceUsdc: room.pricePerQueryUsdc,
    priceUsdc: room.pricePerQueryUsdc,
  };
  room.auditLog.unshift(auditEntry);
  if (room.auditLog.length > 500) room.auditLog = room.auditLog.slice(0, 500);
  room.updatedAt = nowSec;
  store.persist();

  return { ok: true, result, auditEntry };
}
