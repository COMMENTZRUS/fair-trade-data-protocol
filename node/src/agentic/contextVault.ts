import crypto from "crypto";
import { bls12_381 } from "@noble/curves/bls12-381";
import { DefraClient } from "../defraClient";
import { PiiEnvelopeCrypto } from "../piiCrypto";
import { FtdpStore } from "../store";
import { ensureAgenticState, pruneAgenticMap } from "./agenticStore";
import {
  isConsentRevoked,
  prepareForceRevokePayload,
  sha256HexPrefixed,
} from "./forceRevoke";
import { getFtdpGroth16Keypair, proveFtdpEpochGroth16 } from "./groth16Prover";
import {
  DecryptedLivingHistorySession,
  listLivingHistorySessions,
  scrubSensitiveText,
} from "./livingHistory";
import { scanForRawPii } from "./piiGuard";
import { CANONICAL_TOPIC_SLUG_RE, isValidIsoCountryCode } from "./privacyMath";
import { stableJson } from "./receipts";
import {
  computeRisc0ReceiptClaim,
  Groth16Proof,
  resolvePinnedImageId,
  verifyGroth16PairingProof,
} from "./risc0Verifier";
import { computeVerifyingKeyDigest } from "./solanaAnchor";
import {
  mintNodeCapabilityForGrant,
  ownerScopedVaultResource,
  revokeCapabilityById,
} from "./accessControl";

export const LIVING_HISTORY_VAULT_UNION_ID = "living-history-vault";
export const MAX_CONTEXT_GRANTS = 2_000;
export const MAX_CONTEXT_GRANTS_PER_OWNER = 50;
export const MAX_TRAIT_PROOFS = 2_000;
export const MAX_TRAIT_PROOFS_PER_OWNER = 50;
const MAX_EPHEMERAL_LOCAL_TRAIT_PROOFS = 200;
const MAX_ACCESS_LOG = 25;
// Unauthenticated self-attested localSummary proofs live in a separate bounded in-memory pool
// so anonymous callers can never evict encrypted-vault proofs or bloat persistent disk state.
const ephemeralLocalTraitProofs = new Map<string, StoredTraitProof>();

export type ContextGrantScope = "traits_only" | "topic_summaries" | "full_clean_sessions";
export type TraitSessionBucket = "1-2" | "3-9" | "10+";
export type TraitDwellTier = "casual" | "engaged" | "deep-researcher";

export interface ContextGrantAccessEntry {
  timestamp: number;
  scope: ContextGrantScope;
  returnedTopics: number;
  format: string;
}

export interface StoredContextGrant {
  id: string;
  ownerKey: string;
  appName: string;
  appDid: string;
  /** SHA-256 hex of plaintext token (`ftdp_ctx_...` is NEVER stored) */
  tokenHash: string;
  tokenPrefix: string;
  scope: ContextGrantScope;
  allowedTopics: string[];
  lookbackDays: number;
  maxReads: number;
  readCount: number;
  createdAt: number;
  expiresAt: number;
  revokedAt?: number;
  revokedReason?: "user_ui" | "solana_l1_kill_switch";
  solanaKillSwitchHash: string;
  /** Companion Ed25519 capability metadata so revocation cascades to portable tokens */
  capabilityId?: string;
  capabilityRevHash?: string;
  defraAcpStatus: "synced" | "local-only";
  lastReadAt?: number;
  accessLog: ContextGrantAccessEntry[];
}

export interface TraitProofStatement {
  schema: "ftdp-trait-proof.v1";
  topic: string;
  topicLabel: string;
  claimText: string;
  regionCohort?: string;
  sessionBucket: TraitSessionBucket;
  dwellTier: TraitDwellTier;
  piiFields: 0;
  issuedAt: number;
  expiresAt: number;
}

export interface StoredTraitProof {
  proofId: string;
  ownerKey: string;
  attestationSource: "encrypted-vault" | "local-device-self-attested";
  statement: TraitProofStatement;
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
  solanaKillSwitchHash: string;
  createdAt: number;
}

const VALID_SCOPES = new Set<ContextGrantScope>([
  "traits_only",
  "topic_summaries",
  "full_clean_sessions",
]);
const VALID_SESSION_BUCKETS = new Set<TraitSessionBucket>(["1-2", "3-9", "10+"]);
const VALID_DWELL_TIERS = new Set<TraitDwellTier>(["casual", "engaged", "deep-researcher"]);
const REGION_ISO2_RE = /^[A-Z]{2}$/;
const ALLOWED_LOCAL_SUMMARY_KEYS = new Set(["topic", "sessionBucket", "dwellTier", "regionCohort"]);

function hashContextToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken.trim(), "utf8").digest("hex");
}

function humanizeSlug(slug: string): string {
  return slug
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(" ");
}

function computeSessionBucket(count: number): TraitSessionBucket {
  if (count >= 10) return "10+";
  if (count >= 3) return "3-9";
  return "1-2";
}

function computeDwellTier(totalDwellSeconds: number): TraitDwellTier {
  if (totalDwellSeconds >= 1800) return "deep-researcher";
  if (totalDwellSeconds >= 300) return "engaged";
  return "casual";
}

function sanitizeGrantForView(grant: StoredContextGrant, store: FtdpStore, nowSec: number) {
  const revokedOnSolana = isConsentRevoked(store, {
    unionId: LIVING_HISTORY_VAULT_UNION_ID,
    consentHash: grant.solanaKillSwitchHash,
  });
  let status: "active" | "expired" | "revoked" | "revoked_on_solana" = "active";
  if (revokedOnSolana || grant.revokedReason === "solana_l1_kill_switch") {
    status = "revoked_on_solana";
  } else if (grant.revokedAt) {
    status = "revoked";
  } else if (nowSec > grant.expiresAt) {
    status = "expired";
  }
  const { tokenHash: _hidden, ...safe } = grant;
  return {
    ...safe,
    status,
  };
}

function buildContextMcpJson(apiBaseUrl: string, contextToken: string): string {
  const cleanApi = apiBaseUrl.replace(/\/+$/, "");
  return JSON.stringify(
    {
      mcpServers: {
        "ftdp-living-history-context": {
          transport: "streamable-http",
          url: `${cleanApi}/mcp`,
          tool: "ftdp_read_user_context",
          headers: {
            "x-ftdp-context-token": contextToken,
          },
          directReadEndpoint: `${cleanApi}/v1/living-history/context-grants/read`,
        },
      },
    },
    null,
    2
  );
}

export async function createContextGrant(params: {
  store: FtdpStore;
  ownerKey: string;
  defraClient?: DefraClient;
  rawBody: unknown;
  nowSec: number;
  apiBaseUrl: string;
  signingSecret?: string;
}): Promise<
  | {
      ok: true;
      status: 201;
      grant: ReturnType<typeof sanitizeGrantForView>;
      contextToken: string;
      capabilityToken?: string;
      mcpConfig: string;
      readEndpoint: string;
    }
  | { ok: false; status: number; error: string }
> {
  const { store, ownerKey, defraClient, rawBody, nowSec, apiBaseUrl, signingSecret } = params;
  const obj = rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
    ? (rawBody as Record<string, unknown>)
    : {};

  const appNameRaw = typeof obj.appName === "string" ? obj.appName.trim() : "";
  if (appNameRaw.length < 2) {
    return { ok: false, status: 400, error: "appName must be at least 2 characters" };
  }
  const piiHit = scanForRawPii({ label: appNameRaw }, "contextGrant");
  if (piiHit) {
    return { ok: false, status: 400, error: `pii_forbidden: ${piiHit.reason} in appName` };
  }
  const appName = scrubSensitiveText(appNameRaw, 60);

  const scopeRaw = typeof obj.scope === "string" ? obj.scope.trim() : "traits_only";
  if (!VALID_SCOPES.has(scopeRaw as ContextGrantScope)) {
    return {
      ok: false,
      status: 400,
      error: 'scope must be "traits_only", "topic_summaries", or "full_clean_sessions"',
    };
  }
  const scope = scopeRaw as ContextGrantScope;

  let allowedTopics: string[] = ["*"];
  if (Array.isArray(obj.allowedTopics) && obj.allowedTopics.length > 0) {
    const cleaned = Array.from(
      new Set(
        obj.allowedTopics
          .map((t) => String(t || "").trim().toLowerCase())
          .filter(Boolean)
      )
    ).slice(0, 20);
    if (cleaned.includes("*")) {
      allowedTopics = ["*"];
    } else {
      for (const slug of cleaned) {
        if (!CANONICAL_TOPIC_SLUG_RE.test(slug)) {
          return {
            ok: false,
            status: 400,
            error: `Invalid topic slug "${slug}" in allowedTopics (use lowercase slugs like "running-shoes")`,
          };
        }
      }
      allowedTopics = cleaned.length > 0 ? cleaned : ["*"];
    }
  }

  const ttlHoursRaw = Number(obj.ttlHours ?? 168);
  if (!Number.isFinite(ttlHoursRaw) || ttlHoursRaw < 1 || ttlHoursRaw > 720) {
    return { ok: false, status: 400, error: "ttlHours must be between 1 and 720 (30 days)" };
  }
  const ttlHours = Math.round(ttlHoursRaw);

  const lookbackRaw = Number(obj.lookbackDays ?? 90);
  const lookbackDays = Number.isFinite(lookbackRaw)
    ? Math.max(1, Math.min(365, Math.round(lookbackRaw)))
    : 90;

  const maxReadsRaw = Number(obj.maxReads ?? 100);
  const maxReads = Number.isFinite(maxReadsRaw)
    ? Math.max(1, Math.min(1000, Math.round(maxReadsRaw)))
    : 100;

  const id = `ctx_${crypto.randomBytes(8).toString("hex")}`;
  const appDid = `did:ftdp:app:${id}`;
  const contextToken = `ftdp_ctx_${crypto.randomBytes(24).toString("hex")}`;
  const tokenHash = hashContextToken(contextToken);
  const tokenPrefix = contextToken.slice(0, 17);
  const solanaKillSwitchHash = sha256HexPrefixed(`ftdp:ctx-grant:${id}:${ownerKey}`);

  let defraAcpStatus: "synced" | "local-only" = "local-only";
  if (defraClient) {
    try {
      await defraClient.addDocumentRelation({
        collection: "FtdpContextVault",
        docId: id,
        relation: "reader",
        actorDid: appDid,
      });
      defraAcpStatus = "synced";
    } catch {
      defraAcpStatus = "local-only";
    }
  }

  const grant: StoredContextGrant = {
    id,
    ownerKey,
    appName,
    appDid,
    tokenHash,
    tokenPrefix,
    scope,
    allowedTopics,
    lookbackDays,
    maxReads,
    readCount: 0,
    createdAt: nowSec,
    expiresAt: nowSec + ttlHours * 3600,
    solanaKillSwitchHash,
    defraAcpStatus,
    accessLog: [],
  };

  const ag = ensureAgenticState(store);
  if (!ag.contextGrants) ag.contextGrants = {};
  const existingGrants = Object.entries(ag.contextGrants);
  const ownerActiveCount = existingGrants.filter(
    ([, g]) => g.ownerKey === ownerKey && !g.revokedAt && nowSec <= g.expiresAt
  ).length;
  if (ownerActiveCount >= MAX_CONTEXT_GRANTS_PER_OWNER) {
    return {
      ok: false,
      status: 429,
      error: `Maximum ${MAX_CONTEXT_GRANTS_PER_OWNER} active context grants per account`,
    };
  }
  if (existingGrants.length >= MAX_CONTEXT_GRANTS) {
    // Evict expired/revoked grants first so one user can never evict other users' live grants
    for (const [k, g] of existingGrants) {
      if (g.revokedAt || nowSec > g.expiresAt) {
        delete ag.contextGrants[k];
      }
    }
    if (Object.keys(ag.contextGrants).length >= MAX_CONTEXT_GRANTS) {
      return {
        ok: false,
        status: 429,
        error: "Context grant capacity reached; revoke or wait for expired grants to clear",
      };
    }
  }
  ag.contextGrants[id] = grant;

  let capabilityToken: string | undefined;
  const holderPublicKey =
    typeof obj.holderPublicKey === "string" && obj.holderPublicKey.trim()
      ? obj.holderPublicKey.trim()
      : undefined;
  if (signingSecret) {
    const capActions: Array<"read" | "decrypt_envelope" | "delegate"> =
      scope === "full_clean_sessions"
        ? holderPublicKey
          ? ["read", "decrypt_envelope", "delegate"]
          : ["read", "decrypt_envelope"]
        : holderPublicKey
          ? ["read", "delegate"]
          : ["read"];
    const cap = mintNodeCapabilityForGrant({
      store,
      signingSecret,
      ownerActorId: ownerKey,
      ...(holderPublicKey ? { aud: holderPublicKey } : {}),
      res: ownerScopedVaultResource(ownerKey),
      act: capActions,
      topics: allowedTopics.includes("*") ? undefined : allowedTopics,
      maxReads,
      expiresAt: grant.expiresAt,
      nowSec,
    });
    capabilityToken = cap.token;
    grant.capabilityId = cap.payload.id;
    grant.capabilityRevHash = cap.payload.revHash.toLowerCase();
  }

  store.persist();

  const cleanApi = apiBaseUrl.replace(/\/+$/, "");
  return {
    ok: true,
    status: 201,
    grant: sanitizeGrantForView(grant, store, nowSec),
    contextToken,
    ...(capabilityToken ? { capabilityToken } : {}),
    mcpConfig: buildContextMcpJson(cleanApi, contextToken),
    readEndpoint: `${cleanApi}/v1/living-history/context-grants/read`,
  };
}

export function listContextGrants(store: FtdpStore, ownerKey: string, nowSec: number) {
  const ag = ensureAgenticState(store);
  return Object.values(ag.contextGrants || {})
    .filter((g) => g.ownerKey === ownerKey)
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((g) => sanitizeGrantForView(g, store, nowSec));
}

export async function revokeContextGrant(params: {
  store: FtdpStore;
  ownerKey: string;
  grantId: string;
  defraClient?: DefraClient;
  nowSec: number;
}): Promise<
  | { ok: true; grant: ReturnType<typeof sanitizeGrantForView> }
  | { ok: false; status: number; error: string }
> {
  const { store, ownerKey, grantId, defraClient, nowSec } = params;
  const ag = ensureAgenticState(store);
  const grant = ag.contextGrants && Object.hasOwn(ag.contextGrants, grantId)
    ? ag.contextGrants[grantId]
    : undefined;
  if (!grant || grant.ownerKey !== ownerKey) {
    return { ok: false, status: 404, error: "Context grant not found" };
  }
  grant.revokedAt = grant.revokedAt || nowSec;
  grant.revokedReason = grant.revokedReason || "user_ui";

  // Cascade revocation to the companion Ed25519 capability token (and any delegated children)
  if (grant.capabilityId || grant.capabilityRevHash) {
    revokeCapabilityById(store, {
      capId: grant.capabilityId,
      revHash: grant.capabilityRevHash,
      exp: grant.expiresAt,
      nowSec,
    });
  }

  if (defraClient) {
    try {
      await defraClient.deleteDocumentRelation({
        collection: "FtdpContextVault",
        docId: grant.id,
        relation: "reader",
        actorDid: grant.appDid,
      });
      grant.defraAcpStatus = "synced";
    } catch {
      // Best-effort ACP removal; local fail-closed revocation already active
    }
  }
  store.persist();
  return { ok: true, grant: sanitizeGrantForView(grant, store, nowSec) };
}

export function prepareContextGrantKillSwitch(params: {
  store: FtdpStore;
  ownerKey: string;
  grantId: string;
  solanaPubkey?: string;
  nowSec: number;
}) {
  const { store, ownerKey, grantId, solanaPubkey, nowSec } = params;
  const ag = ensureAgenticState(store);
  const grant = ag.contextGrants && Object.hasOwn(ag.contextGrants, grantId)
    ? ag.contextGrants[grantId]
    : undefined;
  if (!grant || grant.ownerKey !== ownerKey) {
    return { ok: false as const, status: 404, error: "Context grant not found" };
  }
  const pubkey = (solanaPubkey || "").trim();
  if (!pubkey) {
    return {
      ok: false as const,
      status: 400,
      error: "solanaPubkey (Base58) is required to prepare an on-chain SPL Memo v2 kill switch",
    };
  }
  const prepared = prepareForceRevokePayload({
    unionId: LIVING_HISTORY_VAULT_UNION_ID,
    userSolanaPubkey: pubkey,
    consentHash: grant.solanaKillSwitchHash,
    nowSec,
  });
  if (!prepared.ok) return prepared;
  const { ok: _preparedOk, ...memoFields } = prepared;
  return {
    ok: true as const,
    grantId: grant.id,
    appName: grant.appName,
    solanaKillSwitchHash: grant.solanaKillSwitchHash,
    ...memoFields,
  };
}

function sessionMatchesTopics(session: DecryptedLivingHistorySession, allowedTopics: string[]): boolean {
  if (allowedTopics.length === 0 || allowedTopics.includes("*")) return true;
  const allowSet = new Set(allowedTopics);
  return (session.topics || []).some((t) => allowSet.has(String(t || "").toLowerCase()));
}

export function readContextWithGrant(params: {
  store: FtdpStore;
  piiCrypto: PiiEnvelopeCrypto;
  rawToken: string | undefined;
  format?: "json" | "markdown";
  nowSec: number;
  readOnlyReplica?: boolean;
}): { ok: true; payload: Record<string, unknown> } | { ok: false; status: number; error: string } {
  const { store, piiCrypto, rawToken, format = "json", nowSec, readOnlyReplica = false } = params;
  if (!rawToken || typeof rawToken !== "string") {
    return { ok: false, status: 401, error: "invalid_context_token" };
  }
  const trimmed = rawToken.trim();
  if (!trimmed.startsWith("ftdp_ctx_") || trimmed.length < 24 || trimmed.length > 128) {
    return { ok: false, status: 401, error: "invalid_context_token" };
  }

  const ag = ensureAgenticState(store);
  const targetHashBuf = Buffer.from(hashContextToken(trimmed), "hex");
  let matched: StoredContextGrant | null = null;
  for (const grant of Object.values(ag.contextGrants || {})) {
    const storedBuf = Buffer.from(grant.tokenHash, "hex");
    if (storedBuf.length === targetHashBuf.length && crypto.timingSafeEqual(storedBuf, targetHashBuf)) {
      matched = grant;
      break;
    }
  }
  if (!matched) {
    return { ok: false, status: 401, error: "invalid_context_token" };
  }

  // Fail-closed Solana L1 kill-switch check BEFORE checking read limits or decrypting anything
  if (
    isConsentRevoked(store, {
      unionId: LIVING_HISTORY_VAULT_UNION_ID,
      consentHash: matched.solanaKillSwitchHash,
    })
  ) {
    if (!readOnlyReplica && (!matched.revokedAt || matched.revokedReason !== "solana_l1_kill_switch")) {
      matched.revokedAt = matched.revokedAt || nowSec;
      matched.revokedReason = "solana_l1_kill_switch";
      store.persist();
    }
    return { ok: false, status: 403, error: "context_grant_revoked_on_solana" };
  }
  if (matched.revokedAt) {
    return { ok: false, status: 403, error: "context_grant_revoked" };
  }
  if (nowSec > matched.expiresAt) {
    return { ok: false, status: 401, error: "context_grant_expired" };
  }
  if (matched.readCount >= matched.maxReads) {
    return { ok: false, status: 429, error: "context_grant_read_limit_reached" };
  }

  const fromSec = nowSec - matched.lookbackDays * 86_400;
  const listed = listLivingHistorySessions({
    store,
    piiCrypto,
    ownerKey: matched.ownerKey,
    fromSec,
    limit: 200,
    nowSec,
  });

  const filtered = listed.sessions.filter((s) => sessionMatchesTopics(s, matched!.allowedTopics));
  const topicCounts = new Map<string, { sessions: number; dwellSec: number }>();
  const intentChannels: Record<string, number> = {};

  for (const s of filtered) {
    const uniqueTopics = new Set((s.topics || []).map((t) => String(t || "").toLowerCase()).filter(Boolean));
    for (const t of uniqueTopics) {
      if (matched.allowedTopics.length > 0 && !matched.allowedTopics.includes("*") && !matched.allowedTopics.includes(t)) {
        continue;
      }
      const prev = topicCounts.get(t) || { sessions: 0, dwellSec: 0 };
      prev.sessions += 1;
      prev.dwellSec += Math.max(0, Number(s.totalDwellSeconds || 0));
      topicCounts.set(t, prev);
    }
    for (const e of s.entries || []) {
      const ch = e.intentChannel || "web";
      intentChannels[ch] = (intentChannels[ch] || 0) + 1;
    }
  }

  const topTopics = Array.from(topicCounts.entries())
    .sort((a, b) => b[1].sessions - a[1].sessions || b[1].dwellSec - a[1].dwellSec)
    .slice(0, 15)
    .map(([topic, info]) => ({
      topic,
      topicLabel: humanizeSlug(topic),
      sessionCountBucket: computeSessionBucket(info.sessions),
      dwellTier: computeDwellTier(info.dwellSec),
    }));

  let contextData: Record<string, unknown>;
  let mdLines: string[];

  if (matched.scope === "traits_only") {
    contextData = {
      scope: "traits_only",
      topTopics,
      intentChannels,
      activeTimeframeDays: matched.lookbackDays,
      piiFields: 0,
    };
    mdLines = [
      `# Portable User Context (Traits Only · 0 Bytes PII)`,
      `- **Scope:** \`traits_only\` (no URLs, hosts, page titles, or timestamps)`,
      `- **Window:** Last ${matched.lookbackDays} days`,
      `- **Topics:**`,
      ...(topTopics.length > 0
        ? topTopics.map((t) => `  - **${t.topicLabel}** (\`${t.topic}\`): ${t.sessionCountBucket} sessions · ${t.dwellTier}`)
        : ["  - No matching topics recorded in this timeframe yet."]),
    ];
  } else if (matched.scope === "topic_summaries") {
    const summaries = filtered.slice(0, 40).map((s) => {
      const topicLabels = (s.topics || [])
        .map((t) => humanizeSlug(String(t || "")))
        .filter(Boolean);
      const rawText = s.note
        ? scrubSensitiveText(s.note, 140)
            .replace(/https?:\/\/[^\s]+/gi, "[redacted-url]")
            .replace(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b/gi, "[redacted-host]")
        : `Researched ${topicLabels.join(", ") || "general web"} (${(s.entries || []).length} page${(s.entries || []).length === 1 ? "" : "s"})`;
      let cleanSummary = rawText;
      for (const e of s.entries || []) {
        const host = String(e.host || "").trim().toLowerCase();
        if (host) {
          const hostRe = new RegExp(host.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
          cleanSummary = cleanSummary.replace(hostRe, "[redacted-host]");
        }
      }
      return {
        monthKey: s.monthKey,
        topics: s.topics,
        summary: cleanSummary,
        dwellTier: computeDwellTier(s.totalDwellSeconds || 0),
      };
    });
    contextData = {
      scope: "topic_summaries",
      topTopics,
      intentChannels,
      activeTimeframeDays: matched.lookbackDays,
      summaries,
      piiFields: 0,
    };
    mdLines = [
      `# Portable User Context (Topic Summaries · 0 Bytes Raw URLs)`,
      `- **Scope:** \`topic_summaries\` (scrubbed summaries, zero URLs/hosts)`,
      `- **Window:** Last ${matched.lookbackDays} days`,
      ...summaries.slice(0, 15).map((s) => `- [${s.monthKey}] ${s.summary} (${s.topics.join(", ")})`),
    ];
  } else {
    const cleanSessions = filtered.slice(0, 50).map((s) => ({
      sessionId: s.sessionId,
      monthKey: s.monthKey,
      startedAt: s.startedAt,
      endedAt: s.endedAt,
      topics: s.topics,
      summary: s.summary,
      totalDwellSeconds: s.totalDwellSeconds,
      entries: (s.entries || []).map((e) => ({
        host: e.host,
        pathClean: e.pathClean,
        titleClean: e.titleClean,
        topic: e.topic,
        intentChannel: e.intentChannel,
        intentStage: e.intentStage,
        dwellSeconds: e.dwellSeconds,
      })),
    }));
    contextData = {
      scope: "full_clean_sessions",
      topTopics,
      intentChannels,
      activeTimeframeDays: matched.lookbackDays,
      sessions: cleanSessions,
      piiFields: 0,
    };
    mdLines = [
      `# Portable User Context (Clean Firewall-Scrubbed Sessions)`,
      `- **Scope:** \`full_clean_sessions\` (banking/medical/auth/email/queries stripped)`,
      `- **Sessions included:** ${cleanSessions.length}`,
      ...cleanSessions.slice(0, 15).map((s) => `- [${s.monthKey}] ${s.summary} (${s.topics.join(", ")})`),
    ];
  }

  if (!readOnlyReplica) {
    matched.readCount += 1;
    matched.lastReadAt = nowSec;
    matched.accessLog.unshift({
      timestamp: nowSec,
      scope: matched.scope,
      returnedTopics: topTopics.length,
      format,
    });
    if (matched.accessLog.length > MAX_ACCESS_LOG) {
      matched.accessLog = matched.accessLog.slice(0, MAX_ACCESS_LOG);
    }
    store.persist();
  }

  return {
    ok: true,
    payload: {
      grantId: matched.id,
      appName: matched.appName,
      scope: matched.scope,
      readsRemaining: Math.max(0, matched.maxReads - matched.readCount),
      expiresAt: matched.expiresAt,
      solanaKillSwitchHash: matched.solanaKillSwitchHash,
      defraAcpStatus: matched.defraAcpStatus,
      piiFields: 0,
      context: contextData,
      contextMarkdown: mdLines.join("\n"),
    },
  };
}

export function createVaultTraitProof(params: {
  store: FtdpStore;
  piiCrypto: PiiEnvelopeCrypto;
  ownerKey?: string | null;
  rawBody: unknown;
  nowSec: number;
  apiBaseUrl: string;
}):
  | {
      ok: true;
      status: 201;
      proof: StoredTraitProof;
      verifyUrl: string;
    }
  | { ok: false; status: number; error: string } {
  const { store, piiCrypto, ownerKey, rawBody, nowSec, apiBaseUrl } = params;
  const obj = rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
    ? (rawBody as Record<string, unknown>)
    : {};

  const localSummaryRaw =
    obj.localSummary && typeof obj.localSummary === "object" && !Array.isArray(obj.localSummary)
      ? (obj.localSummary as Record<string, unknown>)
      : null;

  let topic = typeof obj.topic === "string" ? obj.topic.trim().toLowerCase() : "";
  let regionCohort =
    typeof obj.regionCohort === "string" && obj.regionCohort.trim()
      ? obj.regionCohort.trim().toUpperCase()
      : undefined;

  let sessionBucket: TraitSessionBucket;
  let dwellTier: TraitDwellTier;
  let attestationSource: StoredTraitProof["attestationSource"];

  if (localSummaryRaw) {
    for (const k of Object.keys(localSummaryRaw)) {
      if (!ALLOWED_LOCAL_SUMMARY_KEYS.has(k)) {
        return {
          ok: false,
          status: 400,
          error: `pii_forbidden: unrecognized field "${k}" in localSummary`,
        };
      }
    }
    const piiHit = scanForRawPii(localSummaryRaw, "localSummary", 0, ALLOWED_LOCAL_SUMMARY_KEYS);
    if (piiHit) {
      return { ok: false, status: 400, error: `pii_forbidden: ${piiHit.reason} in ${piiHit.field}` };
    }
    topic = typeof localSummaryRaw.topic === "string" ? localSummaryRaw.topic.trim().toLowerCase() : topic;
    if (typeof localSummaryRaw.regionCohort === "string" && localSummaryRaw.regionCohort.trim()) {
      regionCohort = localSummaryRaw.regionCohort.trim().toUpperCase();
    }
    const sb = String(localSummaryRaw.sessionBucket || "").trim() as TraitSessionBucket;
    const dt = String(localSummaryRaw.dwellTier || "").trim() as TraitDwellTier;
    if (!VALID_SESSION_BUCKETS.has(sb)) {
      return { ok: false, status: 400, error: 'localSummary.sessionBucket must be "1-2", "3-9", or "10+"' };
    }
    if (!VALID_DWELL_TIERS.has(dt)) {
      return { ok: false, status: 400, error: 'localSummary.dwellTier must be "casual", "engaged", or "deep-researcher"' };
    }
    sessionBucket = sb;
    dwellTier = dt;
    attestationSource = "local-device-self-attested";
  } else {
    if (!ownerKey) {
      return {
        ok: false,
        status: 401,
        error: "Sign in (or provide a sanitized localSummary from the browser extension) to generate a trait proof",
      };
    }
    if (!topic || !CANONICAL_TOPIC_SLUG_RE.test(topic)) {
      return { ok: false, status: 400, error: "Valid canonical topic slug is required (e.g. running-shoes)" };
    }
    const listed = listLivingHistorySessions({
      store,
      piiCrypto,
      ownerKey,
      topic,
      limit: 200,
      nowSec,
    });
    if (listed.sessions.length === 0) {
      return {
        ok: false,
        status: 400,
        error: `trait_threshold_not_met: no saved vault sessions found matching topic "${topic}"`,
      };
    }
    const dwellSum = listed.sessions.reduce((acc, s) => acc + Math.max(0, Number(s.totalDwellSeconds || 0)), 0);
    sessionBucket = computeSessionBucket(listed.sessions.length);
    dwellTier = computeDwellTier(dwellSum);
    attestationSource = "encrypted-vault";
  }

  if (!topic || !CANONICAL_TOPIC_SLUG_RE.test(topic)) {
    return { ok: false, status: 400, error: "Valid canonical topic slug is required (e.g. running-shoes)" };
  }
  if (regionCohort !== undefined && (!REGION_ISO2_RE.test(regionCohort) || !isValidIsoCountryCode(regionCohort))) {
    return { ok: false, status: 400, error: "regionCohort must be a valid 2-letter uppercase ISO-3166-1 country code (e.g. US)" };
  }

  const ttlDaysRaw = Number(obj.ttlDays ?? 7);
  const ttlDays = Number.isFinite(ttlDaysRaw) ? Math.max(1, Math.min(30, Math.round(ttlDaysRaw))) : 7;

  const topicLabel = humanizeSlug(topic);
  const tierPhrase =
    dwellTier === "deep-researcher"
      ? "Deep researcher"
      : dwellTier === "engaged"
      ? "Engaged reader"
      : "Active browser";
  const claimText = regionCohort
    ? `${tierPhrase} of ${topicLabel} in ${regionCohort} (${sessionBucket} sessions)`
    : `${tierPhrase} of ${topicLabel} (${sessionBucket} sessions)`;

  const statement: TraitProofStatement = {
    schema: "ftdp-trait-proof.v1",
    topic,
    topicLabel,
    claimText,
    ...(regionCohort ? { regionCohort } : {}),
    sessionBucket,
    dwellTier,
    piiFields: 0,
    issuedAt: nowSec,
    expiresAt: nowSec + ttlDays * 86_400,
  };

  const journalDigest = sha256HexPrefixed(stableJson(statement));
  const imageId = resolvePinnedImageId();
  const claim = computeRisc0ReceiptClaim({ imageId, journalDigest });
  const kp = getFtdpGroth16Keypair();
  const proofId = `zkp_${crypto.randomBytes(8).toString("hex")}`;
  const generated = proveFtdpEpochGroth16({
    splitClaim: claim.splitClaim,
    piiFields: 0,
    epochSaltHex: crypto.createHash("sha256").update(proofId, "utf8").digest("hex"),
    keypair: kp,
  });

  const proofOwner = ownerKey || "local-device";
  const solanaKillSwitchHash = sha256HexPrefixed(`ftdp:trait-proof:${proofId}:${proofOwner}`);

  const stored: StoredTraitProof = {
    proofId,
    ownerKey: proofOwner,
    attestationSource,
    statement,
    journalDigest,
    imageId,
    claimDigest: claim.claimDigest,
    outputDigest: claim.outputDigest,
    splitClaim: claim.splitClaim,
    groth16Proof: generated.proof,
    groth16PublicInputs: generated.publicInputs,
    proofBytesHex: generated.proofBytesHex,
    proofByteLength: generated.proofByteLength,
    vkDigest: computeVerifyingKeyDigest(kp.vk),
    solanaKillSwitchHash,
    createdAt: nowSec,
  };

  if (!ownerKey && attestationSource === "local-device-self-attested") {
    // Store unauthenticated self-attested proofs in a bounded ephemeral pool (never persist or evict vault proofs)
    for (const [k, p] of ephemeralLocalTraitProofs.entries()) {
      if (nowSec > p.statement.expiresAt) ephemeralLocalTraitProofs.delete(k);
    }
    while (ephemeralLocalTraitProofs.size >= MAX_EPHEMERAL_LOCAL_TRAIT_PROOFS) {
      const oldestKey = ephemeralLocalTraitProofs.keys().next().value;
      if (!oldestKey) break;
      ephemeralLocalTraitProofs.delete(oldestKey);
    }
    ephemeralLocalTraitProofs.set(proofId, stored);
  } else {
    const ag = ensureAgenticState(store);
    if (!ag.contextTraitProofs) ag.contextTraitProofs = {};
    const existingEntries = Object.entries(ag.contextTraitProofs);
    const ownerActiveCount = existingEntries.filter(
      ([, p]) => p.ownerKey === proofOwner && nowSec <= p.statement.expiresAt
    ).length;
    if (ownerActiveCount >= MAX_TRAIT_PROOFS_PER_OWNER) {
      return {
        ok: false,
        status: 429,
        error: `Maximum ${MAX_TRAIT_PROOFS_PER_OWNER} active trait proofs per account`,
      };
    }
    if (existingEntries.length >= MAX_TRAIT_PROOFS) {
      for (const [k, p] of existingEntries) {
        if (nowSec > p.statement.expiresAt) delete ag.contextTraitProofs[k];
      }
      if (Object.keys(ag.contextTraitProofs).length >= MAX_TRAIT_PROOFS) {
        return {
          ok: false,
          status: 429,
          error: "Trait proof capacity reached; wait for expired proofs to clear",
        };
      }
    }
    ag.contextTraitProofs[proofId] = stored;
    store.persist();
  }

  const cleanApi = apiBaseUrl.replace(/\/+$/, "");
  return {
    ok: true,
    status: 201,
    proof: stored,
    verifyUrl: `${cleanApi}/v1/living-history/trait-proofs/${proofId}/verify`,
  };
}

export function listVaultTraitProofs(store: FtdpStore, ownerKey: string) {
  const ag = ensureAgenticState(store);
  return Object.values(ag.contextTraitProofs || {})
    .filter((p) => p.ownerKey === ownerKey)
    .sort((a, b) => b.createdAt - a.createdAt);
}

export function verifyVaultTraitProof(store: FtdpStore, proofId: string, nowSec: number) {
  const ag = ensureAgenticState(store);
  const stored = ag.contextTraitProofs && Object.hasOwn(ag.contextTraitProofs, proofId)
    ? ag.contextTraitProofs[proofId]
    : ephemeralLocalTraitProofs.get(proofId);
  if (!stored) {
    return { ok: false as const, status: 404, error: "Trait proof not found" };
  }

  const pinnedImageId = resolvePinnedImageId();
  const imageIdMatches = String(stored.imageId || "").toLowerCase() === pinnedImageId.toLowerCase();
  const recomputedJournal = sha256HexPrefixed(stableJson(stored.statement));
  const recomputedClaim = computeRisc0ReceiptClaim({
    imageId: pinnedImageId,
    journalDigest: recomputedJournal,
  });
  const claimMatched =
    imageIdMatches &&
    recomputedJournal === stored.journalDigest &&
    recomputedClaim.claimDigest.toLowerCase() === stored.claimDigest.toLowerCase();

  const R = bls12_381.fields.Fr.ORDER;
  const expC0 = BigInt(recomputedClaim.splitClaim[0]) % R;
  const expC1 = BigInt(recomputedClaim.splitClaim[1]) % R;
  const expectedPub = [expC0, expC1, (expC0 * expC1) % R];
  let pubInputsMatch = false;
  if (Array.isArray(stored.groth16PublicInputs) && stored.groth16PublicInputs.length === 3) {
    try {
      const parsed = stored.groth16PublicInputs.map((x) => BigInt(x));
      pubInputsMatch =
        parsed[0] === expectedPub[0] &&
        parsed[1] === expectedPub[1] &&
        parsed[2] === expectedPub[2];
    } catch {
      pubInputsMatch = false;
    }
  }

  const kp = getFtdpGroth16Keypair();
  const pairingCheck = pubInputsMatch
    ? verifyGroth16PairingProof({
        vk: kp.vk,
        proof: stored.groth16Proof,
        publicInputs: expectedPub,
      })
    : { valid: false, reason: "groth16PublicInputs mismatch against recomputed trait claim" };
  const expired = nowSec > stored.statement.expiresAt;
  const revoked = isConsentRevoked(store, {
    unionId: LIVING_HISTORY_VAULT_UNION_ID,
    consentHash: stored.solanaKillSwitchHash,
  });
  const zeroPii = stored.statement.piiFields === 0;
  const valid =
    imageIdMatches &&
    claimMatched &&
    pubInputsMatch &&
    pairingCheck.valid &&
    !expired &&
    !revoked &&
    zeroPii;

  return {
    ok: true as const,
    result: {
      proofId: stored.proofId,
      valid,
      groth16Verified: pairingCheck.valid,
      imageIdMatches,
      claimMatched,
      pubInputsMatch,
      expired,
      revoked,
      attestationSource: stored.attestationSource,
      piiFields: 0 as const,
      statement: stored.statement,
      proofByteLength: stored.proofByteLength,
      vkDigest: stored.vkDigest,
      imageId: stored.imageId,
      claimDigest: stored.claimDigest,
      ...(pairingCheck.reason ? { reason: pairingCheck.reason } : {}),
    },
  };
}
