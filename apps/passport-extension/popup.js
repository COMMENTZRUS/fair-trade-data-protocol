const api = typeof browser !== "undefined" ? browser : chrome;

const masterToggle = document.getElementById("masterToggle");
const statusDot = document.getElementById("statusDot");
const statusTitle = document.getElementById("statusTitle");
const tabInspectText = document.getElementById("tabInspectText");
const pauseBtn = document.getElementById("pauseBtn");
const statSignals = document.getElementById("statSignals");
const statShares = document.getElementById("statShares");
const statUsdc = document.getElementById("statUsdc");
const walletInput = document.getElementById("walletInput");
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
    row.className = `audit-item ${item.kind === "blocked" ? "blocked" : "sent"}`;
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

function renderStats(stats, localCounts) {
  const signals = stats?.signalsContributed ?? localCounts?.sent ?? 0;
  const shares = stats?.shareUnits ?? signals * 100;
  const usdc = stats?.estimatedClaimableUsdc ?? 0;
  statSignals.textContent = String(signals);
  statShares.textContent = String(shares);
  statUsdc.textContent = `$${Number(usdc).toFixed(2)}`;
  blockedCount.textContent = String(localCounts?.blocked ?? 0);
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
    statusTitle.textContent = `Firewall Shield · ${res.category}`;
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
  const data = await api.storage.local.get(["settings", "auditLog", "localCounts", "cachedStats"]);
  currentSettings = { ...currentSettings, ...(data.settings || {}) };
  walletInput.value = currentSettings.payoutWallet || "";
  if (currentSettings.unionId) unionSelect.value = currentSettings.unionId;
  renderBlockedChips(currentSettings.customBlockedDomains || []);
  renderAuditLog(data.auditLog || []);
  renderStats(data.cachedStats, data.localCounts);
  await refreshActiveTabInspect();

  if (currentSettings.payoutWallet) {
    const statsRes = await api.runtime.sendMessage({ type: "REFRESH_STATS" });
    if (statsRes?.stats) {
      renderStats(statsRes.stats, data.localCounts);
    }
  }
}

masterToggle.addEventListener("change", async () => {
  const res = await api.runtime.sendMessage({ type: "SET_ENABLED", enabled: masterToggle.checked });
  if (res?.ok) {
    currentSettings = res.settings;
    await refreshActiveTabInspect();
  }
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
  showFeedback("Saved! Direct USDC payouts linked to your wallet.");
  const statsRes = await api.runtime.sendMessage({ type: "REFRESH_STATS" });
  const local = await api.storage.local.get(["localCounts"]);
  renderStats(statsRes?.stats, local.localCounts);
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
    showFeedback(`Added ${raw} to local firewall blocklist.`);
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
