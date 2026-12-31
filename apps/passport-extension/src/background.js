import {
  buildZeroPiiPassportSignal,
  CANONICAL_EDGE_TOPICS,
  classifyCoarseTopic,
  DEFAULT_DATA_UNIONS,
  DEFAULT_NODE_URL,
  DEFAULT_SELECTED_UNION_IDS,
  DEFAULT_UNION_ID,
  detectRelativeRegionCohort,
  evaluateUrlFirewall,
  EXTENSION_VERSION,
  HIDDEN_LEGACY_UNION_IDS,
  LEGACY_UNION_ID_ALIASES,
  sanitizeLocalVisitMeta,
  scrubLocalPath,
  scrubPiiPreservePunctuation,
} from "./firewall.js";
import {
  applyEdgeRandomizedResponse,
  clampEdgeBatchItems,
  deriveEphemeralNodeId,
  EDGE_DP_DEFAULT_EPSILON,
  EPHEMERAL_EPOCH_HOURS,
} from "./edgePrivacy.js";
import {
  buildInstallPingPayload,
  detectExtensionPlatform,
} from "./installMetrics.js";
import {
  buildContextMcpConfig,
  buildLocalTraitCandidate,
  buildPortableContextSummary,
  decryptPortableVaultBundle,
  encryptPortableVaultBundle,
} from "./contextVault.js";
import {
  buildFheReadyExport,
  createEmptyVaultPayload,
  decryptVaultWithDeviceKey,
  decryptVaultWithPassphrase,
  encryptVaultWithDeviceKey,
  encryptVaultWithPassphrase,
  generateDeviceKeyB64,
  MAX_SEALED_INBOX_ENTRIES,
  mergeVaultEntry,
  normalizeLocalLocationOverride,
  PERSONAL_VAULT_DEVICE_KEY_STORAGE,
  PERSONAL_VAULT_STORAGE_KEY,
  sanitizeFormSubmitFields,
  sanitizePageContentExcerpt,
  sealEntryWithPublicKey,
} from "./localPersonalVault.js";
import {
  computeBlindFollowHash,
  computeCampaignNullifier,
  deriveRotatingCohortPasses,
  getIsoWeekBucket,
  isValidFollowHash,
  matchOffersLocally,
  validateSafeHttpsOfferUrl,
  verifyOfferCatalogSignature,
} from "./retargeting.js";
import {
  buildClientHeFeatureVector,
  decryptHeAuctionOffers,
  encryptHeFeatureVector,
  generateHeKeypair,
  restoreHeKeypair,
  serializeHeKeypair,
  verifyAndAnnotateHeOffers,
} from "./heMatcher.js";
import { verifyGroth16PairingProofBrowser } from "./bls12381Groth16.js";
import {
  PINNED_FEDERATED_WATCHTOWER_NODES,
  PINNED_GROTH16_VK,
  PINNED_RETARGETING_CATALOG_PUBKEYS,
  PINNED_RISC0_IMAGE_ID,
} from "./pinnedTrustAnchor.js";
import { normalizeContentIntentEvent } from "./engagement.js";
import {
  buildSafeArweaveUrl,
  buildSafeSolscanTxUrl,
  computeRisc0ReceiptClaimWebCrypto,
  sha256HexWebCrypto,
  validateCustomNodeUrl,
  verifyArweaveEpochReceipt,
  verifyFederatedNodeCrossCheck,
  verifySolanaMainnetCrossCheck,
  verifyWitnessBundle,
} from "./lightNode.js";
import {
  attachSessionEngagement,
  buildLocalHistoryProfile,
  pinSessionHighlight,
  removeSessionHighlight,
  selectSessionsForChat,
  upsertLocalSessionEntry,
} from "./sessionStore.js";
import {
  buildAskPageContextMessages,
  buildLivingHistoryContextMessages,
  buildOpenRouterAuthUrl,
  callOpenRouterChat,
  CURATED_OPENROUTER_MODELS,
  DEFAULT_OPENROUTER_MODEL,
  exchangeOpenRouterPkceCode,
  filterAllowedSessionsForProfile,
  generatePkcePair,
  isReflectiveChatQuestion,
  isValidOpenRouterModelId,
  maskApiKey,
  mergeLiveOpenRouterModels,
  neutralizePromptDelimiters,
  OPENROUTER_ORIGIN,
  OPENROUTER_PERMISSION_PATTERN,
  parseOpenRouterCallbackUrl,
  sanitizeChatHistoryForPayload,
  sanitizeSessionsForChatPayload,
  scrubLocalChatText,
} from "./byoModel.js";

const CDN_WITNESS_BUNDLE_URL = "https://fairtradedata.org/api/witness-bundle";
const BASE58_PUBKEY_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SAFE_FETCH_OPTS = { credentials: "omit", redirect: "error" };
const MAX_CUSTOM_BLOCKED_DOMAINS = 200;
const MAX_IMPORTED_SESSIONS = 300;
const MAX_IMPORTED_ENTRIES_PER_SESSION = 40;
const SESSION_ID_RE = /^[a-zA-Z0-9_-]{2,64}$/;
const TRAIT_PROOF_ID_RE = /^zkp_[a-f0-9]{8,64}$/i;
const GRANT_ID_RE = /^[a-zA-Z0-9_-]{4,80}$/;

function stableJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const entries = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
}

function maskSyncKey(rawKey) {
  const clean = String(rawKey || "").trim();
  if (!clean) return "";
  if (clean.length <= 12) return "ftdp_lh_…";
  return `ftdp_lh_…${clean.slice(-4)}`;
}

function sanitizeSettingsForUi(settings) {
  const rawSync = typeof settings?.livingHistorySyncKey === "string" ? settings.livingHistorySyncKey.trim() : "";
  return {
    ...settings,
    edgeDpSeed: "",
    retargetingNullifierSeed: "",
    blindFollowSeed: "",
    livingHistorySyncKey: "",
    livingHistorySyncKeyLinked: Boolean(rawSync),
    livingHistorySyncKeyPreview: maskSyncKey(rawSync),
  };
}

function sanitizeCustomBlockedDomains(rawList) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  const seen = new Set();
  for (const item of rawList) {
    if (out.length >= MAX_CUSTOM_BLOCKED_DOMAINS) break;
    const clean = String(item || "")
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/\/.*$/, "")
      .replace(/:\d+$/, "")
      .replace(/\.+$/, "");
    if (!clean || clean.length > 253 || !clean.includes(".") || /\s/.test(clean)) continue;
    if (!/^[a-z0-9.-]+$/.test(clean)) continue;
    if (!seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function sanitizeImportedSessions(rawSessions) {
  if (!Array.isArray(rawSessions)) return [];
  const sanitized = [];
  for (const s of rawSessions.slice(0, MAX_IMPORTED_SESSIONS)) {
    if (!s || typeof s !== "object") continue;
    const sessionId = typeof s.sessionId === "string" ? s.sessionId.trim() : "";
    if (!SESSION_ID_RE.test(sessionId)) continue;
    const startedAt = Number(s.startedAt);
    const endedAt = Number(s.endedAt ?? s.startedAt);
    if (!Number.isFinite(startedAt) || startedAt <= 0 || !Number.isFinite(endedAt) || endedAt <= 0) continue;

    const rawEntries = Array.isArray(s.entries) ? s.entries.slice(0, MAX_IMPORTED_ENTRIES_PER_SESSION) : [];
    const cleanEntries = [];
    for (const e of rawEntries) {
      if (!e || typeof e !== "object") continue;
      const hostRaw = String(e.host || "").trim().toLowerCase().replace(/^www\./, "").replace(/\.+$/, "");
      const candidatePath = scrubLocalPath(typeof e.pathClean === "string" ? e.pathClean : "/", 140);
      const candidateUrl =
        typeof e.cleanUrl === "string" && /^https?:\/\//i.test(e.cleanUrl)
          ? e.cleanUrl
          : hostRaw
            ? `https://${hostRaw}${candidatePath}`
            : "";
      if (!candidateUrl) continue;
      const verdict = evaluateUrlFirewall(candidateUrl);
      if (!verdict.allowed) continue;
      const host = verdict.cleanHost.replace(/^www\./, "");
      const topic = scrubPiiPreservePunctuation(String(e.topic || "general-web"), 64, "").toLowerCase() || "general-web";
      const meta = sanitizeLocalVisitMeta(
        typeof e.titleClean === "string" ? e.titleClean : host,
        host,
        verdict.cleanPathname || "/",
        topic
      );
      const dwellSeconds = Math.max(1, Math.min(86_400, Math.floor(Number(e.dwellSeconds || 15))));
      const visitedAt = Number.isFinite(Number(e.visitedAt)) && Number(e.visitedAt) > 0 ? Math.floor(Number(e.visitedAt)) : Math.floor(startedAt);
      cleanEntries.push({
        host,
        pathClean: meta.pathClean,
        cleanUrl: `https://${host}${meta.pathClean}`,
        titleClean: meta.titleClean,
        topic,
        intentChannel: typeof e.intentChannel === "string" ? e.intentChannel.trim().slice(0, 24) : "web",
        intentStage: typeof e.intentStage === "string" ? e.intentStage.trim().slice(0, 32) : "open-web",
        dwellSeconds,
        visitedAt,
      });
    }
    if (rawEntries.length > 0 && cleanEntries.length === 0) continue;

    const topics = Array.isArray(s.topics)
      ? Array.from(
          new Set(
            s.topics
              .map((t) => scrubPiiPreservePunctuation(String(t || ""), 48, "").toLowerCase().trim())
              .filter(Boolean)
          )
        ).slice(0, 8)
      : Array.from(new Set(cleanEntries.map((e) => e.topic))).slice(0, 8);
    const totalDwellSeconds = cleanEntries.reduce((sum, e) => sum + e.dwellSeconds, 0) || Math.max(1, Math.min(86_400, Math.floor(Number(s.totalDwellSeconds || 60))));
    const title = scrubPiiPreservePunctuation(String(s.title || "Browsing Session"), 120, "[redacted]") || "Browsing Session";
    const summary = scrubPiiPreservePunctuation(String(s.summary || title), 220, "[redacted]") || title;
    const highlights = Array.isArray(s.highlights)
      ? s.highlights.map((h) => scrubPiiPreservePunctuation(String(h || ""), 48, "[redacted]")).filter(Boolean).slice(0, 4)
      : undefined;

    sanitized.push({
      sessionId,
      startedAt: Math.floor(startedAt),
      endedAt: Math.floor(Math.max(startedAt, endedAt)),
      topics,
      primaryChannel: typeof s.primaryChannel === "string" ? s.primaryChannel.trim().slice(0, 24) : cleanEntries[0]?.intentChannel || "web",
      entries: cleanEntries,
      totalDwellSeconds,
      title,
      summary,
      ...(highlights && highlights.length > 0 ? { highlights } : {}),
    });
  }
  return sanitized;
}

const DEFAULT_SETTINGS = {
  enabled: true, // Auto-saves non-sensitive sessions locally on-device; sensitive domains always blocked
  lightNodeEnabled: true, // Pure B2B RISC Zero Light Node (zero wallet setup)
  edgeDpEnabled: true, // Local k-RR differential privacy + per-topic clamping before rollup upload
  edgeDpEpsilon: EDGE_DP_DEFAULT_EPSILON,
  ephemeralNodeRotation: true, // Rotates outbound node_<hex> every 6 hours to prevent cross-batch linkage
  nodeId: "", // Legacy field (migrated into attestNodeId; derivation seeds are independent secrets below)
  attestNodeId: "", // Independent CSPRNG node_<hex> sent solely to /attest & /local-chat
  edgeDpSeed: "", // Independent local-only CSPRNG secret for edge DP batch node IDs (never leaves device)
  retargetingNullifierSeed: "", // Independent local-only CSPRNG secret for HMAC nullifiers (never leaves device)
  blindFollowSeed: "", // Independent local-only CSPRNG secret for blind domain follows (never leaves device)
  livingHistorySyncKey: "", // Optional cross-device cloud backup key (ftdp_lh_...)
  aiProvider: "ftdp-default", // Always defaults to Living History's Google Gemini model
  openRouterModel: DEFAULT_OPENROUTER_MODEL,
  unionId: DEFAULT_UNION_ID,
  selectedUnionIds: [...DEFAULT_SELECTED_UNION_IDS], // All 5 core Data Unions auto-selected on fresh install (empty = local-only)
  ecommerceUnionMigrated: true, // Prevents re-adding if user later unchecks du_ecommerce_shopping_intent
  nodeUrl: DEFAULT_NODE_URL,
  watchtowerUrls: [], // Optional user-added federated ftdp-node watchtower replica URLs (max 5)
  customBlockedDomains: [],
  pausedUntilMs: 0,
  captureSiteContent: false, // Opt-in local-only sanitized main-article excerpts (never sent to Data Unions)
  captureFormSubmit: false, // Opt-in local-only save-on-submit for non-sensitive profile fields (0 passwords/cards/SSNs)
};

const MIN_DWELL_SECONDS = 8;
const MAX_AUDIT_LOG = 35;

let storageLockChain = Promise.resolve();
let isFlushingBatch = false;
let revocationEpoch = 0;
const completingOAuthCodes = new Map();

function withStorageLock(fn) {
  const next = storageLockChain.then(fn, fn);
  storageLockChain = next.catch(() => {});
  return next;
}

function getBrowserApi() {
  return typeof browser !== "undefined" ? browser : chrome;
}

function getSessionStorageArea() {
  const api = getBrowserApi();
  return api.storage?.session || api.storage.local;
}

async function getActiveSession() {
  const area = getSessionStorageArea();
  const data = await area.get(["activeTabSession"]);
  return data?.activeTabSession || null;
}

async function setActiveSession(session) {
  const area = getSessionStorageArea();
  if (!session) {
    await area.remove(["activeTabSession"]).catch(() => area.set({ activeTabSession: null }));
    return;
  }
  await area.set({ activeTabSession: session });
}

function normalizeUnionIdList(rawIds) {
  if (!Array.isArray(rawIds)) return [];
  return Array.from(
    new Set(
      rawIds
        .filter((id) => typeof id === "string" && id.trim().length > 0)
        .map((id) => {
          const clean = id.trim();
          return LEGACY_UNION_ID_ALIASES[clean] || clean;
        })
        .filter((id) => !HIDDEN_LEGACY_UNION_IDS.has(id))
    )
  ).slice(0, 12);
}

function mergeAvailableUnions(liveUnions) {
  const byId = new Map();
  for (const u of DEFAULT_DATA_UNIONS) {
    byId.set(u.id, { ...u });
  }
  if (Array.isArray(liveUnions)) {
    for (const raw of liveUnions) {
      const rawId = String(raw?.id || raw?.unionId || "").trim();
      if (!rawId) continue;
      if (LEGACY_UNION_ID_ALIASES[rawId] || HIDDEN_LEGACY_UNION_IDS.has(rawId)) continue;
      const id = rawId;
      const existing = byId.get(id);
      const cleanName = String(raw?.name || existing?.name || id)
        .replace(/\s*\(Solana Mainnet-Beta[^)]*\)/i, "")
        .replace(/\s*\(split_du_[^)]*\)/i, "")
        .trim();
      byId.set(id, {
        id,
        name: existing?.name || cleanName,
        summary: existing?.summary || String(raw?.description || "Verified zero-PII B2B Data Union").slice(0, 88),
      });
    }
  }
  return Array.from(byId.values());
}

function generateAnonymousNodeId() {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `node_${hex}`;
}

function generateLocalSecretHex(byteCount = 32) {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function shouldRunRetargetingSync(settings) {
  if (!settings || !settings.enabled) return false;
  if (settings.pausedUntilMs && Date.now() < settings.pausedUntilMs) return false;
  return Boolean(settings.lightNodeEnabled) || normalizeUnionIdList(settings.selectedUnionIds).length > 0;
}

function buildSafeAiAuthSummary(creds, oauthStatus) {
  const rawKey = typeof creds?.openRouterApiKey === "string" ? creds.openRouterApiKey.trim() : "";
  return {
    openRouterConnected: Boolean(rawKey),
    openRouterKeyPreview: maskApiKey(rawKey),
    openRouterConnectedAt: Number(creds?.openRouterConnectedAt || 0),
    lastOAuthError: typeof oauthStatus?.error === "string" ? oauthStatus.error : "",
    lastOAuthConnectedAt: Number(oauthStatus?.connectedAt || 0),
  };
}

async function getRawOpenRouterKey() {
  const api = getBrowserApi();
  const data = await api.storage.local.get(["aiCredentials"]);
  const rawKey = data?.aiCredentials?.openRouterApiKey;
  return typeof rawKey === "string" ? rawKey.trim() : "";
}

async function getPendingOpenRouterOAuth() {
  const area = getSessionStorageArea();
  const data = await area.get(["pendingOpenRouterOAuth"]);
  return data?.pendingOpenRouterOAuth || null;
}

async function setPendingOpenRouterOAuth(pending) {
  const area = getSessionStorageArea();
  if (!pending) {
    await area.remove(["pendingOpenRouterOAuth"]).catch(() => area.set({ pendingOpenRouterOAuth: null }));
    return;
  }
  await area.set({ pendingOpenRouterOAuth: pending });
}

async function refreshOpenRouterModels() {
  const api = getBrowserApi();
  try {
    const res = await fetch(`${OPENROUTER_ORIGIN}/api/v1/models`, SAFE_FETCH_OPTS);
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const json = await res.json().catch(() => ({}));
    const merged = mergeLiveOpenRouterModels(json?.data);
    await api.storage.local.set({ cachedOpenRouterModels: merged });
    return { ok: true, openRouterModels: merged };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Could not load OpenRouter models" };
  }
}

async function handleOpenRouterOAuthCallback(tabId, parsed) {
  const api = getBrowserApi();
  if (!parsed) return;
  const nowPrune = Date.now();
  for (const [k, ts] of completingOAuthCodes.entries()) {
    if (nowPrune - ts > 30_000) completingOAuthCodes.delete(k);
  }
  const dedupeKey = parsed.code || `err:${tabId}:${parsed.error}`;
  if (completingOAuthCodes.has(dedupeKey)) return;
  completingOAuthCodes.set(dedupeKey, nowPrune);

  const pending = await withStorageLock(async () => {
    const p = await getPendingOpenRouterOAuth();
    if (!p) return null;
    await setPendingOpenRouterOAuth(null);
    return p;
  });

  if (!pending) return;
  const isExpired = !pending.startedAtMs || Date.now() - pending.startedAtMs > 600_000;
  if (isExpired) {
    await api.storage.local.set({
      lastOAuthStatus: { error: "OAuth sign-in expired. Please try again.", connectedAt: 0, ts: Date.now() },
    });
    return;
  }
  if (!parsed.state || parsed.state !== pending.state) {
    await api.storage.local.set({
      lastOAuthStatus: { error: "OAuth state missing or mismatch. Please try signing in again.", connectedAt: 0, ts: Date.now() },
    });
    return;
  }

  const closeTabSoon = () => {
    if (typeof tabId === "number") {
      void getSessionStorageArea()
        .set({ oauthTabToClose: tabId })
        .then(() => {
          api.alarms.create("lh-oauth-close-tab", { when: Date.now() + 1000 });
        })
        .catch(() => {});
    }
  };

  if (parsed.error || !parsed.code) {
    await api.storage.local.set({
      lastOAuthStatus: {
        error: parsed.error || "Sign-in was canceled.",
        connectedAt: 0,
        ts: Date.now(),
      },
    });
    closeTabSoon();
    return;
  }

  const exchanged = await exchangeOpenRouterPkceCode({
    code: parsed.code,
    codeVerifier: pending.codeVerifier,
  });
  if (!exchanged.ok) {
    await api.storage.local.set({
      lastOAuthStatus: { error: exchanged.error || "Could not complete OpenRouter OAuth.", connectedAt: 0, ts: Date.now() },
    });
    closeTabSoon();
    return;
  }

  const nowMs = Date.now();
  await withStorageLock(async () => {
    const latest = await getStateUnlocked();
    const nextSettings = {
      ...latest.settings,
      aiProvider: "openrouter",
      openRouterModel: isValidOpenRouterModelId(latest.settings.openRouterModel)
        ? latest.settings.openRouterModel
        : DEFAULT_OPENROUTER_MODEL,
    };
    await api.storage.local.set({
      aiCredentials: {
        openRouterApiKey: exchanged.apiKey,
        openRouterConnectedAt: nowMs,
      },
      settings: nextSettings,
      lastOAuthStatus: {
        error: "",
        connectedAt: nowMs,
        ts: nowMs,
      },
    });
  });
  await appendAuditEntry({
    kind: "witness",
    summary: "Connected OpenRouter OAuth (local key)",
  });
  void refreshOpenRouterModels();
  closeTabSoon();
}

async function getStateUnlocked() {
  const api = getBrowserApi();
  const data = await api.storage.local.get([
    "settings",
    "auditLog",
    "localCounts",
    "localSessions",
    "pendingIntentBatch",
    "cachedNetworkHealth",
    "cachedDataUnions",
    "lastLightNodeProof",
    "aiCredentials",
    "cachedOpenRouterModels",
    "lastOAuthStatus",
    "localTraitProofs",
    "savedOptInSubjectHashes",
    "localOptInReceipts",
  ]);
  const storedSettings = data.settings || {};
  const merged = { ...DEFAULT_SETTINGS, ...storedSettings };
  let settingsDirty = false;
  if (!Array.isArray(storedSettings.selectedUnionIds)) {
    merged.selectedUnionIds = [...DEFAULT_SELECTED_UNION_IDS];
    merged.ecommerceUnionMigrated = true;
  } else {
    merged.selectedUnionIds = normalizeUnionIdList(storedSettings.selectedUnionIds);
    // One-time upgrade: auto-enroll existing active contributors (not local-only []) into E-Commerce & Shopping Intent
    if (!storedSettings.ecommerceUnionMigrated) {
      if (merged.selectedUnionIds.length > 0 && !merged.selectedUnionIds.includes("du_ecommerce_shopping_intent")) {
        merged.selectedUnionIds = [...merged.selectedUnionIds, "du_ecommerce_shopping_intent"];
      }
      merged.ecommerceUnionMigrated = true;
      settingsDirty = true;
    }
  }
  const hasOpenRouterKey = Boolean(
    typeof data.aiCredentials?.openRouterApiKey === "string" &&
      data.aiCredentials.openRouterApiKey.trim().length > 0
  );
  merged.aiProvider = hasOpenRouterKey && merged.aiProvider === "openrouter" ? "openrouter" : "ftdp-default";
  merged.openRouterModel = isValidOpenRouterModelId(merged.openRouterModel)
    ? merged.openRouterModel.trim()
    : DEFAULT_OPENROUTER_MODEL;
  if (!merged.attestNodeId || !/^node_[a-f0-9]{12,48}$/i.test(merged.attestNodeId)) {
    merged.attestNodeId =
      merged.nodeId && /^node_[a-f0-9]{12,48}$/i.test(merged.nodeId)
        ? merged.nodeId.trim().toLowerCase()
        : generateAnonymousNodeId();
    settingsDirty = true;
  } else {
    merged.attestNodeId = merged.attestNodeId.trim().toLowerCase();
  }
  if (merged.nodeId) {
    merged.nodeId = "";
    settingsDirty = true;
  }
  for (const seedKey of ["edgeDpSeed", "retargetingNullifierSeed", "blindFollowSeed"]) {
    if (!merged[seedKey] || !/^[a-f0-9]{64}$/i.test(merged[seedKey])) {
      merged[seedKey] = generateLocalSecretHex(32);
      settingsDirty = true;
    } else {
      merged[seedKey] = merged[seedKey].trim().toLowerCase();
    }
  }
  if (settingsDirty) {
    await api.storage.local.set({ settings: merged });
  }
  return {
    settings: merged,
    auditLog: Array.isArray(data.auditLog) ? data.auditLog : [],
    localCounts: data.localCounts || { sent: 0, blocked: 0, attested: 0, sessionsSaved: 0 },
    localSessions: Array.isArray(data.localSessions) ? data.localSessions : [],
    pendingIntentBatch:
      data.pendingIntentBatch && typeof data.pendingIntentBatch === "object" ? data.pendingIntentBatch : {},
    cachedNetworkHealth: data.cachedNetworkHealth || null,
    lastLightNodeProof: data.lastLightNodeProof || null,
    localTraitProofs: Array.isArray(data.localTraitProofs) ? data.localTraitProofs : [],
    savedOptInSubjectHashes: Array.isArray(data.savedOptInSubjectHashes)
      ? data.savedOptInSubjectHashes
          .map((h) => String(h || "").trim().toLowerCase())
          .filter((h) => /^0x[0-9a-f]{64}$/.test(h))
          .slice(0, 20)
      : [],
    localOptInReceipts: Array.isArray(data.localOptInReceipts)
      ? data.localOptInReceipts.slice(0, 100)
      : [],
    availableUnions: mergeAvailableUnions(data.cachedDataUnions),
    aiAuth: buildSafeAiAuthSummary(data.aiCredentials, data.lastOAuthStatus),
    openRouterModels:
      Array.isArray(data.cachedOpenRouterModels) && data.cachedOpenRouterModels.length > 0
        ? data.cachedOpenRouterModels
        : CURATED_OPENROUTER_MODELS,
  };
}

async function getState() {
  return withStorageLock(() => getStateUnlocked());
}

function settingsRegionCohort(state) {
  return typeof state?.settings?.regionCohort === "string" ? state.settings.regionCohort : "";
}

async function getPersonalVaultStatus(settings) {
  const api = getBrowserApi();
  const data = await api.storage.local.get([PERSONAL_VAULT_STORAGE_KEY, PERSONAL_VAULT_DEVICE_KEY_STORAGE]);
  const env = data?.[PERSONAL_VAULT_STORAGE_KEY] || null;
  const hasPassphrase = env?.mode === "passphrase";
  return {
    mode: hasPassphrase ? "passphrase" : env?.mode === "device-key" ? "device-key" : "empty",
    locked: hasPassphrase,
    hasPassphrase,
    updatedAt: Number(env?.updatedAt || 0),
    sealedInboxCount: Array.isArray(env?.pendingSealedEntries) ? env.pendingSealedEntries.length : 0,
    captureSiteContent: Boolean(settings?.captureSiteContent),
    captureFormSubmit: Boolean(settings?.captureFormSubmit),
  };
}

async function appendToPersonalVault(entry, optionalPassphrase = "") {
  return withStorageLock(async () => {
    const api = getBrowserApi();
    const data = await api.storage.local.get([PERSONAL_VAULT_STORAGE_KEY, PERSONAL_VAULT_DEVICE_KEY_STORAGE]);
    const env = data?.[PERSONAL_VAULT_STORAGE_KEY] || null;

    if (env?.mode === "passphrase") {
      if (optionalPassphrase && optionalPassphrase.length >= 8) {
        const dec = await decryptVaultWithPassphrase(env, optionalPassphrase);
        const merged = mergeVaultEntry(dec.vault, entry);
        const reEncrypted = await encryptVaultWithPassphrase(merged, optionalPassphrase, {
          sealKeypair: dec.sealKeypair || undefined,
          pendingSealedEntries: Array.isArray(dec.failedSealedEntries) ? dec.failedSealedEntries : [],
        });
        await api.storage.local.set({ [PERSONAL_VAULT_STORAGE_KEY]: reEncrypted });
        return;
      }
      if (!env.sealPublicKeyJwk) {
        throw new Error("Unlock vault with your passphrase to save new entries.");
      }
      const sealed = await sealEntryWithPublicKey(entry, env.sealPublicKeyJwk);
      const nextInbox = [...(Array.isArray(env.pendingSealedEntries) ? env.pendingSealedEntries : []), sealed].slice(
        -MAX_SEALED_INBOX_ENTRIES
      );
      await api.storage.local.set({
        [PERSONAL_VAULT_STORAGE_KEY]: { ...env, pendingSealedEntries: nextInbox },
      });
      return;
    }

    let deviceKeyB64 = data?.[PERSONAL_VAULT_DEVICE_KEY_STORAGE];
    let payload = createEmptyVaultPayload();
    if (env?.mode === "device-key" && deviceKeyB64) {
      // Fail closed on corruption instead of silently wiping existing encrypted vault data
      payload = await decryptVaultWithDeviceKey(env, deviceKeyB64);
    } else if (env?.mode === "device-key" && !deviceKeyB64) {
      throw new Error("Device vault key missing — clear or reset your local vault to continue.");
    } else if (!deviceKeyB64) {
      deviceKeyB64 = generateDeviceKeyB64();
    }
    const nextPayload = mergeVaultEntry(payload, entry);
    const nextEnv = await encryptVaultWithDeviceKey(nextPayload, deviceKeyB64);
    await api.storage.local.set({
      [PERSONAL_VAULT_DEVICE_KEY_STORAGE]: deviceKeyB64,
      [PERSONAL_VAULT_STORAGE_KEY]: nextEnv,
    });
  });
}

async function readAndMaybeMergePersonalVault(passphrase = "") {
  return withStorageLock(async () => {
    const api = getBrowserApi();
    const data = await api.storage.local.get([PERSONAL_VAULT_STORAGE_KEY, PERSONAL_VAULT_DEVICE_KEY_STORAGE]);
    const env = data?.[PERSONAL_VAULT_STORAGE_KEY] || null;
    if (!env) {
      return { vault: createEmptyVaultPayload(), unsealedCount: 0, failedSealedCount: 0 };
    }
    if (env.mode === "passphrase") {
      if (!passphrase || passphrase.length < 8) {
        throw new Error("Enter your vault passphrase (8+ chars) to unlock.");
      }
      const dec = await decryptVaultWithPassphrase(env, passphrase);
      const remainingSealed = Array.isArray(dec.failedSealedEntries) ? dec.failedSealedEntries : [];
      if (dec.unsealedCount > 0 || dec.reSealRecommended) {
        const reEncrypted = await encryptVaultWithPassphrase(dec.vault, passphrase, {
          sealKeypair: dec.sealKeypair || undefined,
          pendingSealedEntries: remainingSealed,
        });
        await api.storage.local.set({ [PERSONAL_VAULT_STORAGE_KEY]: reEncrypted });
      }
      return {
        vault: dec.vault,
        unsealedCount: dec.unsealedCount,
        failedSealedCount: remainingSealed.length,
        reSealed: Boolean(dec.reSealRecommended),
      };
    }
    const deviceKeyB64 = data?.[PERSONAL_VAULT_DEVICE_KEY_STORAGE];
    if (!deviceKeyB64) {
      return { vault: createEmptyVaultPayload(), unsealedCount: 0, failedSealedCount: 0 };
    }
    const vault = await decryptVaultWithDeviceKey(env, deviceKeyB64);
    return { vault, unsealedCount: 0, failedSealedCount: 0 };
  });
}

async function appendAuditEntry(entry, counterField) {
  return withStorageLock(async () => {
    const api = getBrowserApi();
    const { auditLog, localCounts } = await getStateUnlocked();
    const randomId =
      typeof globalThis.crypto?.randomUUID === "function"
        ? globalThis.crypto.randomUUID()
        : typeof globalThis.crypto?.getRandomValues === "function"
        ? Array.from(globalThis.crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("")
        : `${Date.now().toString(36)}-${auditLog.length}`;
    const nextLog = [
      { id: `${Date.now()}-${randomId}`, ts: Date.now(), ...entry },
      ...auditLog,
    ].slice(0, MAX_AUDIT_LOG);
    const nextCounts = { ...localCounts };
    if (counterField) nextCounts[counterField] = (nextCounts[counterField] || 0) + 1;
    await api.storage.local.set({ auditLog: nextLog, localCounts: nextCounts });
  });
}

async function updateBadge(state) {
  const api = getBrowserApi();
  if (!api.action) return;
  try {
    if (state === "off") {
      await api.action.setBadgeText({ text: "OFF" });
      await api.action.setBadgeBackgroundColor({ color: "#64748b" });
    } else if (state === "shield") {
      await api.action.setBadgeText({ text: "SHLD" });
      await api.action.setBadgeBackgroundColor({ color: "#0284c7" });
    } else {
      await api.action.setBadgeText({ text: "" });
    }
  } catch {
    // ignore
  }
}

async function syncIdleBadge(settings) {
  const isPaused = settings.pausedUntilMs && Date.now() < settings.pausedUntilMs;
  if (settings.enabled && !isPaused) {
    await updateBadge("on");
  } else {
    await updateBadge("off");
  }
}

async function ensureAlarms(settings) {
  const api = getBrowserApi();
  api.alarms.create("lh-tab-heartbeat", { periodInMinutes: 1 });
  api.alarms.create("lh-edge-batch", { periodInMinutes: 15 });
  api.alarms.create("lh-daily-install-ping", { periodInMinutes: 360 });
  if (shouldRunRetargetingSync(settings)) {
    api.alarms.create("lh-retargeting-sync", { periodInMinutes: 30 });
  } else {
    await api.alarms.clear("lh-retargeting-sync").catch(() => {});
  }
  if (settings.lightNodeEnabled) {
    api.alarms.create("lh-light-node", { periodInMinutes: 10 });
  } else {
    await api.alarms.clear("lh-light-node").catch(() => {});
  }
}

async function syncRetargetingCatalog() {
  const api = getBrowserApi();
  const nodeBase = DEFAULT_NODE_URL.replace(/\/+$/, "");
  try {
    const res = await fetch(`${nodeBase}/v1/retargeting/offers`, { ...SAFE_FETCH_OPTS });
    if (!res.ok) return { ok: false, offers: [] };
    const data = await res.json().catch(() => ({}));
    const rawOffers = Array.isArray(data?.offers) ? data.offers.slice(0, 100) : [];
    const pubkeyHex = typeof data?.catalogPubkeyHex === "string" ? data.catalogPubkeyHex : "";
    const verifiedOffers = [];
    for (const o of rawOffers) {
      if (!o || typeof o !== "object") continue;
      if (!validateSafeHttpsOfferUrl(o.ctaUrl)) continue;
      const sigCheck = await verifyOfferCatalogSignature(o, pubkeyHex, {
        pinnedPubkeys: PINNED_RETARGETING_CATALOG_PUBKEYS,
      });
      if (sigCheck.ok) {
        verifiedOffers.push({
          ...o,
          catalogSignatureVerified: true,
          catalogPinned: Boolean(sigCheck.pinned),
        });
      }
    }
    await api.storage.local.set({
      cachedRetargetingOffers: verifiedOffers,
      cachedRetargetingPubkeyHex: pubkeyHex,
      cachedRetargetingSyncedAt: Date.now(),
    });
    return { ok: true, offers: verifiedOffers };
  } catch {
    return { ok: false, offers: [] };
  }
}

/**
 * Flushes locally aggregated zero-PII intent counts in ONE compact batch every 15 minutes.
 * Uses an in-flight lock and surgical post-fetch subtraction so buckets added mid-flight or >30 are never lost.
 */
async function flushEdgeIntentBatch() {
  if (isFlushingBatch) return { ok: true, skipped: true };
  isFlushingBatch = true;
  try {
    const api = getBrowserApi();
    const { settings, pendingIntentBatch } = await getState();
    const allKeys = Object.keys(pendingIntentBatch);
    if (allKeys.length === 0) return { ok: true, skipped: true };

    const unionIds = normalizeUnionIdList(settings.selectedUnionIds);
    if (unionIds.length === 0) {
      await withStorageLock(async () => {
        await api.storage.local.set({ pendingIntentBatch: {} });
      });
      return { ok: true, skipped: true, localOnly: true };
    }

    const flushedKeys = allKeys.slice(0, 30);
    const flushedSnapshot = {};
    const items = [];
    for (const k of flushedKeys) {
      const val = pendingIntentBatch[k];
      if (!val || typeof val !== "object") continue;
      flushedSnapshot[k] = Number(val.count || 1);
      items.push({
        topic: String(val.topic || "").trim().toLowerCase(),
        intentChannel: String(val.intentChannel || "web"),
        intentStage: String(val.intentStage || "open-web"),
        count: Math.max(1, Math.min(25, Math.floor(Number(val.count || 1)))),
      });
    }
    if (items.length === 0) return { ok: true, skipped: true };

    const flushStartEpoch = revocationEpoch;
    const localEdgeSeed = String(settings.edgeDpSeed || "").trim().toLowerCase();
    const edgeDpOn = settings.edgeDpEnabled !== false;
    const edgeEpsRaw = Number(settings.edgeDpEpsilon ?? EDGE_DP_DEFAULT_EPSILON);
    const edgeEpsilon = Number.isFinite(edgeEpsRaw) ? Math.min(10, Math.max(0.5, edgeEpsRaw)) : EDGE_DP_DEFAULT_EPSILON;
    const rotateNodeId = settings.ephemeralNodeRotation !== false;

    const outgoingNodeId = rotateNodeId
      ? await deriveEphemeralNodeId(localEdgeSeed, Date.now(), EPHEMERAL_EPOCH_HOURS)
      : `node_${(await sha256HexWebCrypto(`ftdp:edge-static:${localEdgeSeed}`)).replace(/^0x/, "").slice(0, 24)}`;
    const outboundItems = edgeDpOn
      ? applyEdgeRandomizedResponse(clampEdgeBatchItems(items), {
          epsilon: edgeEpsilon,
          topics: CANONICAL_EDGE_TOPICS,
        })
      : items;
    if (outboundItems.length === 0) return { ok: true, skipped: true };

    const privacyMode = edgeDpOn ? "edge-ldp-krr" : "standard";
    const autoRegion = detectRelativeRegionCohort({ overrideRegion: settings.regionCohort || "" });
    // Always route anonymous trend batching to the official default FTDP node (never redirect to untrusted custom node)
    const nodeBase = DEFAULT_NODE_URL.replace(/\/+$/, "");
    const batchCommitment = await sha256HexWebCrypto(
      JSON.stringify({ nodeId: outgoingNodeId, unionIds, ...(autoRegion ? { region: autoRegion } : {}), items: outboundItems })
    );

    if (flushStartEpoch !== revocationEpoch) {
      return { ok: true, skipped: true };
    }

    const bodyObj = {
      nodeId: outgoingNodeId,
      unionId: unionIds[0],
      unionIds,
      ...(autoRegion ? { region: autoRegion } : {}),
      batchCommitment,
      consentGranted: true,
      piiFields: 0,
      extensionVersion: EXTENSION_VERSION,
      privacyMode,
      ...(edgeDpOn ? { edgeEpsilon } : {}),
      items: outboundItems,
    };

    const res = await fetch(`${nodeBase}/v1/passport/batch-signals`, {
      method: "POST",
      ...SAFE_FETCH_OPTS,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(bodyObj),
    });

    if (res.ok && flushStartEpoch === revocationEpoch) {
      const json = await res.json();
      await withStorageLock(async () => {
        const latest = await getStateUnlocked();
        const nextBatch = { ...latest.pendingIntentBatch };
        for (const [k, sentCount] of Object.entries(flushedSnapshot)) {
          const cur = nextBatch[k];
          if (!cur) continue;
          const remaining = Number(cur.count || 0) - sentCount;
          if (remaining <= 0) delete nextBatch[k];
          else nextBatch[k] = { ...cur, count: remaining };
        }
        await api.storage.local.set({
          pendingIntentBatch: nextBatch,
          localCounts: {
            ...latest.localCounts,
            sent: (latest.localCounts.sent || 0) + (json.totalSignalsRolledUp || items.length),
          },
        });
      });
      await appendAuditEntry({
        kind: "sent",
        summary: `Synced ${json.acceptedBuckets || items.length} anonymous intent group(s) to ${unionIds.length} Data Union${unionIds.length === 1 ? "" : "s"} (0 B PII)`,
      });
      return { ok: true, rolledUp: json.totalSignalsRolledUp };
    }

    // Deterministic 400 rejection: prune poisoned batch keys so they don't loop forever
    if (res.status === 400) {
      await withStorageLock(async () => {
        const latest = await getStateUnlocked();
        const nextBatch = { ...latest.pendingIntentBatch };
        for (const k of flushedKeys) delete nextBatch[k];
        await api.storage.local.set({ pendingIntentBatch: nextBatch });
      });
    }
    return { ok: false, status: res.status };
  } catch {
    return { ok: false };
  } finally {
    isFlushingBatch = false;
  }
}

async function fetchAndVerifyBundle(url) {
  const res = await fetch(url, SAFE_FETCH_OPTS).catch(() => null);
  if (!res || !res.ok) return { ok: false, status: res?.status || 0 };
  const bundle = await res.json().catch(() => null);
  const verified = await verifyWitnessBundle(bundle);
  return { ok: true, bundle, verified };
}

/**
 * Pure B2B RISC Zero + Groth16 Light Node verification (runs every 10 minutes on user CPU).
 * Prefers Edge CDN cache; retries once against Railway origin if CDN snapshot drifted during high traffic.
 */
async function runLightNodeWitnessCycle(manual = false) {
  const { settings } = await getState();
  if (!manual && !settings.lightNodeEnabled) return { ok: false, skipped: true };

  const nodeBase = (settings.nodeUrl || DEFAULT_NODE_URL).replace(/\/+$/, "");
  const isCustomNode = nodeBase.toLowerCase() !== DEFAULT_NODE_URL.replace(/\/+$/, "").toLowerCase();
  const originUrl = `${nodeBase}/v1/passport/witness-bundle`;
  const t0 = Date.now();

  try {
    let usedCdn = !isCustomNode;
    let fetched = isCustomNode
      ? await fetchAndVerifyBundle(originUrl)
      : await fetchAndVerifyBundle(CDN_WITNESS_BUNDLE_URL);
    if (!fetched.ok && !isCustomNode) {
      usedCdn = false;
      fetched = await fetchAndVerifyBundle(originUrl);
    }
    if (!fetched.ok) {
      return { ok: false, error: `Could not reach network (HTTP ${fetched.status || "offline"})` };
    }
    if (!fetched.verified.valid) {
      await appendAuditEntry({
        kind: "blocked",
        summary: `ZK Verification Alert: ${fetched.verified.reason}`,
      });
      return { ok: false, error: fetched.verified.reason };
    }

    const api = getBrowserApi();
    const verifyAuxiliaryChecks = async (targetBundle, targetVerified) => {
      // Cross-check FTDP's pinned Solana Mainnet-Beta programs (& optional Memo epoch anchor) across 2 independent RPCs
      const solanaCheck = await verifySolanaMainnetCrossCheck(targetBundle);
      if (!solanaCheck.valid && solanaCheck.hardFailure) {
        await appendAuditEntry({
          kind: "blocked",
          summary: `Solana Cross-Check Alert: ${solanaCheck.reason}`,
        });
        return { ok: false, error: solanaCheck.reason };
      }

      // Direct Arweave Epoch Receipt DA verification (<= 100 KB, hard-fail on tampered content, soft-pass on indexing/offline)
      const arweaveTxId = targetVerified.arweaveTxId || targetBundle?.solanaAnchor?.latestEpochAnchor?.arweaveTxId || "";
      const arweaveCheck = await verifyArweaveEpochReceipt(arweaveTxId, {
        networkDigest:
          targetBundle?.solanaAnchor?.latestEpochAnchor?.networkDigest || targetBundle?.networkDigest,
        consentRevocationRoot:
          solanaCheck.anchoredRevocationRoot ||
          targetBundle?.solanaAnchor?.latestEpochAnchor?.consentRevocationRoot ||
          undefined,
        bundleUnions: targetBundle?.unions,
      });
      if (!arweaveCheck.valid && arweaveCheck.hardFailure) {
        await appendAuditEntry({
          kind: "blocked",
          summary: `Arweave DA Alert: ${arweaveCheck.reason}`,
        });
        return { ok: false, error: arweaveCheck.reason };
      }

      // Multi-replica federated watchtower cross-check (zero WebRTC / zero P2P IP leaks)
      const watchtowerList = [
        ...(Array.isArray(PINNED_FEDERATED_WATCHTOWER_NODES) ? PINNED_FEDERATED_WATCHTOWER_NODES : []),
        ...(Array.isArray(settings.watchtowerUrls) ? settings.watchtowerUrls : []),
      ];
      const watchtowerCheck = await verifyFederatedNodeCrossCheck(targetBundle, watchtowerList, {
        primaryOrigin: nodeBase,
      });
      if (!watchtowerCheck.valid && watchtowerCheck.hardFailure) {
        await appendAuditEntry({
          kind: "blocked",
          summary: `Equivocation Alert: ${watchtowerCheck.reason}`,
        });
        const alertProof = {
          verifiedAt: Date.now(),
          unionsVerified: targetVerified.unionsVerified,
          groth16PairingVerifiedCount: targetVerified.groth16PairingVerifiedCount || 0,
          pairingLatencyMs: targetVerified.pairingLatencyMs || 0,
          pinnedTrustAnchorVerified: Boolean(targetVerified.pinnedTrustAnchorVerified),
          solanaRpcVerified: Boolean(solanaCheck.verified),
          solanaRpcsReached: solanaCheck.rpcsReached || 0,
          solanaRpcsQueried: solanaCheck.rpcsQueried || 2,
          solanaSlot: solanaCheck.slot || 0,
          solanaEpochMemoVerified: Boolean(solanaCheck.epochMemoVerified),
          epochMatchesLive: Boolean(solanaCheck.epochMatchesLive),
          solanaStatus: solanaCheck.status || "offline",
          solanaTxSignature: targetBundle?.solanaAnchor?.latestEpochAnchor?.txSignature || null,
          solanaExplorerUrl:
            buildSafeSolscanTxUrl(targetBundle?.solanaAnchor?.latestEpochAnchor?.txSignature) || null,
          arweaveTxId: targetVerified.arweaveTxId || null,
          arweaveUrl: buildSafeArweaveUrl(targetVerified.arweaveTxId) || null,
          arweaveReceiptVerified: Boolean(arweaveCheck.arweaveReceiptVerified),
          arweaveReceiptStatus: arweaveCheck.arweaveReceiptStatus || "not-anchored",
          arweaveGateway: arweaveCheck.gateway || null,
          replicaConsensus: "equivocation-alert",
          replicasAgreed: watchtowerCheck.replicasAgreed || 1,
          replicasQueried: watchtowerCheck.replicasQueried || 1,
          equivocationDetected: true,
          equivocationReason: watchtowerCheck.reason || "Conflicting replica witness bundle detected",
          consentRevocationRoot: targetVerified.consentRevocationRoot || null,
          revokedCount: targetVerified.revokedCount || 0,
          srsMode: targetVerified.srsMode || "deterministic-dev-default",
          soundness: targetVerified.soundness || "dev-attestation-only",
          transcriptHash: targetVerified.transcriptHash || null,
          contributorCount: targetVerified.contributorCount || 0,
          ceremonyVerified: Boolean(targetVerified.ceremonyVerified),
        };
        await api.storage.local.set({ lastLightNodeProof: alertProof });
        return { ok: false, error: watchtowerCheck.reason, equivocationDetected: true };
      }

      const proofObj = {
        verifiedAt: Date.now(),
        unionsVerified: targetVerified.unionsVerified,
        groth16PairingVerifiedCount: targetVerified.groth16PairingVerifiedCount || 0,
        pairingLatencyMs: targetVerified.pairingLatencyMs || 0,
        pinnedTrustAnchorVerified: Boolean(targetVerified.pinnedTrustAnchorVerified),
        solanaRpcVerified: Boolean(solanaCheck.verified),
        solanaRpcsReached: solanaCheck.rpcsReached || 0,
        solanaRpcsQueried: solanaCheck.rpcsQueried || 2,
        solanaSlot: solanaCheck.slot || 0,
        solanaEpochMemoVerified: Boolean(solanaCheck.epochMemoVerified),
        epochMatchesLive: Boolean(solanaCheck.epochMatchesLive),
        solanaStatus: solanaCheck.status || "offline",
        solanaTxSignature: targetBundle?.solanaAnchor?.latestEpochAnchor?.txSignature || null,
        solanaExplorerUrl:
          buildSafeSolscanTxUrl(targetBundle?.solanaAnchor?.latestEpochAnchor?.txSignature) || null,
        arweaveTxId: targetVerified.arweaveTxId || null,
        arweaveUrl: buildSafeArweaveUrl(targetVerified.arweaveTxId) || null,
        arweaveReceiptVerified: Boolean(arweaveCheck.arweaveReceiptVerified),
        arweaveReceiptStatus: arweaveCheck.arweaveReceiptStatus || "not-anchored",
        arweaveGateway: arweaveCheck.gateway || null,
        replicaConsensus: watchtowerCheck.replicaConsensus || "single-node",
        replicasAgreed: watchtowerCheck.replicasAgreed || 1,
        replicasQueried: watchtowerCheck.replicasQueried || 1,
        equivocationDetected: false,
        consentRevocationRoot: targetVerified.consentRevocationRoot || null,
        revokedCount: targetVerified.revokedCount || 0,
        srsMode: targetVerified.srsMode || "deterministic-dev-default",
        soundness: targetVerified.soundness || "dev-attestation-only",
        transcriptHash: targetVerified.transcriptHash || null,
        contributorCount: targetVerified.contributorCount || 0,
        ceremonyVerified: Boolean(targetVerified.ceremonyVerified),
      };
      return { ok: true, solanaCheck, arweaveCheck, watchtowerCheck, proofObj };
    };

    const aux = await verifyAuxiliaryChecks(fetched.bundle, fetched.verified);
    if (!aux.ok) {
      return { ok: false, error: aux.error };
    }
    let lastLightNodeProof = aux.proofObj;

    // Only cache verified Data Union list & proof telemetry AFTER cryptographic verification succeeds
    await api.storage.local.set({
      lastLightNodeProof,
      ...(Array.isArray(fetched.bundle?.unions) && fetched.bundle.unions.length > 0
        ? { cachedDataUnions: fetched.bundle.unions }
        : {}),
    });

    const submitAttestation = async (verified, proof) => {
      const latencyMs = Math.max(1, Date.now() - t0);
      const res = await fetch(`${nodeBase}/v1/passport/attest`, {
        method: "POST",
        ...SAFE_FETCH_OPTS,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nodeId: settings.attestNodeId,
          verifiedNetworkDigest: verified.verifiedNetworkDigest,
          unionsVerified: verified.unionsVerified,
          zeroPiiVerified: true,
          schemaIntegrityVerified: true,
          groth16PairingVerifiedCount: verified.groth16PairingVerifiedCount || 0,
          solanaRpcVerified: Boolean(proof.solanaRpcVerified),
          solanaAnchorVerified: Boolean(proof.solanaEpochMemoVerified),
          arweaveReceiptVerified: Boolean(proof.arweaveReceiptVerified),
          replicaConsensus: proof.replicaConsensus || "single-node",
          pairingLatencyMs: verified.pairingLatencyMs || 0,
          latencyMs,
          extensionVersion: EXTENSION_VERSION,
        }),
      });
      const json = await res.json().catch(() => ({}));
      return { res, json };
    };

    let { res: attestRes, json: attestJson } = await submitAttestation(fetched.verified, lastLightNodeProof);

    // If Edge CDN snapshot was slightly stale (new signal arrived during 30-90s cache window), retry once from origin
    if (usedCdn && attestRes.status === 400 && attestJson?.error === "digest_mismatch") {
      const fresh = await fetchAndVerifyBundle(originUrl);
      if (fresh.ok && fresh.verified.valid) {
        const freshAux = await verifyAuxiliaryChecks(fresh.bundle, fresh.verified);
        if (!freshAux.ok) {
          return { ok: false, error: freshAux.error };
        }
        lastLightNodeProof = freshAux.proofObj;
        await api.storage.local.set({
          lastLightNodeProof,
          ...(Array.isArray(fresh.bundle?.unions) && fresh.bundle.unions.length > 0
            ? { cachedDataUnions: fresh.bundle.unions }
            : {}),
        });
        ({ res: attestRes, json: attestJson } = await submitAttestation(fresh.verified, lastLightNodeProof));
      }
    }

    if (attestRes.status === 429) {
      try {
        const netRes = await fetch(`${nodeBase}/v1/passport/network`, SAFE_FETCH_OPTS);
        if (netRes.ok) {
          await api.storage.local.set({ cachedNetworkHealth: await netRes.json() });
        }
      } catch {
        // ignore
      }
      return { ok: false, cooldown: true, error: "Verified recently — next automatic check in a few minutes." };
    }

    if (!attestRes.ok) {
      return { ok: false, error: attestJson.message || attestJson.error || `HTTP ${attestRes.status}` };
    }

    await api.storage.local.set({
      ...(attestJson.networkHealth ? { cachedNetworkHealth: attestJson.networkHealth } : {}),
    });
    const pairingNote = lastLightNodeProof.groth16PairingVerifiedCount > 0
      ? `${lastLightNodeProof.groth16PairingVerifiedCount} BLS12-381 Groth16 proofs in ${lastLightNodeProof.pairingLatencyMs}ms`
      : "RISC Zero claims";
    const solanaNote = lastLightNodeProof.solanaRpcVerified
      ? ` · Solana Mainnet (${lastLightNodeProof.solanaRpcsReached}/${lastLightNodeProof.solanaRpcsQueried} RPCs)`
      : "";
    const arweaveNote = lastLightNodeProof.arweaveReceiptVerified ? " · Arweave DA ✓" : "";
    const watchtowerNote =
      lastLightNodeProof.replicaConsensus === "multi-replica-consensus"
        ? ` · ${lastLightNodeProof.replicasAgreed} replicas agree`
        : "";
    const srsNote = lastLightNodeProof.ceremonyVerified
      ? " · SRS: ceremony"
      : ` · SRS: ${lastLightNodeProof.srsMode}`;
    await appendAuditEntry(
      {
        kind: "witness",
        summary: `Verified ${attestJson.unionsVerified} unions locally (${pairingNote}${solanaNote}${arweaveNote}${watchtowerNote}${srsNote})`,
      },
      "attested"
    );
    return { ok: true, attestation: attestJson, proof: lastLightNodeProof };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Network error" };
  }
}

async function syncOptionalCloudSession(settings, entry) {
  const syncKey = (settings.livingHistorySyncKey || "").trim();
  if (!syncKey || !syncKey.startsWith("ftdp_lh_")) return;
  const nowSec = entry.visitedAt || Math.floor(Date.now() / 1000);
  const sessionId = `lh_${Math.floor(nowSec / 7200)}`;
  // SECURITY (H-9): NEVER send Cloud Backup Sync Key to an untrusted custom federated nodeUrl
  const nodeBase = DEFAULT_NODE_URL.replace(/\/+$/, "");

  try {
    await fetch(`${nodeBase}/v1/living-history/sessions`, {
      method: "POST",
      ...SAFE_FETCH_OPTS,
      headers: {
        "Content-Type": "application/json",
        "x-living-history-key": syncKey,
      },
      body: JSON.stringify({
        sessionId,
        startedAt: Math.max(1, nowSec - entry.dwellSeconds),
        endedAt: nowSec,
        lightNodeVerified: Boolean(settings.lightNodeEnabled),
        source: "extension",
        entries: [entry],
      }),
    });
  } catch {
    // Local copy is already safely stored
  }
}

async function recordCompletedTabVisit(tab, dwellSeconds) {
  if (!tab || !tab.url) return;
  const api = getBrowserApi();
  const { settings } = await getState();
  if (!settings.enabled || (settings.pausedUntilMs && Date.now() < settings.pausedUntilMs)) {
    await syncIdleBadge(settings);
    return;
  }

  const firewall = evaluateUrlFirewall(tab.url, {
    incognito: Boolean(tab.incognito),
    customBlockedDomains: settings.customBlockedDomains,
  });

  if (!firewall.allowed) {
    // Keep internal/empty tabs (e.g. chrome://newtab) unrecorded, but don't flash the blue SHLD badge on them
    if (firewall.category === "Browser Internal" || firewall.category === "Empty Tab") {
      await updateBadge("on");
      return;
    }
    await updateBadge("shield");
    await appendAuditEntry(
      {
        kind: "blocked",
        summary: `Privacy Shield protected ${firewall.category} · 0 bytes saved`,
      },
      "blocked"
    );
    return;
  }

  await updateBadge("on");
  if (dwellSeconds < MIN_DWELL_SECONDS) return;

  const autoRegion = detectRelativeRegionCohort({ overrideRegion: settings.regionCohort || "" });
  const built = buildZeroPiiPassportSignal({
    rawUrl: tab.url,
    rawTitle: tab.title || "",
    incognito: Boolean(tab.incognito),
    customBlockedDomains: settings.customBlockedDomains,
    dwellSeconds,
    nodeId: settings.attestNodeId,
    unionId: settings.unionId,
    region: autoRegion,
  });

  const nowSec = Math.floor(Date.now() / 1000);
  const host = firewall.cleanHost.replace(/^www\./, "");
  const topic = built.emit ? built.payload.topic : "general-web";
  const intentChannel = built.emit ? built.intentChannel : "web";
  const intentStage = built.emit ? built.intentStage : "open-web";
  const sanitized = sanitizeLocalVisitMeta(tab.title || host, host, firewall.cleanPathname || "/", topic);

  const visitRecord = {
    host,
    pathClean: sanitized.pathClean,
    titleClean: sanitized.titleClean,
    topic,
    intentChannel,
    intentStage,
    dwellSeconds: Math.max(MIN_DWELL_SECONDS, Math.floor(dwellSeconds)),
    visitedAt: nowSec,
  };

  let shouldFlushEarly = false;
  await withStorageLock(async () => {
    const latest = await getStateUnlocked();
    const nextSessions = upsertLocalSessionEntry(latest.localSessions, visitRecord);
    const nextBatch = { ...latest.pendingIntentBatch };
    const hasJoinedUnions = normalizeUnionIdList(latest.settings.selectedUnionIds).length > 0;
    if (built.emit && hasJoinedUnions) {
      const key = `${intentChannel}:${intentStage}:${topic}`;
      const prev = nextBatch[key];
      nextBatch[key] = {
        topic,
        intentChannel,
        intentStage,
        count: (prev?.count || 0) + 1,
      };
    }
    shouldFlushEarly = hasJoinedUnions && Object.keys(nextBatch).length >= 5;
    await api.storage.local.set({
      localSessions: nextSessions,
      pendingIntentBatch: nextBatch,
      localCounts: {
        ...latest.localCounts,
        sessionsSaved: nextSessions.length,
      },
    });
  });

  await syncOptionalCloudSession(settings, visitRecord);
  if (shouldFlushEarly) {
    await flushEdgeIntentBatch();
  }
}

async function flushCurrentTabSession() {
  const session = await getActiveSession();
  if (!session) return;
  await setActiveSession(null);
  const dwellSeconds = Math.floor((Date.now() - session.startedAtMs) / 1000);
  if (dwellSeconds < MIN_DWELL_SECONDS) return;
  await recordCompletedTabVisit(session.tabSnapshot, dwellSeconds);
}

async function trackActiveTab(tab) {
  await flushCurrentTabSession();
  if (!tab || !tab.url) return;
  const { settings } = await getState();
  if (!settings.enabled || (settings.pausedUntilMs && Date.now() < settings.pausedUntilMs)) {
    await syncIdleBadge(settings);
    return;
  }

  const firewall = evaluateUrlFirewall(tab.url, {
    incognito: Boolean(tab.incognito),
    customBlockedDomains: settings.customBlockedDomains,
  });

  if (!firewall.allowed) {
    if (firewall.category === "Browser Internal" || firewall.category === "Empty Tab") {
      await updateBadge("on");
      return;
    }
    await updateBadge("shield");
    return;
  }

  await updateBadge("on");
  await setActiveSession({
    tabId: tab.id,
    startedAtMs: Date.now(),
    tabSnapshot: {
      url: tab.url,
      title: tab.title || "",
      incognito: Boolean(tab.incognito),
    },
  });
}

const browserApi = getBrowserApi();

function configureSidePanelBehavior() {
  try {
    if (browserApi.sidePanel?.setPanelBehavior) {
      void browserApi.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
    }
  } catch {
    // ignore on browsers without chrome.sidePanel
  }
}

configureSidePanelBehavior();

browserApi.action?.onClicked?.addListener(async (tab) => {
  try {
    if (browserApi.sidebarAction?.toggle) {
      void browserApi.sidebarAction.toggle();
      return;
    }
    if (browserApi.sidePanel?.open && tab?.windowId != null) {
      void browserApi.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
      return;
    }
    // Firefox for Android fallback (no sidebarAction or sidePanel API): open/focus full-screen tab
    const fullUrl = browserApi.runtime.getURL("popup.html?full=1");
    const existing = await browserApi.tabs?.query?.({ url: `${browserApi.runtime.getURL("popup.html")}*` }).catch(() => []);
    if (existing?.[0]?.id != null && browserApi.tabs?.update) {
      await browserApi.tabs.update(existing[0].id, { active: true });
      return;
    }
    await browserApi.tabs?.create?.({ url: fullUrl });
  } catch {
    // ignore
  }
});

async function sendInstallMetricsPing(isInstallEvent = false) {
  const api = getBrowserApi();
  try {
    const stored = await api.storage.local.get(["installMetricsState"]).catch(() => ({}));
    const localState = stored?.installMetricsState || {};
    const isBrave = Boolean(
      typeof navigator !== "undefined" &&
        navigator.brave &&
        typeof navigator.brave.isBrave === "function" &&
        (await navigator.brave.isBrave().catch(() => false))
    );
    const platform = detectExtensionPlatform({
      userAgent: typeof navigator !== "undefined" ? navigator.userAgent : "",
      isBrave,
    });
    const { payload, nextLocalState } = buildInstallPingPayload({
      localState,
      isInstallEvent,
      nowMs: Date.now(),
      platform,
      version: EXTENSION_VERSION,
    });
    if (!payload) return;
    const nodeBase = DEFAULT_NODE_URL.replace(/\/+$/, "");
    const res = await fetch(`${nodeBase}/v1/passport/install-ping`, {
      ...SAFE_FETCH_OPTS,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      await api.storage.local.set({ installMetricsState: nextLocalState }).catch(() => {});
    }
  } catch {
    // Non-fatal: retry automatically on next startup or 6-hour alarm
  }
}

browserApi.runtime.onInstalled.addListener(async (details) => {
  configureSidePanelBehavior();
  const { settings } = await getState();
  await syncIdleBadge(settings);
  await ensureAlarms(settings);
  await sendInstallMetricsPing(details?.reason === "install");
  if (settings.lightNodeEnabled) {
    await runLightNodeWitnessCycle(false);
  }
});

browserApi.runtime.onStartup?.addListener(async () => {
  configureSidePanelBehavior();
  const { settings } = await getState();
  await syncIdleBadge(settings);
  await ensureAlarms(settings);
  await sendInstallMetricsPing(false);
  try {
    const tabs = await browserApi.tabs.query({ active: true, currentWindow: true });
    if (tabs?.[0]) await trackActiveTab(tabs[0]);
  } catch {
    // ignore
  }
});

browserApi.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === "lh-daily-install-ping") {
    await sendInstallMetricsPing(false);
    return;
  }
  if (alarm.name === "lh-oauth-close-tab") {
    const area = getSessionStorageArea();
    const data = await area.get(["oauthTabToClose"]).catch(() => ({}));
    await area.remove(["oauthTabToClose"]).catch(() => {});
    if (typeof data?.oauthTabToClose === "number") {
      try {
        await browserApi.tabs.remove(data.oauthTabToClose).catch(() => {});
      } catch {
        // ignore closed tab
      }
    }
    return;
  }
  if (alarm.name === "lh-light-node") {
    await runLightNodeWitnessCycle(false);
    return;
  }
  if (alarm.name === "lh-edge-batch") {
    await flushEdgeIntentBatch();
    return;
  }
  if (alarm.name === "lh-retargeting-sync") {
    const { settings } = await getState();
    if (!shouldRunRetargetingSync(settings)) return;
    await syncRetargetingCatalog();
    return;
  }
  if (alarm.name === "lh-tab-heartbeat") {
    const current = await getActiveSession();
    if (!current) {
      // Re-hydrate active tab after MV3 worker restart if needed
      try {
        const tabs = await browserApi.tabs.query({ active: true, currentWindow: true });
        if (tabs?.[0]) await trackActiveTab(tabs[0]);
      } catch {
        // ignore
      }
      return;
    }
    const dwell = Math.floor((Date.now() - current.startedAtMs) / 1000);
    if (dwell >= 25) {
      await recordCompletedTabVisit(current.tabSnapshot, dwell);
      await setActiveSession({ ...current, startedAtMs: Date.now() });
    }
  }
});

browserApi.tabs.onActivated.addListener(async ({ tabId }) => {
  try {
    const tab = await browserApi.tabs.get(tabId);
    await trackActiveTab(tab);
  } catch {
    // ignore closed tab
  }
});

browserApi.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  // Intercept OpenRouter OAuth PKCE callback BEFORE tracking so the code/URL is never recorded in history
  const callbackParsed = parseOpenRouterCallbackUrl(changeInfo.url || tab?.url || "");
  if (callbackParsed) {
    await handleOpenRouterOAuthCallback(tabId, callbackParsed);
    return;
  }
  // Handle both full page loads AND SPA pushState/replaceState URL changes for Privacy Shield
  if ((changeInfo.status === "complete" || Boolean(changeInfo.url)) && tab?.active) {
    await trackActiveTab(tab);
  }
});

browserApi.tabs.onRemoved.addListener(async (tabId) => {
  const current = await getActiveSession();
  if (current && current.tabId === tabId) {
    await flushCurrentTabSession();
  }
});

// Guarded because browser.windows is unavailable on Firefox for Android (GeckoView)
browserApi.windows?.onFocusChanged?.addListener(async (windowId) => {
  if (windowId === browserApi.windows?.WINDOW_ID_NONE) {
    await flushCurrentTabSession();
    return;
  }
  try {
    const tabs = await browserApi.tabs.query({ active: true, windowId });
    if (tabs?.[0]) await trackActiveTab(tabs[0]);
  } catch {
    // ignore
  }
});

browserApi.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      const api = getBrowserApi();

      // 1. Content-script-only messages (allowed from tab contexts)
      if (msg?.type === "CHECK_PAGE_ALLOWED") {
        const tab = sender?.tab;
        const { settings } = await getState();
        if (!tab?.url || !settings.enabled || (settings.pausedUntilMs && Date.now() < settings.pausedUntilMs)) {
          sendResponse({ allowed: false, captureSiteContent: false, captureFormSubmit: false });
          return;
        }
        const firewall = evaluateUrlFirewall(tab.url, {
          incognito: Boolean(tab.incognito),
          customBlockedDomains: settings.customBlockedDomains,
        });
        const allowed = Boolean(firewall.allowed);
        sendResponse({
          allowed,
          captureSiteContent: Boolean(allowed && settings.captureSiteContent),
          captureFormSubmit: Boolean(allowed && settings.captureFormSubmit),
        });
        return;
      }

      if (msg?.type === "RECORD_LOCAL_COMPLIANCE_OPTIN") {
        const tab = sender?.tab;
        if (!tab?.url || tab.incognito) {
          sendResponse({ ok: false });
          return;
        }
        const { settings } = await getState();
        const verdict = evaluateUrlFirewall(tab.url, {
          incognito: Boolean(tab.incognito),
          customBlockedDomains: settings.customBlockedDomains || [],
        });
        if (!verdict.allowed) {
          sendResponse({ ok: false });
          return;
        }
        const domain = verdict.cleanHost.replace(/^www\./, "");
        const listSlug = String(msg.listSlug || "default-contacts")
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9_-]/g, "-")
          .slice(0, 64) || "default-contacts";
        const deploymentId = /^0x[0-9a-f]{64}$/i.test(String(msg.deploymentId || "").trim())
          ? String(msg.deploymentId).trim().toLowerCase()
          : "";
        const jurisdiction = String(msg.jurisdiction || "AUTO")
          .trim()
          .toUpperCase()
          .replace(/[^A-Z0-9_-]/g, "")
          .slice(0, 20) || "AUTO";
        const purposes = Array.isArray(msg.purposes)
          ? msg.purposes
              .map((p) => String(p || "").trim().slice(0, 40))
              .filter(Boolean)
              .slice(0, 6)
          : [];
        const siteName = scrubPiiPreservePunctuation(String(msg.title || domain), 80, "[redacted]") || domain;
        const parsedPath = (() => {
          try {
            return new URL(tab.url).pathname || "/";
          } catch {
            return "/";
          }
        })();
        const pathClean = scrubLocalPath(parsedPath, 140);
        const nowIso = new Date().toISOString();
        const receiptId = `rcp_${deploymentId || domain}_${listSlug}`.slice(0, 120);
        await withStorageLock(async () => {
          const stored = await api.storage.local.get(["localOptInReceipts"]);
          const prev = Array.isArray(stored?.localOptInReceipts) ? stored.localOptInReceipts : [];
          const idx = prev.findIndex((r) => r && r.id === receiptId);
          const nextEntry = {
            id: receiptId,
            deploymentId,
            domain,
            pathClean,
            siteName,
            listSlug,
            purposes,
            jurisdiction,
            channel: "web",
            status: "active",
            consentTimestampIso: nowIso,
            revokedTimestampIso: null,
            consentProofHash: "",
            revocationProofHash: "",
            subjectHash: "",
            verifyUrl: "",
            needsForceRevoke: false,
            source: "local_form",
          };
          const next = idx >= 0
            ? [{ ...prev[idx], ...nextEntry, consentProofHash: prev[idx].consentProofHash || "", subjectHash: prev[idx].subjectHash || "" }, ...prev.filter((_, i) => i !== idx)]
            : [nextEntry, ...prev];
          await api.storage.local.set({ localOptInReceipts: next.slice(0, 100) });
        });
        await appendAuditEntry({
          kind: "consent",
          summary: `Logged opt-in consent receipt for ${domain} (${listSlug})`,
        });
        sendResponse({ ok: true });
        return;
      }

      if (msg?.type === "LOCAL_SITE_CONTENT_CAPTURE") {
        const tab = sender?.tab;
        if (!tab?.url || tab.incognito) {
          sendResponse({ ok: false });
          return;
        }
        const { settings } = await getState();
        if (!settings.enabled || !settings.captureSiteContent || (settings.pausedUntilMs && Date.now() < settings.pausedUntilMs)) {
          sendResponse({ ok: false });
          return;
        }
        const firewall = evaluateUrlFirewall(tab.url, {
          incognito: Boolean(tab.incognito),
          customBlockedDomains: settings.customBlockedDomains,
        });
        if (!firewall.allowed) {
          sendResponse({ ok: false });
          return;
        }
        const excerpt = sanitizePageContentExcerpt(msg.excerpt || "");
        if (excerpt.length < 40) {
          sendResponse({ ok: false });
          return;
        }
        const host = firewall.cleanHost.replace(/^www\./, "");
        const autoRegion = detectRelativeRegionCohort({ overrideRegion: settings.regionCohort || "" });
        const built = buildZeroPiiPassportSignal({
          rawUrl: tab.url,
          rawTitle: tab.title || "",
          incognito: false,
          customBlockedDomains: settings.customBlockedDomains,
          dwellSeconds: MIN_DWELL_SECONDS,
          nodeId: settings.attestNodeId,
          unionId: settings.unionId,
          region: autoRegion,
        });
        const topic = built.emit ? built.payload.topic : "general-web";
        const sanitized = sanitizeLocalVisitMeta(tab.title || host, host, firewall.cleanPathname || "/", topic);
        // Strictly local encrypted vault — NEVER added to pendingIntentBatch or uploaded to Data Unions
        await appendToPersonalVault({
          kind: "site_content",
          domain: host,
          pathClean: sanitized.pathClean,
          titleClean: sanitized.titleClean,
          topic,
          excerpt,
          capturedAt: Math.floor(Date.now() / 1000),
        });
        sendResponse({ ok: true });
        return;
      }

      if (msg?.type === "LOCAL_FORM_SUBMIT_CAPTURE") {
        const tab = sender?.tab;
        if (!tab?.url || tab.incognito) {
          sendResponse({ ok: false });
          return;
        }
        const { settings } = await getState();
        if (!settings.enabled || !settings.captureFormSubmit || (settings.pausedUntilMs && Date.now() < settings.pausedUntilMs)) {
          sendResponse({ ok: false });
          return;
        }
        const firewall = evaluateUrlFirewall(tab.url, {
          incognito: Boolean(tab.incognito),
          customBlockedDomains: settings.customBlockedDomains,
        });
        if (!firewall.allowed) {
          sendResponse({ ok: false });
          return;
        }
        const sanitizedFields = sanitizeFormSubmitFields(msg.fields);
        if (sanitizedFields.accepted.length === 0) {
          sendResponse({ ok: false, blocked: sanitizedFields.blockedCount });
          return;
        }
        const host = firewall.cleanHost.replace(/^www\./, "");
        // Strictly local encrypted vault — NEVER added to pendingIntentBatch or uploaded to Data Unions
        await appendToPersonalVault({
          kind: "form_submit",
          domain: host,
          fields: sanitizedFields.accepted,
          capturedAt: Math.floor(Date.now() / 1000),
        });
        sendResponse({ ok: true, saved: sanitizedFields.accepted.length });
        return;
      }

      if (msg?.type === "PAGE_INTENT_EVENT") {
        const tab = sender?.tab;
        const normalized = normalizeContentIntentEvent(msg);
        if (!tab?.url || !normalized) {
          sendResponse({ ok: false });
          return;
        }
        const { settings } = await getState();
        if (!settings.enabled || (settings.pausedUntilMs && Date.now() < settings.pausedUntilMs)) {
          sendResponse({ ok: false });
          return;
        }
        const firewall = evaluateUrlFirewall(tab.url, {
          incognito: Boolean(tab.incognito),
          customBlockedDomains: settings.customBlockedDomains,
        });
        if (!firewall.allowed) {
          sendResponse({ ok: false });
          return;
        }

        const autoRegion = detectRelativeRegionCohort({ overrideRegion: settings.regionCohort || "" });
        const built = buildZeroPiiPassportSignal({
          rawUrl: tab.url,
          rawTitle: tab.title || "",
          incognito: Boolean(tab.incognito),
          customBlockedDomains: settings.customBlockedDomains,
          dwellSeconds: Math.max(MIN_DWELL_SECONDS, normalized.activeReadSeconds || 15),
          nodeId: settings.attestNodeId,
          unionId: settings.unionId,
          region: autoRegion,
        });

        const nowSec = Math.floor(Date.now() / 1000);
        const host = firewall.cleanHost.replace(/^www\./, "");
        const topic = built.emit ? built.payload.topic : "general-web";
        const sanitized = sanitizeLocalVisitMeta(tab.title || host, host, firewall.cleanPathname || "/", topic);

        await withStorageLock(async () => {
          const latest = await getStateUnlocked();
          let nextSessions = upsertLocalSessionEntry(latest.localSessions, {
            host,
            pathClean: sanitized.pathClean,
            titleClean: sanitized.titleClean,
            topic,
            intentChannel: normalized.intentChannel,
            intentStage: normalized.intentStage,
            dwellSeconds: Math.max(MIN_DWELL_SECONDS, normalized.activeReadSeconds || 15),
            dwellMode: "max",
            visitedAt: nowSec,
          });
          nextSessions = attachSessionEngagement(nextSessions, {
            badge: normalized.badge,
            scrollDepthPct: normalized.scrollDepthPct,
            visitedAt: nowSec,
          });

          const nextBatch = { ...latest.pendingIntentBatch };
          const hasJoinedUnions = normalizeUnionIdList(latest.settings.selectedUnionIds).length > 0;
          if (built.emit && hasJoinedUnions) {
            const key = `${normalized.intentChannel}:${normalized.intentStage}:${topic}`;
            const prev = nextBatch[key];
            nextBatch[key] = {
              topic,
              intentChannel: normalized.intentChannel,
              intentStage: normalized.intentStage,
              count: (prev?.count || 0) + 1,
            };
          }

          await api.storage.local.set({
            localSessions: nextSessions,
            pendingIntentBatch: nextBatch,
            localCounts: {
              ...latest.localCounts,
              sessionsSaved: nextSessions.length,
            },
          });
        });
        sendResponse({ ok: true, stage: normalized.intentStage });
        return;
      }

      // 2. Privilege boundary: reject any content-script/webpage tab attempting privileged popup actions
      if (sender?.tab) {
        const extPrefix = api.runtime.getURL("");
        if (!String(sender?.url || "").startsWith(extPrefix)) {
          sendResponse({ ok: false, error: "Forbidden from webpage context" });
          return;
        }
      }

      if (msg?.type === "GET_FULL_STATE") {
        const state = await getState();
        const personalVaultStatus = await getPersonalVaultStatus(state.settings);
        sendResponse({
          ok: true,
          ...state,
          personalVaultStatus,
          settings: sanitizeSettingsForUi(state.settings),
        });
        return;
      }

      if (msg?.type === "SET_ENABLED") {
        const next = await withStorageLock(async () => {
          const { settings } = await getStateUnlocked();
          const updated = { ...settings, enabled: Boolean(msg.enabled), pausedUntilMs: 0 };
          await api.storage.local.set({ settings: updated });
          return updated;
        });
        await syncIdleBadge(next);
        await ensureAlarms(next);
        if (next.enabled) {
          const tabs = await api.tabs.query({ active: true, currentWindow: true });
          if (tabs?.[0]) await trackActiveTab(tabs[0]);
        } else {
          await setActiveSession(null);
        }
        sendResponse({ ok: true, settings: sanitizeSettingsForUi(next) });
        return;
      }

      if (msg?.type === "SET_LIGHT_NODE") {
        const next = await withStorageLock(async () => {
          const { settings } = await getStateUnlocked();
          const updated = { ...settings, lightNodeEnabled: Boolean(msg.lightNodeEnabled) };
          await api.storage.local.set({ settings: updated });
          return updated;
        });
        await ensureAlarms(next);
        if (next.lightNodeEnabled) {
          void runLightNodeWitnessCycle(false);
        }
        sendResponse({ ok: true, settings: sanitizeSettingsForUi(next) });
        return;
      }

      if (msg?.type === "SET_EDGE_DP") {
        const next = await withStorageLock(async () => {
          const { settings } = await getStateUnlocked();
          const enabled = Boolean(msg.edgeDpEnabled);
          const updated = {
            ...settings,
            edgeDpEnabled: enabled,
            ephemeralNodeRotation: msg.ephemeralNodeRotation !== undefined ? Boolean(msg.ephemeralNodeRotation) : enabled,
          };
          await api.storage.local.set({ settings: updated });
          return updated;
        });
        sendResponse({ ok: true, settings: sanitizeSettingsForUi(next) });
        return;
      }

      if (msg?.type === "RUN_WITNESS_NOW") {
        const result = await runLightNodeWitnessCycle(true);
        sendResponse(result);
        return;
      }

      if (msg?.type === "START_OPENROUTER_OAUTH") {
        const pkce = await generatePkcePair();
        await setPendingOpenRouterOAuth({
          codeVerifier: pkce.codeVerifier,
          state: pkce.state,
          tabId: null,
          startedAtMs: Date.now(),
        });
        await api.storage.local.set({
          lastOAuthStatus: { error: "", connectedAt: 0, ts: Date.now() },
        });
        const authUrl = buildOpenRouterAuthUrl({
          codeChallenge: pkce.codeChallenge,
          state: pkce.state,
        });
        const createdTab = await api.tabs.create({ url: authUrl, active: true });
        await withStorageLock(async () => {
          const current = await getPendingOpenRouterOAuth();
          if (current && current.state === pkce.state) {
            await setPendingOpenRouterOAuth({
              ...current,
              tabId: typeof createdTab?.id === "number" ? createdTab.id : null,
            });
          }
        });
        sendResponse({ ok: true });
        return;
      }

      if (msg?.type === "DISCONNECT_OPENROUTER") {
        await withStorageLock(async () => {
          const latest = await getStateUnlocked();
          await setPendingOpenRouterOAuth(null);
          await api.storage.local.remove(["aiCredentials", "lastOAuthStatus"]);
          await api.storage.local.set({
            settings: {
              ...latest.settings,
              aiProvider: "ftdp-default",
            },
          });
        });
        if (api.permissions?.remove) {
          await api.permissions.remove({ origins: [OPENROUTER_PERMISSION_PATTERN] }).catch(() => {});
        }
        await appendAuditEntry({
          kind: "blocked",
          summary: "Disconnected OpenRouter OAuth (using Google Gemini Default)",
        });
        const nextState = await getState();
        sendResponse({ ok: true, settings: sanitizeSettingsForUi(nextState.settings), aiAuth: nextState.aiAuth });
        return;
      }

      if (msg?.type === "FETCH_OPENROUTER_MODELS") {
        const result = await refreshOpenRouterModels();
        if (!result.ok) {
          sendResponse({ ok: false, error: result.error });
          return;
        }
        sendResponse({ ok: true, openRouterModels: result.openRouterModels });
        return;
      }

      if (msg?.type === "SAVE_SETTINGS") {
        const result = await withStorageLock(async () => {
          const { settings } = await getStateUnlocked();
          let syncKey = settings.livingHistorySyncKey || "";
          if (msg.unlinkSyncKey === true) {
            syncKey = "";
          } else if (typeof msg.livingHistorySyncKey === "string" && msg.livingHistorySyncKey.trim().length > 0) {
            syncKey = msg.livingHistorySyncKey.trim();
            if (!syncKey.startsWith("ftdp_lh_")) {
              return { ok: false, error: 'Sync Key must start with "ftdp_lh_".' };
            }
          }
          let nextAiProvider = settings.aiProvider || "ftdp-default";
          if (typeof msg.aiProvider === "string") {
            const candidateProvider = msg.aiProvider.trim();
            if (candidateProvider === "ftdp-default") {
              nextAiProvider = "ftdp-default";
            } else if (candidateProvider === "openrouter") {
              const key = await getRawOpenRouterKey();
              if (!key) {
                return { ok: false, error: "Sign in with OpenRouter OAuth first." };
              }
              nextAiProvider = "openrouter";
            } else {
              return { ok: false, error: "Unsupported AI provider." };
            }
          }
          let nextOpenRouterModel = settings.openRouterModel || DEFAULT_OPENROUTER_MODEL;
          if (typeof msg.openRouterModel === "string") {
            const candidateModel = msg.openRouterModel.trim();
            if (!isValidOpenRouterModelId(candidateModel)) {
              return { ok: false, error: "Enter a valid model ID like openai/gpt-4o or anthropic/claude-3.5-sonnet." };
            }
            nextOpenRouterModel = candidateModel;
          }
          const nextSelectedUnionIds = Array.isArray(msg.selectedUnionIds)
            ? normalizeUnionIdList(msg.selectedUnionIds)
            : settings.selectedUnionIds;
          let nextNodeUrl = settings.nodeUrl || DEFAULT_NODE_URL;
          const prevNodeUrl = settings.nodeUrl || DEFAULT_NODE_URL;
          if (typeof msg.nodeUrl === "string") {
            const candidate = msg.nodeUrl.trim().replace(/\/+$/, "");
            if (!candidate) {
              nextNodeUrl = DEFAULT_NODE_URL;
            } else {
              const check = validateCustomNodeUrl(candidate, false);
              if (!check.ok) {
                return { ok: false, error: check.error };
              }
              nextNodeUrl = check.origin;
            }
          }
          const prevWatchtowers = Array.isArray(settings.watchtowerUrls) ? settings.watchtowerUrls : [];
          let nextWatchtowers = prevWatchtowers;
          if (Array.isArray(msg.watchtowerUrls)) {
            const seenWt = new Set();
            const cleanedWt = [];
            for (const rawWt of msg.watchtowerUrls) {
              if (typeof rawWt !== "string") continue;
              const trimmedWt = rawWt.trim().replace(/\/+$/, "");
              if (!trimmedWt) continue;
              const checkWt = validateCustomNodeUrl(trimmedWt, false);
              if (!checkWt.ok) {
                return { ok: false, error: checkWt.error || `Invalid watchtower URL: ${trimmedWt}` };
              }
              const keyWt = checkWt.origin.toLowerCase();
              if (seenWt.has(keyWt)) continue;
              seenWt.add(keyWt);
              cleanedWt.push(checkWt.origin);
              if (cleanedWt.length >= 5) break;
            }
            nextWatchtowers = cleanedWt;
          }
          // Revoke superseded custom host permissions when changing nodeUrl or watchtowerUrls (H-10)
          const pinnedKeepSet = new Set([
            DEFAULT_NODE_URL.replace(/\/+$/, "").toLowerCase(),
            ...(Array.isArray(PINNED_FEDERATED_WATCHTOWER_NODES)
              ? PINNED_FEDERATED_WATCHTOWER_NODES.map((u) => String(u).replace(/\/+$/, "").toLowerCase())
              : []),
            nextNodeUrl.toLowerCase(),
            ...nextWatchtowers.map((u) => u.toLowerCase()),
          ]);
          const possiblyRemoved = [prevNodeUrl, ...prevWatchtowers];
          if (api.permissions?.remove) {
            for (const oldUrl of possiblyRemoved) {
              const oldKey = String(oldUrl || "").replace(/\/+$/, "").toLowerCase();
              if (!oldKey || pinnedKeepSet.has(oldKey)) continue;
              try {
                const oldParsed = new URL(oldUrl);
                const oldPattern = `${oldParsed.protocol}//${oldParsed.hostname.toLowerCase()}/*`;
                await api.permissions.remove({ origins: [oldPattern] }).catch(() => {});
              } catch {
                // ignore malformed legacy URL
              }
            }
          }
          const next = {
            ...settings,
            nodeUrl: nextNodeUrl,
            watchtowerUrls: nextWatchtowers,
            livingHistorySyncKey: syncKey,
            aiProvider: nextAiProvider,
            openRouterModel: nextOpenRouterModel,
            selectedUnionIds: nextSelectedUnionIds,
            ecommerceUnionMigrated: true,
            unionId:
              typeof msg.unionId === "string" && /^[a-z0-9_-]{3,64}$/i.test(msg.unionId.trim())
                ? msg.unionId.trim()
                : nextSelectedUnionIds[0] || settings.unionId,
            customBlockedDomains: Array.isArray(msg.customBlockedDomains)
              ? sanitizeCustomBlockedDomains(msg.customBlockedDomains)
              : settings.customBlockedDomains,
          };
          const patch = { settings: next };
          if (nextSelectedUnionIds.length === 0) {
            patch.pendingIntentBatch = {};
          }
          await api.storage.local.set(patch);
          return { ok: true, settings: sanitizeSettingsForUi(next) };
        });
        if (result?.ok) {
          await ensureAlarms(result.settings);
        }
        sendResponse(result);
        return;
      }

      if (msg?.type === "DELETE_LOCAL_SESSION") {
        const nextSessions = await withStorageLock(async () => {
          const latest = await getStateUnlocked();
          const filtered = latest.localSessions.filter((s) => s.sessionId !== msg.sessionId);
          await api.storage.local.set({
            localSessions: filtered,
            localCounts: { ...latest.localCounts, sessionsSaved: filtered.length },
          });
          return filtered;
        });
        sendResponse({ ok: true, localSessions: nextSessions });
        return;
      }

      if (msg?.type === "CLEAR_LOCAL_SESSIONS") {
        await withStorageLock(async () => {
          const latest = await getStateUnlocked();
          await api.storage.local.remove(["hePaillierKeypair"]).catch(() => {});
          await api.storage.local.set({
            localSessions: [],
            localCounts: { ...latest.localCounts, sessionsSaved: 0 },
          });
        });
        sendResponse({ ok: true });
        return;
      }

      if (msg?.type === "REOPEN_SESSION_TABS") {
        const urls = Array.isArray(msg.urls) ? msg.urls.slice(0, 10) : [];
        let opened = 0;
        for (const u of urls) {
          if (typeof u === "string" && /^https?:\/\//i.test(u)) {
            await api.tabs.create({ url: u, active: false });
            opened += 1;
          }
        }
        sendResponse({ ok: true, opened });
        return;
      }

      if (msg?.type === "CHAT_WITH_HISTORY") {
        const { settings, localSessions } = await getState();
        const question = String(msg.message || "").trim();
        if (!question) {
          sendResponse({ ok: false, error: "Enter a question first." });
          return;
        }
        const { selected, scopeLabel } = selectSessionsForChat(
          localSessions,
          question,
          msg.focusedSessionId || ""
        );
        const edgeEpsNum = Number(settings.edgeDpEpsilon ?? EDGE_DP_DEFAULT_EPSILON);
        const protocolStatus = {
          recordingEnabled: Boolean(settings.enabled),
          lightNodeEnabled: Boolean(settings.lightNodeEnabled),
          edgeDpEnabled: settings.edgeDpEnabled !== false,
          edgeEpsilon: Number.isFinite(edgeEpsNum)
            ? Math.min(10, Math.max(0.5, Math.round(edgeEpsNum * 10) / 10))
            : EDGE_DP_DEFAULT_EPSILON,
          ephemeralNodeRotation: settings.ephemeralNodeRotation !== false,
          selectedUnionIds: normalizeUnionIdList(settings.selectedUnionIds),
          extensionVersion: EXTENSION_VERSION,
        };
        const useOpenRouter = settings.aiProvider === "openrouter";
        const openRouterKey = useOpenRouter ? await getRawOpenRouterKey() : "";
        if (useOpenRouter && openRouterKey) {
          const activeModel = isValidOpenRouterModelId(settings.openRouterModel)
            ? settings.openRouterModel
            : DEFAULT_OPENROUTER_MODEL;
          if (selected.length === 0) {
            sendResponse({
              ok: true,
              data: {
                reply:
                  "I didn't find any saved local sessions yet. Browse normally with Living History ON and I'll attach your session right into your connected model's context window!",
                mode: "oauth_openrouter",
                provider: "openrouter",
                model: activeModel,
                timeWindowLabel: scopeLabel || "All History",
                contextSessionCount: 0,
                ephemeral: true,
              },
            });
            return;
          }
          const built = buildLivingHistoryContextMessages({
            question,
            selectedSessions: selected,
            allSessions: localSessions,
            scopeLabel,
            focusedSessionId: msg.focusedSessionId || "",
            history: Array.isArray(msg.history) ? msg.history.slice(-6) : [],
            tzOffsetMinutes: new Date().getTimezoneOffset(),
            protocolStatus,
          });
          const chatRes = await callOpenRouterChat({
            apiKey: openRouterKey,
            model: activeModel,
            messages: built.messages,
          });
          if (!chatRes.ok) {
            sendResponse({ ok: false, error: chatRes.error });
            return;
          }
          sendResponse({
            ok: true,
            data: {
              reply: chatRes.reply,
              mode: "oauth_openrouter",
              provider: "openrouter",
              model: chatRes.model || activeModel,
              timeWindowLabel: built.effectiveScopeLabel,
              contextSessionCount: built.contextSessionCount,
              ephemeral: true,
            },
          });
          return;
        }
        // SECURITY (H-9 + P1): Always route Ask AI local session snippets to the official default FTDP node,
        // applying the same firewall re-check, PII/secret scrubbing, and prompt-delimiter fencing as OpenRouter.
        // Withhold derived historyProfile unless the query is actually reflective.
        const nodeBase = DEFAULT_NODE_URL.replace(/\/+$/, "");
        const safeQuestion = scrubLocalChatText(question, 1200);
        const safeScopeLabel = scrubLocalChatText(scopeLabel, 80);
        const safeSessions = sanitizeSessionsForChatPayload(selected);
        const safeHistory = sanitizeChatHistoryForPayload(msg.history);
        const includeProfile = !msg.focusedSessionId && isReflectiveChatQuestion(safeQuestion);
        const safeProfile = includeProfile
          ? buildLocalHistoryProfile(filterAllowedSessionsForProfile(localSessions))
          : undefined;
        try {
          const res = await fetch(`${nodeBase}/v1/living-history/local-chat`, {
            method: "POST",
            ...SAFE_FETCH_OPTS,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              nodeId: settings.attestNodeId,
              message: safeQuestion,
              scopeLabel: safeScopeLabel,
              tzOffsetMinutes: new Date().getTimezoneOffset(),
              ...(safeProfile ? { historyProfile: safeProfile } : {}),
              protocolStatus,
              history: safeHistory,
              sessions: safeSessions,
            }),
          });
          const json = await res.json();
          if (!res.ok) {
            sendResponse({ ok: false, error: json.message || json.error || `HTTP ${res.status}` });
            return;
          }
          sendResponse({ ok: true, data: json });
        } catch (err) {
          sendResponse({ ok: false, error: err instanceof Error ? err.message : "Could not reach AI assistant" });
        }
        return;
      }

      if (msg?.type === "EXTRACT_ACTIVE_PAGE") {
        const { settings } = await getState();
        let tab = null;
        try {
          const tabs = await api.tabs.query({ active: true, currentWindow: true });
          tab = Array.isArray(tabs) && tabs.length > 0 ? tabs[0] : null;
        } catch {
          tab = null;
        }
        if (!tab || !tab.url || typeof tab.id !== "number") {
          sendResponse({ ok: false, error: "No active browser tab found." });
          return;
        }
        const verdict = evaluateUrlFirewall(tab.url, {
          incognito: Boolean(tab.incognito),
          customBlockedDomains: settings.customBlockedDomains || [],
        });
        if (!verdict.allowed) {
          sendResponse({
            ok: false,
            blocked: true,
            category: verdict.category || "Protected Site",
            error: `Privacy Shield skipped this page (${verdict.category || "protected"}).`,
          });
          return;
        }
        let extracted = null;
        try {
          extracted = await api.tabs.sendMessage(tab.id, { type: "FTDP_EXTRACT_ACTIVE_PAGE" });
        } catch {
          extracted = null;
        }
        if (extracted && extracted.blocked) {
          sendResponse({ ok: false, blocked: true, error: extracted.reason || "Page skipped by Privacy Shield." });
          return;
        }
        const cleanHost = verdict.cleanHost.replace(/^www\./, "");
        const parsedPath = (() => {
          try {
            return new URL(tab.url).pathname || "/";
          } catch {
            return "/";
          }
        })();
        const pathClean = scrubLocalPath(parsedPath, 140);
        const rawTitle = extracted?.title || tab.title || cleanHost;
        const title = scrubPiiPreservePunctuation(String(rawTitle || cleanHost), 140, "[redacted]") || cleanHost;
        const topic = classifyCoarseTopic(cleanHost, pathClean, title) || "general-web";
        const excerpt = sanitizePageContentExcerpt(extracted?.excerpt || "", 2500);
        const selection = sanitizePageContentExcerpt(extracted?.selection || "", 600);
        const nowSec = Math.floor(Date.now() / 1000);
        sendResponse({
          ok: true,
          page: {
            url: `https://${cleanHost}${pathClean}`,
            host: cleanHost,
            pathClean,
            title,
            topic,
            excerpt,
            selection,
            sessionId: `lh_${Math.floor(nowSec / 7200)}`,
            contentScriptUnavailable: !extracted,
          },
        });
        return;
      }

      if (msg?.type === "ASK_THIS_PAGE") {
        const { settings } = await getState();
        const page = msg.page && typeof msg.page === "object" ? msg.page : null;
        const candidateUrl = String(page?.url || "");
        const verdict = evaluateUrlFirewall(candidateUrl, {
          customBlockedDomains: settings.customBlockedDomains || [],
        });
        if (!page || !candidateUrl || !verdict.allowed) {
          sendResponse({ ok: false, error: "This page is excluded by Privacy Shield." });
          return;
        }
        const cleanHost = verdict.cleanHost.replace(/^www\./, "");
        const pathClean = scrubLocalPath(String(page.pathClean || "/"), 140);
        const titleClean = scrubPiiPreservePunctuation(String(page.title || cleanHost), 140, "[redacted]") || cleanHost;
        const topic = String(page.topic || classifyCoarseTopic(cleanHost, pathClean, titleClean) || "general-web").slice(0, 48);
        const excerpt = sanitizePageContentExcerpt(page.excerpt || "", 2500);
        const selection = sanitizePageContentExcerpt(page.selection || "", 600);
        const safeHost = scrubLocalChatText(cleanHost, 100) || cleanHost;
        const safePathClean = neutralizePromptDelimiters(pathClean).slice(0, 140);
        const safeTitleClean = scrubLocalChatText(titleClean, 140) || safeHost;
        const safeTopic = scrubLocalChatText(topic, 48) || "general-web";
        const safeExcerpt = scrubLocalChatText(excerpt, 2500);
        const safeSelection = scrubLocalChatText(selection, 600);
        const question =
          scrubLocalChatText(String(msg.message || ""), 1200) ||
          "Summarize this page and extract 3-5 concise key takeaways.";

        const edgeEpsNum = Number(settings.edgeDpEpsilon ?? EDGE_DP_DEFAULT_EPSILON);
        const protocolStatus = {
          recordingEnabled: Boolean(settings.enabled),
          lightNodeEnabled: Boolean(settings.lightNodeEnabled),
          edgeDpEnabled: settings.edgeDpEnabled !== false,
          edgeEpsilon: Number.isFinite(edgeEpsNum)
            ? Math.min(10, Math.max(0.5, Math.round(edgeEpsNum * 10) / 10))
            : EDGE_DP_DEFAULT_EPSILON,
          ephemeralNodeRotation: settings.ephemeralNodeRotation !== false,
          selectedUnionIds: normalizeUnionIdList(settings.selectedUnionIds),
          extensionVersion: EXTENSION_VERSION,
        };
        const safePage = {
          url: `https://${cleanHost}${pathClean}`,
          host: safeHost,
          pathClean: safePathClean,
          title: safeTitleClean,
          titleClean: safeTitleClean,
          topic: safeTopic,
          excerpt: safeExcerpt,
          selection: safeSelection,
        };

        const useOpenRouter = settings.aiProvider === "openrouter";
        const openRouterKey = useOpenRouter ? await getRawOpenRouterKey() : "";
        if (useOpenRouter && openRouterKey) {
          const activeModel = isValidOpenRouterModelId(settings.openRouterModel)
            ? settings.openRouterModel
            : DEFAULT_OPENROUTER_MODEL;
          const built = buildAskPageContextMessages({
            question,
            pageContext: safePage,
            history: Array.isArray(msg.history) ? msg.history.slice(-6) : [],
            tzOffsetMinutes: new Date().getTimezoneOffset(),
            protocolStatus,
          });
          if (!built) {
            sendResponse({ ok: false, error: "This page is excluded by Privacy Shield." });
            return;
          }
          const chatRes = await callOpenRouterChat({
            apiKey: openRouterKey,
            model: activeModel,
            messages: built.messages,
          });
          if (!chatRes.ok) {
            sendResponse({ ok: false, error: chatRes.error });
            return;
          }
          sendResponse({
            ok: true,
            data: {
              reply: chatRes.reply,
              mode: "oauth_openrouter",
              provider: "openrouter",
              model: chatRes.model || activeModel,
              timeWindowLabel: built.effectiveScopeLabel,
              ephemeral: true,
            },
          });
          return;
        }

        // Default Google Gemini path (ephemeral, scrubbed) — include both pageContext AND compact single-page session fallback
        const nodeBase = DEFAULT_NODE_URL.replace(/\/+$/, "");
        const nowSec = Math.floor(Date.now() / 1000);
        const safeHistory = sanitizeChatHistoryForPayload(msg.history);
        const fallbackSummary = scrubLocalChatText(safeSelection || safeExcerpt || safeTitleClean, 320);
        const fallbackNote = scrubLocalChatText(safeExcerpt ? safeExcerpt.slice(0, 400) : safeSelection.slice(0, 400), 400);
        try {
          const res = await fetch(`${nodeBase}/v1/living-history/local-chat`, {
            method: "POST",
            ...SAFE_FETCH_OPTS,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              nodeId: settings.attestNodeId,
              message: question,
              scopeLabel: scrubLocalChatText(`Page: ${safeTitleClean}`, 80),
              tzOffsetMinutes: new Date().getTimezoneOffset(),
              protocolStatus,
              history: safeHistory,
              pageContext: {
                host: safeHost,
                titleClean: safeTitleClean,
                topic: safeTopic,
                excerpt: safeExcerpt,
                selection: safeSelection,
              },
              sessions: [
                {
                  sessionId: `page_${nowSec}`,
                  startedAt: nowSec,
                  title: safeTitleClean.slice(0, 100),
                  topics: [safeTopic],
                  summary: fallbackSummary,
                  ...(fallbackNote ? { note: fallbackNote } : {}),
                  entries: [
                    {
                      host: safeHost,
                      pathClean: safePathClean,
                      titleClean: safeTitleClean.slice(0, 120),
                      topic: safeTopic,
                      intentChannel: "reading",
                      dwellSeconds: 60,
                    },
                  ],
                },
              ],
            }),
          });
          const json = await res.json();
          if (!res.ok) {
            sendResponse({ ok: false, error: json.message || json.error || `HTTP ${res.status}` });
            return;
          }
          sendResponse({ ok: true, data: json });
        } catch (err) {
          sendResponse({ ok: false, error: err instanceof Error ? err.message : "Could not reach AI assistant" });
        }
        return;
      }

      if (msg?.type === "PIN_PAGE_HIGHLIGHT") {
        const { settings } = await getState();
        const candidateUrl = String(msg.url || "");
        const verdict = evaluateUrlFirewall(candidateUrl, {
          customBlockedDomains: settings.customBlockedDomains || [],
        });
        if (!candidateUrl || !verdict.allowed) {
          sendResponse({ ok: false, error: "This page is excluded by Privacy Shield." });
          return;
        }
        const cleanHost = verdict.cleanHost.replace(/^www\./, "");
        const parsedPath = (() => {
          try {
            return new URL(candidateUrl).pathname || "/";
          } catch {
            return "/";
          }
        })();
        const pathClean = scrubLocalPath(String(msg.pathClean || parsedPath), 140);
        const titleClean = scrubPiiPreservePunctuation(String(msg.title || cleanHost), 140, "[redacted]") || cleanHost;
        const topic = String(msg.topic || classifyCoarseTopic(cleanHost, pathClean, titleClean) || "general-web").slice(0, 48);
        const cleanText = sanitizePageContentExcerpt(msg.text || "", 600);
        if (cleanText.length < 8) {
          sendResponse({ ok: false, error: "Highlight text was empty or too short after privacy scrubbing." });
          return;
        }
        const kind = msg.kind === "takeaway" || msg.kind === "summary" ? msg.kind : "highlight";
        const nowSec = Math.floor(Date.now() / 1000);
        const requestedSessionId =
          typeof msg.sessionId === "string" && SESSION_ID_RE.test(msg.sessionId.trim())
            ? msg.sessionId.trim()
            : `lh_${Math.floor(nowSec / 7200)}`;

        const pinResult = await withStorageLock(async () => {
          const vaultData = await api.storage.local.get([PERSONAL_VAULT_STORAGE_KEY]);
          const isPassphraseLocked = vaultData?.[PERSONAL_VAULT_STORAGE_KEY]?.mode === "passphrase";
          if (isPassphraseLocked) {
            return { skippedPlaintext: true, sessionId: requestedSessionId, sessions: null, pinned: null };
          }
          const latest = await getStateUnlocked();
          let sessions = Array.isArray(latest.localSessions) ? latest.localSessions : [];
          if (!sessions.some((s) => s.sessionId === requestedSessionId)) {
            sessions = upsertLocalSessionEntry(sessions, {
              host: cleanHost,
              pathClean,
              titleClean,
              topic,
              intentChannel: "reading",
              dwellSeconds: 15,
              visitedAt: nowSec,
            });
          }
          const resolvedSessionId = sessions.some((s) => s.sessionId === requestedSessionId)
            ? requestedSessionId
            : `lh_${Math.floor(nowSec / 7200)}`;
          const res = pinSessionHighlight(sessions, {
            sessionId: resolvedSessionId,
            text: cleanText,
            domain: cleanHost,
            pathClean,
            titleClean,
            kind,
            pinnedAt: nowSec,
          });
          await api.storage.local.set({ localSessions: res.sessions });
          return { skippedPlaintext: false, sessions: res.sessions, pinned: res.pinned, sessionId: resolvedSessionId };
        });

        let vaultSaved = false;
        let vaultError = "";
        try {
          await appendToPersonalVault({
            kind: "page_highlight",
            domain: cleanHost,
            pathClean,
            titleClean,
            topic,
            sessionId: pinResult.sessionId,
            highlightKind: kind,
            text: cleanText,
            capturedAt: nowSec,
          });
          vaultSaved = true;
        } catch (err) {
          vaultError = err instanceof Error ? err.message : "Could not save into encrypted vault";
        }
        if (pinResult.skippedPlaintext) {
          sendResponse(
            vaultSaved
              ? {
                  ok: true,
                  vaultOnly: true,
                  vaultLocked: true,
                  sessionPinned: false,
                  sessionId: pinResult.sessionId,
                  vaultSaved: true,
                }
              : {
                  ok: false,
                  vaultLocked: true,
                  sessionPinned: false,
                  vaultSaved: false,
                  error: vaultError || "Personal Vault is locked — unlock with your passphrase to save highlights.",
                }
          );
          return;
        }
        sendResponse({
          ok: true,
          localSessions: pinResult.sessions,
          sessionId: pinResult.sessionId,
          highlight: pinResult.pinned,
          vaultSaved,
          vaultLocked: false,
          sessionPinned: true,
          ...(vaultError ? { vaultError } : {}),
        });
        return;
      }

      if (msg?.type === "REMOVE_SESSION_HIGHLIGHT") {
        const sessionId = String(msg.sessionId || "").trim();
        const highlightId = String(msg.highlightId || "").trim();
        if (!sessionId || !highlightId) {
          sendResponse({ ok: false, error: "Missing sessionId or highlightId." });
          return;
        }
        const nextSessions = await withStorageLock(async () => {
          const latest = await getStateUnlocked();
          const updated = removeSessionHighlight(latest.localSessions, sessionId, highlightId);
          await api.storage.local.set({ localSessions: updated });
          return updated;
        });
        sendResponse({ ok: true, localSessions: nextSessions });
        return;
      }

      if (msg?.type === "PREPARE_FORCE_REVOKE") {
        // SECURITY (H-9): Always route Force-Revoke preparation to the official default FTDP node
        const nodeBase = DEFAULT_NODE_URL.replace(/\/+$/, "");
        const pubkey = String(msg.userSolanaPubkey || "").trim();
        const unionId = String(msg.unionId || "*").trim() || "*";
        // Immediately opt out locally AND bump revocationEpoch so any in-flight batch flush aborts
        revocationEpoch += 1;
        await withStorageLock(async () => {
          const latest = await getStateUnlocked();
          await api.storage.local.set({
            settings: { ...latest.settings, selectedUnionIds: [] },
            pendingIntentBatch: {},
          });
        });
        await appendAuditEntry({
          kind: "blocked",
          summary: "Local Data Union sharing paused via Escape Hatch",
        });
        if (!pubkey) {
          sendResponse({
            ok: true,
            localOptOutOnly: true,
            message: "All Data Unions paused locally. Enter a Solana address to prepare an unsigned L1 SPL Memo payload.",
          });
          return;
        }
        if (!BASE58_PUBKEY_RE.test(pubkey)) {
          sendResponse({
            ok: false,
            error: "Local unions paused. Enter a valid Base58 Solana address to prepare an L1 memo.",
          });
          return;
        }
        try {
          const res = await fetch(`${nodeBase}/v1/consent/force-revoke/prepare`, {
            method: "POST",
            ...SAFE_FETCH_OPTS,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ unionId, userSolanaPubkey: pubkey }),
          });
          const json = await res.json().catch(() => ({}));
          if (!res.ok) {
            sendResponse({ ok: false, error: json.error || `HTTP ${res.status}` });
            return;
          }
          // Canonically validate returned memo template & signingMessage before returning to popup (Medium #13)
          const tmpl = json.memoTemplate;
          const expectedMsg =
            tmpl &&
            tmpl.p === "ftdp" &&
            tmpl.v === 1 &&
            tmpl.t === "revoke" &&
            tmpl.w === pubkey &&
            tmpl.u === unionId &&
            typeof tmpl.ch === "string" &&
            /^0x[0-9a-f]{64}$/i.test(tmpl.ch) &&
            typeof tmpl.ts === "number" &&
            Number.isFinite(tmpl.ts) &&
            typeof tmpl.n === "string" &&
            /^[0-9a-f]{8,64}$/i.test(tmpl.n)
              ? `ftdp:revoke:v1|u=${tmpl.u}|w=${tmpl.w}|ch=${tmpl.ch}|ts=${tmpl.ts}|n=${tmpl.n}`
              : "";
          if (!expectedMsg || json.signingMessage !== expectedMsg) {
            sendResponse({ ok: false, error: "Server returned invalid force-revoke signingMessage format." });
            return;
          }
          sendResponse({ ok: true, localOptOutOnly: false, data: json });
        } catch (err) {
          sendResponse({ ok: false, error: err instanceof Error ? err.message : "Failed to prepare revoke memo" });
        }
        return;
      }

      if (msg?.type === "REFRESH_NETWORK") {
        const { settings, cachedNetworkHealth, availableUnions } = await getState();
        const nodeBase = (settings.nodeUrl || DEFAULT_NODE_URL).replace(/\/+$/, "");
        const isCustomNode = nodeBase.toLowerCase() !== DEFAULT_NODE_URL.replace(/\/+$/, "").toLowerCase();
        let networkHealth = cachedNetworkHealth;
        let nextAvailableUnions = availableUnions;
        try {
          const netRes = await fetch(`${nodeBase}/v1/passport/network`, SAFE_FETCH_OPTS).catch(() => null);
          if (netRes?.ok) {
            networkHealth = await netRes.json();
            await api.storage.local.set({ cachedNetworkHealth: networkHealth });
          }
          let fetched = isCustomNode
            ? await fetchAndVerifyBundle(`${nodeBase}/v1/passport/witness-bundle`)
            : await fetchAndVerifyBundle(CDN_WITNESS_BUNDLE_URL);
          if (!fetched.ok && !isCustomNode) {
            fetched = await fetchAndVerifyBundle(`${nodeBase}/v1/passport/witness-bundle`);
          }
          if (fetched.ok && fetched.verified.valid && Array.isArray(fetched.bundle?.unions)) {
            await api.storage.local.set({ cachedDataUnions: fetched.bundle.unions });
            nextAvailableUnions = mergeAvailableUnions(fetched.bundle.unions);
          }
        } catch {
          // ignore
        }
        sendResponse({ ok: true, networkHealth, availableUnions: nextAvailableUnions });
        return;
      }

      if (msg?.type === "CLEAR_LOG") {
        await api.storage.local.set({ auditLog: [] });
        sendResponse({ ok: true });
        return;
      }

      // --- Portable BYOC AI Memory Vault Handlers (v3.7.0) ---
      if (msg?.type === "COPY_PORTABLE_CONTEXT") {
        const { localSessions } = await getState();
        const summary = buildPortableContextSummary(localSessions, {
          scope: msg.scope || "traits_only",
          allowedTopics: msg.allowedTopics,
          lookbackDays: msg.lookbackDays || 90,
        });
        sendResponse({ ok: true, summary });
        return;
      }

      if (msg?.type === "EXPORT_ENCRYPTED_VAULT") {
        try {
          const { localSessions } = await getState();
          const bundle = await encryptPortableVaultBundle(localSessions, msg.passphrase);
          sendResponse({ ok: true, bundle });
        } catch (err) {
          sendResponse({ ok: false, error: err instanceof Error ? err.message : "Encryption failed" });
        }
        return;
      }

      if (msg?.type === "IMPORT_ENCRYPTED_VAULT") {
        try {
          const decrypted = await decryptPortableVaultBundle(msg.bundle, msg.passphrase);
          const incoming = sanitizeImportedSessions(decrypted);
          const mergedSessions = await withStorageLock(async () => {
            const latest = await getStateUnlocked();
            const byId = new Map();
            for (const s of latest.localSessions || []) {
              if (s?.sessionId) byId.set(s.sessionId, s);
            }
            for (const s of incoming) {
              if (s?.sessionId) byId.set(s.sessionId, s);
            }
            const next = Array.from(byId.values())
              .sort((a, b) => Number(b.startedAt || 0) - Number(a.startedAt || 0))
              .slice(0, MAX_IMPORTED_SESSIONS);
            await api.storage.local.set({
              localSessions: next,
              localCounts: { ...latest.localCounts, sessionsSaved: next.length },
            });
            return next;
          });
          await appendAuditEntry({
            kind: "verified",
            summary: `Imported ${incoming.length} validated encrypted session(s) into local BYOC vault`,
          });
          sendResponse({ ok: true, importedCount: incoming.length, totalSessions: mergedSessions.length });
        } catch (err) {
          sendResponse({ ok: false, error: err instanceof Error ? err.message : "Decryption failed — check passphrase" });
        }
        return;
      }

      if (msg?.type === "PROVE_LOCAL_TRAIT") {
        const { settings, localSessions, localTraitProofs } = await getState();
        const candidate = buildLocalTraitCandidate(localSessions, {
          topic: msg.topic,
          regionCohort: msg.regionCohort,
        });
        if (!candidate.ok) {
          sendResponse({ ok: false, error: candidate.error });
          return;
        }
        const nodeBase = DEFAULT_NODE_URL.replace(/\/+$/, "");
        const syncKey = String(settings.livingHistorySyncKey || "").trim();
        const headers = { "Content-Type": "application/json" };
        if (syncKey) headers["x-living-history-key"] = syncKey;
        try {
          const res = await fetch(`${nodeBase}/v1/living-history/trait-proofs`, {
            method: "POST",
            ...SAFE_FETCH_OPTS,
            headers,
            body: JSON.stringify({
              topic: candidate.localSummary.topic,
              regionCohort: candidate.localSummary.regionCohort,
              localSummary: candidate.localSummary,
            }),
          });
          const json = await res.json().catch(() => ({}));
          if (!res.ok || !json?.proof) {
            sendResponse({ ok: false, error: json?.error || `HTTP ${res.status}` });
            return;
          }
          const proofObj = json.proof;
          const proofId = typeof proofObj.proofId === "string" ? proofObj.proofId.trim() : "";
          if (!TRAIT_PROOF_ID_RE.test(proofId)) {
            sendResponse({ ok: false, error: "Server returned invalid trait proofId format." });
            return;
          }
          const stmt = proofObj.statement;
          if (
            !stmt ||
            typeof stmt !== "object" ||
            stmt.schema !== "ftdp-trait-proof.v1" ||
            stmt.piiFields !== 0 ||
            stmt.topic !== candidate.localSummary.topic ||
            stmt.sessionBucket !== candidate.localSummary.sessionBucket ||
            stmt.dwellTier !== candidate.localSummary.dwellTier ||
            (candidate.localSummary.regionCohort && stmt.regionCohort !== candidate.localSummary.regionCohort)
          ) {
            sendResponse({ ok: false, error: "Trait proof statement did not match requested local trait summary." });
            return;
          }
          const recomputedJournal = await sha256HexWebCrypto(stableJson(stmt));
          if (
            typeof proofObj.journalDigest !== "string" ||
            proofObj.journalDigest.toLowerCase() !== recomputedJournal.toLowerCase()
          ) {
            sendResponse({ ok: false, error: "Trait proof journalDigest mismatch — rejected untrusted proof." });
            return;
          }
          if (
            proofObj.imageId !== undefined &&
            String(proofObj.imageId).toLowerCase() !== PINNED_RISC0_IMAGE_ID.toLowerCase()
          ) {
            sendResponse({ ok: false, error: "Trait proof RISC Zero imageId does not match pinned trust anchor." });
            return;
          }
          const recomputedClaim = await computeRisc0ReceiptClaimWebCrypto(PINNED_RISC0_IMAGE_ID, recomputedJournal);
          if (
            typeof proofObj.claimDigest === "string" &&
            proofObj.claimDigest.toLowerCase() !== recomputedClaim.claimDigest.toLowerCase()
          ) {
            sendResponse({ ok: false, error: "Trait proof claimDigest mismatch — rejected untrusted proof." });
            return;
          }
          if (!Array.isArray(proofObj.groth16PublicInputs) || proofObj.groth16PublicInputs.length !== 3) {
            sendResponse({ ok: false, error: "Trait proof missing canonical 3-element groth16PublicInputs." });
            return;
          }
          let providedInputs;
          try {
            providedInputs = proofObj.groth16PublicInputs.map((x) => BigInt(x));
          } catch {
            sendResponse({ ok: false, error: "Trait proof contains malformed groth16PublicInputs scalar." });
            return;
          }
          const [c0, c1, claimProd] = recomputedClaim.publicInputs;
          if (providedInputs[0] !== c0 || providedInputs[1] !== c1 || providedInputs[2] !== claimProd) {
            sendResponse({ ok: false, error: "Trait proof public inputs do not match recomputed claim digest." });
            return;
          }
          const pairing = verifyGroth16PairingProofBrowser({
            vk: PINNED_GROTH16_VK,
            proof: proofObj.groth16Proof,
            publicInputs: recomputedClaim.publicInputs,
          });
          if (!pairing?.valid) {
            sendResponse({
              ok: false,
              error: `Local BLS12-381 Groth16 pairing verification failed: ${pairing?.reason || "invalid proof"}`,
            });
            return;
          }
          const entry = {
            proofId,
            claimText: typeof stmt.claimText === "string" ? stmt.claimText : candidate.localSummary.topic,
            topic: stmt.topic,
            verifyUrl: `${nodeBase}/v1/living-history/trait-proofs/${encodeURIComponent(proofId)}/verify`,
            localGroth16Verified: true,
            proofByteLength: proofObj.proofByteLength || 196,
            expiresAt: Number(stmt.expiresAt || 0),
            createdAt: Number(proofObj.createdAt || Math.floor(Date.now() / 1000)),
          };
          const nextProofs = [entry, ...(localTraitProofs || []).filter((p) => p.proofId !== entry.proofId)].slice(0, 10);
          await api.storage.local.set({ localTraitProofs: nextProofs });
          await appendAuditEntry({
            kind: "verified",
            summary: `Proved ZK trait "${entry.topic}" (Groth16 OK)`,
          });
          sendResponse({ ok: true, proof: entry, localTraitProofs: nextProofs });
        } catch (err) {
          sendResponse({ ok: false, error: err instanceof Error ? err.message : "Trait proof request failed" });
        }
        return;
      }

      if (
        msg?.type === "LIST_CONTEXT_GRANTS" ||
        msg?.type === "CREATE_CONTEXT_GRANT" ||
        msg?.type === "REVOKE_CONTEXT_GRANT" ||
        msg?.type === "PREPARE_GRANT_KILL_SWITCH"
      ) {
        const { settings } = await getState();
        const syncKey = String(settings.livingHistorySyncKey || "").trim();
        if (!syncKey) {
          sendResponse({ ok: false, error: "Link a Living History Sync Key first to manage cloud AI grants." });
          return;
        }
        const nodeBase = DEFAULT_NODE_URL.replace(/\/+$/, "");
        const headers = {
          "Content-Type": "application/json",
          "x-living-history-key": syncKey,
        };
        try {
          let targetUrl = `${nodeBase}/v1/living-history/context-grants`;
          let method = "GET";
          let body;
          let killSwitchPubkey = "";
          if (msg.type === "CREATE_CONTEXT_GRANT") {
            method = "POST";
            body = JSON.stringify({
              appName: msg.appName,
              scope: msg.scope || "traits_only",
              ttlHours: msg.ttlHours || 168,
              lookbackDays: msg.lookbackDays || 90,
            });
          } else if (msg.type === "REVOKE_CONTEXT_GRANT") {
            const grantId = String(msg.grantId || "").trim();
            if (!GRANT_ID_RE.test(grantId)) {
              sendResponse({ ok: false, error: "Invalid context grant ID." });
              return;
            }
            method = "DELETE";
            targetUrl = `${nodeBase}/v1/living-history/context-grants/${encodeURIComponent(grantId)}`;
          } else if (msg.type === "PREPARE_GRANT_KILL_SWITCH") {
            const grantId = String(msg.grantId || "").trim();
            killSwitchPubkey = String(msg.solanaPubkey || "").trim();
            if (!GRANT_ID_RE.test(grantId)) {
              sendResponse({ ok: false, error: "Invalid context grant ID." });
              return;
            }
            if (!BASE58_PUBKEY_RE.test(killSwitchPubkey)) {
              sendResponse({ ok: false, error: "Enter a valid Base58 Solana address to prepare the kill-switch memo." });
              return;
            }
            method = "POST";
            targetUrl = `${nodeBase}/v1/living-history/context-grants/${encodeURIComponent(grantId)}/kill-switch`;
            body = JSON.stringify({ solanaPubkey: killSwitchPubkey });
          }
          const res = await fetch(targetUrl, {
            method,
            ...SAFE_FETCH_OPTS,
            headers,
            ...(body ? { body } : {}),
          });
          const json = await res.json().catch(() => ({}));
          if (!res.ok) {
            sendResponse({ ok: false, error: json?.error || `HTTP ${res.status}` });
            return;
          }
          if (msg.type === "PREPARE_GRANT_KILL_SWITCH") {
            const tmpl = json.memoTemplate;
            const expectedMsg =
              tmpl &&
              tmpl.p === "ftdp" &&
              tmpl.v === 1 &&
              tmpl.t === "revoke" &&
              tmpl.u === "living-history-vault" &&
              tmpl.w === killSwitchPubkey &&
              typeof tmpl.ch === "string" &&
              /^0x[0-9a-f]{64}$/i.test(tmpl.ch) &&
              typeof tmpl.ts === "number" &&
              Number.isFinite(tmpl.ts) &&
              typeof tmpl.n === "string" &&
              /^[0-9a-f]{8,64}$/i.test(tmpl.n)
                ? `ftdp:revoke:v1|u=${tmpl.u}|w=${tmpl.w}|ch=${tmpl.ch}|ts=${tmpl.ts}|n=${tmpl.n}`
                : "";
            if (!expectedMsg || json.signingMessage !== expectedMsg) {
              sendResponse({ ok: false, error: "Server returned invalid kill-switch memo format." });
              return;
            }
          }
          if (msg.type === "CREATE_CONTEXT_GRANT" && json.contextToken) {
            json.mcpConfig = json.mcpConfig || buildContextMcpConfig(json.contextToken, nodeBase);
          }
          sendResponse({ ok: true, data: json });
        } catch (err) {
          sendResponse({ ok: false, error: err instanceof Error ? err.message : "Context grant request failed" });
        }
        return;
      }

      if (msg?.type === "CHECK_COMPLIANCE_OPTINS") {
        const stored = await api.storage.local.get(["settings"]);
        const syncKey = String(stored?.settings?.livingHistorySyncKey || "").trim();
        if (!syncKey) {
          sendResponse({ ok: false, error: "Link your FTDP Sync Key in Settings first to check opt-in history & OfferBox." });
          return;
        }
        const hashes = Array.isArray(msg.subjectHashes)
          ? msg.subjectHashes
              .map((h) => String(h || "").trim().toLowerCase())
              .filter((h) => /^0x[0-9a-f]{64}$/.test(h))
              .slice(0, 20)
          : [];
        if (hashes.length === 0) {
          sendResponse({ ok: false, error: "No valid local SHA-256 subjectHash generated." });
          return;
        }
        const nodeBase = DEFAULT_NODE_URL.replace(/\/+$/, "");
        const qs = encodeURIComponent(hashes.join(","));
        const headers = { "x-living-history-key": syncKey };
        try {
          const [optRes, offerRes] = await Promise.all([
            fetch(`${nodeBase}/v1/compliance/my-opt-ins?subjectHashes=${qs}`, { ...SAFE_FETCH_OPTS, headers }),
            fetch(`${nodeBase}/v1/compliance/offerbox?subjectHashes=${qs}`, { ...SAFE_FETCH_OPTS, headers }),
          ]);
          const optJson = await optRes.json().catch(() => ({}));
          const offerJson = await offerRes.json().catch(() => ({}));
          if (!optRes.ok) {
            sendResponse({ ok: false, error: optJson.error || `Opt-in check failed (HTTP ${optRes.status})` });
            return;
          }
          let savedOptInSubjectHashes = [];
          if (msg.persistHashes !== false) {
            const prevStored = await api.storage.local.get(["savedOptInSubjectHashes"]);
            const prev = Array.isArray(prevStored?.savedOptInSubjectHashes)
              ? prevStored.savedOptInSubjectHashes
                  .map((h) => String(h || "").trim().toLowerCase())
                  .filter((h) => /^0x[0-9a-f]{64}$/.test(h))
              : [];
            savedOptInSubjectHashes = Array.from(new Set([...hashes, ...prev])).slice(0, 20);
            await api.storage.local.set({ savedOptInSubjectHashes });
          }
          const serverItems = Array.isArray(optJson.items) ? optJson.items : [];
          let localOptInReceipts = [];
          await withStorageLock(async () => {
            const cur = await api.storage.local.get(["localOptInReceipts"]);
            const merged = Array.isArray(cur?.localOptInReceipts) ? [...cur.localOptInReceipts] : [];
            for (const item of serverItems) {
              if (!item || typeof item !== "object") continue;
              const depId = String(item.deploymentId || "").trim().toLowerCase();
              const slug = String(item.listSlug || "default-contacts").trim().slice(0, 64);
              const sh = /^0x[0-9a-f]{64}$/i.test(String(item.subjectHash || ""))
                ? String(item.subjectHash).toLowerCase()
                : "";
              const id = `rcp_${item.consentId || `${depId}_${slug}_${sh.slice(0, 12)}`}`.slice(0, 120);
              const existingIdx = merged.findIndex(
                (r) =>
                  r &&
                  (r.id === id ||
                    (item.consentProofHash && r.consentProofHash === item.consentProofHash) ||
                    (depId && sh && r.deploymentId === depId && r.subjectHash === sh && r.listSlug === slug))
              );
              const normalized = {
                id,
                deploymentId: depId,
                domain: String(item.domain || "").slice(0, 120),
                pathClean: "/",
                siteName: String(item.siteName || depId || "Site").slice(0, 100),
                listSlug: slug,
                purposes: Array.isArray(item.purposes) ? item.purposes.slice(0, 6) : [],
                jurisdiction: String(item.jurisdiction || "AUTO").slice(0, 20),
                channel: String(item.channel || "web").slice(0, 20),
                status: item.status === "revoked" ? "revoked" : "active",
                consentTimestampIso: String(item.consentTimestampIso || new Date().toISOString()),
                revokedTimestampIso: item.revokedTimestampIso || null,
                consentProofHash: String(item.consentProofHash || ""),
                revocationProofHash: String(item.revocationProofHash || ""),
                subjectHash: sh,
                verifyUrl: validateSafeHttpsOfferUrl(item.verifyUrl),
                consentTextVersion: String(item.consentTextVersion || ""),
                revocationTextVersion: String(item.revocationTextVersion || ""),
                needsForceRevoke: false,
                source: "server_lookup",
              };
              if (existingIdx >= 0) {
                merged[existingIdx] = { ...merged[existingIdx], ...normalized };
              } else {
                merged.unshift(normalized);
              }
            }
            localOptInReceipts = merged.slice(0, 100);
            await api.storage.local.set({ localOptInReceipts });
          });
          sendResponse({
            ok: true,
            items: serverItems,
            localOptInReceipts,
            offers: offerRes.ok && Array.isArray(offerJson.offers) ? offerJson.offers : [],
            ...(msg.persistHashes !== false ? { savedOptInSubjectHashes } : {}),
          });
        } catch (err) {
          sendResponse({ ok: false, error: err instanceof Error ? err.message : "Could not reach FTDP node." });
        }
        return;
      }

      if (msg?.type === "REVOKE_COMPLIANCE_OPTIN" || msg?.type === "REVOKE_ALL_COMPLIANCE_OPTINS") {
        const nodeBase = DEFAULT_NODE_URL.replace(/\/+$/, "");
        const isBulk = msg.type === "REVOKE_ALL_COMPLIANCE_OPTINS";
        const targetId = String(msg.receiptId || "").trim();
        const stored = await api.storage.local.get(["localOptInReceipts"]);
        const receipts = Array.isArray(stored?.localOptInReceipts) ? [...stored.localOptInReceipts] : [];
        const targets = isBulk
          ? receipts.filter((r) => r && r.status !== "revoked")
          : receipts.filter((r) => r && r.id === targetId);
        if (targets.length === 0) {
          sendResponse({ ok: false, error: "No matching active opt-in receipt found." });
          return;
        }
        let apiRevokedCount = 0;
        let forceRevokeNeededCount = 0;
        let directApiAttemptedCount = 0;
        let metadataOnlyCount = 0;
        let lastError = "";
        const nowIso = new Date().toISOString();
        const updatedById = new Map();

        for (const r of targets) {
          const canHitRevokeApi =
            /^0x[0-9a-f]{64}$/i.test(String(r.deploymentId || "")) &&
            /^0x[0-9a-f]{64}$/i.test(String(r.subjectHash || ""));
          let revokeNote = "";
          if (canHitRevokeApi) {
            directApiAttemptedCount += 1;
            try {
              const revRes = await fetch(`${nodeBase}/v1/compliance/revocations`, {
                method: "POST",
                ...SAFE_FETCH_OPTS,
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  deploymentId: r.deploymentId,
                  subjectHash: r.subjectHash,
                  jurisdiction: r.jurisdiction || "AUTO",
                  channel: r.channel || "web",
                }),
              });
              const revJson = await revRes.json().catch(() => ({}));
              if (revRes.ok && revJson.revocationRecorded) {
                apiRevokedCount += 1;
                updatedById.set(r.id, {
                  ...r,
                  status: "revoked",
                  revokedTimestampIso: revJson.revokedTimestampIso || nowIso,
                  revocationProofHash: String(revJson.revocationProofHash || ""),
                  revokeNote: "",
                  needsForceRevoke: false,
                });
                continue;
              }
              lastError = revJson.error || `HTTP ${revRes.status}`;
              revokeNote =
                revRes.status === 401 || revRes.status === 403
                  ? "Direct API requires site/owner auth — use Solana Force-Revoke for a signed override."
                  : `Direct API did not confirm (${lastError}) — use Solana Force-Revoke.`;
            } catch (err) {
              lastError = err instanceof Error ? err.message : "Network error";
              revokeNote = `Direct API unreachable (${lastError}) — use Solana Force-Revoke.`;
            }
          } else {
            metadataOnlyCount += 1;
            revokeNote =
              "Local form receipt has no subjectHash — look up with your email/phone below or use Solana Force-Revoke.";
          }
          forceRevokeNeededCount += 1;
          updatedById.set(r.id, {
            ...r,
            status: "revoke_requested",
            revokedRequestedAtIso: nowIso,
            revokeNote,
            needsForceRevoke: true,
          });
        }

        const nextReceipts = receipts.map((r) => (r && updatedById.has(r.id) ? updatedById.get(r.id) : r));
        await api.storage.local.set({ localOptInReceipts: nextReceipts });
        await appendAuditEntry({
          kind: "blocked",
          summary: isBulk
            ? `Bulk opt-out request: ${apiRevokedCount} confirmed via API, ${forceRevokeNeededCount} marked for Solana Force-Revoke`
            : apiRevokedCount > 0
              ? `Direct revoke confirmed for ${targets[0].siteName || targets[0].domain}`
              : `Marked opt-out requested for ${targets[0].siteName || targets[0].domain} (use Solana Force-Revoke for signed override)`,
        });
        sendResponse({
          ok: true,
          mode: forceRevokeNeededCount === 0 ? "api_revoked" : apiRevokedCount > 0 ? "partial" : "force_revoke_recommended",
          apiRevokedCount,
          forceRevokeNeededCount,
          directApiAttemptedCount,
          metadataOnlyCount,
          ...(lastError ? { detail: lastError } : {}),
          localOptInReceipts: nextReceipts,
        });
        return;
      }

      if (msg?.type === "DELETE_LOCAL_OPTIN_RECEIPT") {
        const targetId = String(msg.receiptId || "").trim();
        const stored = await api.storage.local.get(["localOptInReceipts"]);
        const next = (Array.isArray(stored?.localOptInReceipts) ? stored.localOptInReceipts : []).filter(
          (r) => r && r.id !== targetId
        );
        await api.storage.local.set({ localOptInReceipts: next });
        sendResponse({ ok: true, localOptInReceipts: next });
        return;
      }

      if (msg?.type === "CLEAR_LOCAL_OPTIN_RECEIPTS") {
        await api.storage.local.set({ localOptInReceipts: [] });
        sendResponse({ ok: true, localOptInReceipts: [] });
        return;
      }

      if (msg?.type === "FORGET_OPTIN_HASHES") {
        const clearReceipts = msg.clearReceipts !== false;
        await api.storage.local.set({
          savedOptInSubjectHashes: [],
          ...(clearReceipts ? { localOptInReceipts: [] } : {}),
        });
        sendResponse({
          ok: true,
          savedOptInSubjectHashes: [],
          ...(clearReceipts ? { localOptInReceipts: [] } : {}),
        });
        return;
      }

      if (msg?.type === "DISMISS_OFFERBOX_ITEM") {
        const stored = await api.storage.local.get(["settings"]);
        const syncKey = String(stored?.settings?.livingHistorySyncKey || "").trim();
        const campaignId = String(msg.campaignId || "").trim();
        const subjectHash = String(msg.subjectHash || "").trim().toLowerCase();
        if (!syncKey || !campaignId || !/^0x[0-9a-f]{64}$/.test(subjectHash)) {
          sendResponse({ ok: false, error: "Missing Sync Key, campaignId, or valid subjectHash." });
          return;
        }
        const nodeBase = DEFAULT_NODE_URL.replace(/\/+$/, "");
        try {
          const res = await fetch(`${nodeBase}/v1/compliance/offerbox/${encodeURIComponent(campaignId)}/dismiss`, {
            method: "POST",
            ...SAFE_FETCH_OPTS,
            headers: { "Content-Type": "application/json", "x-living-history-key": syncKey },
            body: JSON.stringify({ subjectHash }),
          });
          const json = await res.json().catch(() => ({}));
          sendResponse(res.ok ? { ok: true } : { ok: false, error: json.error || `HTTP ${res.status}` });
        } catch (err) {
          sendResponse({ ok: false, error: err instanceof Error ? err.message : "Dismiss failed" });
        }
        return;
      }

      if (msg?.type === "CHECK_SITE_CONSENT_PADLOCK") {
        try {
          const { settings } = await getState();
          if (!settings.enabled || (settings.pausedUntilMs && Date.now() < settings.pausedUntilMs)) {
            sendResponse({ ok: true, verified: false });
            return;
          }
          const tabs = await api.tabs.query({ active: true, currentWindow: true });
          const activeTab = tabs?.[0];
          const activeUrl = activeTab?.url || "";
          if (!activeTab || activeTab.incognito) {
            sendResponse({ ok: true, verified: false });
            return;
          }
          const firewall = evaluateUrlFirewall(activeUrl, {
            incognito: Boolean(activeTab.incognito),
            customBlockedDomains: settings.customBlockedDomains,
          });
          if (!firewall.allowed) {
            sendResponse({ ok: true, verified: false });
            return;
          }
          let parsed;
          try {
            parsed = new URL(activeUrl);
          } catch {
            sendResponse({ ok: true, verified: false });
            return;
          }
          if (parsed.protocol !== "https:" || !parsed.hostname) {
            sendResponse({ ok: true, verified: false });
            return;
          }
          const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
          const cacheKey = `padlock_${host}`;
          const cached = await api.storage.local.get([cacheKey]);
          const entry = cached?.[cacheKey];
          if (entry && typeof entry.checkedAt === "number" && Date.now() - entry.checkedAt < 10 * 60 * 1000) {
            sendResponse({ ok: true, ...entry.result });
            return;
          }
          const nodeBase = DEFAULT_NODE_URL.replace(/\/+$/, "");
          const res = await fetch(`${nodeBase}/v1/compliance/manifest/verify`, {
            method: "POST",
            ...SAFE_FETCH_OPTS,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ domain: host }),
          });
          const data = await res.json().catch(() => ({}));
          const verified = Boolean(res.ok && data?.valid === true && data?.padlockStatus === "verified_permission");
          const result = verified
            ? {
                verified: true,
                domain: host,
                policyVersion: String(data.policyVersion || ""),
                subProcessorCount: Number(data.subProcessorCount || 0),
                tier: String(data.tier || "free-community"),
              }
            : { verified: false, domain: host };
          await api.storage.local.set({ [cacheKey]: { checkedAt: Date.now(), result } });
          sendResponse({ ok: true, ...result });
        } catch {
          sendResponse({ ok: true, verified: false });
        }
        return;
      }

      if (msg?.type === "SYNC_LOCAL_RETARGETING_OFFERS") {
        const forceRefresh = Boolean(msg.forceRefresh);
        const { settings } = await getState();
        const remoteSyncAllowed = forceRefresh || shouldRunRetargetingSync(settings);
        const stored = await api.storage.local.get([
          "cachedRetargetingOffers",
          "cachedRetargetingSyncedAt",
          "dismissedRetargetingOfferIds",
          "convertedRetargetingOfferIds",
          "retargetingFreqLedger",
          "blindDomainFollows",
          "localSessions",
        ]);
        let offers = Array.isArray(stored?.cachedRetargetingOffers) ? stored.cachedRetargetingOffers : [];
        const syncedAt = Number(stored?.cachedRetargetingSyncedAt || 0);
        if (remoteSyncAllowed && (forceRefresh || Date.now() - syncedAt > 15 * 60 * 1000)) {
          const synced = await syncRetargetingCatalog();
          if (synced.ok) offers = synced.offers;
        }
        const localSessions = Array.isArray(stored?.localSessions) ? stored.localSessions : [];
        const dismissedOfferIds = Array.isArray(stored?.dismissedRetargetingOfferIds)
          ? stored.dismissedRetargetingOfferIds
          : [];
        const suppressedOfferIds = Array.isArray(stored?.convertedRetargetingOfferIds)
          ? stored.convertedRetargetingOfferIds
          : [];
        const freqLedger = stored?.retargetingFreqLedger && typeof stored.retargetingFreqLedger === "object"
          ? stored.retargetingFreqLedger
          : {};
        const blindFollows = Array.isArray(stored?.blindDomainFollows) ? stored.blindDomainFollows : [];
        const nullifierSeed = settings.retargetingNullifierSeed || "";
        const epochWeek = getIsoWeekBucket();
        const offerNullifiersById = {};
        let suppressedNullifiers = [];
        if (offers.length > 0 && nullifierSeed) {
          for (const o of offers.slice(0, 30)) {
            if (o?.offerId) {
              offerNullifiersById[o.offerId] = await computeCampaignNullifier(nullifierSeed, o.offerId, epochWeek);
            }
          }
          if (remoteSyncAllowed) {
            try {
              const nodeBase = DEFAULT_NODE_URL.replace(/\/+$/, "");
              const supRes = await fetch(`${nodeBase}/v1/retargeting/suppressions`, { ...SAFE_FETCH_OPTS });
              if (supRes.ok) {
                const supJson = await supRes.json().catch(() => ({}));
                suppressedNullifiers = Array.isArray(supJson?.suppressedHashes) ? supJson.suppressedHashes : [];
              }
            } catch {
              suppressedNullifiers = [];
            }
          }
        }

        const userRegion = detectRelativeRegionCohort({ overrideRegion: settings.regionCohort || "" });
        let personalVaultForMatch = null;
        try {
          const pv = await readAndMaybeMergePersonalVault(
            typeof msg.vaultPassphrase === "string" ? msg.vaultPassphrase : ""
          );
          personalVaultForMatch = pv?.vault || null;
        } catch {
          personalVaultForMatch = null;
        }
        const matchedOffers = matchOffersLocally({
          offers,
          localSessions,
          personalVault: personalVaultForMatch,
          dismissedOfferIds,
          suppressedOfferIds,
          suppressedNullifiers,
          offerNullifiersById,
          freqLedger,
          userRegion,
        });
        const cohortPasses = deriveRotatingCohortPasses(localSessions, Date.now(), { region: userRegion });

        let blindDrops = [];
        const activeHashes = blindFollows
          .map((f) => String(f?.followHash || "").trim().toLowerCase())
          .filter((h) => isValidFollowHash(h))
          .slice(0, 30);
        if (activeHashes.length > 0) {
          try {
            const nodeBase = DEFAULT_NODE_URL.replace(/\/+$/, "");
            const qs = encodeURIComponent(activeHashes.join(","));
            const dropRes = await fetch(`${nodeBase}/v1/retargeting/drops?followHashes=${qs}`, { ...SAFE_FETCH_OPTS });
            if (dropRes.ok) {
              const dropJson = await dropRes.json().catch(() => ({}));
              const rawDrops = Array.isArray(dropJson?.drops) ? dropJson.drops : [];
              const verifiedDrops = [];
              for (const d of rawDrops) {
                if (!d || typeof d !== "object" || !validateSafeHttpsOfferUrl(d?.ctaUrl)) continue;
                if (d.catalogSignatureHex || d.catalogPubkeyHex) {
                  const sig = await verifyOfferCatalogSignature(d, d.catalogPubkeyHex, {
                    pinnedPubkeys: PINNED_RETARGETING_CATALOG_PUBKEYS,
                  });
                  if (!sig.ok) continue;
                  verifiedDrops.push({
                    ...d,
                    catalogSignatureVerified: true,
                    catalogPinned: Boolean(sig.pinned),
                  });
                } else {
                  verifiedDrops.push({
                    ...d,
                    catalogSignatureVerified: false,
                    catalogPinned: false,
                  });
                }
              }
              blindDrops = verifiedDrops;
            }
          } catch {
            blindDrops = [];
          }
        }

        sendResponse({
          ok: true,
          matchedOffers,
          cohortPasses,
          blindFollows: blindFollows.map(({ domain, followId, followHash, alertTypes }) => ({
            domain,
            followId,
            followHash,
            alertTypes,
          })),
          blindDrops,
          ...(userRegion ? { userRegion } : {}),
          catalogCount: offers.length,
        });
        return;
      }

      if (msg?.type === "DISMISS_LOCAL_OFFER") {
        const offerId = String(msg.offerId || "").trim();
        if (!/^rto_[a-z0-9_-]{6,48}$/i.test(offerId)) {
          sendResponse({ ok: false, error: "Invalid offerId." });
          return;
        }
        await withStorageLock(async () => {
          const st = await api.storage.local.get(["dismissedRetargetingOfferIds"]);
          const prev = Array.isArray(st?.dismissedRetargetingOfferIds) ? st.dismissedRetargetingOfferIds : [];
          const next = Array.from(new Set([offerId, ...prev])).slice(0, 200);
          await api.storage.local.set({ dismissedRetargetingOfferIds: next });
        });
        sendResponse({ ok: true, offerId });
        return;
      }

      if (msg?.type === "RECORD_OFFER_NULLIFIER") {
        const offerId = String(msg.offerId || "").trim();
        const eventType = String(msg.eventType || "click").trim().toLowerCase();
        if (!/^rto_[a-z0-9_-]{6,48}$/i.test(offerId) || !["impression", "click", "conversion"].includes(eventType)) {
          sendResponse({ ok: false, error: "Invalid nullifier payload." });
          return;
        }
        const { settings } = await getState();
        const epochWeek = getIsoWeekBucket();
        const nullifierHash = await computeCampaignNullifier(settings.retargetingNullifierSeed, offerId, epochWeek);
        if (eventType === "impression") {
          await withStorageLock(async () => {
            const st = await api.storage.local.get(["retargetingFreqLedger"]);
            const ledger = st?.retargetingFreqLedger && typeof st.retargetingFreqLedger === "object"
              ? { ...st.retargetingFreqLedger }
              : {};
            const key = `${offerId}:${epochWeek}`;
            ledger[key] = (Number(ledger[key]) || 0) + 1;
            await api.storage.local.set({ retargetingFreqLedger: ledger });
          });
        } else if (eventType === "conversion") {
          await withStorageLock(async () => {
            const st = await api.storage.local.get(["convertedRetargetingOfferIds"]);
            const prev = Array.isArray(st?.convertedRetargetingOfferIds) ? st.convertedRetargetingOfferIds : [];
            await api.storage.local.set({
              convertedRetargetingOfferIds: Array.from(new Set([offerId, ...prev])).slice(0, 200),
            });
          });
        }
        const nodeBase = DEFAULT_NODE_URL.replace(/\/+$/, "");
        try {
          const res = await fetch(`${nodeBase}/v1/retargeting/nullifiers`, {
            method: "POST",
            ...SAFE_FETCH_OPTS,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ offerId, epochWeek, nullifierHash, eventType }),
          });
          const data = await res.json().catch(() => ({}));
          sendResponse({ ok: res.ok, status: res.status, data });
        } catch {
          sendResponse({ ok: false, error: "Offline" });
        }
        return;
      }

      if (msg?.type === "TOGGLE_BLIND_DOMAIN_FOLLOW") {
        const rawDomain = String(msg.domain || "").trim().toLowerCase().replace(/^www\./, "").replace(/\.+$/, "");
        if (!rawDomain || !rawDomain.includes(".") || !/^[a-z0-9.-]+$/.test(rawDomain)) {
          sendResponse({ ok: false, error: "Valid public domain required." });
          return;
        }
        const { settings } = await getState();
        const st = await api.storage.local.get(["blindDomainFollows"]);
        const follows = Array.isArray(st?.blindDomainFollows) ? [...st.blindDomainFollows] : [];
        const existingIdx = follows.findIndex((f) => f && f.domain === rawDomain);
        const nodeBase = DEFAULT_NODE_URL.replace(/\/+$/, "");

        if (existingIdx >= 0) {
          const existing = follows[existingIdx];
          if (existing.followId && existing.revokeSecret) {
            try {
              await fetch(`${nodeBase}/v1/retargeting/follows/${encodeURIComponent(existing.followId)}`, {
                method: "DELETE",
                ...SAFE_FETCH_OPTS,
                headers: { "x-ftdp-revoke-secret": existing.revokeSecret },
              });
            } catch {
              // Always remove locally even if offline
            }
          }
          follows.splice(existingIdx, 1);
          await api.storage.local.set({ blindDomainFollows: follows });
          sendResponse({ ok: true, following: false, domain: rawDomain });
          return;
        }

        const followHash = await computeBlindFollowHash(settings.blindFollowSeed, rawDomain);
        try {
          const res = await fetch(`${nodeBase}/v1/retargeting/follows`, {
            method: "POST",
            ...SAFE_FETCH_OPTS,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              domain: rawDomain,
              followHash,
              alertTypes: ["price_drop", "restock", "offer"],
            }),
          });
          const json = await res.json().catch(() => ({}));
          if (!res.ok || !json?.followId || !json?.revokeSecret) {
            sendResponse({ ok: false, error: json?.error || `HTTP ${res.status}` });
            return;
          }
          follows.push({
            domain: rawDomain,
            followId: json.followId,
            followHash: json.followHash || followHash,
            revokeSecret: json.revokeSecret,
            alertTypes: json.alertTypes || ["price_drop", "restock", "offer"],
          });
          await api.storage.local.set({ blindDomainFollows: follows.slice(-30) });
          sendResponse({ ok: true, following: true, domain: rawDomain, followId: json.followId });
        } catch (err) {
          sendResponse({ ok: false, error: err instanceof Error ? err.message : "Could not follow site" });
        }
        return;
      }

      if (msg?.type === "SET_VAULT_CAPTURE_PREFS") {
        const next = await withStorageLock(async () => {
          const { settings } = await getStateUnlocked();
          const updated = {
            ...settings,
            captureSiteContent:
              msg.captureSiteContent !== undefined ? Boolean(msg.captureSiteContent) : Boolean(settings.captureSiteContent),
            captureFormSubmit:
              msg.captureFormSubmit !== undefined ? Boolean(msg.captureFormSubmit) : Boolean(settings.captureFormSubmit),
          };
          await api.storage.local.set({ settings: updated });
          return updated;
        });
        sendResponse({ ok: true, settings: sanitizeSettingsForUi(next), status: await getPersonalVaultStatus(next) });
        return;
      }

      if (msg?.type === "PERSONAL_VAULT_GET_STATUS") {
        const { settings } = await getState();
        sendResponse({ ok: true, status: await getPersonalVaultStatus(settings) });
        return;
      }

      if (msg?.type === "PERSONAL_VAULT_SET_PASSPHRASE") {
        const nextPassphrase = String(msg.passphrase || "");
        const currentPassphrase = String(msg.currentPassphrase || "");
        if (nextPassphrase.length < 8) {
          sendResponse({ ok: false, error: "Passphrase must be at least 8 characters." });
          return;
        }
        const result = await withStorageLock(async () => {
          const data = await api.storage.local.get([PERSONAL_VAULT_STORAGE_KEY, PERSONAL_VAULT_DEVICE_KEY_STORAGE]);
          const env = data?.[PERSONAL_VAULT_STORAGE_KEY] || null;
          let payload = createEmptyVaultPayload();
          let sealKeypair = null;
          let remainingSealed = [];
          if (env?.mode === "passphrase") {
            const dec = await decryptVaultWithPassphrase(env, currentPassphrase);
            payload = dec.vault;
            sealKeypair = dec.sealKeypair;
            remainingSealed = Array.isArray(dec.failedSealedEntries) ? dec.failedSealedEntries : [];
          } else if (env?.mode === "device-key" && data?.[PERSONAL_VAULT_DEVICE_KEY_STORAGE]) {
            payload = await decryptVaultWithDeviceKey(env, data[PERSONAL_VAULT_DEVICE_KEY_STORAGE]);
          }
          const sealed = await encryptVaultWithPassphrase(payload, nextPassphrase, {
            ...(sealKeypair ? { sealKeypair } : {}),
            pendingSealedEntries: remainingSealed,
          });
          await api.storage.local.set({ [PERSONAL_VAULT_STORAGE_KEY]: sealed });
          await api.storage.local.remove([PERSONAL_VAULT_DEVICE_KEY_STORAGE]).catch(() => {});
          return {
            summary: {
              profileTraitCount: Object.keys(payload.profile || {}).length,
              hasLocationBucket: Boolean(payload.location),
              siteContentCount: Array.isArray(payload.siteContent) ? payload.siteContent.length : 0,
              formEntryCount: Array.isArray(payload.formEntries) ? payload.formEntries.length : 0,
            },
          };
        });
        const { settings } = await getState();
        sendResponse({ ok: true, ...result, status: await getPersonalVaultStatus(settings) });
        return;
      }

      if (msg?.type === "PERSONAL_VAULT_UNLOCK_AND_LIST") {
        const passphrase = String(msg.passphrase || "");
        const unlocked = await readAndMaybeMergePersonalVault(passphrase);
        const { settings } = await getState();
        sendResponse({
          ok: true,
          vault: unlocked.vault,
          unsealedCount: unlocked.unsealedCount,
          failedSealedCount: unlocked.failedSealedCount || 0,
          status: await getPersonalVaultStatus(settings),
        });
        return;
      }

      if (msg?.type === "PERSONAL_VAULT_SAVE_PROFILE") {
        const passphrase = String(msg.passphrase || "");
        const profileFields = msg.fields && typeof msg.fields === "object" ? msg.fields : {};
        const locLabel = normalizeLocalLocationOverride(msg.locationLabel);
        const autoRegion = detectRelativeRegionCohort({ overrideRegion: settingsRegionCohort(await getState()) });
        const hasLocationUpdate = msg.locationLabel !== undefined;
        await appendToPersonalVault(
          { kind: "profile", fields: profileFields, capturedAt: Math.floor(Date.now() / 1000) },
          passphrase
        );
        if (hasLocationUpdate) {
          await appendToPersonalVault(
            { kind: "location", label: locLabel, regionCohort: autoRegion, capturedAt: Math.floor(Date.now() / 1000) },
            passphrase
          );
        }
        const { settings } = await getState();
        sendResponse({ ok: true, status: await getPersonalVaultStatus(settings) });
        return;
      }

      if (msg?.type === "PERSONAL_VAULT_EXPORT_FHE") {
        const passphrase = String(msg.passphrase || "");
        const scheme = msg.scheme === "bfv" || msg.scheme === "ckks" ? msg.scheme : "tfhe";
        const unlocked = await readAndMaybeMergePersonalVault(passphrase);
        const exportObj = buildFheReadyExport(unlocked.vault, scheme);
        sendResponse({ ok: true, exportPayload: exportObj });
        return;
      }

      if (msg?.type === "PERSONAL_VAULT_CLEAR") {
        await withStorageLock(async () => {
          await api.storage.local
            .remove([PERSONAL_VAULT_STORAGE_KEY, PERSONAL_VAULT_DEVICE_KEY_STORAGE, "hePaillierKeypair"])
            .catch(() => {});
        });
        const { settings } = await getState();
        sendResponse({ ok: true, status: await getPersonalVaultStatus(settings) });
        return;
      }

      if (msg?.type === "RUN_HE_AUCTION_MATCH") {
        const { settings } = await getState();
        const stored = await api.storage.local.get([
          "localSessions",
          "dismissedRetargetingOfferIds",
          "convertedRetargetingOfferIds",
          "retargetingFreqLedger",
          "hePaillierKeypair",
        ]);
        let keys;
        if (stored?.hePaillierKeypair?.publicKey?.nHex && stored?.hePaillierKeypair?.privateKey?.lambdaHex) {
          try {
            keys = restoreHeKeypair(stored.hePaillierKeypair);
          } catch {
            keys = null;
          }
        }
        if (!keys) {
          keys = await generateHeKeypair({ bitLength: 2048 });
          await api.storage.local.set({ hePaillierKeypair: serializeHeKeypair(keys) });
        }
        let personalVault = null;
        try {
          const pv = await readAndMaybeMergePersonalVault(
            typeof msg.vaultPassphrase === "string" ? msg.vaultPassphrase : ""
          );
          personalVault = pv?.vault || null;
        } catch {
          personalVault = null;
        }
        const userRegion = detectRelativeRegionCohort({ overrideRegion: settings.regionCohort || "" });
        const localSessions = Array.isArray(stored?.localSessions) ? stored.localSessions : [];
        const featureVector = buildClientHeFeatureVector({
          localSessions,
          personalVault,
          userRegion,
        });
        const encryptedRequest = encryptHeFeatureVector({
          publicKey: keys.publicKey,
          featureVector,
        });
        const nodeBase = DEFAULT_NODE_URL.replace(/\/+$/, "");
        try {
          const unionQs =
            typeof msg.unionId === "string" && /^[a-z0-9_-]{3,64}$/i.test(msg.unionId.trim())
              ? `?unionId=${encodeURIComponent(msg.unionId.trim())}`
              : "";
          const res = await fetch(`${nodeBase}/v1/retargeting/he-match${unionQs}`, {
            method: "POST",
            ...SAFE_FETCH_OPTS,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(encryptedRequest),
          });
          const json = await res.json().catch(() => ({}));
          if (!res.ok) {
            sendResponse({ ok: false, error: json?.error || `HTTP ${res.status}` });
            return;
          }
          const verifiedHeOffers = await verifyAndAnnotateHeOffers(json?.evaluatedOffers || [], {
            expectedPubkeyHex: typeof json?.catalogPubkeyHex === "string" ? json.catalogPubkeyHex : "",
            pinnedPubkeys: PINNED_RETARGETING_CATALOG_PUBKEYS,
          });
          const matchedOffers = decryptHeAuctionOffers({
            privateKey: keys.privateKey,
            evaluatedOffers: verifiedHeOffers,
            minScore: 3,
            dismissedOfferIds: stored?.dismissedRetargetingOfferIds || [],
            suppressedOfferIds: stored?.convertedRetargetingOfferIds || [],
            freqLedger: stored?.retargetingFreqLedger || {},
            epochWeek: getIsoWeekBucket(),
          });
          sendResponse({
            ok: true,
            scheme: json?.scheme || encryptedRequest.scheme,
            fheRoadmapNote: json?.fheRoadmapNote || "",
            evaluatedCount: Number(json?.evaluatedCount || 0),
            matchedOffers,
            zeroPlaintextInterestsSeen: true,
          });
        } catch (err) {
          sendResponse({ ok: false, error: err instanceof Error ? err.message : "HE auction unavailable" });
        }
        return;
      }

      sendResponse({ ok: false, error: "Unknown message type" });
    } catch (err) {
      sendResponse({ ok: false, error: err instanceof Error ? err.message : "Internal extension error" });
    }
  })();
  return true;
});
