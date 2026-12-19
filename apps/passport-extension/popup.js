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
const statSignals = document.getElementById("statSignals");
const statShares = document.getElementById("statShares");
const statUsdc = document.getElementById("statUsdc");
const walletInput = document.getElementById("walletInput");
const syncKeyInput = document.getElementById("syncKeyInput");
const saveSyncKeyBtn = document.getElementById("saveSyncKeyBtn");
const syncKeyStatus = document.getElementById("syncKeyStatus");
const unionSelect = document.getElementById("unionSelect");
const saveWalletBtn = document.getElementById("saveWalletBtn");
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
  lightNodeEnabled: false,
  livingHistorySyncKey: "",
  payoutWallet: "",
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
  const signals = stats?.signalsContributed ?? localCounts?.sent ?? 0;
  const witnesses = stats?.witnessAttestations ?? localCounts?.attested ?? 0;
  const shares = stats?.shareUnits ?? signals * 100 + witnesses * 25;
  const usdc = stats?.estimatedClaimableUsdc ?? 0;
  statSignals.textContent = String(signals);
  statShares.textContent = String(shares);
  statUsdc.textContent = `$${Number(usdc).toFixed(2)}`;
  blockedCount.textContent = String(localCounts?.blocked ?? 0);
  nodeWitnessCount.textContent = String(witnesses);
  networkNodesCount.textContent = String(networkHealth?.activeLightNodes ?? 0);

  const isNodeOn = Boolean(currentSettings.lightNodeEnabled);
  lightNodeToggle.checked = isNodeOn;
  nodeDot.className = isNodeOn ? "status-dot node" : "status-dot";
  if (isNodeOn) {
    const unions = networkHealth?.totalVerifiedUnions ?? 10;
    lightNodeStatusText.textContent = `RISC Zero zkVM: witnessing ${unions} Data Unions every 10m (ReceiptClaim & piiFields=0).`;
  } else {
    lightNodeStatusText.textContent =
      "Verify RISC Zero ReceiptClaims, Merkle roots & zero-PII proofs every 10 min.";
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
      "Master switch is OFF. Zero browsing signals are classified or sent until you opt in.";
    return;
  }

  const res = await api.runtime.sendMessage({ type: "INSPECT_ACTIVE_TAB" });
  if (res?.blocked) {
    statusDot.className = "status-dot shield";
    statusTitle.textContent = `Privacy Shield · ${res.category}`;
    tabInspectText.textContent = `${res.reason}. Zero bytes leave your browser on this tab.`;
  } else if (res?.topic) {
    statusDot.className = "status-dot on";
    statusTitle.textContent = "Active · Zero-PII Mode";
    const strippedNote = res.hadQueryParamsStripped ? " (URL query stripped)" : "";
    tabInspectText.textContent = `Current tab maps to coarse topic "${res.topic}"${strippedNote} · 0 bytes PII.`;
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
  walletInput.value = currentSettings.payoutWallet || "";
  if (syncKeyInput) syncKeyInput.value = currentSettings.livingHistorySyncKey || "";
  if (syncKeyStatus) {
    syncKeyStatus.textContent = currentSettings.livingHistorySyncKey
      ? "Vault linked (AES-256-GCM) · Non-sensitive sessions auto-sync for AI search & chat."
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
        ? "Light Verification Node ON! Verifying Merkle roots every 10 min (+25 shares)."
        : "Light Verification Node paused."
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
    `Verified ${res.attestation.unionsVerified} Data Unions (Merkle & 0-PII) · +${res.attestation.bonusShareUnits} bonus shares!`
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

saveWalletBtn.addEventListener("click", async () => {
  const res = await api.runtime.sendMessage({
    type: "SAVE_SETTINGS",
    payoutWallet: walletInput.value.trim(),
    unionId: unionSelect.value,
  });
  if (!res?.ok) {
    showFeedback(res?.error || "Could not save settings", true);
    return;
  }
  currentSettings = res.settings;
  showFeedback("Saved! Direct USDC payouts & Light Node rewards linked to your wallet.");
  const statsRes = await api.runtime.sendMessage({ type: "REFRESH_STATS" });
  const local = await api.storage.local.get(["localCounts"]);
  renderStats(statsRes?.stats, local.localCounts, statsRes?.networkHealth);
});

if (saveSyncKeyBtn && syncKeyInput) {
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
    if (syncKeyStatus) {
      syncKeyStatus.textContent = currentSettings.livingHistorySyncKey
        ? "Vault linked (AES-256-GCM) · Non-sensitive sessions auto-sync for AI search & chat."
        : "Sync Key cleared. Sessions stay local until linked.";
    }
    showFeedback(
      currentSettings.livingHistorySyncKey
        ? "Living History Vault linked! Your safe sessions will sync for AI search & chat."
        : "Living History Sync Key cleared."
    );
  });
}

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
  showFeedback(`Synced coarse topic "${res.signal.topic}" (0 bytes PII).`);
  await loadState();
});

clearLogBtn.addEventListener("click", async () => {
  await api.runtime.sendMessage({ type: "CLEAR_LOG" });
  renderAuditLog([]);
});

void loadState();
