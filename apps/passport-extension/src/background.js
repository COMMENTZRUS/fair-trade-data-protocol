import {
  buildZeroPiiPassportSignal,
  DEFAULT_DATA_UNIONS,
  DEFAULT_NODE_URL,
  DEFAULT_UNION_ID,
  evaluateUrlFirewall,
  EXTENSION_VERSION,
} from "./firewall.js";
import { normalizeContentIntentEvent } from "./engagement.js";
import { sha256HexWebCrypto, verifyWitnessBundle } from "./lightNode.js";
import { attachSessionEngagement, selectSessionsForChat, upsertLocalSessionEntry } from "./sessionStore.js";

const CDN_WITNESS_BUNDLE_URL = "https://fairtradedata.org/api/witness-bundle";

const DEFAULT_SETTINGS = {
  enabled: true, // Auto-saves non-sensitive sessions locally on-device; sensitive domains always blocked
  lightNodeEnabled: true, // Pure B2B RISC Zero Light Node (zero wallet setup)
  nodeId: "", // Anonymous random local node_<hex>
  livingHistorySyncKey: "", // Optional cross-device cloud backup key (ftdp_lh_...)
  unionId: DEFAULT_UNION_ID,
  selectedUnionIds: [DEFAULT_UNION_ID], // Checkbox multi-select of B2B Data Unions to support (empty = local-only)
  nodeUrl: DEFAULT_NODE_URL,
  customBlockedDomains: [],
  pausedUntilMs: 0,
};

function mergeAvailableUnions(liveUnions) {
  const byId = new Map();
  for (const u of DEFAULT_DATA_UNIONS) {
    byId.set(u.id, { ...u });
  }
  if (Array.isArray(liveUnions)) {
    for (const raw of liveUnions) {
      const id = String(raw?.id || raw?.unionId || "").trim();
      if (!id) continue;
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

const MIN_DWELL_SECONDS = 8;
const MAX_AUDIT_LOG = 35;

let activeSession = null;

function getBrowserApi() {
  return typeof browser !== "undefined" ? browser : chrome;
}

function generateAnonymousNodeId() {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `node_${hex}`;
}

async function getState() {
  const api = getBrowserApi();
  const data = await api.storage.local.get([
    "settings",
    "auditLog",
    "localCounts",
    "localSessions",
    "pendingIntentBatch",
    "cachedNetworkHealth",
    "cachedDataUnions",
  ]);
  const storedSettings = data.settings || {};
  const merged = { ...DEFAULT_SETTINGS, ...storedSettings };
  // Seamless migration for existing users who had single `unionId` before checkbox multi-select
  if (!Array.isArray(storedSettings.selectedUnionIds)) {
    merged.selectedUnionIds = [merged.unionId || DEFAULT_UNION_ID];
  }
  if (!merged.nodeId || !/^node_[a-f0-9]{12,48}$/i.test(merged.nodeId)) {
    merged.nodeId = generateAnonymousNodeId();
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
    availableUnions: mergeAvailableUnions(data.cachedDataUnions),
  };
}

async function appendAuditEntry(entry, counterField) {
  const api = getBrowserApi();
  const { auditLog, localCounts } = await getState();
  const nextLog = [
    { id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, ts: Date.now(), ...entry },
    ...auditLog,
  ].slice(0, MAX_AUDIT_LOG);
  const nextCounts = { ...localCounts };
  if (counterField) nextCounts[counterField] = (nextCounts[counterField] || 0) + 1;
  await api.storage.local.set({ auditLog: nextLog, localCounts: nextCounts });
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

/**
 * Flushes locally aggregated zero-PII intent counts to Railway in ONE compact batch
 * every 15 minutes (offloads 10x–20x HTTP traffic from central servers!).
 */
async function flushEdgeIntentBatch() {
  const api = getBrowserApi();
  const { settings, pendingIntentBatch, localCounts } = await getState();
  const entries = Object.values(pendingIntentBatch);
  if (entries.length === 0) return { ok: true, skipped: true };

  const unionIds = Array.isArray(settings.selectedUnionIds)
    ? settings.selectedUnionIds.filter((id) => typeof id === "string" && id.trim()).slice(0, 12)
    : [];

  // Local-only mode: user unchecked all Data Unions, so clear pending buffer and upload 0 bytes
  if (unionIds.length === 0) {
    await api.storage.local.set({ pendingIntentBatch: {} });
    return { ok: true, skipped: true, localOnly: true };
  }

  const nodeBase = (settings.nodeUrl || DEFAULT_NODE_URL).replace(/\/+$/, "");
  const items = entries.slice(0, 30);
  try {
    const batchCommitment = await sha256HexWebCrypto(
      JSON.stringify({ nodeId: settings.nodeId, unionIds, items })
    );
    const res = await fetch(`${nodeBase}/v1/passport/batch-signals`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        nodeId: settings.nodeId,
        unionId: unionIds[0],
        unionIds,
        batchCommitment,
        consentGranted: true,
        piiFields: 0,
        extensionVersion: EXTENSION_VERSION,
        items,
      }),
    });
    if (res.ok) {
      const json = await res.json();
      await api.storage.local.set({
        pendingIntentBatch: {},
        localCounts: {
          ...localCounts,
          sent: (localCounts.sent || 0) + (json.totalSignalsRolledUp || entries.length),
        },
      });
      await appendAuditEntry({
        kind: "sent",
        summary: `Synced ${json.acceptedBuckets || entries.length} anonymous intent group(s) to ${unionIds.length} Data Union${unionIds.length === 1 ? "" : "s"} (0 B PII)`,
      });
      return { ok: true, rolledUp: json.totalSignalsRolledUp };
    }
  } catch {
    // Keep buffered locally and retry on next alarm
  }
  return { ok: false };
}

/**
 * Pure B2B RISC Zero + Groth16 Light Node verification (runs every 10 minutes on user CPU).
 */
async function runLightNodeWitnessCycle(manual = false) {
  const { settings } = await getState();
  if (!manual && !settings.lightNodeEnabled) return { ok: false, skipped: true };

  const nodeBase = (settings.nodeUrl || DEFAULT_NODE_URL).replace(/\/+$/, "");
  const t0 = Date.now();

  try {
    // Prefer edge-cached CDN witness bundle first so 100k Light Nodes offload Railway origin traffic
    let bundleRes = await fetch(CDN_WITNESS_BUNDLE_URL).catch(() => null);
    if (!bundleRes || !bundleRes.ok) {
      bundleRes = await fetch(`${nodeBase}/v1/passport/witness-bundle`);
    }
    if (!bundleRes.ok) {
      return { ok: false, error: `Could not reach network (HTTP ${bundleRes.status})` };
    }
    const bundle = await bundleRes.json();
    if (Array.isArray(bundle.unions) && bundle.unions.length > 0) {
      await getBrowserApi().storage.local.set({ cachedDataUnions: bundle.unions });
    }
    const verified = await verifyWitnessBundle(bundle);
    if (!verified.valid) {
      await appendAuditEntry({
        kind: "blocked",
        summary: `Safety Check Alert: ${verified.reason}`,
      });
      return { ok: false, error: verified.reason };
    }

    const latencyMs = Math.max(1, Date.now() - t0);
    const attestRes = await fetch(`${nodeBase}/v1/passport/attest`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        nodeId: settings.nodeId,
        verifiedNetworkDigest: verified.verifiedNetworkDigest,
        unionsVerified: verified.unionsVerified,
        zeroPiiVerified: true,
        schemaIntegrityVerified: true,
        latencyMs,
        extensionVersion: EXTENSION_VERSION,
      }),
    });

    const attestJson = await attestRes.json();
    const api = getBrowserApi();

    if (attestRes.status === 429) {
      try {
        const netRes = await fetch(`${nodeBase}/v1/passport/network`);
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
    await appendAuditEntry(
      {
        kind: "witness",
        summary: `Verified ${attestJson.unionsVerified} Data Unions are zero-PII & untampered`,
      },
      "attested"
    );
    return { ok: true, attestation: attestJson };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Network error" };
  }
}

/**
 * Optional encrypted cloud mirror if the user pasted a Sync Key in Settings.
 */
async function syncOptionalCloudSession(settings, entry) {
  const syncKey = (settings.livingHistorySyncKey || "").trim();
  if (!syncKey || !syncKey.startsWith("ftdp_lh_")) return;
  const nowSec = entry.visitedAt || Math.floor(Date.now() / 1000);
  const sessionId = `lh_${Math.floor(nowSec / 7200)}`;
  const nodeBase = (settings.nodeUrl || DEFAULT_NODE_URL).replace(/\/+$/, "");

  try {
    await fetch(`${nodeBase}/v1/living-history/sessions`, {
      method: "POST",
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

/**
 * Automatically saves non-sensitive browsing tabs to local Living History + buffers
 * anonymous zero-PII intent rollups locally (zero manual Sync button needed!).
 */
async function recordCompletedTabVisit(tab, dwellSeconds) {
  if (!tab || !tab.url) return;
  const api = getBrowserApi();
  const { settings, localSessions, pendingIntentBatch, localCounts } = await getState();
  if (!settings.enabled || (settings.pausedUntilMs && Date.now() < settings.pausedUntilMs)) {
    await syncIdleBadge(settings);
    return;
  }

  const firewall = evaluateUrlFirewall(tab.url, {
    incognito: Boolean(tab.incognito),
    customBlockedDomains: settings.customBlockedDomains,
  });

  if (!firewall.allowed) {
    await updateBadge("shield");
    if (firewall.category !== "Browser Internal" && firewall.category !== "Empty Tab") {
      await appendAuditEntry(
        {
          kind: "blocked",
          summary: `Privacy Shield protected ${firewall.category} · 0 bytes saved`,
        },
        "blocked"
      );
    }
    return;
  }

  await updateBadge("on");
  if (dwellSeconds < MIN_DWELL_SECONDS) return;

  const built = buildZeroPiiPassportSignal({
    rawUrl: tab.url,
    rawTitle: tab.title || "",
    incognito: Boolean(tab.incognito),
    customBlockedDomains: settings.customBlockedDomains,
    dwellSeconds,
    nodeId: settings.nodeId,
    unionId: settings.unionId,
  });

  const nowSec = Math.floor(Date.now() / 1000);
  const host = firewall.cleanHost.replace(/^www\./, "");
  const pathClean = (firewall.cleanPathname || "/").slice(0, 140);
  const topic = built.emit ? built.payload.topic : "general-web";
  const intentChannel = built.emit ? built.intentChannel : "web";
  const intentStage = built.emit ? built.intentStage : "open-web";

  // 1. Auto-save locally right on user's device (zero server DB cost!)
  const visitRecord = {
    host,
    pathClean,
    titleClean: (tab.title || host).slice(0, 120),
    topic,
    intentChannel,
    intentStage,
    dwellSeconds: Math.max(MIN_DWELL_SECONDS, Math.floor(dwellSeconds)),
    visitedAt: nowSec,
  };
  const nextSessions = upsertLocalSessionEntry(localSessions, visitRecord);

  // 2. Buffer anonymous zero-PII intent rollup locally for 15m edge batching
  const nextBatch = { ...pendingIntentBatch };
  if (built.emit) {
    const key = `${intentChannel}:${intentStage}:${topic}`;
    const prev = nextBatch[key];
    nextBatch[key] = {
      topic,
      intentChannel,
      intentStage,
      count: (prev?.count || 0) + 1,
    };
  }

  await api.storage.local.set({
    localSessions: nextSessions,
    pendingIntentBatch: nextBatch,
    localCounts: {
      ...localCounts,
      sessionsSaved: nextSessions.length,
    },
  });

  // 3. Optional encrypted cloud backup if user linked a Sync Key in Settings
  void syncOptionalCloudSession(settings, visitRecord);

  // Flush edge batch early if 5+ unique intent buckets accumulated
  if (Object.keys(nextBatch).length >= 5) {
    void flushEdgeIntentBatch();
  }
}

async function flushCurrentTabSession() {
  if (!activeSession) return;
  const session = activeSession;
  activeSession = null;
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
    await updateBadge("shield");
    return;
  }

  await updateBadge("on");
  activeSession = {
    tabId: tab.id,
    startedAtMs: Date.now(),
    tabSnapshot: {
      url: tab.url,
      title: tab.title || "",
      incognito: Boolean(tab.incognito),
    },
  };
}

const browserApi = getBrowserApi();

browserApi.runtime.onInstalled.addListener(async () => {
  const { settings } = await getState();
  await syncIdleBadge(settings);
  browserApi.alarms.create("lh-tab-heartbeat", { periodInMinutes: 1 });
  browserApi.alarms.create("lh-light-node", { periodInMinutes: 10 });
  browserApi.alarms.create("lh-edge-batch", { periodInMinutes: 15 });
  if (settings.lightNodeEnabled) {
    void runLightNodeWitnessCycle(false);
  }
});

browserApi.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === "lh-light-node") {
    await runLightNodeWitnessCycle(false);
    return;
  }
  if (alarm.name === "lh-edge-batch") {
    await flushEdgeIntentBatch();
    return;
  }
  if (alarm.name === "lh-tab-heartbeat" && activeSession) {
    const dwell = Math.floor((Date.now() - activeSession.startedAtMs) / 1000);
    if (dwell >= 25) {
      await recordCompletedTabVisit(activeSession.tabSnapshot, dwell);
      activeSession.startedAtMs = Date.now();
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
  if (changeInfo.status === "complete" && tab.active) {
    await trackActiveTab(tab);
  }
});

browserApi.windows.onFocusChanged.addListener(async (windowId) => {
  if (windowId === browserApi.windows.WINDOW_ID_NONE) {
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
    const api = getBrowserApi();

    if (msg?.type === "CHECK_PAGE_ALLOWED") {
      const tab = sender?.tab;
      const { settings } = await getState();
      if (!tab?.url || !settings.enabled || (settings.pausedUntilMs && Date.now() < settings.pausedUntilMs)) {
        sendResponse({ allowed: false });
        return;
      }
      const firewall = evaluateUrlFirewall(tab.url, {
        incognito: Boolean(tab.incognito),
        customBlockedDomains: settings.customBlockedDomains,
      });
      sendResponse({ allowed: Boolean(firewall.allowed) });
      return;
    }

    if (msg?.type === "PAGE_INTENT_EVENT") {
      const tab = sender?.tab;
      const normalized = normalizeContentIntentEvent(msg);
      if (!tab?.url || !normalized) {
        sendResponse({ ok: false });
        return;
      }
      const { settings, localSessions, pendingIntentBatch, localCounts } = await getState();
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

      const built = buildZeroPiiPassportSignal({
        rawUrl: tab.url,
        rawTitle: tab.title || "",
        incognito: Boolean(tab.incognito),
        customBlockedDomains: settings.customBlockedDomains,
        dwellSeconds: Math.max(MIN_DWELL_SECONDS, normalized.activeReadSeconds || 15),
        nodeId: settings.nodeId,
        unionId: settings.unionId,
      });

      const nowSec = Math.floor(Date.now() / 1000);
      const host = firewall.cleanHost.replace(/^www\./, "");
      const pathClean = (firewall.cleanPathname || "/").slice(0, 140);
      const topic = built.emit ? built.payload.topic : "general-web";

      // Ensure session exists locally and attach the engagement badge (e.g. "📖 75% read", "🛒 Cart intent")
      let nextSessions = upsertLocalSessionEntry(localSessions, {
        host,
        pathClean,
        titleClean: (tab.title || host).slice(0, 120),
        topic,
        intentChannel: normalized.intentChannel,
        intentStage: normalized.intentStage,
        dwellSeconds: Math.max(MIN_DWELL_SECONDS, normalized.activeReadSeconds || 15),
        visitedAt: nowSec,
      });
      nextSessions = attachSessionEngagement(nextSessions, {
        badge: normalized.badge,
        scrollDepthPct: normalized.scrollDepthPct,
        visitedAt: nowSec,
      });

      // Buffer zero-PII coarse engagement milestone into 15-minute edge rollup batch
      const nextBatch = { ...pendingIntentBatch };
      if (built.emit) {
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
          ...localCounts,
          sessionsSaved: nextSessions.length,
        },
      });
      sendResponse({ ok: true, stage: normalized.intentStage });
      return;
    }

    if (msg?.type === "GET_FULL_STATE") {
      const state = await getState();
      sendResponse({ ok: true, ...state });
      return;
    }

    if (msg?.type === "SET_ENABLED") {
      const { settings } = await getState();
      const next = { ...settings, enabled: Boolean(msg.enabled), pausedUntilMs: 0 };
      await api.storage.local.set({ settings: next });
      await syncIdleBadge(next);
      if (next.enabled) {
        const tabs = await api.tabs.query({ active: true, currentWindow: true });
        if (tabs?.[0]) await trackActiveTab(tabs[0]);
      } else {
        activeSession = null;
      }
      sendResponse({ ok: true, settings: next });
      return;
    }

    if (msg?.type === "SET_LIGHT_NODE") {
      const { settings } = await getState();
      const next = { ...settings, lightNodeEnabled: Boolean(msg.lightNodeEnabled) };
      await api.storage.local.set({ settings: next });
      if (next.lightNodeEnabled) {
        api.alarms.create("lh-light-node", { periodInMinutes: 10 });
        void runLightNodeWitnessCycle(false);
      }
      sendResponse({ ok: true, settings: next });
      return;
    }

    if (msg?.type === "RUN_WITNESS_NOW") {
      const result = await runLightNodeWitnessCycle(true);
      sendResponse(result);
      return;
    }

    if (msg?.type === "SAVE_SETTINGS") {
      const { settings } = await getState();
      const syncKey =
        typeof msg.livingHistorySyncKey === "string"
          ? msg.livingHistorySyncKey.trim()
          : settings.livingHistorySyncKey || "";
      if (syncKey && !syncKey.startsWith("ftdp_lh_")) {
        sendResponse({ ok: false, error: 'Sync Key must start with "ftdp_lh_".' });
        return;
      }
      const nextSelectedUnionIds = Array.isArray(msg.selectedUnionIds)
        ? Array.from(
            new Set(
              msg.selectedUnionIds
                .filter((id) => typeof id === "string" && id.trim().length > 0)
                .map((id) => id.trim())
            )
          ).slice(0, 12)
        : settings.selectedUnionIds;
      const next = {
        ...settings,
        livingHistorySyncKey: syncKey,
        selectedUnionIds: nextSelectedUnionIds,
        unionId:
          typeof msg.unionId === "string" && msg.unionId.trim()
            ? msg.unionId.trim()
            : nextSelectedUnionIds[0] || settings.unionId,
        customBlockedDomains: Array.isArray(msg.customBlockedDomains)
          ? msg.customBlockedDomains
          : settings.customBlockedDomains,
      };
      await api.storage.local.set({ settings: next });
      sendResponse({ ok: true, settings: next });
      return;
    }

    if (msg?.type === "DELETE_LOCAL_SESSION") {
      const { localSessions } = await getState();
      const next = localSessions.filter((s) => s.sessionId !== msg.sessionId);
      await api.storage.local.set({ localSessions: next });
      sendResponse({ ok: true, localSessions: next });
      return;
    }

    if (msg?.type === "CLEAR_LOCAL_SESSIONS") {
      await api.storage.local.set({ localSessions: [] });
      sendResponse({ ok: true });
      return;
    }

    if (msg?.type === "REOPEN_SESSION_TABS") {
      const urls = Array.isArray(msg.urls) ? msg.urls.slice(0, 10) : [];
      for (const u of urls) {
        if (typeof u === "string" && (u.startsWith("https://") || u.startsWith("http://"))) {
          await api.tabs.create({ url: u, active: false });
        }
      }
      sendResponse({ ok: true, opened: urls.length });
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
      const nodeBase = (settings.nodeUrl || DEFAULT_NODE_URL).replace(/\/+$/, "");
      try {
        const res = await fetch(`${nodeBase}/v1/living-history/local-chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            nodeId: settings.nodeId,
            message: question,
            scopeLabel,
            history: Array.isArray(msg.history) ? msg.history.slice(-6) : [],
            sessions: selected,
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

    if (msg?.type === "REFRESH_NETWORK") {
      const { settings, cachedNetworkHealth, availableUnions } = await getState();
      const nodeBase = (settings.nodeUrl || DEFAULT_NODE_URL).replace(/\/+$/, "");
      let networkHealth = cachedNetworkHealth;
      let nextAvailableUnions = availableUnions;
      try {
        const [netRes, bundleRes] = await Promise.all([
          fetch(`${nodeBase}/v1/passport/network`).catch(() => null),
          fetch(CDN_WITNESS_BUNDLE_URL).catch(() => fetch(`${nodeBase}/v1/passport/witness-bundle`).catch(() => null)),
        ]);
        if (netRes?.ok) {
          networkHealth = await netRes.json();
          await api.storage.local.set({ cachedNetworkHealth: networkHealth });
        }
        if (bundleRes?.ok) {
          const bundle = await bundleRes.json();
          if (Array.isArray(bundle.unions) && bundle.unions.length > 0) {
            await api.storage.local.set({ cachedDataUnions: bundle.unions });
            nextAvailableUnions = mergeAvailableUnions(bundle.unions);
          }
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

    sendResponse({ ok: false, error: "Unknown message type" });
  })();
  return true;
});
