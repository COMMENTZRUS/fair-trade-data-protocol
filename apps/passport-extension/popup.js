import { DEFAULT_DATA_UNIONS } from "./src/firewall.js";
import { filterLocalSessions, findLookingBackSession, formatSessionMarkdown } from "./src/sessionStore.js";

const api = typeof browser !== "undefined" ? browser : chrome;

// Full-screen inner extension tab mode (`popup.html?full=1`)
if (new URLSearchParams(window.location.search).get("full") === "1") {
  document.body.classList.add("full-view");
}

// Elements
const headerDot = document.getElementById("headerDot");
const headerStatusText = document.getElementById("headerStatusText");
const masterToggle = document.getElementById("masterToggle");
const expandBtn = document.getElementById("expandBtn");
const tabButtons = Array.from(document.querySelectorAll(".tab-btn"));
const panels = {
  history: document.getElementById("panel-history"),
  chat: document.getElementById("panel-chat"),
  settings: document.getElementById("panel-settings"),
};

// History Tab
const historySearch = document.getElementById("historySearch");
const timePills = Array.from(document.querySelectorAll(".time-pill"));
const lookingBackSlot = document.getElementById("lookingBackSlot");
const sessionListEl = document.getElementById("sessionList");
const footerStats = document.getElementById("footerStats");

// Chat Tab
const chatScopeLabel = document.getElementById("chatScopeLabel");
const resetScopeBtn = document.getElementById("resetScopeBtn");
const chatMessagesEl = document.getElementById("chatMessages");
const promptChipsEl = document.getElementById("promptChips");
const chatForm = document.getElementById("chatForm");
const chatInput = document.getElementById("chatInput");
const chatSendBtn = document.getElementById("chatSendBtn");

// Settings Tab
const settingsToast = document.getElementById("settingsToast");
const blockDomainInput = document.getElementById("blockDomainInput");
const addBlockBtn = document.getElementById("addBlockBtn");
const blockedChips = document.getElementById("blockedChips");
const lightNodeToggle = document.getElementById("lightNodeToggle");
const verifiedUnionsText = document.getElementById("verifiedUnionsText");
const networkNodesText = document.getElementById("networkNodesText");
const verifyNowBtn = document.getElementById("verifyNowBtn");
const unionChecklistEl = document.getElementById("unionChecklist");
const unionCountPillEl = document.getElementById("unionCountPill");
const selectAllUnionsBtn = document.getElementById("selectAllUnionsBtn");
const clearUnionsBtn = document.getElementById("clearUnionsBtn");
const syncKeyInput = document.getElementById("syncKeyInput");
const saveSyncKeyBtn = document.getElementById("saveSyncKeyBtn");
const blockedCountEl = document.getElementById("blockedCount");
const auditListEl = document.getElementById("auditList");
const exportHistoryBtn = document.getElementById("exportHistoryBtn");
const clearHistoryBtn = document.getElementById("clearHistoryBtn");

// Local UI State
let appState = {
  settings: {
    enabled: true,
    lightNodeEnabled: true,
    livingHistorySyncKey: "",
    unionId: "ftdp-panorama-behavioral-ad-union",
    selectedUnionIds: ["ftdp-panorama-behavioral-ad-union"],
    customBlockedDomains: [],
  },
  availableUnions: DEFAULT_DATA_UNIONS,
  localSessions: [],
  auditLog: [],
  localCounts: { blocked: 0, attested: 0, sent: 0 },
  cachedNetworkHealth: null,
};
let activePreset = "all";
let expandedSessionId = null;
let focusedSessionId = "";
let chatSending = false;
let chatHistory = [
  {
    role: "assistant",
    content:
      "Hi! Ask me anything about your browsing history — like \"What was I researching 6 months ago?\" or tap 💬 Chat on any session to dive into just that session.",
  },
];

function switchTab(name) {
  for (const btn of tabButtons) {
    btn.classList.toggle("active", btn.dataset.tab === name);
  }
  for (const [key, el] of Object.entries(panels)) {
    el.classList.toggle("active", key === name);
  }
  if (name === "chat") {
    renderChat();
    setTimeout(() => chatInput?.focus(), 40);
  }
}

for (const btn of tabButtons) {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
}

expandBtn?.addEventListener("click", () => {
  const url = api.runtime.getURL("popup.html?full=1");
  api.tabs.create({ url });
});

function showToast(text, isError = false) {
  settingsToast.hidden = false;
  settingsToast.textContent = text;
  settingsToast.className = isError ? "toast error" : "toast";
  setTimeout(() => {
    settingsToast.hidden = true;
  }, 4500);
}

function channelEmoji(ch) {
  if (ch === "ecommerce") return "🛒";
  if (ch === "search") return "🔍";
  if (ch === "video") return "🎬";
  if (ch === "news") return "📰";
  return "🌐";
}

function friendlyDate(unixSec) {
  try {
    const d = new Date(unixSec * 1000);
    const now = new Date();
    const diffDays = Math.floor((now.getTime() - d.getTime()) / 86400000);
    if (diffDays === 0) {
      return `Today · ${d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
    }
    if (diffDays === 1) return "Yesterday";
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: d.getFullYear() !== now.getFullYear() ? "numeric" : undefined });
  } catch {
    return "";
  }
}

function renderHeader() {
  const on = Boolean(appState.settings.enabled);
  masterToggle.checked = on;
  headerDot.className = on ? "live-dot on" : "live-dot";
  headerStatusText.textContent = on
    ? "Auto-saving privately on your device"
    : "Paused · Nothing is being saved";
  const count = appState.localSessions.length;
  footerStats.textContent = `${count} session${count === 1 ? "" : "s"} saved`;
}

function renderLookingBack() {
  if (!lookingBackSlot) return;
  if (historySearch.value.trim() || activePreset !== "all") {
    lookingBackSlot.hidden = true;
    lookingBackSlot.innerHTML = "";
    return;
  }
  const found = findLookingBackSession(appState.localSessions);
  if (!found) {
    lookingBackSlot.hidden = true;
    lookingBackSlot.innerHTML = "";
    return;
  }
  const { session, agoLabel } = found;
  const pageCount = (session.entries || []).length;
  lookingBackSlot.hidden = false;
  lookingBackSlot.innerHTML = `
    <div class="looking-back-card">
      <div class="looking-back-eyebrow">🕰️ Looking Back · ${escapeHtml(agoLabel)}</div>
      <div class="looking-back-title">${channelEmoji(session.primaryChannel)} ${escapeHtml(session.title)}</div>
      <div class="looking-back-sub">${escapeHtml(friendlyDate(session.startedAt))} · ${pageCount} page${pageCount === 1 ? "" : "s"} — pick up where you left off?</div>
      <div class="session-actions">
        <button type="button" class="btn-chat-session" id="lbChatBtn">💬 Chat About This</button>
        <button type="button" class="btn-soft" id="lbReopenBtn">↗ Reopen Tabs</button>
      </div>
    </div>
  `;
  document.getElementById("lbChatBtn")?.addEventListener("click", () => {
    focusedSessionId = session.sessionId;
    chatHistory = [
      {
        role: "assistant",
        content: `Looking back at "${session.title}" (${agoLabel}, ${pageCount} page${pageCount === 1 ? "" : "s"}). Ask me what you were exploring or thinking about then!`,
      },
    ];
    switchTab("chat");
  });
  document.getElementById("lbReopenBtn")?.addEventListener("click", async () => {
    const urls = (session.entries || []).map((e) => e.cleanUrl).filter(Boolean);
    await api.runtime.sendMessage({ type: "REOPEN_SESSION_TABS", urls });
  });
}

function renderSessions() {
  renderLookingBack();
  const filtered = filterLocalSessions(appState.localSessions, {
    q: historySearch.value,
    preset: activePreset,
  });

  sessionListEl.innerHTML = "";

  if (filtered.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.innerHTML =
      appState.localSessions.length === 0
        ? `<strong>Your Living History starts automatically</strong>Browse the web normally — your non-sensitive tabs group into clean sessions right here on your device. Banking, medical, email &amp; login pages are always skipped.`
        : `<strong>No matching sessions</strong>Try clearing your search or tapping <b>All</b> to see every saved session.`;
    sessionListEl.appendChild(empty);
    return;
  }

  for (const s of filtered.slice(0, 40)) {
    const card = document.createElement("div");
    card.className = "session-card";
    const isExpanded = expandedSessionId === s.sessionId;
    const mins = Math.max(1, Math.round((s.totalDwellSeconds || 60) / 60));
    const pageCount = (s.entries || []).length;

    const badgesHtml =
      Array.isArray(s.highlights) && s.highlights.length > 0
        ? `<div class="session-badges">${s.highlights
            .slice(0, 4)
            .map((h) => `<span class="intent-badge">${escapeHtml(h)}</span>`)
            .join("")}</div>`
        : "";
    const top = document.createElement("div");
    top.className = "session-top";
    top.innerHTML = `
      <div>
        <div class="session-title">${channelEmoji(s.primaryChannel)} ${escapeHtml(s.title || "Browsing Session")}</div>
        <div class="session-meta">${escapeHtml(friendlyDate(s.startedAt))} · ${pageCount} page${pageCount === 1 ? "" : "s"} · ${mins}m</div>
        ${badgesHtml}
      </div>
    `;
    card.appendChild(top);

    const actions = document.createElement("div");
    actions.className = "session-actions";

    const chatBtn = document.createElement("button");
    chatBtn.type = "button";
    chatBtn.className = "btn-chat-session";
    chatBtn.textContent = "💬 Chat";
    chatBtn.addEventListener("click", () => {
      focusedSessionId = s.sessionId;
      chatHistory = [
        {
          role: "assistant",
          content: `Loaded your session "${s.title}" (${friendlyDate(s.startedAt)}, ${pageCount} page${pageCount === 1 ? "" : "s"}). What would you like to remember or explore from it?`,
        },
      ];
      switchTab("chat");
    });
    actions.appendChild(chatBtn);

    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = "btn-soft";
    toggleBtn.textContent = isExpanded ? "Hide Links" : `Links (${pageCount})`;
    toggleBtn.addEventListener("click", () => {
      expandedSessionId = isExpanded ? null : s.sessionId;
      renderSessions();
    });
    actions.appendChild(toggleBtn);

    if (pageCount > 0) {
      const reopenBtn = document.createElement("button");
      reopenBtn.type = "button";
      reopenBtn.className = "btn-soft";
      reopenBtn.textContent = "↗ Reopen";
      reopenBtn.title = "Reopen all clean pages from this session";
      reopenBtn.addEventListener("click", async () => {
        const urls = (s.entries || []).map((e) => e.cleanUrl).filter(Boolean);
        await api.runtime.sendMessage({ type: "REOPEN_SESSION_TABS", urls });
      });
      actions.appendChild(reopenBtn);
    }

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "btn-soft";
    copyBtn.textContent = "📋 Copy";
    copyBtn.title = "Copy clean Markdown to paste into Claude, ChatGPT, or Cursor";
    copyBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(formatSessionMarkdown(s));
        copyBtn.textContent = "✓ Copied";
        setTimeout(() => {
          copyBtn.textContent = "📋 Copy";
        }, 1600);
      } catch {
        copyBtn.textContent = "Copy";
      }
    });
    actions.appendChild(copyBtn);

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn-danger-soft";
    delBtn.textContent = "×";
    delBtn.title = "Delete this session";
    delBtn.addEventListener("click", async () => {
      const res = await api.runtime.sendMessage({ type: "DELETE_LOCAL_SESSION", sessionId: s.sessionId });
      if (res?.ok) {
        appState.localSessions = res.localSessions;
        if (focusedSessionId === s.sessionId) focusedSessionId = "";
        renderHeader();
        renderSessions();
      }
    });
    actions.appendChild(delBtn);
    card.appendChild(actions);

    if (isExpanded && pageCount > 0) {
      const pagesWrap = document.createElement("div");
      pagesWrap.className = "session-pages";
      for (const entry of s.entries.slice(0, 12)) {
        const a = document.createElement("a");
        a.className = "page-link";
        a.href = entry.cleanUrl;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.innerHTML = `
          <span>
            ${escapeHtml(entry.titleClean || entry.host)}
            <span class="page-host">${escapeHtml(entry.host)}</span>
          </span>
          <span style="color:#8cb2c6;flex-shrink:0">${Math.max(1, Math.round((entry.dwellSeconds || 30) / 60))}m</span>
        `;
        pagesWrap.appendChild(a);
      }
      card.appendChild(pagesWrap);
    }

    sessionListEl.appendChild(card);
  }
}

function renderChat() {
  const focused = focusedSessionId
    ? appState.localSessions.find((s) => s.sessionId === focusedSessionId)
    : null;

  if (focused) {
    chatScopeLabel.innerHTML = `📌 Session: <strong>${escapeHtml(focused.title)}</strong>`;
    resetScopeBtn.hidden = false;
  } else {
    chatScopeLabel.innerHTML = `✨ Chatting with: <strong>All Your History</strong>`;
    resetScopeBtn.hidden = true;
  }

  chatMessagesEl.innerHTML = "";
  for (const m of chatHistory) {
    const div = document.createElement("div");
    div.className = `bubble ${m.role === "user" ? "user" : "ai"}`;
    if (m.meta) {
      const meta = document.createElement("div");
      meta.className = "bubble-meta";
      meta.textContent = m.meta;
      div.appendChild(meta);
    }
    const body = document.createElement("div");
    body.textContent = m.content;
    div.appendChild(body);
    chatMessagesEl.appendChild(div);
  }
  if (chatSending) {
    const thinking = document.createElement("div");
    thinking.className = "bubble ai";
    thinking.textContent = "Looking through your memories...";
    chatMessagesEl.appendChild(thinking);
  }
  chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;

  const prompts = focused
    ? ["Summarize this session", "What were the main ideas here?", "What should I explore next?"]
    : [
        "What was I doing 6 months ago?",
        "How has my research evolved over time?",
        "What was I shopping for recently?",
      ];

  promptChipsEl.innerHTML = "";
  for (const p of prompts) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "prompt-chip";
    chip.textContent = p;
    chip.addEventListener("click", () => void sendChatMessage(p));
    promptChipsEl.appendChild(chip);
  }
}

async function sendChatMessage(overrideText) {
  const text = String(overrideText ?? chatInput.value).trim();
  if (!text || chatSending) return;

  const prevHistory = chatHistory.slice(-6).map((m) => ({ role: m.role, content: m.content }));
  chatHistory.push({ role: "user", content: text });
  if (!overrideText) chatInput.value = "";
  chatSending = true;
  chatSendBtn.disabled = true;
  renderChat();

  const res = await api.runtime.sendMessage({
    type: "CHAT_WITH_HISTORY",
    message: text,
    focusedSessionId,
    history: prevHistory,
  });

  chatSending = false;
  chatSendBtn.disabled = false;

  if (!res?.ok) {
    chatHistory.push({
      role: "assistant",
      content: res?.error || "Could not reach the AI assistant right now. Please try again in a moment.",
    });
  } else {
    chatHistory.push({
      role: "assistant",
      content: res.data.reply,
      meta: res.data.timeWindowLabel ? `${res.data.timeWindowLabel} · Private & Ephemeral` : undefined,
    });
  }
  renderChat();
}

function getSelectedUnionIds() {
  if (Array.isArray(appState.settings.selectedUnionIds)) {
    return appState.settings.selectedUnionIds;
  }
  return appState.settings.unionId ? [appState.settings.unionId] : [];
}

async function saveSelectedUnionIds(nextIds) {
  const res = await api.runtime.sendMessage({
    type: "SAVE_SETTINGS",
    selectedUnionIds: nextIds,
  });
  if (res?.ok) {
    appState.settings = res.settings;
    renderSettings();
    showToast(
      nextIds.length === 0
        ? "Local-only mode: 0 Data Unions joined"
        : `Joined ${nextIds.length} zero-PII Data Union${nextIds.length === 1 ? "" : "s"}`
    );
  }
}

function renderSettings() {
  lightNodeToggle.checked = Boolean(appState.settings.lightNodeEnabled);
  syncKeyInput.value = appState.settings.livingHistorySyncKey || "";

  // Render Data Unions Checkbox List
  const unions = Array.isArray(appState.availableUnions) && appState.availableUnions.length > 0
    ? appState.availableUnions
    : DEFAULT_DATA_UNIONS;
  const selectedSet = new Set(getSelectedUnionIds());

  if (unionCountPillEl) {
    unionCountPillEl.textContent =
      selectedSet.size === 0 ? "Local only" : `${selectedSet.size} joined`;
  }
  if (unionChecklistEl) {
    unionChecklistEl.innerHTML = "";
    for (const u of unions) {
      const checked = selectedSet.has(u.id);
      const label = document.createElement("label");
      label.className = `union-check-item${checked ? " checked" : ""}`;

      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = checked;
      cb.value = u.id;
      cb.addEventListener("change", () => {
        const nextSet = new Set(getSelectedUnionIds());
        if (cb.checked) nextSet.add(u.id);
        else nextSet.delete(u.id);
        void saveSelectedUnionIds(Array.from(nextSet));
      });

      const textWrap = document.createElement("div");
      textWrap.className = "union-check-text";
      textWrap.innerHTML = `
        <span class="union-check-name">${escapeHtml(u.name || u.id)}</span>
        <span class="union-check-desc">${escapeHtml(u.summary || "Verified zero-PII B2B Data Union")}</span>
      `;

      label.appendChild(cb);
      label.appendChild(textWrap);
      unionChecklistEl.appendChild(label);
    }
  }

  const net = appState.cachedNetworkHealth;
  if (net) {
    const g16 = net.groth16VerifiedUnions ?? net.totalVerifiedUnions ?? 10;
    const tot = net.totalVerifiedUnions ?? 10;
    verifiedUnionsText.textContent = `${g16}/${tot}`;
    networkNodesText.textContent = String(net.activeLightNodes ?? 0);
  }

  blockedChips.innerHTML = "";
  for (const domain of appState.settings.customBlockedDomains || []) {
    const chip = document.createElement("span");
    chip.className = "chip";
    chip.textContent = domain;
    const rm = document.createElement("button");
    rm.type = "button";
    rm.textContent = "×";
    rm.addEventListener("click", async () => {
      const next = (appState.settings.customBlockedDomains || []).filter((d) => d !== domain);
      const res = await api.runtime.sendMessage({ type: "SAVE_SETTINGS", customBlockedDomains: next });
      if (res?.ok) {
        appState.settings = res.settings;
        renderSettings();
      }
    });
    chip.appendChild(rm);
    blockedChips.appendChild(chip);
  }

  blockedCountEl.textContent = String(appState.localCounts?.blocked ?? 0);
  auditListEl.innerHTML = "";
  if (!appState.auditLog || appState.auditLog.length === 0) {
    auditListEl.innerHTML = `<div class="setting-desc">No recent shield or verification activity yet.</div>`;
  } else {
    for (const item of appState.auditLog.slice(0, 15)) {
      const row = document.createElement("div");
      row.className = `log-item ${item.kind || ""}`;
      const time = new Date(item.ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
      row.innerHTML = `<span>${escapeHtml(item.summary || "")}</span><span style="color:#7ea3b8;flex-shrink:0">${time}</span>`;
      auditListEl.appendChild(row);
    }
  }
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Event Listeners
masterToggle.addEventListener("change", async () => {
  const res = await api.runtime.sendMessage({ type: "SET_ENABLED", enabled: masterToggle.checked });
  if (res?.ok) {
    appState.settings = res.settings;
    renderHeader();
  }
});

historySearch.addEventListener("input", () => renderSessions());

for (const pill of timePills) {
  pill.addEventListener("click", () => {
    activePreset = pill.dataset.preset || "all";
    for (const p of timePills) p.classList.toggle("active", p === pill);
    renderSessions();
  });
}

resetScopeBtn.addEventListener("click", () => {
  focusedSessionId = "";
  chatHistory = [
    {
      role: "assistant",
      content: "Switched back to all your Living History sessions. What would you like to ask?",
    },
  ];
  renderChat();
});

chatForm.addEventListener("submit", (e) => {
  e.preventDefault();
  void sendChatMessage();
});

addBlockBtn.addEventListener("click", async () => {
  const raw = blockDomainInput.value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "");
  if (!raw || !raw.includes(".")) {
    showToast("Enter a domain like company.com", true);
    return;
  }
  const next = Array.from(new Set([...(appState.settings.customBlockedDomains || []), raw]));
  const res = await api.runtime.sendMessage({ type: "SAVE_SETTINGS", customBlockedDomains: next });
  if (res?.ok) {
    appState.settings = res.settings;
    blockDomainInput.value = "";
    renderSettings();
    showToast(`Now ignoring ${raw}`);
  }
});

lightNodeToggle.addEventListener("change", async () => {
  const res = await api.runtime.sendMessage({
    type: "SET_LIGHT_NODE",
    lightNodeEnabled: lightNodeToggle.checked,
  });
  if (res?.ok) {
    appState.settings = res.settings;
    showToast(lightNodeToggle.checked ? "Community Light Node active" : "Community Light Node paused");
  }
});

verifyNowBtn.addEventListener("click", async () => {
  verifyNowBtn.disabled = true;
  verifyNowBtn.textContent = "Checking...";
  const res = await api.runtime.sendMessage({ type: "RUN_WITNESS_NOW" });
  verifyNowBtn.disabled = false;
  verifyNowBtn.textContent = "Check Now";
  if (!res?.ok) {
    showToast(res?.error || "Checked recently", !res?.cooldown);
    return;
  }
  showToast(`Verified ${res.attestation.unionsVerified} Data Unions (0-PII)!`);
  await loadAll();
});

selectAllUnionsBtn?.addEventListener("click", () => {
  const unions = Array.isArray(appState.availableUnions) && appState.availableUnions.length > 0
    ? appState.availableUnions
    : DEFAULT_DATA_UNIONS;
  void saveSelectedUnionIds(unions.map((u) => u.id));
});

clearUnionsBtn?.addEventListener("click", () => {
  void saveSelectedUnionIds([]);
});

saveSyncKeyBtn.addEventListener("click", async () => {
  const res = await api.runtime.sendMessage({
    type: "SAVE_SETTINGS",
    livingHistorySyncKey: syncKeyInput.value.trim(),
  });
  if (!res?.ok) {
    showToast(res?.error || "Invalid Sync Key", true);
    return;
  }
  appState.settings = res.settings;
  showToast(appState.settings.livingHistorySyncKey ? "Cloud backup linked!" : "Cloud backup unlinked");
});

exportHistoryBtn.addEventListener("click", () => {
  const blob = new Blob([JSON.stringify(appState.localSessions, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `living-history-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

clearHistoryBtn.addEventListener("click", async () => {
  await api.runtime.sendMessage({ type: "CLEAR_LOCAL_SESSIONS" });
  appState.localSessions = [];
  focusedSessionId = "";
  renderHeader();
  renderSessions();
  showToast("Cleared all local Living History sessions");
});

async function loadAll() {
  const res = await api.runtime.sendMessage({ type: "GET_FULL_STATE" });
  if (res?.ok) {
    appState = { ...appState, ...res };
    renderHeader();
    renderSessions();
    renderChat();
    renderSettings();
  }
  const netRes = await api.runtime.sendMessage({ type: "REFRESH_NETWORK" });
  if (netRes?.ok) {
    if (netRes.networkHealth) appState.cachedNetworkHealth = netRes.networkHealth;
    if (Array.isArray(netRes.availableUnions) && netRes.availableUnions.length > 0) {
      appState.availableUnions = netRes.availableUnions;
    }
    renderSettings();
  }
}

void loadAll();
