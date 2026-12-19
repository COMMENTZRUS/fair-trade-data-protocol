const api = typeof browser !== "undefined" ? browser : chrome;

const masterToggle = document.getElementById("masterToggle");
const lightNodeToggle = document.getElementById("lightNodeToggle");
const nodeDot = document.getElementById("nodeDot");
const lightNodeStatusText = document.getElementById("lightNodeStatusText");
const nodeWitnessCount = document.getElementById("nodeWitnessCount");
const networkNodesCount = document.getElementById("networkNodesCount");
const verifyNowBtn = document.getElementById("verifyNowBtn");
const statusDot = document.getElementById("statusDot");
const statusTitle = document.getElementById("statusTitle");
const tabInspectText = document.getElementById("tabInspectText");
const pauseBtn = document.getElementById("pauseBtn");
const statSessions = document.getElementById("statSessions");
const statSignals = document.getElementById("statSignals");
const statWitnesses = document.getElementById("statWitnesses");
const syncKeyInput = document.getElementById("syncKeyInput");
const saveSyncKeyBtn = document.getElementById("saveSyncKeyBtn");
const syncKeyStatus = document.getElementById("syncKeyStatus");
const unionSelect = document.getElementById("unionSelect");
const saveUnionBtn = document.getElementById("saveUnionBtn");
const walletMsg = document.getElementById("walletMsg");
const blockDomainInput = document.getElementById("blockDomainInput");
const addBlockBtn = document.getElementById("addBlockBtn");
const blockedChips = document.getElementById("blockedChips");
const blockedCount = document.getElementById("blockedCount");
const auditList = document.getElementById("auditList");
const emitNowBtn = document.getElementById("emitNowBtn");
const clearLogBtn = document.getElementById("clearLogBtn");

let currentSettings = {
  enabled: false,
  lightNodeEnabled: true,
  nodeId: "",
  livingHistorySyncKey: "",
  unionId: "ftdp-panorama-behavioral-ad-union",
  customBlockedDomains: [],
  pausedUntilMs: 0,
};

function showFeedback(text, isError = false) {
  walletMsg.hidden = false;
  walletMsg.textContent = text;
  walletMsg.className = isError ? "feedback error" : "feedback";
}

function formatTime(ts) {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

function renderBlockedChips(domains) {
  blockedChips.innerHTML = "";
  for (const domain of domains) {
    const chip = document.createElement("span");
    chip.className = "chip";
    chip.textContent = domain;
    const rm = document.createElement("button");
    rm.type = "button";
    rm.textContent = "×";
    rm.title = `Remove ${domain}`;
    rm.addEventListener("click", async () => {
      const next = currentSettings.customBlockedDomains.filter((d) => d !== domain);
      const res = await api.runtime.sendMessage({ type: "SAVE_SETTINGS", customBlockedDomains: next });
      if (res?.ok) {
        currentSettings = res.settings;
        renderBlockedChips(currentSettings.customBlockedDomains);
        await refreshActiveTabInspect();
      }
    });
    chip.appendChild(rm);
    blockedChips.appendChild(chip);
  }
}

function renderAuditLog(entries) {
  auditList.innerHTML = "";
  if (!entries || entries.length === 0) {
    const empty = document.createElement("div");
    empty.className = "audit-empty";
    empty.textContent = "No events yet. Your browsing stays 100% local until you opt in.";
    auditList.appendChild(empty);
    return;
  }
  for (const item of entries.slice(0, 20)) {
    const row = document.createElement("div");
    row.className = `audit-item ${item.kind === "blocked" ? "blocked" : item.kind === "witness" ? "witness" : "sent"}`;
    const textSpan = document.createElement("span");
    textSpan.textContent = item.summary || "";
    const timeSpan = document.createElement("span");
    timeSpan.className = "audit-time";
    timeSpan.textContent = formatTime(item.ts);
    row.appendChild(textSpan);
    row.appendChild(timeSpan);
    auditList.appendChild(row);
  }
}

function renderStats(stats, localCounts, networkHealth) {
  const sessions = localCounts?.sessionsSaved ?? 0;
  const signals = stats?.signalsContributed ?? localCounts?.sent ?? 0;
  const witnesses = stats?.witnessAttestations ?? localCounts?.attested ?? 0;
  statSessions.textContent = String(sessions);
  statSignals.textContent = String(signals);
  statWitnesses.textContent = String(witnesses);
  blockedCount.textContent = String(localCounts?.blocked ?? 0);
  nodeWitnessCount.textContent = String(witnesses);
  networkNodesCount.textContent = String(networkHealth?.activeLightNodes ?? 0);

  const isNodeOn = Boolean(currentSettings.lightNodeEnabled);
  lightNodeToggle.checked = isNodeOn;
  nodeDot.className = isNodeOn ? "status-dot node" : "status-dot";
  if (isNodeOn) {
    const unions = networkHealth?.totalVerifiedUnions ?? 10;
    const groth16 = networkHealth?.groth16VerifiedUnions ?? unions;
    lightNodeStatusText.textContent = `RISC Zero + Groth16: auditing ${groth16}/${unions} Data Unions every 10m (100% B2B pool).`;
  } else {
    lightNodeStatusText.textContent =
      "Zero wallet required · Verify RISC Zero + Groth16 proofs every 10 min for verified publishers.";
  }
}

async function refreshActiveTabInspect() {
  const isPaused = currentSettings.pausedUntilMs && Date.now() < currentSettings.pausedUntilMs;
  const isOn = currentSettings.enabled && !isPaused;
  masterToggle.checked = isOn;
  pauseBtn.hidden = !isOn;

  if (!isOn) {
    statusDot.className = "status-dot";
    statusTitle.textContent = isPaused ? "Paused for 1 Hour" : "Paused (Opt-In Off)";
    tabInspectText.textContent =
      "Master switch is OFF. Zero browsing sessions or intent signals are recorded until you opt in.";
    return;
  }

  const res = await api.runtime.sendMessage({ type: "INSPECT_ACTIVE_TAB" });
  if (res?.blocked) {
    statusDot.className = "status-dot shield";
    statusTitle.textContent = `Privacy Shield · ${res.category}`;
    tabInspectText.textContent = `${res.reason}. Zero bytes leave your browser on this tab.`;
  } else if (res?.topic) {
    statusDot.className = "status-dot on";
    const channelBadge = res.intentChannel && res.intentChannel !== "web" ? `${res.intentChannel.toUpperCase()} · ` : "";
    statusTitle.textContent = `Active · ${channelBadge}Zero-PII Mode`;
    const stagePart = res.intentStage ? ` (${res.intentStage})` : "";
    tabInspectText.textContent = `Intent "${res.topic}"${stagePart} -> B2B Union (0 B PII) · clean URL kept privately in Living History.`;
  } else {
    statusDot.className = "status-dot on";
    statusTitle.textContent = "Active · Zero-PII Mode";
    tabInspectText.textContent = res?.reason || "Standing by for public open-web topic pages.";
  }
}

async function loadState() {
  const data = await api.storage.local.get([
    "settings",
    "auditLog",
    "localCounts",
    "cachedStats",
    "cachedNetworkHealth",
  ]);
  currentSettings = { ...currentSettings, ...(data.settings || {}) };
  if (syncKeyInput) syncKeyInput.value = currentSettings.livingHistorySyncKey || "";
  if (syncKeyStatus) {
    syncKeyStatus.textContent = currentSettings.livingHistorySyncKey
      ? "Vault linked (AES-256-GCM) · Clean URLs & intents auto-sync privately for AI chat."
      : "Get a Sync Key at fairtradedata.org to search & chat with past sessions.";
  }
  if (currentSettings.unionId) unionSelect.value = currentSettings.unionId;
  renderBlockedChips(currentSettings.customBlockedDomains || []);
  renderAuditLog(data.auditLog || []);
  renderStats(data.cachedStats, data.localCounts, data.cachedNetworkHealth);
  await refreshActiveTabInspect();

  const statsRes = await api.runtime.sendMessage({ type: "REFRESH_STATS" });
  if (statsRes?.ok) {
    renderStats(statsRes.stats, data.localCounts, statsRes.networkHealth);
  }
}

masterToggle.addEventListener("change", async () => {
  const res = await api.runtime.sendMessage({ type: "SET_ENABLED", enabled: masterToggle.checked });
  if (res?.ok) {
    currentSettings = res.settings;
    await refreshActiveTabInspect();
  }
});

lightNodeToggle.addEventListener("change", async () => {
  const res = await api.runtime.sendMessage({
    type: "SET_LIGHT_NODE",
    lightNodeEnabled: lightNodeToggle.checked,
  });
  if (res?.ok) {
    currentSettings = res.settings;
    showFeedback(
      currentSettings.lightNodeEnabled
        ? "RISC Zero Light Node ON! Verifying 10/10 Groth16 Data Unions every 10 min (zero wallet needed)."
        : "RISC Zero Light Node paused."
    );
    await loadState();
  }
});

verifyNowBtn.addEventListener("click", async () => {
  verifyNowBtn.disabled = true;
  verifyNowBtn.textContent = "Verifying...";
  const res = await api.runtime.sendMessage({ type: "RUN_WITNESS_NOW" });
  verifyNowBtn.disabled = false;
  verifyNowBtn.textContent = "Verify Now";
  if (!res?.ok) {
    showFeedback(res?.error || "Verification skipped", !res?.cooldown);
    return;
  }
  showFeedback(
    `Verified ${res.attestation.unionsVerified} Data Unions (RISC Zero + Groth16, 0-PII) for the B2B network!`
  );
  await loadState();
});

pauseBtn.addEventListener("click", async () => {
  const res = await api.runtime.sendMessage({ type: "PAUSE_ONE_HOUR" });
  if (res?.ok) {
    currentSettings = res.settings;
    await refreshActiveTabInspect();
  }
});

saveUnionBtn.addEventListener("click", async () => {
  const res = await api.runtime.sendMessage({
    type: "SAVE_SETTINGS",
    unionId: unionSelect.value,
  });
  if (!res?.ok) {
    showFeedback(res?.error || "Could not save Data Union selection", true);
    return;
  }
  currentSettings = res.settings;
  showFeedback("Saved! Anonymous intent signals now route to the selected B2B Data Union.");
});

saveSyncKeyBtn.addEventListener("click", async () => {
  const res = await api.runtime.sendMessage({
    type: "SAVE_SETTINGS",
    livingHistorySyncKey: syncKeyInput.value.trim(),
  });
  if (!res?.ok) {
    showFeedback(res?.error || "Could not link Living History Sync Key", true);
    return;
  }
  currentSettings = res.settings;
  syncKeyStatus.textContent = currentSettings.livingHistorySyncKey
    ? "Vault linked (AES-256-GCM) · Clean URLs & intents auto-sync privately for AI chat."
    : "Sync Key cleared. Sessions stay local until linked.";
  showFeedback(
    currentSettings.livingHistorySyncKey
      ? "Living History Vault linked! Clean URLs & sessions will sync privately for AI search & chat."
      : "Living History Sync Key cleared."
  );
});

addBlockBtn.addEventListener("click", async () => {
  const raw = blockDomainInput.value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "");
  if (!raw || !raw.includes(".")) {
    showFeedback("Enter a valid domain like example.com", true);
    return;
  }
  const next = Array.from(new Set([...(currentSettings.customBlockedDomains || []), raw]));
  const res = await api.runtime.sendMessage({ type: "SAVE_SETTINGS", customBlockedDomains: next });
  if (res?.ok) {
    currentSettings = res.settings;
    blockDomainInput.value = "";
    renderBlockedChips(currentSettings.customBlockedDomains);
    showFeedback(`Added ${raw} to local Privacy Shield blocklist.`);
    await refreshActiveTabInspect();
  }
});

emitNowBtn.addEventListener("click", async () => {
  emitNowBtn.disabled = true;
  const res = await api.runtime.sendMessage({ type: "SEND_TEST_SIGNAL" });
  emitNowBtn.disabled = false;
  if (!res?.ok) {
    showFeedback(res?.error || "Could not sync current tab", true);
    return;
  }
  showFeedback(`Synced zero-PII intent "${res.signal.topic}" to B2B Data Union (0 B PII).`);
  await loadState();
});

clearLogBtn.addEventListener("click", async () => {
  await api.runtime.sendMessage({ type: "CLEAR_LOG" });
  renderAuditLog([]);
});

void loadState();
