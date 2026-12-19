import {
  buildZeroPiiPassportSignal,
  DEFAULT_NODE_URL,
  DEFAULT_UNION_ID,
  evaluateUrlFirewall,
  EXTENSION_VERSION,
} from "./firewall.js";
import { verifyWitnessBundle } from "./lightNode.js";

const DEFAULT_SETTINGS = {
  enabled: false, // Strictly opt-in: browsing session capture & intent signals start OFF until flipped ON
  lightNodeEnabled: true, // 1-click Pure B2B RISC Zero Light Node (zero wallet setup required)
  nodeId: "", // Anonymous random local node_<hex> (no wallet or personal identity)
  livingHistorySyncKey: "", // Optional personal ftdp_lh_... key from fairtradedata.org/?view=living-history
  unionId: DEFAULT_UNION_ID,
  nodeUrl: DEFAULT_NODE_URL,
  customBlockedDomains: [],
  pausedUntilMs: 0,
};

const MIN_DWELL_SECONDS = 10;
const TOPIC_COOLDOWN_MS = 5 * 60 * 1000;
const MAX_AUDIT_LOG = 40;

let activeSession = null;
const recentTopics = new Map();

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

async function getSettings() {
  const api = getBrowserApi();
  const data = await api.storage.local.get([
    "settings",
    "auditLog",
    "localCounts",
    "cachedStats",
    "cachedNetworkHealth",
  ]);
  const merged = { ...DEFAULT_SETTINGS, ...(data.settings || {}) };
  if (!merged.nodeId || !/^node_[a-f0-9]{12,48}$/i.test(merged.nodeId)) {
    merged.nodeId = generateAnonymousNodeId();
    await api.storage.local.set({ settings: merged });
  }
  return {
    settings: merged,
    auditLog: Array.isArray(data.auditLog) ? data.auditLog : [],
    localCounts: data.localCounts || { sent: 0, blocked: 0, queryStripped: 0, attested: 0, sessionsSaved: 0 },
    cachedStats: data.cachedStats || null,
    cachedNetworkHealth: data.cachedNetworkHealth || null,
  };
}

async function appendAuditEntry(entry, counterField) {
  const api = getBrowserApi();
  const { auditLog, localCounts } = await getSettings();
  const nextLog = [
    { id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, ts: Date.now(), ...entry },
    ...auditLog,
  ].slice(0, MAX_AUDIT_LOG);
  const nextCounts = { ...localCounts };
  if (counterField) nextCounts[counterField] = (nextCounts[counterField] || 0) + 1;
  await api.storage.local.set({ auditLog: nextLog, localCounts: nextCounts });
}

async function updateBadge(state, text = "") {
  const api = getBrowserApi();
  if (!api.action) return;
  try {
    if (state === "off") {
      await api.action.setBadgeText({ text: "OFF" });
      await api.action.setBadgeBackgroundColor({ color: "#475569" });
    } else if (state === "shield") {
      await api.action.setBadgeText({ text: "SHLD" });
      await api.action.setBadgeBackgroundColor({ color: "#0284c7" });
    } else if (state === "node") {
      await api.action.setBadgeText({ text: "NODE" });
      await api.action.setBadgeBackgroundColor({ color: "#d97706" });
    } else if (state === "on") {
      await api.action.setBadgeText({ text: text || "ON" });
      await api.action.setBadgeBackgroundColor({ color: "#059669" });
    }
  } catch {
    // ignore unsupported badge environments
  }
}

async function syncIdleBadge(settings) {
  const isPaused = settings.pausedUntilMs && Date.now() < settings.pausedUntilMs;
  if (settings.enabled && !isPaused) {
    await updateBadge("on");
  } else if (settings.lightNodeEnabled) {
    await updateBadge("node");
  } else {
    await updateBadge("off");
  }
}

function deriveLocaleRegion() {
  try {
    const lang = (navigator.language || "").trim();
    const parts = lang.replace("_", "-").split("-");
    if (parts.length >= 2 && /^[A-Za-z]{2}$/.test(parts[1])) {
      return parts[1].toUpperCase();
    }
  } catch {
    // ignore
  }
  return "";
}

/**
 * Pure B2B RISC Zero + Groth16 Browser Light Verification Node witnessing cycle.
 * Zero wallet required: uses anonymous `nodeId`, verifies all Data Unions locally via WebCrypto SHA-256,
 * and posts a community integrity attestation to `/v1/passport/attest` (100% of USDC stays in B2B publisher pool).
 */
async function runLightNodeWitnessCycle(manual = false) {
  const { settings } = await getSettings();
  if (!manual && !settings.lightNodeEnabled) return { ok: false, skipped: true };

  const nodeBase = (settings.nodeUrl || DEFAULT_NODE_URL).replace(/\/+$/, "");
  const t0 = Date.now();

  try {
    const bundleRes = await fetch(`${nodeBase}/v1/passport/witness-bundle`);
    if (!bundleRes.ok) {
      return { ok: false, error: `Witness bundle fetch failed (HTTP ${bundleRes.status})` };
    }
    const bundle = await bundleRes.json();
    const verified = await verifyWitnessBundle(bundle);
    if (!verified.valid) {
      await appendAuditEntry({
        kind: "blocked",
        summary: `Light Node Alert: ${verified.reason}`,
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
          const net = await netRes.json();
          await api.storage.local.set({ cachedNetworkHealth: net });
        }
      } catch {
        // ignore
      }
      return { ok: false, cooldown: true, error: attestJson.message || "Recently attested (10m window)." };
    }

    if (!attestRes.ok) {
      return { ok: false, error: attestJson.message || attestJson.error || `HTTP ${attestRes.status}` };
    }

    await api.storage.local.set({
      ...(attestJson.stats ? { cachedStats: attestJson.stats } : {}),
      ...(attestJson.networkHealth ? { cachedNetworkHealth: attestJson.networkHealth } : {}),
    });

    const zkTag =
      verified.groth16Count > 0
        ? `RISC Zero + Groth16 verified ${verified.groth16Count}/${attestJson.unionsVerified} Data Unions`
        : `RISC Zero Light Node verified ${attestJson.unionsVerified} Data Unions`;
    await appendAuditEntry(
      {
        kind: "witness",
        summary: `${zkTag} (0-PII · B2B Pool)`,
      },
      "attested"
    );

    return { ok: true, attestation: attestJson };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Network error during witnessing" };
  }
}

/**
 * Syncs a non-sensitive browsing visit (keeping clean URL `https://host/path` + Swash-style intent tags)
 * to the user's private AES-256-GCM encrypted Living History Vault.
 */
async function syncLivingHistoryEntry(settings, tab, meta, dwellSeconds) {
  const syncKey = (settings.livingHistorySyncKey || "").trim();
  if (!syncKey || !syncKey.startsWith("ftdp_lh_") || !tab?.url) return false;

  let host = "";
  let pathClean = "/";
  try {
    const parsed = new URL(tab.url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    pathClean = (parsed.pathname || "/").slice(0, 140);
  } catch {
    return false;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const sessionBucket = Math.floor(nowSec / 7200);
  const sessionId = `lh_${sessionBucket}`;
  const nodeBase = (settings.nodeUrl || DEFAULT_NODE_URL).replace(/\/+$/, "");

  try {
    const res = await fetch(`${nodeBase}/v1/living-history/sessions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-living-history-key": syncKey,
      },
      body: JSON.stringify({
        sessionId,
        startedAt: Math.max(1, nowSec - Math.max(10, dwellSeconds)),
        endedAt: nowSec,
        lightNodeVerified: Boolean(settings.lightNodeEnabled),
        source: "extension",
        entries: [
          {
            host,
            pathClean,
            titleClean: (tab.title || host).slice(0, 140),
            topic: meta.topic || "general-web",
            ...(meta.intentChannel ? { intentChannel: meta.intentChannel } : {}),
            ...(meta.intentStage ? { intentStage: meta.intentStage } : {}),
            dwellSeconds: Math.max(10, Math.floor(dwellSeconds)),
            visitedAt: nowSec,
          },
        ],
      }),
    });
    if (res.ok) {
      const chLabel = meta.intentChannel && meta.intentChannel !== "web" ? `${meta.intentChannel}: ` : "";
      await appendAuditEntry(
        {
          kind: "witness",
          summary: `Saved ${chLabel}"${meta.topic}" URL to private Living History Vault`,
        },
        "sessionsSaved"
      );
      return true;
    }
  } catch {
    // Silent retry on next visit
  }
  return false;
}

async function evaluateAndMaybeEmitTab(tab, dwellSeconds) {
  if (!tab || !tab.url) return;
  const { settings, localCounts } = await getSettings();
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
          category: firewall.category,
          summary: `Blocked (${firewall.category}) · 0 bytes read`,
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
    deviceClass: "desktop",
    region: deriveLocaleRegion(),
  });

  if (!built.emit) {
    // Even if page isn't in a B2B topic cohort, still save clean URL to private Living History if linked
    void syncLivingHistoryEntry(
      settings,
      tab,
      { topic: "general-web", intentChannel: "web", intentStage: "open-web" },
      dwellSeconds
    );
    return;
  }

  // Save clean URL + Swash-style intent tags to user's private encrypted Living History Vault
  void syncLivingHistoryEntry(
    settings,
    tab,
    {
      topic: built.payload.topic,
      intentChannel: built.intentChannel,
      intentStage: built.intentStage,
    },
    dwellSeconds
  );

  const dedupKey = `${built.intentChannel}:${built.payload.topic}`;
  const lastSent = recentTopics.get(dedupKey) || 0;
  if (Date.now() - lastSent < TOPIC_COOLDOWN_MS) return;

  recentTopics.set(dedupKey, Date.now());

  try {
    const nodeBase = (settings.nodeUrl || DEFAULT_NODE_URL).replace(/\/+$/, "");
    const res = await fetch(`${nodeBase}/v1/passport/signals`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(built.payload),
    });

    if (res.ok) {
      const json = await res.json();
      const api = getBrowserApi();
      const nextCounts = {
        ...localCounts,
        sent: (localCounts.sent || 0) + 1,
        queryStripped: (localCounts.queryStripped || 0) + (built.hadQueryParamsStripped ? 1 : 0),
      };
      await api.storage.local.set({
        localCounts: nextCounts,
        ...(json.stats ? { cachedStats: json.stats } : {}),
      });
      const ch = built.intentChannel !== "web" ? `[${built.intentChannel}] ` : "";
      await appendAuditEntry({
        kind: "sent",
        topic: built.payload.topic,
        dwellBucket: built.payload.dwellBucket,
        summary: `Sent ${ch}"${built.payload.topic}" (${built.intentStage}) · piiFields: 0`,
      });
    }
  } catch {
    // Silent retry next session
  }
}

async function flushCurrentSession() {
  if (!activeSession) return;
  const session = activeSession;
  activeSession = null;
  const dwellSeconds = Math.floor((Date.now() - session.startedAtMs) / 1000);
  if (dwellSeconds < MIN_DWELL_SECONDS) return;
  await evaluateAndMaybeEmitTab(session.tabSnapshot, dwellSeconds);
}

async function trackActiveTab(tab) {
  await flushCurrentSession();
  if (!tab || !tab.url) return;
  const { settings } = await getSettings();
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
          category: firewall.category,
          summary: `Shield active: ${firewall.category} auto-ignored`,
        },
        "blocked"
      );
    }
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
  const { settings } = await getSettings();
  await syncIdleBadge(settings);
  browserApi.alarms.create("ftdp-passport-heartbeat", { periodInMinutes: 1 });
  browserApi.alarms.create("ftdp-passport-light-node", { periodInMinutes: 10 });
  if (settings.lightNodeEnabled) {
    void runLightNodeWitnessCycle(false);
  }
});

browserApi.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === "ftdp-passport-light-node") {
    await runLightNodeWitnessCycle(false);
    return;
  }
  if (alarm.name === "ftdp-passport-heartbeat" && activeSession) {
    const dwell = Math.floor((Date.now() - activeSession.startedAtMs) / 1000);
    if (dwell >= 30) {
      await evaluateAndMaybeEmitTab(activeSession.tabSnapshot, dwell);
      activeSession.startedAtMs = Date.now();
    }
  }
});

browserApi.tabs.onActivated.addListener(async ({ tabId }) => {
  try {
    const tab = await browserApi.tabs.get(tabId);
    await trackActiveTab(tab);
  } catch {
    // Tab may have closed
  }
});

browserApi.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.status === "complete" && tab.active) {
    await trackActiveTab(tab);
  }
});

browserApi.windows.onFocusChanged.addListener(async (windowId) => {
  if (windowId === browserApi.windows.WINDOW_ID_NONE) {
    await flushCurrentSession();
    return;
  }
  try {
    const tabs = await browserApi.tabs.query({ active: true, windowId });
    if (tabs?.[0]) await trackActiveTab(tabs[0]);
  } catch {
    // ignore
  }
});

browserApi.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    const api = getBrowserApi();
    if (msg?.type === "SET_ENABLED") {
      const { settings } = await getSettings();
      const enabled = Boolean(msg.enabled);
      const next = { ...settings, enabled, pausedUntilMs: 0 };
      await api.storage.local.set({ settings: next });
      await syncIdleBadge(next);
      if (enabled) {
        const tabs = await api.tabs.query({ active: true, currentWindow: true });
        if (tabs?.[0]) await trackActiveTab(tabs[0]);
      } else {
        activeSession = null;
      }
      sendResponse({ ok: true, settings: next });
      return;
    }

    if (msg?.type === "SET_LIGHT_NODE") {
      const { settings } = await getSettings();
      const lightNodeEnabled = Boolean(msg.lightNodeEnabled);
      const next = { ...settings, lightNodeEnabled };
      await api.storage.local.set({ settings: next });
      await syncIdleBadge(next);
      if (lightNodeEnabled) {
        api.alarms.create("ftdp-passport-light-node", { periodInMinutes: 10 });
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

    if (msg?.type === "PAUSE_ONE_HOUR") {
      const { settings } = await getSettings();
      const next = { ...settings, pausedUntilMs: Date.now() + 60 * 60 * 1000 };
      await api.storage.local.set({ settings: next });
      await syncIdleBadge(next);
      activeSession = null;
      sendResponse({ ok: true, settings: next });
      return;
    }

    if (msg?.type === "SAVE_SETTINGS") {
      const { settings } = await getSettings();
      const syncKey =
        typeof msg.livingHistorySyncKey === "string"
          ? msg.livingHistorySyncKey.trim()
          : settings.livingHistorySyncKey || "";
      if (syncKey && !syncKey.startsWith("ftdp_lh_")) {
        sendResponse({ ok: false, error: 'Living History Sync Key must start with "ftdp_lh_".' });
        return;
      }
      const next = {
        ...settings,
        livingHistorySyncKey: syncKey,
        unionId: typeof msg.unionId === "string" && msg.unionId.trim() ? msg.unionId.trim() : settings.unionId,
        customBlockedDomains: Array.isArray(msg.customBlockedDomains)
          ? msg.customBlockedDomains
          : settings.customBlockedDomains,
      };
      await api.storage.local.set({ settings: next });
      sendResponse({ ok: true, settings: next });
      return;
    }

    if (msg?.type === "INSPECT_ACTIVE_TAB") {
      const { settings } = await getSettings();
      const tabs = await api.tabs.query({ active: true, currentWindow: true });
      const tab = tabs?.[0];
      if (!tab || !tab.url) {
        sendResponse({ ok: true, status: "empty", reason: "No active web page" });
        return;
      }
      const preview = buildZeroPiiPassportSignal({
        rawUrl: tab.url,
        rawTitle: tab.title || "",
        incognito: Boolean(tab.incognito),
        customBlockedDomains: settings.customBlockedDomains,
        dwellSeconds: 35,
        nodeId: settings.nodeId,
        unionId: settings.unionId,
      });
      sendResponse({
        ok: true,
        blocked: preview.blocked,
        category: preview.category || null,
        reason: preview.reason || null,
        topic: preview.emit ? preview.payload.topic : null,
        intentChannel: preview.emit ? preview.intentChannel : null,
        intentStage: preview.emit ? preview.intentStage : null,
        hadQueryParamsStripped: Boolean(preview.hadQueryParamsStripped),
      });
      return;
    }

    if (msg?.type === "SEND_TEST_SIGNAL") {
      const { settings } = await getSettings();
      if (!settings.enabled) {
        sendResponse({ ok: false, error: "Turn the Master Switch ON first to opt in." });
        return;
      }
      const tabs = await api.tabs.query({ active: true, currentWindow: true });
      const tab = tabs?.[0];
      const preview = buildZeroPiiPassportSignal({
        rawUrl: tab?.url || "https://www.amazon.com/dp/B09RUNNING1/running-shoes",
        rawTitle: tab?.title || "Trail Running Shoes Product Review",
        incognito: Boolean(tab?.incognito),
        customBlockedDomains: settings.customBlockedDomains,
        dwellSeconds: 45,
        nodeId: settings.nodeId,
        unionId: settings.unionId,
        region: deriveLocaleRegion(),
      });
      if (!preview.emit) {
        sendResponse({ ok: false, error: preview.reason || "Current tab is protected or unclassified." });
        return;
      }
      if (tab) {
        void syncLivingHistoryEntry(
          settings,
          tab,
          {
            topic: preview.payload.topic,
            intentChannel: preview.intentChannel,
            intentStage: preview.intentStage,
          },
          45
        );
      }
      const nodeBase = (settings.nodeUrl || DEFAULT_NODE_URL).replace(/\/+$/, "");
      const res = await fetch(`${nodeBase}/v1/passport/signals`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(preview.payload),
      });
      const json = await res.json();
      if (!res.ok) {
        sendResponse({ ok: false, error: json.message || json.error || `HTTP ${res.status}` });
        return;
      }
      await api.storage.local.set({ cachedStats: json.stats });
      const ch = preview.intentChannel !== "web" ? `[${preview.intentChannel}] ` : "";
      await appendAuditEntry(
        {
          kind: "sent",
          topic: preview.payload.topic,
          summary: `Sent ${ch}"${preview.payload.topic}" (${preview.intentStage}) · piiFields: 0`,
        },
        "sent"
      );
      sendResponse({ ok: true, signal: json });
      return;
    }

    if (msg?.type === "REFRESH_STATS") {
      const { settings, cachedStats, cachedNetworkHealth } = await getSettings();
      const nodeBase = (settings.nodeUrl || DEFAULT_NODE_URL).replace(/\/+$/, "");
      let stats = cachedStats;
      let networkHealth = cachedNetworkHealth;

      try {
        const netRes = await fetch(`${nodeBase}/v1/passport/network`);
        if (netRes.ok) {
          networkHealth = await netRes.json();
          await api.storage.local.set({ cachedNetworkHealth: networkHealth });
        }
      } catch {
        // ignore
      }

      if (settings.nodeId) {
        try {
          const res = await fetch(
            `${nodeBase}/v1/passport/stats?wallet=${encodeURIComponent(settings.nodeId)}`
          );
          if (res.ok) {
            stats = await res.json();
            await api.storage.local.set({ cachedStats: stats });
          }
        } catch {
          // ignore
        }
      }
      sendResponse({ ok: true, stats, networkHealth });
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
