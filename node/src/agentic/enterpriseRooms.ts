import crypto from "crypto";
import { ethers } from "ethers";
import { SOLANA_MAINNET_PROGRAMS, SOLANA_MAINNET_USDC_MINT } from "@ftdp/sdk";
import { FtdpStore } from "../store";
import { AuthSession } from "../auth";
import { ensureAgenticState, StoredAgentKey } from "./agenticStore";
import { computeSchemaHash, FtdpConsentReceipt, issueConsentReceipt } from "./receipts";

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
  paused: boolean;
  ownerId: string;
  ownerLabel: string;
  approvedMembers: string[];
  approvedBuyers: string[];
  deploymentIds: string[];
  invites: EnterpriseInvite[];
  policyHash: string;
  onChainPlan: {
    evmFactoryCall: string;
    evmRegistryCall: string;
    evmRegistryRoleMask: { member: 1; buyer: 2; both: 3 };
    solanaProgramId: string;
    solanaSettlementMint: string;
    unionIdBytes32: string;
  };
  stats: {
    queriesCount: number;
    totalUsdc: number;
  };
  createdAt: number;
  updatedAt: number;
}

export interface HashedCleanRoomRow {
  keyHash: string; // normalized 64-char lowercase hex SHA-256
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
  matchedOverlap: number;
  suppressedSegments: number;
  rowsExposed: 0;
  piiFields: 0;
  resultCidHash: string;
  attestationHash: string;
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
  approvedAlgorithms: CleanRoomAlgorithm[];
  retentionHours: number;
  zeroRowExport: true;
  active: boolean;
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

const FORBIDDEN_PII_KEYS = new Set([
  "email",
  "e-mail",
  "phone",
  "telephone",
  "ssn",
  "socialsecurity",
  "password",
  "passwd",
  "secret",
  "creditcard",
  "cardnumber",
  "cvv",
  "cvc",
  "token",
  "cookie",
  "ip",
  "ipaddress",
  "address",
  "streetaddress",
  "fullname",
  "firstname",
  "lastname",
  "dob",
  "dateofbirth",
]);

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;
const SSN_RE = /\b\d{3}-\d{2}-\d{4}\b/;
const CARD_RE = /\b(?:\d[ -]*?){13,16}\b/;
const HEX64_RE = /^(?:0x)?[0-9a-fA-F]{64}$/;

export function hashInviteCode(code: string): string {
  return crypto.createHash("sha256").update(code.trim(), "utf8").digest("hex");
}

function normalizeId(raw: string): string {
  return String(raw || "").trim().toLowerCase();
}

export function extractCallerIdentities(
  session: AuthSession | null,
  hasValidApiKey: boolean,
  agentKey: StoredAgentKey | null
): { ids: Set<string>; primaryId: string; primaryLabel: string; isOperator: boolean } {
  const ids = new Set<string>();
  let primaryId = "";
  let primaryLabel = "";

  const sessionEmail = typeof session?.raw?.email === "string" ? session.raw.email.trim() : "";
  if (session?.privyUserId) {
    const v = normalizeId(session.privyUserId);
    ids.add(v);
    if (!primaryId) {
      primaryId = v;
      primaryLabel = sessionEmail || session.verifiedWallet || session.privyUserId;
    }
  }
  if (sessionEmail) {
    const v = normalizeId(sessionEmail);
    ids.add(v);
    if (!primaryId) {
      primaryId = v;
      primaryLabel = sessionEmail;
    }
  }
  if (session?.verifiedWallet) {
    const v = normalizeId(session.verifiedWallet);
    ids.add(v);
    if (!primaryId) {
      primaryId = v;
      primaryLabel = session.verifiedWallet;
    }
  }
  if (session?.subject) {
    const v = normalizeId(session.subject);
    ids.add(v);
    if (!primaryId) {
      primaryId = v;
      primaryLabel = session.subject;
    }
  }
  if (agentKey?.tenantId) {
    const v = normalizeId(agentKey.tenantId);
    ids.add(v);
    if (!primaryId) {
      primaryId = v;
      primaryLabel = agentKey.name || agentKey.tenantId;
    }
  }
  if (hasValidApiKey) {
    ids.add("operator");
    if (!primaryId) {
      primaryId = "operator";
      primaryLabel = "FTDP Operator";
    }
  }
  return { ids, primaryId, primaryLabel, isOperator: hasValidApiKey };
}

function makeSlugId(prefix: string, name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return `${prefix}_${slug || "enterprise"}_${crypto.randomBytes(3).toString("hex")}`;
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
  return trimmed.replace(/^0x/i, "").toLowerCase();
}

function sanitizeLabel(raw: unknown, fallback: string, maxLen = 80): string {
  const s = typeof raw === "string" ? raw.trim().replace(/[<>]/g, "") : "";
  return (s || fallback).slice(0, maxLen);
}

function assertZeroRawPiiInRow(row: Record<string, unknown>, index: number): string | null {
  for (const [key, value] of Object.entries(row)) {
    const normKey = key.toLowerCase().replace(/[^a-z]/g, "");
    if (FORBIDDEN_PII_KEYS.has(normKey)) {
      return `Row ${index}: forbidden PII field "${key}" rejected. Hash all identifiers locally with SHA-256 before uploading.`;
    }
    if (typeof value === "string") {
      if (EMAIL_RE.test(value)) {
        return `Row ${index}: raw email address detected in "${key}". Hash locally with SHA-256 first.`;
      }
      if (SSN_RE.test(value)) {
        return `Row ${index}: raw SSN-like value detected in "${key}".`;
      }
      if (CARD_RE.test(value) && !HEX64_RE.test(value.trim())) {
        return `Row ${index}: raw payment card-like sequence detected in "${key}".`;
      }
    }
  }
  return null;
}

function callerHasAccess(caller: { ids: Set<string>; isOperator: boolean }, target: string): boolean {
  if (caller.isOperator) return true;
  return caller.ids.has(normalizeId(target));
}

function callerInList(caller: { ids: Set<string>; isOperator: boolean }, list: string[]): boolean {
  if (caller.isOperator) return true;
  for (const entry of list) {
    if (caller.ids.has(normalizeId(entry))) return true;
  }
  return false;
}

function callerCanManageDeployment(
  dep: { ownerPrivyId?: string; ownerEmail?: string; ownerVerifiedWallet?: string; adminAddress?: string; payoutWallet?: string },
  caller: { ids: Set<string>; isOperator: boolean }
): boolean {
  if (caller.isOperator) return true;
  const owners = [dep.ownerPrivyId, dep.ownerEmail, dep.ownerVerifiedWallet, dep.adminAddress, dep.payoutWallet]
    .map((v) => (v ? normalizeId(v) : ""))
    .filter((v) => v && v !== "0x0000000000000000000000000000000000000000");
  if (owners.length === 0) return false;
  return owners.some((o) => caller.ids.has(o));
}

function sanitizeInviteForView(inv: EnterpriseInvite) {
  return {
    id: inv.id,
    role: inv.role,
    codePrefix: inv.codePrefix,
    ...(inv.restrictedTo ? { restrictedTo: inv.restrictedTo } : {}),
    expiresAt: inv.expiresAt,
    usedAt: inv.usedAt || null,
    usedBy: inv.usedBy || null,
    createdAt: inv.createdAt,
  };
}

export function sanitizePrivateUnionForCaller(
  union: PrivateDataUnionRecord,
  caller: { ids: Set<string>; isOperator: boolean }
) {
  const isOwner = callerHasAccess(caller, union.ownerId);
  const isMember = isOwner || callerInList(caller, union.approvedMembers);
  const isBuyer = isOwner || callerInList(caller, union.approvedBuyers);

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
    ownerLabel: union.ownerLabel,
    policyHash: union.policyHash,
    memberCount: union.approvedMembers.length,
    buyerCount: union.approvedBuyers.length,
    deploymentCount: union.deploymentIds.length,
    myRole: isOwner ? "owner" : isMember && isBuyer ? "both" : isMember ? "member" : isBuyer ? "buyer" : "none",
    onChainPlan: union.onChainPlan,
    stats: union.stats,
    createdAt: union.createdAt,
    updatedAt: union.updatedAt,
    ...(isOwner
      ? {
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
  caller: { ids: Set<string>; primaryId: string; primaryLabel: string; isOperator: boolean },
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
  const complianceProfile = normalizeCompliance(body.complianceProfile);
  const visibility = body.visibility === "org_private" ? "org_private" : "invite_only";
  const settlementRail = normalizeRail(body.settlementRail);

  const rawPrice = Number(body.pricePerQueryUsdc ?? 5);
  const pricePerQueryUsdc = Number.isFinite(rawPrice) && rawPrice >= 0.01 && rawPrice <= 10000 ? Number(rawPrice.toFixed(4)) : 5;

  const rawSplit = Number(body.publisherSplitBps ?? 9650);
  const publisherSplitBps = Number.isFinite(rawSplit) ? Math.min(9900, Math.max(5000, Math.round(rawSplit))) : 9650;
  const protocolFeeBps = 10000 - publisherSplitBps;

  const requireMemberApproval = body.requireMemberApproval !== false;
  const requireBuyerApproval = body.requireBuyerApproval !== false;

  const ag = ensureAgenticState(store);
  const id = makeSlugId("pdu", name);
  const unionIdBytes32 = ethers.keccak256(ethers.toUtf8Bytes(`ftdp:private-union:${id}`));
  const policyHash = ethers.keccak256(
    ethers.toUtf8Bytes(
      JSON.stringify({ id, complianceProfile, visibility, requireMemberApproval, requireBuyerApproval, publisherSplitBps })
    )
  );

  const deploymentIds = Array.isArray(body.deploymentIds)
    ? body.deploymentIds
        .filter((d): d is string => {
          if (typeof d !== "string") return false;
          const dep = store.state.deployments[d];
          return Boolean(dep && callerCanManageDeployment(dep, caller));
        })
        .slice(0, 50)
    : [];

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
    paused: false,
    ownerId: caller.primaryId,
    ownerLabel: caller.primaryLabel,
    approvedMembers: [caller.primaryId],
    approvedBuyers: [caller.primaryId],
    deploymentIds,
    invites: [],
    policyHash,
    onChainPlan: {
      evmFactoryCall: `DataUnionFactory.createAdminDataUnion("${id}", "${name}", admin, [0x0, USDC], 0x0, 0)`,
      evmRegistryCall: `PrivateDataUnionRegistry.registerPrivateUnion(${unionIdBytes32}, splitterAddr, ${policyHash}, ${requireMemberApproval}, ${requireBuyerApproval})`,
      evmRegistryRoleMask: { member: 1, buyer: 2, both: 3 },
      solanaProgramId: SOLANA_MAINNET_PROGRAMS.adminUnion.programId,
      solanaSettlementMint: SOLANA_MAINNET_USDC_MINT,
      unionIdBytes32,
    },
    stats: { queriesCount: 0, totalUsdc: 0 },
    createdAt: nowSec,
    updatedAt: nowSec,
  };

  ag.privateUnions![id] = union;
  store.persist();
  return { ok: true, union };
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
  const union = ag.privateUnions?.[unionId];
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
  const union = ag.privateUnions?.[unionId];
  if (!union) return { ok: false as const, status: 404, error: "Private Data Union not found" };
  if (!callerHasAccess(caller, union.ownerId)) {
    return { ok: false as const, status: 403, error: "Forbidden: only the union admin can issue invites" };
  }
  const role: PrivateInviteRole =
    body.role === "member" || body.role === "buyer" || body.role === "both" ? body.role : "both";
  const ttlHoursRaw = Number(body.expiresInHours ?? 168);
  const ttlHours = Number.isFinite(ttlHoursRaw) ? Math.min(720, Math.max(1, ttlHoursRaw)) : 168;
  const restrictedTo = typeof body.restrictedTo === "string" && body.restrictedTo.trim()
    ? normalizeId(body.restrictedTo)
    : undefined;

  const rawCode = `ftdp_inv_${crypto.randomBytes(12).toString("base64url")}`;
  const invite: EnterpriseInvite = {
    id: `inv_${crypto.randomBytes(6).toString("hex")}`,
    role,
    codeHash: hashInviteCode(rawCode),
    codePrefix: rawCode.slice(0, 14),
    ...(restrictedTo ? { restrictedTo } : {}),
    expiresAt: nowSec + Math.round(ttlHours * 3600),
    createdAt: nowSec,
  };
  union.invites.unshift(invite);
  if (union.invites.length > 200) union.invites = union.invites.slice(0, 200);
  union.updatedAt = nowSec;
  store.persist();

  return {
    ok: true as const,
    inviteCode: rawCode,
    invite: sanitizeInviteForView(invite),
    onChainInviteHash: ethers.solidityPackedKeccak256(
      ["bytes32", "string"],
      [union.onChainPlan.unionIdBytes32, rawCode]
    ),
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
  const union = ag.privateUnions?.[unionId];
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
  if (nowSec > match.expiresAt) return { ok: false as const, status: 410, error: "Invite code has expired" };
  if (match.restrictedTo && !caller.ids.has(match.restrictedTo)) {
    return { ok: false as const, status: 403, error: "Invite code is restricted to a different identity" };
  }

  match.usedAt = nowSec;
  match.usedBy = caller.primaryId;

  if ((match.role === "member" || match.role === "both") && !union.approvedMembers.includes(caller.primaryId)) {
    union.approvedMembers.push(caller.primaryId);
  }
  if ((match.role === "buyer" || match.role === "both") && !union.approvedBuyers.includes(caller.primaryId)) {
    union.approvedBuyers.push(caller.primaryId);
  }
  union.updatedAt = nowSec;
  store.persist();

  return { ok: true as const, union: sanitizePrivateUnionForCaller(union, caller) };
}

export function updatePrivateUnionAllowlist(
  store: FtdpStore,
  unionId: string,
  caller: { ids: Set<string>; isOperator: boolean },
  body: Record<string, unknown>,
  nowSec: number
) {
  const ag = ensureAgenticState(store);
  const union = ag.privateUnions?.[unionId];
  if (!union) return { ok: false as const, status: 404, error: "Private Data Union not found" };
  if (!callerHasAccess(caller, union.ownerId)) {
    return { ok: false as const, status: 403, error: "Forbidden: only the union admin can update allowlists" };
  }

  if (typeof body.paused === "boolean") union.paused = body.paused;
  if (typeof body.addMember === "string" && body.addMember.trim()) {
    const id = normalizeId(body.addMember);
    if (!union.approvedMembers.includes(id)) union.approvedMembers.push(id);
  }
  if (typeof body.removeMember === "string" && body.removeMember.trim()) {
    const id = normalizeId(body.removeMember);
    if (id !== normalizeId(union.ownerId)) {
      union.approvedMembers = union.approvedMembers.filter((m) => m !== id);
    }
  }
  if (typeof body.addBuyer === "string" && body.addBuyer.trim()) {
    const id = normalizeId(body.addBuyer);
    if (!union.approvedBuyers.includes(id)) union.approvedBuyers.push(id);
  }
  if (typeof body.removeBuyer === "string" && body.removeBuyer.trim()) {
    const id = normalizeId(body.removeBuyer);
    if (id !== normalizeId(union.ownerId)) {
      union.approvedBuyers = union.approvedBuyers.filter((b) => b !== id);
    }
  }
  if (typeof body.addDeploymentId === "string" && store.state.deployments[body.addDeploymentId]) {
    const dep = store.state.deployments[body.addDeploymentId];
    if (!callerCanManageDeployment(dep, caller)) {
      return { ok: false as const, status: 403, error: "Forbidden: you do not own that deployment." };
    }
    if (!union.deploymentIds.includes(body.addDeploymentId)) {
      union.deploymentIds.push(body.addDeploymentId);
    }
  }
  if (typeof body.removeDeploymentId === "string") {
    union.deploymentIds = union.deploymentIds.filter((d) => d !== body.removeDeploymentId);
  }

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
  const union = ag.privateUnions?.[unionId];
  if (!union) return { ok: false, status: 404, error: "Private Data Union not found" };
  if (union.paused) {
    return { ok: false, status: 403, error: "Private Data Union is paused by its administrator." };
  }
  const canQuery =
    callerHasAccess(caller, union.ownerId) ||
    !union.requireBuyerApproval ||
    callerInList(caller, union.approvedBuyers);
  if (!canQuery) {
    return { ok: false, status: 403, error: "Forbidden: caller is not on this Private Data Union's buyer allowlist." };
  }

  const topicCounts: Record<string, number> = Object.create(null);
  let totalEvents = 0;
  for (const depId of union.deploymentIds) {
    const recs = store.state.anonRecords[depId] || [];
    for (const r of recs) {
      totalEvents += 1;
      const topic = typeof r.anon.topic === "string" && r.anon.topic.trim() ? r.anon.topic.trim() : "general";
      topicCounts[topic] = (topicCounts[topic] || 0) + 1;
    }
  }

  const topTopics = Object.entries(topicCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([topic, events]) => ({ topic, events }));

  const consentRoot = ethers.keccak256(
    ethers.toUtf8Bytes(`ftdp:private-consent:${union.id}:${union.deploymentIds.join(",")}:${totalEvents}`)
  );
  const schema = {
    unionId: union.id,
    complianceProfile: union.complianceProfile,
    piiFields: 0,
    totalEvents: "integer",
    topTopics: "array<{topic, events}>",
  };
  const schemaHash = computeSchemaHash(schema);
  const receipt = issueConsentReceipt({
    unionId: union.id,
    contributorCount: Math.max(union.approvedMembers.length, union.deploymentIds.length),
    consentRoot,
    schemaHash,
    timestamp: nowSec,
    licenseType: "x402_query",
    signingSecret,
    buyerActorId: caller.primaryId,
    amountUsdc: union.pricePerQueryUsdc,
  });
  ag.receipts[receipt.receiptId] = receipt;
  union.stats.queriesCount += 1;
  union.stats.totalUsdc = Number((union.stats.totalUsdc + union.pricePerQueryUsdc).toFixed(4));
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
        publisherShareUsdc,
        protocolFeeUsdc,
        publisherSplitPct: Number((union.publisherSplitBps / 100).toFixed(2)),
      },
      queriedAt: nowSec,
    },
  };
}

// =============================================================================
// 2. ENTERPRISE DATA CLEAN ROOMS (PSI + k-ANONYMITY + LAPLACE DP)
// =============================================================================

function sampleLaplaceNoise(epsilon: number): number {
  const safeEps = Math.max(0.05, Math.min(10, epsilon));
  const scale = 1 / safeEps;
  // Cryptographically random uniform in (-0.5, 0.5)
  const raw = crypto.randomBytes(6).readUIntBE(0, 6) / 0x1000000000000;
  const u = Math.min(0.499999, Math.max(-0.499999, raw - 0.5));
  return -scale * Math.sign(u) * Math.log(1 - 2 * Math.abs(u));
}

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

    // Add publisher-only non-overlapping reach rows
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
      uploadedAt: Math.floor(Date.now() / 1000),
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
      uploadedAt: Math.floor(Date.now() / 1000),
    },
  ];
}

function materializeDeploymentDataset(store: FtdpStore, ds: CleanRoomDataset): HashedCleanRoomRow[] {
  if (Array.isArray(ds.hashedRows) && ds.hashedRows.length > 0) return ds.hashedRows;
  if (ds.kind === "deployment" && ds.deploymentId) {
    const recs = store.state.anonRecords[ds.deploymentId] || [];
    return recs.map((r) => {
      const keyHash = normalizeHex64(r.meta.uidHash) || deterministicSeededHash(r.meta.uidHash || r.meta.recordId);
      const topic = typeof r.anon.topic === "string" && r.anon.topic.trim() ? r.anon.topic.trim() : "general";
      return {
        keyHash,
        segment: topic,
        topic,
        exposed: true,
        converted: Boolean(r.anon.event === "purchase" || r.anon.event === "form_submit"),
        revenueUsdc: typeof r.anon.value === "number" ? r.anon.value : 0,
        dwellSeconds: typeof r.anon.activeReadSeconds === "number" ? r.anon.activeReadSeconds : 35,
        scrollPct: typeof r.anon.maxScrollPct === "number" ? r.anon.maxScrollPct : 60,
        returning: Boolean(r.anon.isReturningReader),
      };
    });
  }
  return [];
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
    mechanism: "laplace-bounded" | "none";
  };
  partners: Array<{
    partnerId: string;
    partnerLabel: string;
    distinctRecords: number;
    sharePct: number;
    payoutUsdc: number;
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
    suppressionReason?: "below_k_anonymity_threshold";
  }>;
  settlement: {
    priceUsdc: number;
    publisherPoolUsdc: number;
    foundationFeeUsdc: number;
    splitRatio: "96.5% Partners / 3.5% Foundation";
  };
  attestation: {
    datasetsRoot: string;
    resultCidHash: string;
    attestationHash: string;
    verifiedAt: number;
  };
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
}): CleanRoomComputeOutput {
  const { roomId, datasets, algorithm, minCohortSize, differentialPrivacyEnabled, epsilon, priceUsdc, nowSec } = params;
  const dsA = datasets[0];
  const dsB = datasets[1] || datasets[0];

  const mapA = new Map<string, HashedCleanRoomRow>();
  for (const row of dsA.rows) mapA.set(row.keyHash, row);

  const mapB = new Map<string, HashedCleanRoomRow>();
  for (const row of dsB.rows) mapB.set(row.keyHash, row);

  const segAgg = new Map<
    string,
    {
      topic: string;
      aCount: number;
      bCount: number;
      matched: number;
      matchedConverted: number;
      nonMatchedConverted: number;
      nonMatchedCount: number;
      matchedRevenue: number;
      dwellSum: number;
      dwellCount: number;
      scrollSum: number;
      scrollCount: number;
      returningCount: number;
    }
  >();

  const touchSeg = (seg: string, topic: string) => {
    let e = segAgg.get(seg);
    if (!e) {
      e = {
        topic,
        aCount: 0,
        bCount: 0,
        matched: 0,
        matchedConverted: 0,
        nonMatchedConverted: 0,
        nonMatchedCount: 0,
        matchedRevenue: 0,
        dwellSum: 0,
        dwellCount: 0,
        scrollSum: 0,
        scrollCount: 0,
        returningCount: 0,
      };
      segAgg.set(seg, e);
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
        const rev = rowA.revenueUsdc || 120;
        totalRevenue += rev;
        entry.matchedRevenue += rev;
      }
      const d = rowB.dwellSeconds ?? rowA.dwellSeconds;
      if (typeof d === "number") {
        entry.dwellSum += d;
        entry.dwellCount += 1;
        totalDwellSum += d;
        totalDwellN += 1;
      }
      const s = rowB.scrollPct ?? rowA.scrollPct;
      if (typeof s === "number") {
        entry.scrollSum += s;
        entry.scrollCount += 1;
        totalScrollSum += s;
        totalScrollN += 1;
      }
      if (rowB.returning || rowA.returning) {
        entry.returningCount += 1;
        totalReturningN += 1;
      }
    } else {
      controlCount += 1;
      entry.nonMatchedCount += 1;
      if (rowA.converted) {
        controlConv += 1;
        entry.nonMatchedConverted += 1;
      }
    }
  }

  for (const [, rowB] of mapB.entries()) {
    const entry = touchSeg(rowB.segment || rowB.topic || "general", rowB.topic || "general");
    entry.bCount += 1;
  }

  const addNoise = (val: number) =>
    differentialPrivacyEnabled ? Math.max(0, Math.round(val + sampleLaplaceNoise(epsilon))) : val;

  const totalA = mapA.size;
  const totalB = mapB.size;
  const unionSize = Math.max(1, totalA + totalB - rawOverlap);
  const baseOverlapRate = rawOverlap / Math.max(1, totalA);

  let suppressedSegmentsCount = 0;
  const segments = Array.from(segAgg.entries())
    .sort((a, b) => b[1].matched - a[1].matched)
    .map(([segment, s]) => {
      const belowK = s.matched < minCohortSize;
      if (belowK) {
        suppressedSegmentsCount += 1;
        return {
          segment,
          topic: s.topic,
          matchedCount: null,
          partnerACount: null,
          partnerBCount: null,
          conversionRatePct: null,
          affinityIndex: null,
          avgDwellSeconds: null,
          suppressed: true,
          suppressionReason: "below_k_anonymity_threshold" as const,
        };
      }
      const noisyMatched = addNoise(s.matched);
      const noisyA = addNoise(s.aCount);
      const noisyB = addNoise(s.bCount);
      const segOverlapRate = s.matched / Math.max(1, s.aCount);
      return {
        segment,
        topic: s.topic,
        matchedCount: noisyMatched,
        partnerACount: noisyA,
        partnerBCount: noisyB,
        conversionRatePct: Number(((s.matchedConverted / Math.max(1, s.matched)) * 100).toFixed(1)),
        affinityIndex: Math.round((segOverlapRate / Math.max(0.01, baseOverlapRate)) * 100),
        avgDwellSeconds: s.dwellCount > 0 ? Math.round(s.dwellSum / s.dwellCount) : null,
        suppressed: false,
      };
    });

  const exposedRate = exposedConv / Math.max(1, rawOverlap);
  const controlRate = controlConv / Math.max(1, controlCount);
  const liftPct = controlRate > 0 ? Number((((exposedRate - controlRate) / controlRate) * 100).toFixed(1)) : 0;
  const noisyOverlap = addNoise(rawOverlap);
  const displayedOverlap = rawOverlap < minCohortSize ? 0 : noisyOverlap;
  const avgDwell = totalDwellN > 0 ? Math.round(totalDwellSum / totalDwellN) : 0;
  const avgScroll = totalScrollN > 0 ? Math.round(totalScrollSum / totalScrollN) : 0;
  const returningRate = rawOverlap > 0 ? Number(((totalReturningN / rawOverlap) * 100).toFixed(1)) : 0;

  const publisherPoolUsdc = Number(((priceUsdc * 9650) / 10000).toFixed(4));
  const foundationFeeUsdc = Number((priceUsdc - publisherPoolUsdc).toFixed(4));

  const totalPartnerRows = Math.max(1, totalA + (dsB === dsA ? 0 : totalB));
  const partners =
    dsB === dsA
      ? [
          {
            partnerId: dsA.dataset.partnerId,
            partnerLabel: dsA.dataset.partnerLabel,
            distinctRecords: totalA,
            sharePct: 100,
            payoutUsdc: publisherPoolUsdc,
          },
        ]
      : [
          {
            partnerId: dsA.dataset.partnerId,
            partnerLabel: dsA.dataset.partnerLabel,
            distinctRecords: totalA,
            sharePct: Number(((totalA / totalPartnerRows) * 100).toFixed(1)),
            payoutUsdc: Number(((publisherPoolUsdc * totalA) / totalPartnerRows).toFixed(4)),
          },
          {
            partnerId: dsB.dataset.partnerId,
            partnerLabel: dsB.dataset.partnerLabel,
            distinctRecords: totalB,
            sharePct: Number(((totalB / totalPartnerRows) * 100).toFixed(1)),
            payoutUsdc: Number((publisherPoolUsdc - (publisherPoolUsdc * totalA) / totalPartnerRows).toFixed(4)),
          },
        ];

  const datasetsRoot = ethers.keccak256(
    ethers.toUtf8Bytes(datasets.map((d) => `${d.dataset.id}:${d.dataset.distinctKeys}`).join("|"))
  );
  const roomIdBytes32 = ethers.keccak256(ethers.toUtf8Bytes(`ftdp:clean-room:${roomId}`));
  const summary = {
    totalUniquePartnerA: addNoise(totalA),
    totalUniquePartnerB: addNoise(totalB),
    matchedOverlap: displayedOverlap,
    overlapPctOfA: Number(((displayedOverlap / Math.max(1, totalA)) * 100).toFixed(1)),
    overlapPctOfB: Number(((displayedOverlap / Math.max(1, totalB)) * 100).toFixed(1)),
    jaccardIndexPct: Number(((displayedOverlap / unionSize) * 100).toFixed(1)),
    incrementalReach: Math.max(0, addNoise(totalB - rawOverlap)),
    suppressedSegmentsCount,
    ...(algorithm === "conversion_attribution" || algorithm === "audience_overlap"
      ? {
          attributedRevenueUsdc: Math.round(totalRevenue),
          conversionLiftPct: liftPct,
          estimatedRoas: Number((totalRevenue / Math.max(1, priceUsdc * 40)).toFixed(2)),
        }
      : {}),
    avgDwellSeconds: avgDwell,
    avgScrollPct: avgScroll,
    returningRatePct: returningRate,
    readinessScore: Math.min(99, Math.round(62 + (avgScroll / 100) * 24 + (returningRate / 100) * 13)),
  };

  const canonicalResult = JSON.stringify({ roomId, algorithm, summary, segments, piiFields: 0, rowsExposed: 0 });
  const resultCidHash = ethers.keccak256(ethers.toUtf8Bytes(canonicalResult));
  const attestationHash = ethers.solidityPackedKeccak256(
    ["bytes32", "bytes32", "bytes32"],
    [roomIdBytes32, datasetsRoot, resultCidHash]
  );

  return {
    roomId,
    algorithm,
    rowsExposed: 0,
    piiFields: 0,
    minCohortSize,
    differentialPrivacy: {
      enabled: differentialPrivacyEnabled,
      epsilonSpent: differentialPrivacyEnabled ? epsilon : 0,
      mechanism: differentialPrivacyEnabled ? "laplace-bounded" : "none",
    },
    partners,
    summary,
    segments,
    settlement: {
      priceUsdc,
      publisherPoolUsdc,
      foundationFeeUsdc,
      splitRatio: "96.5% Partners / 3.5% Foundation",
    },
    attestation: {
      datasetsRoot,
      resultCidHash,
      attestationHash,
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

  const demoDatasets = buildSyntheticCleanRoomDatasets().map((ds) => ({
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
    ownerLabel: room.ownerLabel,
    myRole,
    participantCount: room.participants.length,
    datasetCount: room.datasets.length,
    auditCount: room.auditLog.length,
    participants: room.participants,
    // NEVER return raw hashedRows in GET room views!
    datasets: room.datasets.map(({ hashedRows: _rows, ...meta }) => meta),
    onChainPlan: room.onChainPlan,
    createdAt: room.createdAt,
    updatedAt: room.updatedAt,
    ...(isOwner ? { invites: room.invites.map(sanitizeInviteForView) } : {}),
  };
}

export function createCleanRoom(
  store: FtdpStore,
  caller: { ids: Set<string>; primaryId: string; primaryLabel: string; isOperator: boolean },
  body: Record<string, unknown>,
  nowSec: number
): { ok: true; room: DataCleanRoomRecord } | { ok: false; status: number; error: string } {
  const name = sanitizeLabel(body.name, "", 100);
  if (name.length < 3) return { ok: false, status: 400, error: "Clean Room name must be at least 3 characters." };

  const templateId = typeof body.template === "string" ? body.template.trim() : "retail_media_attribution";
  const bp = CLEAN_ROOM_BLUEPRINTS.find((b) => b.id === templateId) || CLEAN_ROOM_BLUEPRINTS[0];

  const complianceProfile = normalizeCompliance(body.complianceProfile || bp.complianceProfile);
  const settlementRail = normalizeRail(body.settlementRail);

  const kRaw = Number(body.minCohortSize ?? bp.defaultMinCohortSize);
  if (!Number.isFinite(kRaw) || kRaw < 10) {
    return { ok: false, status: 400, error: "Minimum k-anonymity cohort size must be at least 10." };
  }
  const minCohortSize = Math.min(10000, Math.round(kRaw));

  const dpEnabled = body.differentialPrivacyEnabled !== undefined ? Boolean(body.differentialPrivacyEnabled) : bp.defaultDpEnabled;
  const epsRaw = Number(body.epsilonPerQuery ?? bp.defaultEpsilon);
  const epsilonPerQuery = Number.isFinite(epsRaw) ? Math.min(5, Math.max(0.05, Number(epsRaw.toFixed(2)))) : bp.defaultEpsilon;
  const budgetRaw = Number(body.maxEpsilonBudget ?? bp.maxEpsilonBudget);
  const maxEpsilonBudget = Number.isFinite(budgetRaw)
    ? Math.max(epsilonPerQuery, Math.min(50, Number(budgetRaw.toFixed(2))))
    : bp.maxEpsilonBudget;

  const priceRaw = Number(body.pricePerQueryUsdc ?? bp.suggestedPriceUsdc);
  const pricePerQueryUsdc = Number.isFinite(priceRaw) && priceRaw >= 1 ? Number(priceRaw.toFixed(2)) : bp.suggestedPriceUsdc;

  const retentionRaw = Number(body.retentionHours ?? bp.retentionHours);
  const retentionHours = Number.isFinite(retentionRaw) ? Math.min(8760, Math.max(1, Math.round(retentionRaw))) : bp.retentionHours;

  const rawAlgos = Array.isArray(body.approvedAlgorithms) ? body.approvedAlgorithms : bp.approvedAlgorithms;
  const approvedAlgorithms = Array.from(
    new Set(
      rawAlgos.filter((a): a is CleanRoomAlgorithm => typeof a === "string" && (ALL_CLEAN_ROOM_ALGORITHMS as readonly string[]).includes(a))
    )
  );
  if (approvedAlgorithms.length === 0) {
    return { ok: false, status: 400, error: "Select at least one approved clean-room algorithm." };
  }

  const ag = ensureAgenticState(store);
  const id = makeSlugId("dcr", name);
  const roomIdBytes32 = ethers.keccak256(ethers.toUtf8Bytes(`ftdp:clean-room:${id}`));
  const policyHash = ethers.keccak256(
    ethers.toUtf8Bytes(
      JSON.stringify({ id, complianceProfile, minCohortSize, dpEnabled, epsilonPerQuery, maxEpsilonBudget, approvedAlgorithms })
    )
  );
  const approvedAlgorithmHashes: Record<string, string> = {};
  for (const algo of approvedAlgorithms) {
    approvedAlgorithmHashes[algo] = ethers.keccak256(ethers.toUtf8Bytes(`algo:${algo}:v1`));
  }

  const room: DataCleanRoomRecord = {
    id,
    name,
    description: sanitizeLabel(body.description, bp.subtitle, 360),
    template: bp.id,
    complianceProfile,
    settlementRail,
    pricePerQueryUsdc,
    minCohortSize,
    differentialPrivacyEnabled: dpEnabled,
    epsilonPerQuery,
    maxEpsilonBudget,
    epsilonUsed: 0,
    approvedAlgorithms,
    retentionHours,
    zeroRowExport: true,
    active: true,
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
      maxEpsilonBps: dpEnabled ? Math.round(maxEpsilonBudget * 10000) : 0,
      settlementRail,
      solanaProgramId: SOLANA_MAINNET_PROGRAMS.adminUnion.programId,
      solanaSettlementMint: SOLANA_MAINNET_USDC_MINT,
      approvedAlgorithmHashes,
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
  caller: { ids: Set<string>; isOperator: boolean }
) {
  const ag = ensureAgenticState(store);
  const room = ag.cleanRooms?.[roomId];
  if (!room) return { ok: false as const, status: 404, error: "Data Clean Room not found" };
  const allowed = callerHasAccess(caller, room.ownerId) || room.participants.some((p) => caller.ids.has(normalizeId(p.id)));
  if (!allowed) return { ok: false as const, status: 403, error: "Forbidden: clean room membership required" };
  return { ok: true as const, room, view: sanitizeCleanRoomForCaller(room, caller) };
}

export function addCleanRoomDataset(
  store: FtdpStore,
  roomId: string,
  caller: { ids: Set<string>; primaryId: string; primaryLabel: string; isOperator: boolean },
  body: Record<string, unknown>,
  nowSec: number
): { ok: true; dataset: Omit<CleanRoomDataset, "hashedRows"> } | { ok: false; status: number; error: string } {
  const found = getCleanRoomForCaller(store, roomId, caller);
  if (!found.ok) return found;
  const room = found.room;
  const isContributor =
    callerHasAccess(caller, room.ownerId) ||
    room.participants.some((p) => caller.ids.has(normalizeId(p.id)) && p.role === "contributor");
  if (!isContributor) {
    return { ok: false, status: 403, error: "Forbidden: contributor or room admin role required to attach datasets" };
  }

  const name = sanitizeLabel(body.name, "Partner Hashed Dataset", 100);
  const partnerLabel = sanitizeLabel(body.partnerLabel, caller.primaryLabel, 80);

  if (typeof body.deploymentId === "string" && body.deploymentId.trim()) {
    const depId = body.deploymentId.trim();
    const dep = store.state.deployments[depId];
    if (!dep) return { ok: false, status: 404, error: "Referenced FTDP deployment not found" };
    if (!callerCanManageDeployment(dep, caller)) {
      return { ok: false, status: 403, error: "Forbidden: you do not own that deployment." };
    }
    const recs = store.state.anonRecords[depId] || [];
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
      rowCount: recs.length,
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
  if (rawRows.length > 5000) {
    return { ok: false, status: 400, error: "Maximum 5,000 hashed rows per API upload batch." };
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
        error: `Row ${i}: keyHash must be a valid 64-character SHA-256 hex digest (hash identifiers in the browser before uploading).`,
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
        ? { revenueUsdc: Math.max(0, rowObj.revenueUsdc) }
        : {}),
      ...(typeof rowObj.exposed === "boolean" ? { exposed: rowObj.exposed } : {}),
      ...(typeof rowObj.dwellSeconds === "number" && Number.isFinite(rowObj.dwellSeconds)
        ? { dwellSeconds: Math.max(0, rowObj.dwellSeconds) }
        : {}),
      ...(typeof rowObj.scrollPct === "number" && Number.isFinite(rowObj.scrollPct)
        ? { scrollPct: Math.min(100, Math.max(0, rowObj.scrollPct)) }
        : {}),
      ...(typeof rowObj.returning === "boolean" ? { returning: rowObj.returning } : {}),
    });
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

export function createCleanRoomInvite(
  store: FtdpStore,
  roomId: string,
  caller: { ids: Set<string>; isOperator: boolean },
  body: Record<string, unknown>,
  nowSec: number
) {
  const ag = ensureAgenticState(store);
  const room = ag.cleanRooms?.[roomId];
  if (!room) return { ok: false as const, status: 404, error: "Data Clean Room not found" };
  if (!callerHasAccess(caller, room.ownerId)) {
    return { ok: false as const, status: 403, error: "Forbidden: only the room admin can invite partners" };
  }
  const role: CleanRoomRole =
    body.role === "contributor" || body.role === "analyst" || body.role === "auditor" ? body.role : "contributor";
  const ttlHoursRaw = Number(body.expiresInHours ?? 168);
  const ttlHours = Number.isFinite(ttlHoursRaw) ? Math.min(720, Math.max(1, ttlHoursRaw)) : 168;
  const rawCode = `ftdp_dcr_${crypto.randomBytes(12).toString("base64url")}`;
  const invite: EnterpriseInvite = {
    id: `dinv_${crypto.randomBytes(6).toString("hex")}`,
    role,
    codeHash: hashInviteCode(rawCode),
    codePrefix: rawCode.slice(0, 14),
    expiresAt: nowSec + Math.round(ttlHours * 3600),
    createdAt: nowSec,
  };
  room.invites.unshift(invite);
  if (room.invites.length > 200) room.invites = room.invites.slice(0, 200);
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
  const room = ag.cleanRooms?.[roomId];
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
  if (nowSec > match.expiresAt) return { ok: false as const, status: 410, error: "Invite code expired" };

  match.usedAt = nowSec;
  match.usedBy = caller.primaryId;

  if (!room.participants.some((p) => normalizeId(p.id) === normalizeId(caller.primaryId))) {
    room.participants.push({
      id: caller.primaryId,
      label: caller.primaryLabel,
      role: match.role as CleanRoomRole,
      shareBps: match.role === "contributor" ? 5000 : 0,
      addedAt: nowSec,
    });
  }
  room.updatedAt = nowSec;
  store.persist();
  return { ok: true as const, room: sanitizeCleanRoomForCaller(room, caller) };
}

export function runCleanRoomJob(
  store: FtdpStore,
  roomId: string,
  caller: { ids: Set<string>; primaryId: string; isOperator: boolean },
  body: Record<string, unknown>,
  nowSec: number
): { ok: true; result: CleanRoomComputeOutput; auditEntry: CleanRoomAuditEntry } | { ok: false; status: number; error: string } {
  const found = getCleanRoomForCaller(store, roomId, caller);
  if (!found.ok) return found;
  const room = found.room;
  if (!room.active) return { ok: false, status: 403, error: "Data Clean Room is currently paused." };

  const isAnalystOrAdmin =
    callerHasAccess(caller, room.ownerId) ||
    room.participants.some(
      (p) => caller.ids.has(normalizeId(p.id)) && (p.role === "analyst" || p.role === "contributor")
    );
  if (!isAnalystOrAdmin) {
    return { ok: false, status: 403, error: "Forbidden: analyst or contributor role required to execute jobs." };
  }

  const algorithm = typeof body.algorithm === "string" ? body.algorithm.trim() : room.approvedAlgorithms[0];
  if (!room.approvedAlgorithms.includes(algorithm as CleanRoomAlgorithm)) {
    return {
      ok: false,
      status: 403,
      error: `Algorithm "${algorithm}" is not on this clean room's approved allowlist.`,
    };
  }

  if (room.datasets.length === 0) {
    return { ok: false, status: 400, error: "Attach at least one hashed dataset (or two for overlap) before running a job." };
  }

  if (room.differentialPrivacyEnabled && room.epsilonUsed + room.epsilonPerQuery > room.maxEpsilonBudget + 1e-9) {
    return {
      ok: false,
      status: 429,
      error: `privacy_budget_exhausted: ε budget (${room.epsilonUsed.toFixed(2)} / ${room.maxEpsilonBudget.toFixed(2)}) exhausted. Create a new room epoch or increase budget.`,
    };
  }

  const materialized = room.datasets.slice(0, 2).map((ds) => ({
    dataset: ds,
    rows: materializeDeploymentDataset(store, ds),
  }));

  const result = executeCleanRoomAlgorithm({
    roomId: room.id,
    datasets: materialized,
    algorithm: algorithm as CleanRoomAlgorithm,
    minCohortSize: room.minCohortSize,
    differentialPrivacyEnabled: room.differentialPrivacyEnabled,
    epsilon: room.epsilonPerQuery,
    priceUsdc: room.pricePerQueryUsdc,
    nowSec,
  });

  if (room.differentialPrivacyEnabled) {
    room.epsilonUsed = Number((room.epsilonUsed + room.epsilonPerQuery).toFixed(4));
  }

  const auditEntry: CleanRoomAuditEntry = {
    id: `aud_${crypto.randomBytes(6).toString("hex")}`,
    jobId: `job_${room.auditLog.length + 1}`,
    timestamp: nowSec,
    actorId: caller.primaryId,
    algorithm: algorithm as CleanRoomAlgorithm,
    minCohortSize: room.minCohortSize,
    differentialPrivacyEnabled: room.differentialPrivacyEnabled,
    epsilonSpent: room.differentialPrivacyEnabled ? room.epsilonPerQuery : 0,
    matchedOverlap: result.summary.matchedOverlap,
    suppressedSegments: result.summary.suppressedSegmentsCount,
    rowsExposed: 0,
    piiFields: 0,
    resultCidHash: result.attestation.resultCidHash,
    attestationHash: result.attestation.attestationHash,
    priceUsdc: room.pricePerQueryUsdc,
  };
  room.auditLog.unshift(auditEntry);
  if (room.auditLog.length > 500) room.auditLog = room.auditLog.slice(0, 500);
  room.updatedAt = nowSec;
  store.persist();

  return { ok: true, result, auditEntry };
}
