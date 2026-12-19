import {
  buildZeroPiiPassportSignal,
  DEFAULT_NODE_URL,
  DEFAULT_UNION_ID,
  detectPayoutRail,
  evaluateUrlFirewall,
  EXTENSION_VERSION,
} from "./firewall.js";
import { verifyWitnessBundle } from "./lightNode.js";

const DEFAULT_SETTINGS = {
  enabled: false, // Strictly opt-in: browsing signal sharing starts OFF until flipped ON
  lightNodeEnabled: false, // Browser Light Verification Node (witnesses Merkle roots & 0-PII every 10m for +25 bonus shares)
  payoutWallet: "",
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

async function getSettings() {
  const api = getBrowserApi();
  const data = await api.storage.local.get([
    "settings",
    "auditLog",
    "localCounts",
    "cachedStats",
    "cachedNetworkHealth",
  ]);
  return {
    settings: { ...DEFAULT_SETTINGS, ...(data.settings || {}) },
    auditLog: Array.isArray(data.auditLog) ? data.auditLog : [],
    localCounts: data.localCounts || { sent: 0, blocked: 0, queryStripped: 0, attested: 0 },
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
 * Executes one Browser Light Verification Node witnessing cycle:
 * Fetches `/v1/passport/witness-bundle`, verifies zero-PII + Consent Merkle Root SHA-256 digest locally,
 * and submits an integrity attestation to `/v1/passport/attest` for +25 bonus share units.
 */
async function runLightNodeWitnessCycle(manual = false) {
  const { settings } = await getSettings();
  if (!manual && !settings.lightNodeEnabled) return { ok: false, skipped: true };

  const rail = detectPayoutRail(settings.payoutWallet);
  if (!rail) {
    return { ok: false, error: "Save your Solana or Ethereum USDC wallet to run Light Node verification." };
  }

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
        payoutWallet: settings.payoutWallet.trim(),
        payoutRail: rail,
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
      // Still refresh public network health so popup stays current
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
        summary: `${zkTag} (0-PII) · +${attestJson.bonusShareUnits} shares`,
      },
      "attested"
    );

    return { ok: true, attestation: attestJson };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Network error during witnessing" };
  }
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
    payoutWallet: settings.payoutWallet,
    unionId: settings.unionId,
    deviceClass: "desktop",
    region: deriveLocaleRegion(),
  });

  if (!built.emit) return;

  const topic = built.payload.topic;
  const lastSent = recentTopics.get(topic) || 0;
  if (Date.now() - lastSent < TOPIC_COOLDOWN_MS) return;

  recentTopics.set(topic, Date.now());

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
      await appendAuditEntry({
        kind: "sent",
        topic,
        dwellBucket: built.payload.dwellBucket,
        summary: `Sent coarse topic "${topic}" (${built.payload.dwellBucket}) · piiFields: 0`,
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
    tabSnapshot: { id: tab.id, url: tab.url, title: tab.title || "", incognito: Boolean(tab.incognito) },
  };
}

const api = getBrowserApi();

api.runtime.onInstalled.addListener(async () => {
  const { settings } = await getSettings();
  await api.storage.local.set({ settings });
  await syncIdleBadge(settings);
  api.alarms.create("ftdp-passport-dwell-check", { periodInMinutes: 1 });
  api.alarms.create("ftdp-passport-light-node", { periodInMinutes: 10 });
});

api.tabs.onActivated.addListener(async (activeInfo) => {
  try {
    const tab = await api.tabs.get(activeInfo.tabId);
    await trackActiveTab(tab);
  } catch {
    // ignore
  }
});

api.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.status === "complete" && tab.active) {
    await trackActiveTab(tab);
  }
});

api.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === "ftdp-passport-dwell-check" && activeSession) {
    const dwellSeconds = Math.floor((Date.now() - activeSession.startedAtMs) / 1000);
    if (dwellSeconds >= MIN_DWELL_SECONDS) {
      await evaluateAndMaybeEmitTab(activeSession.tabSnapshot, dwellSeconds);
    }
  }
  if (alarm.name === "ftdp-passport-light-node") {
    await runLightNodeWitnessCycle(false);
  }
});

api.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    if (msg?.type === "SET_ENABLED") {
      const { settings } = await getSettings();
      const enabled = Boolean(msg.enabled);
      const next = { ...settings, enabled, pausedUntilMs: 0 };
      await api.storage.local.set({ settings: next });
      await syncIdleBadge(next);
      if (!enabled) activeSession = null;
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
        if (detectPayoutRail(next.payoutWallet)) {
          void runLightNodeWitnessCycle(false);
        }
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
      const wallet = typeof msg.payoutWallet === "string" ? msg.payoutWallet.trim() : settings.payoutWallet;
      if (wallet && !detectPayoutRail(wallet)) {
        sendResponse({ ok: false, error: "Enter a valid Solana or Ethereum USDC wallet address." });
        return;
      }
      const next = {
        ...settings,
        payoutWallet: wallet,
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
        payoutWallet: settings.payoutWallet || "3qNSXHbYWiqpG45e4wd9MR8nSp583iSbhrq78vWRh2Mi",
        unionId: settings.unionId,
      });
      sendResponse({
        ok: true,
        blocked: preview.blocked,
        category: preview.category || null,
        reason: preview.reason || null,
        topic: preview.emit ? preview.payload.topic : null,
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
      if (!detectPayoutRail(settings.payoutWallet)) {
        sendResponse({ ok: false, error: "Save your Solana or Ethereum USDC wallet first." });
        return;
      }
      const tabs = await api.tabs.query({ active: true, currentWindow: true });
      const tab = tabs?.[0];
      const preview = buildZeroPiiPassportSignal({
        rawUrl: tab?.url || "https://example.org/clean-energy/solar-storage",
        rawTitle: tab?.title || "Clean Energy Solar Grid Storage",
        incognito: Boolean(tab?.incognito),
        customBlockedDomains: settings.customBlockedDomains,
        dwellSeconds: 45,
        payoutWallet: settings.payoutWallet,
        unionId: settings.unionId,
        region: deriveLocaleRegion(),
      });
      if (!preview.emit) {
        sendResponse({ ok: false, error: preview.reason || "Current tab is protected or unclassified." });
        return;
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
      await appendAuditEntry(
        {
          kind: "sent",
          topic: preview.payload.topic,
          dwellBucket: preview.payload.dwellBucket,
          summary: `Sent coarse topic "${preview.payload.topic}" · piiFields: 0`,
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

      if (detectPayoutRail(settings.payoutWallet)) {
        try {
          const res = await fetch(
            `${nodeBase}/v1/passport/stats?wallet=${encodeURIComponent(settings.payoutWallet.trim())}`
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
  })();
  return true;
});
