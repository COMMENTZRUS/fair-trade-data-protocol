import { DEFAULT_DATA_UNIONS } from "./src/firewall.js";
import { buildSafeArweaveUrl, buildSafeSolscanTxUrl, validateCustomNodeUrl } from "./src/lightNode.js";
import { filterLocalSessions, findLookingBackSession, formatSessionMarkdown } from "./src/sessionStore.js";
import {
  CURATED_OPENROUTER_MODELS,
  DEFAULT_OPENROUTER_MODEL,
  formatModelShortLabel,
  isValidOpenRouterModelId,
  OPENROUTER_PERMISSION_PATTERN,
} from "./src/byoModel.js";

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
const chatScopeBar = document.getElementById("chatScopeBar");
const chatScopeLabel = document.getElementById("chatScopeLabel");
const resetScopeBtn = document.getElementById("resetScopeBtn");
const askThisPageBtn = document.getElementById("askThisPageBtn");
const pinSelectionBtn = document.getElementById("pinSelectionBtn");
const chatModelContextBadge = document.getElementById("chatModelContextBadge");
const chatModelQuickSelect = document.getElementById("chatModelQuickSelect");
const chatMessagesEl = document.getElementById("chatMessages");
const promptHelpBtn = document.getElementById("promptHelpBtn");
const promptPopoverEl = document.getElementById("promptPopover");
let promptMenuPinned = false;
let promptMenuCloseTimer = null;
const chatForm = document.getElementById("chatForm");
const chatInput = document.getElementById("chatInput");
const chatSendBtn = document.getElementById("chatSendBtn");

// Settings Tab
const settingsToast = document.getElementById("settingsToast");
const aiModelStatusPill = document.getElementById("aiModelStatusPill");
const aiOAuthDisconnectedBox = document.getElementById("aiOAuthDisconnectedBox");
const connectOpenRouterBtn = document.getElementById("connectOpenRouterBtn");
const aiOAuthConnectedBox = document.getElementById("aiOAuthConnectedBox");
const settingsModelSelect = document.getElementById("settingsModelSelect");
const customModelIdInput = document.getElementById("customModelIdInput");
const saveCustomModelBtn = document.getElementById("saveCustomModelBtn");
const openRouterKeyStatus = document.getElementById("openRouterKeyStatus");
const refreshModelsBtn = document.getElementById("refreshModelsBtn");
const disconnectOpenRouterBtn = document.getElementById("disconnectOpenRouterBtn");
const blockDomainInput = document.getElementById("blockDomainInput");
const addBlockBtn = document.getElementById("addBlockBtn");
const blockedChips = document.getElementById("blockedChips");
const lightNodeToggle = document.getElementById("lightNodeToggle");
const edgeDpToggle = document.getElementById("edgeDpToggle");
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
const zkLocalProofStatusEl = document.getElementById("zkLocalProofStatus");
const zkAnchorLinksEl = document.getElementById("zkAnchorLinks");
const customNodeUrlInput = document.getElementById("customNodeUrlInput");
const saveCustomNodeBtn = document.getElementById("saveCustomNodeBtn");
const resetCustomNodeBtn = document.getElementById("resetCustomNodeBtn");
const watchtowerUrlInput = document.getElementById("watchtowerUrlInput");
const addWatchtowerBtn = document.getElementById("addWatchtowerBtn");
const watchtowerChips = document.getElementById("watchtowerChips");
const forceRevokePubkeyInput = document.getElementById("forceRevokePubkeyInput");
const forceRevokeBtn = document.getElementById("forceRevokeBtn");
const forceRevokeOutputEl = document.getElementById("forceRevokeOutput");
const copyTasteGraphBtn = document.getElementById("copyTasteGraphBtn");
const traitTopicSelect = document.getElementById("traitTopicSelect");
const traitRegionInput = document.getElementById("traitRegionInput");
const generateTraitProofBtn = document.getElementById("generateTraitProofBtn");
const traitProofListEl = document.getElementById("traitProofList");
const vaultPassphraseInput = document.getElementById("vaultPassphraseInput");
const exportEncryptedVaultBtn = document.getElementById("exportEncryptedVaultBtn");
const importEncryptedVaultInput = document.getElementById("importEncryptedVaultInput");
const personalVaultModePill = document.getElementById("personalVaultModePill");
const captureSiteContentToggle = document.getElementById("captureSiteContentToggle");
const captureFormSubmitToggle = document.getElementById("captureFormSubmitToggle");
const personalVaultSealedHint = document.getElementById("personalVaultSealedHint");
const vaultLocationInput = document.getElementById("vaultLocationInput");
const vaultProfileKeyInput = document.getElementById("vaultProfileKeyInput");
const vaultProfileValInput = document.getElementById("vaultProfileValInput");
const vaultSaveProfileBtn = document.getElementById("vaultSaveProfileBtn");
const personalVaultCurrentPassphraseInput = document.getElementById("personalVaultCurrentPassphraseInput");
const personalVaultPassphraseInput = document.getElementById("personalVaultPassphraseInput");
const vaultSetPassphraseBtn = document.getElementById("vaultSetPassphraseBtn");
const vaultUnlockBtn = document.getElementById("vaultUnlockBtn");
const vaultFheSchemeSelect = document.getElementById("vaultFheSchemeSelect");
const vaultExportFheBtn = document.getElementById("vaultExportFheBtn");
const vaultClearBtn = document.getElementById("vaultClearBtn");
const personalVaultViewBox = document.getElementById("personalVaultViewBox");
const personalVaultSearchInput = document.getElementById("personalVaultSearchInput");
const personalVaultStatsText = document.getElementById("personalVaultStatsText");
const personalVaultEntriesListEl = document.getElementById("personalVaultEntriesList");
const byocGrantsSection = document.getElementById("byocGrantsSection");
const refreshGrantsBtn = document.getElementById("refreshGrantsBtn");
const grantAppNameInput = document.getElementById("grantAppNameInput");
const grantScopeSelect = document.getElementById("grantScopeSelect");
const createGrantBtn = document.getElementById("createGrantBtn");
const mintedGrantTokenBox = document.getElementById("mintedGrantTokenBox");
const contextGrantsListEl = document.getElementById("contextGrantsList");
const optInDepIdInput = document.getElementById("optInDepIdInput");
const optInIdentifierInput = document.getElementById("optInIdentifierInput");
const checkOptInsBtn = document.getElementById("checkOptInsBtn");
const savedOptInHashesRow = document.getElementById("savedOptInHashesRow");
const savedOptInHashesText = document.getElementById("savedOptInHashesText");
const clearOptInInboxBtn = document.getElementById("clearOptInInboxBtn");
const forgetOptInHashesBtn = document.getElementById("forgetOptInHashesBtn");
const optInResultsListEl = document.getElementById("optInResultsList");
const optInSummaryRow = document.getElementById("optInSummaryRow");
const optInSummaryText = document.getElementById("optInSummaryText");
const revokeAllOptInsBtn = document.getElementById("revokeAllOptInsBtn");
const offerBoxBtn = document.getElementById("offerBoxBtn");
const offerBoxBadge = document.getElementById("offerBoxBadge");
const offerBoxDrawer = document.getElementById("offerBoxDrawer");
const closeOfferBoxBtn = document.getElementById("closeOfferBoxBtn");
const offerBoxStatusHint = document.getElementById("offerBoxStatusHint");
const runHeMatchBtn = document.getElementById("runHeMatchBtn");
const offerBoxResultsListEl = document.getElementById("offerBoxResultsList");
const localMatchedOffersListEl = document.getElementById("localMatchedOffersList");
const blindDropsListEl = document.getElementById("blindDropsList");
const blindFollowCard = document.getElementById("blindFollowCard");
const blindFollowDomainEl = document.getElementById("blindFollowDomain");
const blindFollowSubEl = document.getElementById("blindFollowSub");
const toggleBlindFollowBtn = document.getElementById("toggleBlindFollowBtn");
const cohortPassListEl = document.getElementById("cohortPassList");
const offerBoxLookupDetails = document.getElementById("offerBoxLookupDetails");
const offerBoxDepIdInput = document.getElementById("offerBoxDepIdInput");
const offerBoxIdentifierInput = document.getElementById("offerBoxIdentifierInput");
const offerBoxCheckBtn = document.getElementById("offerBoxCheckBtn");
const openOptInSettingsBtn = document.getElementById("openOptInSettingsBtn");
const sitePadlockBadge = document.getElementById("sitePadlockBadge");
const defaultFooterBadge = document.getElementById("defaultFooterBadge");
const complianceOptInsDetails = document.getElementById("complianceOptInsDetails");

// Local UI State
let appState = {
  settings: {
    enabled: true,
    lightNodeEnabled: true,
    edgeDpEnabled: true,
    ephemeralNodeRotation: true,
    livingHistorySyncKey: "",
    livingHistorySyncKeyLinked: false,
    livingHistorySyncKeyPreview: "",
    aiProvider: "ftdp-default",
    openRouterModel: DEFAULT_OPENROUTER_MODEL,
    unionId: "ftdp-panorama-behavioral-ad-union",
    selectedUnionIds: DEFAULT_DATA_UNIONS.map((u) => u.id),
    customBlockedDomains: [],
    captureSiteContent: false,
    captureFormSubmit: false,
  },
  personalVaultStatus: {
    mode: "empty",
    locked: false,
    hasPassphrase: false,
    updatedAt: 0,
    sealedInboxCount: 0,
    captureSiteContent: false,
    captureFormSubmit: false,
  },
  aiAuth: {
    openRouterConnected: false,
    openRouterKeyPreview: "",
    openRouterConnectedAt: 0,
    lastOAuthError: "",
    lastOAuthConnectedAt: 0,
  },
  openRouterModels: CURATED_OPENROUTER_MODELS,
  availableUnions: DEFAULT_DATA_UNIONS,
  localSessions: [],
  auditLog: [],
  localCounts: { blocked: 0, attested: 0, sent: 0 },
  localTraitProofs: [],
  savedOptInSubjectHashes: [],
  localOptInReceipts: [],
  contextGrants: [],
  cachedNetworkHealth: null,
};
let currentOptInItems = [];
let currentOfferBoxOffers = [];
let unlockedPersonalVault = null;
let optInChecked = false;
let offerBoxLastError = "";
let activePreset = "all";
let expandedSessionId = null;
let focusedSessionId = "";
let focusedPageContext = null;
let chatSending = false;
let chatHistory = [
  {
    role: "assistant",
    content:
      "Hi! Your Living History sidebar stays open as you browse. Ask me anything about your history — like \"What does my browser history say about me?\" or \"What was I researching 6 months ago?\" — or tap 💬 Chat on any session to dive into just that session.",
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
    const isTouch = typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
    if (!isTouch) {
      setTimeout(() => chatInput?.focus(), 40);
    }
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
  headerStatusText.textContent = on ? "Auto-saving" : "Paused";
  const count = appState.localSessions.length;
  footerStats.textContent = `${count} session${count === 1 ? "" : "s"} saved`;
}

function renderLookingBack() {
  if (!lookingBackSlot) return;
  if (historySearch.value.trim() || activePreset !== "all") {
    lookingBackSlot.hidden = true;
    lookingBackSlot.replaceChildren();
    return;
  }
  const found = findLookingBackSession(appState.localSessions);
  if (!found) {
    lookingBackSlot.hidden = true;
    lookingBackSlot.replaceChildren();
    return;
  }
  const { session, agoLabel } = found;
  const pageCount = (session.entries || []).length;
  lookingBackSlot.hidden = false;

  const card = document.createElement("div");
  card.className = "looking-back-card";

  const eyebrow = document.createElement("div");
  eyebrow.className = "looking-back-eyebrow";
  eyebrow.textContent = `🕰️ Looking Back · ${agoLabel}`;

  const titleEl = document.createElement("div");
  titleEl.className = "looking-back-title";
  titleEl.textContent = `${channelEmoji(session.primaryChannel)} ${session.title || "Browsing Session"}`;

  const subEl = document.createElement("div");
  subEl.className = "looking-back-sub";
  subEl.textContent = `${friendlyDate(session.startedAt)} · ${pageCount} page${pageCount === 1 ? "" : "s"} — pick up where you left off?`;

  const actionsEl = document.createElement("div");
  actionsEl.className = "session-actions";

  const lbChatBtn = document.createElement("button");
  lbChatBtn.type = "button";
  lbChatBtn.className = "btn-chat-session";
  lbChatBtn.textContent = "💬 Chat About This";
  lbChatBtn.addEventListener("click", () => {
    focusedPageContext = null;
    focusedSessionId = session.sessionId;
    chatHistory = [
      {
        role: "assistant",
        content: `Looking back at "${session.title}" (${agoLabel}, ${pageCount} page${pageCount === 1 ? "" : "s"}). Ask me what you were exploring or thinking about then!`,
      },
    ];
    switchTab("chat");
  });

  const lbReopenBtn = document.createElement("button");
  lbReopenBtn.type = "button";
  lbReopenBtn.className = "btn-soft";
  lbReopenBtn.textContent = "↗ Reopen Tabs";
  lbReopenBtn.addEventListener("click", async () => {
    const urls = (session.entries || []).map((e) => e.cleanUrl).filter(Boolean);
    await api.runtime.sendMessage({ type: "REOPEN_SESSION_TABS", urls });
  });

  actionsEl.append(lbChatBtn, lbReopenBtn);
  card.append(eyebrow, titleEl, subEl, actionsEl);
  lookingBackSlot.replaceChildren(card);
}

function renderSessions() {
  renderLookingBack();
  const filtered = filterLocalSessions(appState.localSessions, {
    q: historySearch.value,
    preset: activePreset,
  });

  sessionListEl.replaceChildren();

  if (filtered.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    const strong = document.createElement("strong");
    if (appState.localSessions.length === 0) {
      strong.textContent = "Your Living History starts automatically";
      empty.append(
        strong,
        document.createTextNode(
          "Browse the web normally — your non-sensitive tabs group into clean sessions right here on your device. Banking, medical, email & login pages are always skipped."
        )
      );
    } else {
      strong.textContent = "No matching sessions";
      const boldAll = document.createElement("b");
      boldAll.textContent = "All";
      empty.append(
        strong,
        document.createTextNode("Try clearing your search or tapping "),
        boldAll,
        document.createTextNode(" to see every saved session.")
      );
    }
    sessionListEl.appendChild(empty);
    return;
  }

  for (const s of filtered.slice(0, 40)) {
    const card = document.createElement("div");
    card.className = "session-card";
    const isExpanded = expandedSessionId === s.sessionId;
    const mins = Math.max(1, Math.round((s.totalDwellSeconds || 60) / 60));
    const pageCount = (s.entries || []).length;

    const top = document.createElement("div");
    top.className = "session-top";
    const topInner = document.createElement("div");

    const titleEl = document.createElement("div");
    titleEl.className = "session-title";
    titleEl.textContent = `${channelEmoji(s.primaryChannel)} ${s.title || "Browsing Session"}`;

    const metaEl = document.createElement("div");
    metaEl.className = "session-meta";
    metaEl.textContent = `${friendlyDate(s.startedAt)} · ${pageCount} page${pageCount === 1 ? "" : "s"} · ${mins}m`;

    topInner.append(titleEl, metaEl);

    const pinnedHighlights = Array.isArray(s.pinnedHighlights) ? s.pinnedHighlights : [];
    if ((Array.isArray(s.highlights) && s.highlights.length > 0) || pinnedHighlights.length > 0) {
      const badgesWrap = document.createElement("div");
      badgesWrap.className = "session-badges";
      for (const h of (s.highlights || []).slice(0, 4)) {
        const b = document.createElement("span");
        b.className = "intent-badge";
        b.textContent = String(h);
        badgesWrap.appendChild(b);
      }
      if (pinnedHighlights.length > 0) {
        const pinBadge = document.createElement("span");
        pinBadge.className = "intent-badge";
        pinBadge.textContent = `📌 ${pinnedHighlights.length} pinned`;
        badgesWrap.appendChild(pinBadge);
      }
      topInner.appendChild(badgesWrap);
    }

    top.appendChild(topInner);
    card.appendChild(top);

    const actions = document.createElement("div");
    actions.className = "session-actions";

    const chatBtn = document.createElement("button");
    chatBtn.type = "button";
    chatBtn.className = "btn-chat-session";
    chatBtn.textContent = "💬 Chat";
    chatBtn.addEventListener("click", () => {
      focusedPageContext = null;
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
        const safeHref = /^https?:\/\//i.test(String(entry.cleanUrl || "")) ? entry.cleanUrl : "#";
        const a = document.createElement("a");
        a.className = "page-link";
        a.href = safeHref;
        a.target = "_blank";
        a.rel = "noopener noreferrer";

        const leftSpan = document.createElement("span");
        const hostSpan = document.createElement("span");
        hostSpan.className = "page-host";
        hostSpan.textContent = entry.host || "";
        leftSpan.append(document.createTextNode(entry.titleClean || entry.host || ""), hostSpan);

        const timeSpan = document.createElement("span");
        timeSpan.style.color = "#8cb2c6";
        timeSpan.style.flexShrink = "0";
        timeSpan.textContent = `${Math.max(1, Math.round((entry.dwellSeconds || 30) / 60))}m`;

        a.append(leftSpan, timeSpan);
        pagesWrap.appendChild(a);
      }
      card.appendChild(pagesWrap);
    }

    if (isExpanded && pinnedHighlights.length > 0) {
      const hlWrap = document.createElement("div");
      hlWrap.className = "session-highlights";
      for (const hl of pinnedHighlights.slice(0, 12)) {
        const row = document.createElement("div");
        row.className = "pinned-highlight-item";
        const body = document.createElement("div");
        const meta = document.createElement("span");
        meta.className = "pinned-highlight-meta";
        const labelKind = hl.kind === "takeaway" ? "AI Takeaway" : hl.kind === "summary" ? "Summary" : "Highlight";
        meta.textContent = `📌 ${labelKind} · ${hl.domain || ""}`;
        const txt = document.createElement("span");
        txt.textContent = String(hl.text || "");
        body.append(meta, txt);

        const rmBtn = document.createElement("button");
        rmBtn.type = "button";
        rmBtn.className = "btn-danger-soft";
        rmBtn.textContent = "×";
        rmBtn.title = "Unpin highlight from session";
        rmBtn.addEventListener("click", async () => {
          const res = await api.runtime.sendMessage({
            type: "REMOVE_SESSION_HIGHLIGHT",
            sessionId: s.sessionId,
            highlightId: hl.id,
          });
          if (res?.ok && Array.isArray(res.localSessions)) {
            appState.localSessions = res.localSessions;
            renderSessions();
          }
        });
        row.append(body, rmBtn);
        hlWrap.appendChild(row);
      }
      card.appendChild(hlWrap);
    }

    sessionListEl.appendChild(card);
  }
}

function appendInlineBold(container, text) {
  const parts = String(text || "").split(/(\*\*[^*]+\*\*)/g);
  for (const part of parts) {
    if (!part) continue;
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      const strong = document.createElement("strong");
      strong.textContent = part.slice(2, -2);
      container.appendChild(strong);
    } else {
      container.appendChild(document.createTextNode(part));
    }
  }
}

function appendFormattedChatText(container, text) {
  const paragraphs = String(text || "").split(/\n{2,}/);
  const cleanParas = paragraphs.map((p) => p.trim()).filter(Boolean);
  if (cleanParas.length === 0) return;
  cleanParas.forEach((para, idx) => {
    const pEl = document.createElement("p");
    pEl.style.margin = idx === cleanParas.length - 1 ? "0" : "0 0 8px";
    const lines = para.split("\n");
    lines.forEach((line, lIdx) => {
      appendInlineBold(pEl, line);
      if (lIdx < lines.length - 1) pEl.appendChild(document.createElement("br"));
    });
    container.appendChild(pEl);
  });
}

function getActiveModelCatalog() {
  return Array.isArray(appState.openRouterModels) && appState.openRouterModels.length > 0
    ? appState.openRouterModels
    : CURATED_OPENROUTER_MODELS;
}

function getActiveSelectValue() {
  const connected = Boolean(appState.aiAuth?.openRouterConnected);
  if (connected && appState.settings.aiProvider === "openrouter") {
    return appState.settings.openRouterModel || DEFAULT_OPENROUTER_MODEL;
  }
  return "ftdp-default";
}

function populateModelSelectElement(selectEl) {
  if (!selectEl) return;
  const catalog = getActiveModelCatalog();
  const activeVal = getActiveSelectValue();
  selectEl.replaceChildren();

  const defaultOpt = document.createElement("option");
  defaultOpt.value = "ftdp-default";
  defaultOpt.textContent = "✨ Living History AI — Google Gemini (Default)";
  selectEl.appendChild(defaultOpt);

  const byGroup = new Map();
  for (const m of catalog) {
    if (!m?.id) continue;
    const g = m.group || "OpenRouter Models";
    if (!byGroup.has(g)) byGroup.set(g, []);
    byGroup.get(g).push(m);
  }

  // Ensure custom model ID remains selectable even if not in catalog
  if (activeVal !== "ftdp-default" && !catalog.some((m) => m.id === activeVal)) {
    const customGroup = "Custom";
    if (!byGroup.has(customGroup)) byGroup.set(customGroup, []);
    byGroup.get(customGroup).unshift({ id: activeVal, name: activeVal, group: customGroup });
  }

  for (const [groupName, items] of byGroup.entries()) {
    const og = document.createElement("optgroup");
    og.label = groupName;
    for (const item of items) {
      const opt = document.createElement("option");
      opt.value = item.id;
      opt.textContent = item.name || item.id;
      og.appendChild(opt);
    }
    selectEl.appendChild(og);
  }

  selectEl.value = activeVal;
}

function renderModelControls() {
  const connected = Boolean(appState.aiAuth?.openRouterConnected);
  const usingOpenRouter = connected && appState.settings.aiProvider === "openrouter";
  const catalog = getActiveModelCatalog();
  const shortLabel = formatModelShortLabel(
    usingOpenRouter ? "openrouter" : "ftdp-default",
    appState.settings.openRouterModel,
    catalog
  );

  // Chat tab model bar
  if (chatModelContextBadge) {
    if (usingOpenRouter) {
      const ctxLabel = focusedSessionId
        ? "1 session"
        : `${Math.min(appState.localSessions.length, 12)} session${appState.localSessions.length === 1 ? "" : "s"}`;
      chatModelContextBadge.textContent = `🔗 ${shortLabel} · 📎 ${ctxLabel}`;
    } else {
      chatModelContextBadge.textContent = "✨ Google Gemini (Default)";
    }
  }
  if (chatModelQuickSelect) {
    chatModelQuickSelect.hidden = !connected;
    if (connected) populateModelSelectElement(chatModelQuickSelect);
  }

  // Settings tab AI Model card
  if (aiModelStatusPill) {
    aiModelStatusPill.textContent = usingOpenRouter ? shortLabel : "Google Gemini";
  }
  if (aiOAuthDisconnectedBox) {
    aiOAuthDisconnectedBox.hidden = connected;
    aiOAuthDisconnectedBox.style.display = connected ? "none" : "flex";
  }
  if (aiOAuthConnectedBox) {
    aiOAuthConnectedBox.hidden = !connected;
    aiOAuthConnectedBox.style.display = connected ? "flex" : "none";
  }
  if (connected && settingsModelSelect) {
    populateModelSelectElement(settingsModelSelect);
  }
  if (connected && customModelIdInput && document.activeElement !== customModelIdInput) {
    customModelIdInput.value = appState.settings.openRouterModel || "";
  }
  if (openRouterKeyStatus) {
    const preview = appState.aiAuth?.openRouterKeyPreview || "";
    openRouterKeyStatus.textContent = preview
      ? `Connected via OAuth (${preview}) · Stored locally`
      : "Connected via OAuth · Stored locally";
  }
}

async function applyModelSelection(value) {
  const nextProvider = value === "ftdp-default" ? "ftdp-default" : "openrouter";
  const payload =
    nextProvider === "ftdp-default"
      ? { type: "SAVE_SETTINGS", aiProvider: "ftdp-default" }
      : { type: "SAVE_SETTINGS", aiProvider: "openrouter", openRouterModel: value };
  const res = await api.runtime.sendMessage(payload);
  if (!res?.ok) {
    showToast(res?.error || "Could not switch model", true);
    renderModelControls();
    return;
  }
  appState.settings = res.settings;
  renderModelControls();
  const label = formatModelShortLabel(res.settings.aiProvider, res.settings.openRouterModel, getActiveModelCatalog());
  showToast(
    nextProvider === "ftdp-default"
      ? "Switched to Google Gemini (Default)"
      : `Using ${label} via OpenRouter OAuth`
  );
}

function renderChat() {
  renderModelControls();
  const focused = focusedSessionId
    ? appState.localSessions.find((s) => s.sessionId === focusedSessionId)
    : null;

  if (pinSelectionBtn) {
    pinSelectionBtn.hidden = !(focusedPageContext && focusedPageContext.selection);
  }

  chatScopeLabel.replaceChildren();
  const strongScope = document.createElement("strong");
  if (focusedPageContext) {
    strongScope.textContent = focusedPageContext.title || focusedPageContext.host || "Active Page";
    chatScopeLabel.append(document.createTextNode("📄 Page: "), strongScope);
    if (chatScopeBar) chatScopeBar.hidden = false;
    resetScopeBtn.hidden = false;
  } else if (focused) {
    strongScope.textContent = focused.title || "Session";
    chatScopeLabel.append(document.createTextNode("📌 Session: "), strongScope);
    if (chatScopeBar) chatScopeBar.hidden = false;
    resetScopeBtn.hidden = false;
  } else {
    strongScope.textContent = "All Your History";
    chatScopeLabel.append(document.createTextNode("✨ Chatting with: "), strongScope);
    if (chatScopeBar) chatScopeBar.hidden = true;
    resetScopeBtn.hidden = true;
  }

  chatMessagesEl.replaceChildren();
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
    appendFormattedChatText(body, m.content);
    div.appendChild(body);
    if (m.role === "assistant" && m.pageContext && m.content) {
      const foot = document.createElement("div");
      foot.className = "bubble-actions";
      const pinBtn = document.createElement("button");
      pinBtn.type = "button";
      pinBtn.className = "btn-pin-inline";
      pinBtn.textContent = m.pinned ? "✓ Pinned to Vault" : "📌 Pin to Session Vault";
      pinBtn.disabled = Boolean(m.pinned);
      pinBtn.addEventListener("click", async () => {
        pinBtn.disabled = true;
        pinBtn.textContent = "Pinning...";
        const res = await api.runtime.sendMessage({
          type: "PIN_PAGE_HIGHLIGHT",
          url: m.pageContext.url,
          pathClean: m.pageContext.pathClean,
          title: m.pageContext.title,
          topic: m.pageContext.topic,
          sessionId: m.pageContext.sessionId,
          kind: "takeaway",
          text: m.content,
        });
        if (res?.ok) {
          m.pinned = true;
          if (Array.isArray(res.localSessions)) {
            appState.localSessions = res.localSessions;
            renderSessions();
          }
          if (res.vaultOnly) {
            pinBtn.textContent = "🔒 Sealed to Vault";
            showToast("Personal Vault is locked — sealed to encrypted vault inbox only (no plaintext saved to session)");
          } else {
            pinBtn.textContent = res.vaultSaved ? "✓ Pinned to Vault" : "✓ Pinned to Session";
            if (!res.vaultSaved && res.vaultError) {
              showToast(`Pinned to session (vault warning: ${res.vaultError})`, true);
            } else {
              showToast("Pinned takeaway to session & encrypted local vault");
            }
          }
        } else {
          pinBtn.disabled = false;
          pinBtn.textContent = "📌 Pin to Session Vault";
          showToast(res?.error || "Could not pin takeaway", true);
        }
      });
      foot.appendChild(pinBtn);
      div.appendChild(foot);
    }
    chatMessagesEl.appendChild(div);
  }
  if (chatSending) {
    const thinking = document.createElement("div");
    thinking.className = "bubble ai";
    thinking.textContent = focusedPageContext
      ? "Reading and summarizing this page..."
      : "Looking through your memories...";
    chatMessagesEl.appendChild(thinking);
  }
  chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;

  const prompts = focusedPageContext
    ? [
        "Summarize this page and extract 3-5 concise key takeaways.",
        "What are the main pros, cons, or caveats here?",
        "Explain the key idea in plain English.",
      ]
    : focused
    ? [
        "Summarize this session",
        "What were the main ideas here?",
        "What should I explore next?",
      ]
    : [
        "What does my browser history say about me?",
        "What rabbit holes have I gone down lately?",
        "How has my research evolved over time?",
        "What was I doing 6 months ago?",
      ];

  if (promptPopoverEl) {
    promptPopoverEl.replaceChildren();
    const hdr = document.createElement("div");
    hdr.className = "prompt-popover-title";
    hdr.textContent = "Suggested questions";
    promptPopoverEl.appendChild(hdr);
    for (const p of prompts) {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "prompt-popover-item";
      item.setAttribute("role", "menuitem");
      item.textContent = p;
      item.addEventListener("click", () => {
        setPromptPopoverOpen(false, true);
        void sendChatMessage(p);
      });
      promptPopoverEl.appendChild(item);
    }
  }
  if (promptHelpBtn) {
    promptHelpBtn.disabled = chatSending;
    if (chatSending) setPromptPopoverOpen(false, true);
  }
}

function setPromptPopoverOpen(open, clearPin = false) {
  if (!promptPopoverEl || !promptHelpBtn) return;
  if (promptMenuCloseTimer) {
    clearTimeout(promptMenuCloseTimer);
    promptMenuCloseTimer = null;
  }
  if (clearPin || !open) promptMenuPinned = false;
  promptPopoverEl.hidden = !open;
  promptHelpBtn.setAttribute("aria-expanded", open ? "true" : "false");
}

function scheduleClosePromptPopover() {
  if (promptMenuPinned) return;
  if (promptMenuCloseTimer) clearTimeout(promptMenuCloseTimer);
  promptMenuCloseTimer = setTimeout(() => {
    setPromptPopoverOpen(false);
  }, 140);
}

if (promptHelpBtn && promptPopoverEl) {
  promptHelpBtn.addEventListener("mouseenter", () => {
    if (!promptHelpBtn.disabled) setPromptPopoverOpen(true);
  });
  promptHelpBtn.addEventListener("mouseleave", scheduleClosePromptPopover);
  promptPopoverEl.addEventListener("mouseenter", () => {
    if (promptMenuCloseTimer) {
      clearTimeout(promptMenuCloseTimer);
      promptMenuCloseTimer = null;
    }
  });
  promptPopoverEl.addEventListener("mouseleave", scheduleClosePromptPopover);
  promptHelpBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (promptHelpBtn.disabled) return;
    const nextPinned = !promptMenuPinned || promptPopoverEl.hidden;
    promptMenuPinned = nextPinned;
    setPromptPopoverOpen(nextPinned);
  });
  document.addEventListener("click", (e) => {
    if (promptPopoverEl.hidden) return;
    if (!promptPopoverEl.contains(e.target) && !promptHelpBtn.contains(e.target)) {
      setPromptPopoverOpen(false, true);
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !promptPopoverEl.hidden) {
      setPromptPopoverOpen(false, true);
    }
  });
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

  let res = null;
  const activePageRef = focusedPageContext ? { ...focusedPageContext } : null;
  try {
    res = await api.runtime.sendMessage(
      activePageRef
        ? {
            type: "ASK_THIS_PAGE",
            message: text,
            page: activePageRef,
            history: prevHistory,
          }
        : {
            type: "CHAT_WITH_HISTORY",
            message: text,
            focusedSessionId,
            history: prevHistory,
          }
    );
  } catch (err) {
    res = { ok: false, error: err instanceof Error ? err.message : "Could not reach AI assistant." };
  } finally {
    chatSending = false;
    chatSendBtn.disabled = false;
  }

  if (!res?.ok) {
    chatHistory.push({
      role: "assistant",
      content: res?.error || "Could not reach the AI assistant right now. Please try again in a moment.",
    });
  } else {
    let metaParts = [];
    if (res.data.mode === "oauth_openrouter") {
      const mLabel = formatModelShortLabel("openrouter", res.data.model, getActiveModelCatalog());
      metaParts.push(`${mLabel} (OpenRouter OAuth)`);
      if (activePageRef) {
        metaParts.push(`Page: ${activePageRef.host}`);
      } else {
        const ctxCount = Number(res.data.contextSessionCount || 0);
        metaParts.push(`${ctxCount} session${ctxCount === 1 ? "" : "s"} in context`);
      }
    } else {
      metaParts.push("Google Gemini (Default)");
      if (res.data.timeWindowLabel) metaParts.push(res.data.timeWindowLabel);
      metaParts.push("Via FTDP → Gemini (Ephemeral)");
    }
    chatHistory.push({
      role: "assistant",
      content: res.data.reply,
      meta: metaParts.join(" · "),
      ...(activePageRef ? { pageContext: activePageRef } : {}),
    });
  }
  renderChat();
}

function getSelectedUnionIds() {
  if (Array.isArray(appState.settings.selectedUnionIds)) {
    return appState.settings.selectedUnionIds;
  }
  return DEFAULT_DATA_UNIONS.map((u) => u.id);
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
  renderModelControls();
  lightNodeToggle.checked = Boolean(appState.settings.lightNodeEnabled);
  if (edgeDpToggle) {
    edgeDpToggle.checked = appState.settings.edgeDpEnabled !== false;
  }
  if (document.activeElement !== syncKeyInput) {
    syncKeyInput.value = "";
    syncKeyInput.placeholder = appState.settings.livingHistorySyncKeyLinked
      ? `Linked (${appState.settings.livingHistorySyncKeyPreview || "ftdp_lh_…"}) — enter new key or clear & Save to unlink`
      : "ftdp_lh_... (optional backup)";
  }
  renderByocVaultControls();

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
    unionChecklistEl.replaceChildren();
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
      const nameSpan = document.createElement("span");
      nameSpan.className = "union-check-name";
      nameSpan.textContent = u.name || u.id;
      const descSpan = document.createElement("span");
      descSpan.className = "union-check-desc";
      descSpan.textContent = u.summary || "Verified zero-PII B2B Data Union";
      textWrap.append(nameSpan, descSpan);

      label.appendChild(cb);
      label.appendChild(textWrap);
      unionChecklistEl.appendChild(label);
    }
  }

  const net = appState.cachedNetworkHealth;
  if (net) {
    const g16 = net.groth16VerifiedUnions ?? net.totalVerifiedUnions ?? 0;
    const tot = net.totalVerifiedUnions ?? 0;
    verifiedUnionsText.textContent = tot > 0 ? `${g16}/${tot}` : "—";
    networkNodesText.textContent = String(net.activeLightNodes ?? 0);
  }
  if (zkLocalProofStatusEl) {
    const lp = appState.lastLightNodeProof;
    if (lp && lp.equivocationDetected) {
      zkLocalProofStatusEl.style.color = "#fca5a5";
      zkLocalProofStatusEl.textContent =
        `⚠️ EQUIVOCATION ALERT: ${lp.equivocationReason || "Federated watchtower replicas disagree on finalized epoch digest."}`;
    } else if (lp && lp.verifiedAt) {
      zkLocalProofStatusEl.style.color = "#86efac";
      const pairPart =
        lp.groth16PairingVerifiedCount > 0
          ? `✓ ${lp.groth16PairingVerifiedCount}/${lp.unionsVerified} Groth16 pairings verified locally (${lp.pairingLatencyMs}ms)`
          : `⚠️ 0 Groth16 pairings verified locally`;
      const memoLabel = lp.solanaEpochMemoVerified
        ? lp.epochMatchesLive === false
          ? " + Anchor Verified (Newer Local Epoch Pending)"
          : " + Memo Anchor ✓"
        : "";
      const solPart = lp.solanaRpcVerified
        ? ` · Solana Mainnet ${lp.solanaRpcsReached}/${lp.solanaRpcsQueried} RPCs${memoLabel}`
        : " · Solana RPC pending";
      const arPart = lp.arweaveReceiptVerified
        ? " · Arweave DA ✓"
        : lp.arweaveReceiptStatus === "pending-or-unreachable"
          ? " · Arweave DA pending/offline"
          : lp.arweaveTxId
            ? " · Arweave DA unverified"
            : "";
      const wtPart =
        lp.replicaConsensus === "multi-replica-consensus"
          ? ` · Watchtower: multi-replica-consensus (${lp.replicasAgreed || 2}/${lp.replicasQueried || 2})`
          : " · Watchtower: single-node";
      const soundnessLabel =
        lp.soundness === "ceremony-groth16" || lp.srsMode === "ceremony"
          ? "ceremony-groth16"
          : "dev-attestation-only";
      const srsPart =
        lp.srsMode === "ceremony"
          ? ` · SRS: ceremony (${soundnessLabel})`
          : lp.srsMode === "operator-seeded"
            ? ` · SRS: operator-seeded (${soundnessLabel})`
            : ` · SRS: dev-default (${soundnessLabel})`;
      const txPart =
        typeof lp.transcriptHash === "string" && lp.transcriptHash.length >= 14
          ? ` · Transcript: ${lp.transcriptHash.slice(0, 12)}…`
          : "";
      zkLocalProofStatusEl.textContent = `${pairPart}${solPart}${arPart}${wtPart}${srsPart}${txPart}`;
    } else {
      zkLocalProofStatusEl.style.color = "#86efac";
      zkLocalProofStatusEl.textContent =
        "Pinned VK & RISC Zero ImageID active · Tap Check Now to run local BLS12-381 pairings, Arweave DA & Solana cross-check";
    }
  }
  if (zkAnchorLinksEl) {
    zkAnchorLinksEl.replaceChildren();
    const lp = appState.lastLightNodeProof;
    const netAnchor = appState.cachedNetworkHealth?.solanaAnchor?.latestEpochAnchor;
    // Construct Solscan/Arweave URLs strictly client-side from validated IDs (never trust arbitrary server URLs)
    const solUrl = buildSafeSolscanTxUrl(lp?.solanaTxSignature || netAnchor?.txSignature);
    const arUrl = buildSafeArweaveUrl(lp?.arweaveTxId || netAnchor?.arweaveTxId);
    const addSafeProofLink = (label, url) => {
      if (!url) return;
      const a = document.createElement("a");
      a.href = url;
      a.target = "_blank";
      a.rel = "noreferrer noopener";
      a.textContent = label;
      a.style.color = "#67e8f9";
      a.style.textDecoration = "underline";
      zkAnchorLinksEl.appendChild(a);
    };
    addSafeProofLink("Solscan Memo ↗", solUrl);
    addSafeProofLink("Arweave Permanent Proof ↗", arUrl);
  }
  if (customNodeUrlInput && document.activeElement !== customNodeUrlInput) {
    customNodeUrlInput.value = appState.settings.nodeUrl || "";
  }
  if (watchtowerChips) {
    watchtowerChips.replaceChildren();
    for (const wtUrl of appState.settings.watchtowerUrls || []) {
      const chip = document.createElement("span");
      chip.className = "chip";
      chip.textContent = wtUrl;
      const rm = document.createElement("button");
      rm.type = "button";
      rm.textContent = "×";
      rm.addEventListener("click", async () => {
        const next = (appState.settings.watchtowerUrls || []).filter((u) => u !== wtUrl);
        const res = await api.runtime.sendMessage({ type: "SAVE_SETTINGS", watchtowerUrls: next });
        if (res?.ok) {
          appState.settings = res.settings;
          renderSettings();
        }
      });
      chip.appendChild(rm);
      watchtowerChips.appendChild(chip);
    }
  }

  blockedChips.replaceChildren();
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
  auditListEl.replaceChildren();
  if (!appState.auditLog || appState.auditLog.length === 0) {
    const emptyLog = document.createElement("div");
    emptyLog.className = "setting-desc";
    emptyLog.textContent = "No recent shield or verification activity yet.";
    auditListEl.appendChild(emptyLog);
  } else {
    for (const item of appState.auditLog.slice(0, 15)) {
      const row = document.createElement("div");
      row.className = `log-item ${item.kind || ""}`;
      const time = new Date(item.ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
      const sumSpan = document.createElement("span");
      sumSpan.textContent = item.summary || "";
      const timeSpan = document.createElement("span");
      timeSpan.style.color = "#7ea3b8";
      timeSpan.style.flexShrink = "0";
      timeSpan.textContent = time;
      row.append(sumSpan, timeSpan);
      auditListEl.appendChild(row);
    }
  }
  renderPersonalVaultStatus();
}

function renderPersonalVaultStatus() {
  const st = appState.personalVaultStatus || {};
  if (captureSiteContentToggle) {
    captureSiteContentToggle.checked = Boolean(
      st.captureSiteContent ?? appState.settings?.captureSiteContent
    );
  }
  if (captureFormSubmitToggle) {
    captureFormSubmitToggle.checked = Boolean(
      st.captureFormSubmit ?? appState.settings?.captureFormSubmit
    );
  }
  if (personalVaultModePill) {
    if (st.mode === "passphrase") {
      personalVaultModePill.textContent = unlockedPersonalVault ? "UNLOCKED" : "LOCKED";
    } else if (st.mode === "device-key") {
      personalVaultModePill.textContent = "DEVICE KEY";
    } else {
      personalVaultModePill.textContent = "LOCAL";
    }
  }
  if (personalVaultCurrentPassphraseInput) {
    personalVaultCurrentPassphraseInput.hidden = st.mode !== "passphrase";
  }
  if (personalVaultSealedHint) {
    const sealedCount = Number(st.sealedInboxCount || 0);
    if (sealedCount > 0) {
      personalVaultSealedHint.hidden = false;
      personalVaultSealedHint.textContent = `${sealedCount} new sealed capture${sealedCount === 1 ? "" : "s"} waiting — unlock with your passphrase to merge & decrypt.`;
    } else {
      personalVaultSealedHint.hidden = true;
      personalVaultSealedHint.textContent = "";
    }
  }
}

function renderUnlockedPersonalVaultEntries() {
  if (!personalVaultViewBox || !personalVaultEntriesListEl || !personalVaultStatsText) return;
  if (!unlockedPersonalVault) {
    personalVaultViewBox.hidden = true;
    personalVaultEntriesListEl.replaceChildren();
    return;
  }
  personalVaultViewBox.hidden = false;
  const q = String(personalVaultSearchInput?.value || "").trim().toLowerCase();
  const profileEntries = Object.entries(unlockedPersonalVault.profile || {});
  const loc = unlockedPersonalVault.location;
  const contentEntries = Array.isArray(unlockedPersonalVault.siteContent) ? unlockedPersonalVault.siteContent : [];
  const formEntries = Array.isArray(unlockedPersonalVault.formEntries) ? unlockedPersonalVault.formEntries : [];
  const highlightEntries = Array.isArray(unlockedPersonalVault.highlights) ? unlockedPersonalVault.highlights : [];
  personalVaultStatsText.textContent = `${profileEntries.length} trait(s) · ${loc ? "1 location" : "0 location"} · ${highlightEntries.length} highlight(s) · ${contentEntries.length} page excerpt(s) · ${formEntries.length} form item(s)`;

  const rows = [];
  if (loc) {
    const label = `${loc.label || ""} ${loc.regionCohort || ""}`.trim();
    if (!q || label.toLowerCase().includes(q) || "location".includes(q)) {
      rows.push({ badge: "LOCATION", title: loc.label || "Region bucket", detail: loc.regionCohort || "" });
    }
  }
  for (const [k, v] of profileEntries) {
    const text = `${k}: ${v}`;
    if (!q || text.toLowerCase().includes(q)) {
      rows.push({ badge: "PROFILE", title: k, detail: String(v) });
    }
  }
  for (const f of formEntries) {
    const text = `${f.domain} ${f.fieldKey} ${f.value}`;
    if (!q || text.toLowerCase().includes(q)) {
      rows.push({ badge: "FORM", title: `${f.fieldKey} (${f.domain})`, detail: String(f.value) });
    }
  }
  for (const h of highlightEntries) {
    const text = `${h.domain} ${h.titleClean} ${h.topic} ${h.text}`;
    if (!q || text.toLowerCase().includes(q)) {
      rows.push({
        badge: "HIGHLIGHT",
        title: `${h.titleClean || h.domain} · ${h.domain}`,
        detail: String(h.text || "").slice(0, 200),
      });
    }
  }
  for (const c of contentEntries) {
    const text = `${c.domain} ${c.titleClean} ${c.topic} ${c.excerpt}`;
    if (!q || text.toLowerCase().includes(q)) {
      rows.push({
        badge: "CONTENT",
        title: `${c.titleClean || c.domain} · ${c.domain}`,
        detail: String(c.excerpt || "").slice(0, 180),
      });
    }
  }

  personalVaultEntriesListEl.replaceChildren();
  if (rows.length === 0) {
    const empty = document.createElement("div");
    empty.style.color = "#8cb2c6";
    empty.textContent = q ? "No local vault matches." : "Vault is empty.";
    personalVaultEntriesListEl.appendChild(empty);
    return;
  }
  for (const r of rows.slice(0, 60)) {
    const card = document.createElement("div");
    card.style.padding = "5px 6px";
    card.style.borderRadius = "6px";
    card.style.background = "rgba(2, 16, 25, 0.6)";
    card.style.border = "1px solid rgba(148, 163, 184, 0.16)";
    const head = document.createElement("div");
    head.style.fontWeight = "700";
    head.style.color = "#67e8f9";
    head.textContent = `[${r.badge}] ${r.title}`;
    const body = document.createElement("div");
    body.style.color = "#cde6f2";
    body.style.wordBreak = "break-word";
    body.textContent = r.detail;
    card.append(head, body);
    personalVaultEntriesListEl.appendChild(card);
  }
}

async function persistVaultCapturePrefs() {
  const res = await api.runtime.sendMessage({
    type: "SET_VAULT_CAPTURE_PREFS",
    captureSiteContent: Boolean(captureSiteContentToggle?.checked),
    captureFormSubmit: Boolean(captureFormSubmitToggle?.checked),
  });
  if (res?.ok) {
    appState.settings = res.settings;
    if (res.status) appState.personalVaultStatus = res.status;
    renderPersonalVaultStatus();
    showToast("Updated local vault capture settings (takes effect on next page/navigation)");
  } else {
    showToast(res?.error || "Could not update vault capture settings", true);
  }
}

captureSiteContentToggle?.addEventListener("change", () => void persistVaultCapturePrefs());
captureFormSubmitToggle?.addEventListener("change", () => void persistVaultCapturePrefs());

vaultSaveProfileBtn?.addEventListener("click", async () => {
  const locLabel = String(vaultLocationInput?.value || "").trim();
  const k = String(vaultProfileKeyInput?.value || "").trim();
  const v = String(vaultProfileValInput?.value || "").trim();
  const fields = k ? { [k]: v } : {};
  if (!locLabel && !k) {
    showToast("Enter a local city/ZIP3 or a profile trait key/value first.", true);
    return;
  }
  const msg = {
    type: "PERSONAL_VAULT_SAVE_PROFILE",
    fields,
    passphrase: String(personalVaultPassphraseInput?.value || ""),
  };
  if (locLabel) msg.locationLabel = locLabel;
  const res = await api.runtime.sendMessage(msg);
  if (res?.ok) {
    if (res.status) appState.personalVaultStatus = res.status;
    if (vaultProfileKeyInput) vaultProfileKeyInput.value = "";
    if (vaultProfileValInput) vaultProfileValInput.value = "";
    if (vaultLocationInput) vaultLocationInput.value = "";
    if (personalVaultPassphraseInput) personalVaultPassphraseInput.value = "";
    renderPersonalVaultStatus();
    showToast("Saved encrypted inside local vault (0 bytes left device)");
  } else {
    showToast(res?.error || "Could not save to local vault", true);
  }
});

vaultSetPassphraseBtn?.addEventListener("click", async () => {
  const pw = String(personalVaultPassphraseInput?.value || "");
  const isRotating = appState.personalVaultStatus?.mode === "passphrase";
  const currentPw = isRotating ? String(personalVaultCurrentPassphraseInput?.value || "") : pw;
  if (pw.length < 8) {
    showToast("Vault passphrase must be at least 8 characters.", true);
    return;
  }
  if (isRotating && currentPw.length < 8) {
    showToast("Enter your current vault passphrase above to rotate it.", true);
    return;
  }
  vaultSetPassphraseBtn.disabled = true;
  try {
    const res = await api.runtime.sendMessage({
      type: "PERSONAL_VAULT_SET_PASSPHRASE",
      passphrase: pw,
      currentPassphrase: currentPw,
    });
    if (res?.ok) {
      if (res.status) appState.personalVaultStatus = res.status;
      if (personalVaultPassphraseInput) personalVaultPassphraseInput.value = "";
      if (personalVaultCurrentPassphraseInput) personalVaultCurrentPassphraseInput.value = "";
      renderPersonalVaultStatus();
      showToast("Vault encrypted with PBKDF2-SHA256 (600k) + AES-256-GCM");
    } else {
      showToast(res?.error || "Could not set vault passphrase", true);
    }
  } finally {
    vaultSetPassphraseBtn.disabled = false;
  }
});

vaultUnlockBtn?.addEventListener("click", async () => {
  vaultUnlockBtn.disabled = true;
  try {
    const res = await api.runtime.sendMessage({
      type: "PERSONAL_VAULT_UNLOCK_AND_LIST",
      passphrase: String(personalVaultPassphraseInput?.value || ""),
    });
    if (res?.ok) {
      unlockedPersonalVault = res.vault || null;
      if (res.status) appState.personalVaultStatus = res.status;
      if (personalVaultPassphraseInput) personalVaultPassphraseInput.value = "";
      renderPersonalVaultStatus();
      renderUnlockedPersonalVaultEntries();
      const extra = res.unsealedCount > 0 ? ` (${res.unsealedCount} sealed merged)` : "";
      const warn = res.failedSealedCount > 0 ? ` · ${res.failedSealedCount} sealed item(s) preserved (unreadable)` : "";
      showToast(`Local vault unlocked${extra}${warn}`, res.failedSealedCount > 0);
    } else {
      showToast(res?.error || "Could not unlock vault", true);
    }
  } finally {
    vaultUnlockBtn.disabled = false;
  }
});

vaultExportFheBtn?.addEventListener("click", async () => {
  const scheme = vaultFheSchemeSelect?.value || "tfhe";
  const res = await api.runtime.sendMessage({
    type: "PERSONAL_VAULT_EXPORT_FHE",
    scheme,
    passphrase: String(personalVaultPassphraseInput?.value || ""),
  });
  if (!res?.ok || !res.exportPayload) {
    showToast(res?.error || "Unlock vault to export FHE-ready schema", true);
    return;
  }
  if (personalVaultPassphraseInput) personalVaultPassphraseInput.value = "";
  const blob = new Blob([JSON.stringify(res.exportPayload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `living-history-fhe-ready-${scheme}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast(`Exported FHE-ready (${scheme.toUpperCase()}) schema locally`);
});

vaultClearBtn?.addEventListener("click", async () => {
  const res = await api.runtime.sendMessage({ type: "PERSONAL_VAULT_CLEAR" });
  if (res?.ok) {
    unlockedPersonalVault = null;
    if (res.status) appState.personalVaultStatus = res.status;
    if (personalVaultPassphraseInput) personalVaultPassphraseInput.value = "";
    if (personalVaultCurrentPassphraseInput) personalVaultCurrentPassphraseInput.value = "";
    renderPersonalVaultStatus();
    renderUnlockedPersonalVaultEntries();
    showToast("Cleared local encrypted vault");
  }
});

personalVaultSearchInput?.addEventListener("input", () => renderUnlockedPersonalVaultEntries());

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
  focusedPageContext = null;
  chatHistory = [
    {
      role: "assistant",
      content: "Switched back to all your Living History sessions. What would you like to ask?",
    },
  ];
  renderChat();
});

askThisPageBtn?.addEventListener("click", async () => {
  if (chatSending) return;
  askThisPageBtn.disabled = true;
  askThisPageBtn.textContent = "Reading...";
  try {
    const res = await api.runtime.sendMessage({ type: "EXTRACT_ACTIVE_PAGE" });
    if (!res?.ok || !res.page) {
      showToast(res?.error || "Could not read this page (Privacy Shield may exclude it).", true);
      chatHistory.push({
        role: "assistant",
        content: res?.error || "Privacy Shield couldn't read this tab (protected or internal browser page).",
      });
      renderChat();
      return;
    }
    focusedSessionId = "";
    focusedPageContext = res.page;
    chatHistory = [
      {
        role: "assistant",
        content: res.page.contentScriptUnavailable
          ? `Loaded "${res.page.title}" (${res.page.host}). Refresh this tab once if you'd like full article text extracted too.`
          : `Loaded "${res.page.title}" (${res.page.host})${res.page.selection ? " — including your selected text!" : "."}`,
      },
    ];
    renderChat();
    await sendChatMessage("Summarize this page and extract 3-5 concise key takeaways.");
  } catch (err) {
    showToast(err instanceof Error ? err.message : "Could not read active tab", true);
  } finally {
    askThisPageBtn.disabled = false;
    askThisPageBtn.textContent = "📄 Ask This Page";
  }
});

pinSelectionBtn?.addEventListener("click", async () => {
  if (!focusedPageContext?.selection) return;
  pinSelectionBtn.disabled = true;
  try {
    const res = await api.runtime.sendMessage({
      type: "PIN_PAGE_HIGHLIGHT",
      url: focusedPageContext.url,
      pathClean: focusedPageContext.pathClean,
      title: focusedPageContext.title,
      topic: focusedPageContext.topic,
      sessionId: focusedPageContext.sessionId,
      kind: "highlight",
      text: focusedPageContext.selection,
    });
    if (res?.ok) {
      if (Array.isArray(res.localSessions)) {
        appState.localSessions = res.localSessions;
        renderSessions();
      }
      showToast(
        res.vaultOnly
          ? "Personal Vault is locked — sealed selection to encrypted vault inbox only"
          : res.vaultSaved
            ? "Pinned selection to session & encrypted local vault"
            : `Pinned to session (vault warning: ${res.vaultError || "unlock to sync"})`
      );
    } else {
      showToast(res?.error || "Could not pin selection", true);
    }
  } finally {
    pinSelectionBtn.disabled = false;
  }
});

chatForm.addEventListener("submit", (e) => {
  e.preventDefault();
  void sendChatMessage();
});

chatModelQuickSelect?.addEventListener("change", () => {
  void applyModelSelection(chatModelQuickSelect.value);
});

settingsModelSelect?.addEventListener("change", () => {
  void applyModelSelection(settingsModelSelect.value);
});

connectOpenRouterBtn?.addEventListener("click", async () => {
  if (api.permissions?.request) {
    // Call permissions.request directly in click handler so Firefox/GeckoView preserves user gesture
    const granted = await api.permissions
      .request({ origins: [OPENROUTER_PERMISSION_PATTERN] })
      .catch(() => false);
    if (!granted) {
      showToast("Allow openrouter.ai permission (or tap ⤢ full-tab view to connect)", true);
      return;
    }
  }
  connectOpenRouterBtn.disabled = true;
  connectOpenRouterBtn.textContent = "Opening OpenRouter...";
  try {
    const res = await api.runtime.sendMessage({ type: "START_OPENROUTER_OAUTH" });
    if (!res?.ok) {
      showToast(res?.error || "Could not start OpenRouter OAuth", true);
      return;
    }
    showToast("Finish signing in on the OpenRouter tab — this sidebar will connect automatically!");
  } finally {
    connectOpenRouterBtn.disabled = false;
    connectOpenRouterBtn.textContent = "🔐 Sign in with OpenRouter (OAuth)";
  }
});

saveCustomModelBtn?.addEventListener("click", async () => {
  const candidate = (customModelIdInput?.value || "").trim();
  if (!isValidOpenRouterModelId(candidate)) {
    showToast("Enter a valid model ID like openai/gpt-4o or anthropic/claude-3.5-sonnet", true);
    return;
  }
  await applyModelSelection(candidate);
});

refreshModelsBtn?.addEventListener("click", async () => {
  refreshModelsBtn.disabled = true;
  refreshModelsBtn.textContent = "Loading...";
  try {
    const res = await api.runtime.sendMessage({ type: "FETCH_OPENROUTER_MODELS" });
    if (!res?.ok) {
      showToast(res?.error || "Could not refresh models", true);
      return;
    }
    appState.openRouterModels = res.openRouterModels;
    renderModelControls();
    showToast(`Loaded ${res.openRouterModels.length} OpenRouter models`);
  } finally {
    refreshModelsBtn.disabled = false;
    refreshModelsBtn.textContent = "↻ Refresh";
  }
});

disconnectOpenRouterBtn?.addEventListener("click", async () => {
  const res = await api.runtime.sendMessage({ type: "DISCONNECT_OPENROUTER" });
  if (res?.ok) {
    appState.settings = res.settings;
    if (res.aiAuth) appState.aiAuth = res.aiAuth;
    renderModelControls();
    showToast("Disconnected OpenRouter — back to Google Gemini (Default)");
  }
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

edgeDpToggle?.addEventListener("change", async () => {
  const res = await api.runtime.sendMessage({
    type: "SET_EDGE_DP",
    edgeDpEnabled: edgeDpToggle.checked,
    ephemeralNodeRotation: edgeDpToggle.checked,
  });
  if (res?.ok) {
    appState.settings = res.settings;
    showToast(
      edgeDpToggle.checked
        ? "Edge DP (k-RR + 6h rotating ID) enabled"
        : "Edge DP paused — standard clamped trend rollup"
    );
  }
});

verifyNowBtn.addEventListener("click", async () => {
  verifyNowBtn.disabled = true;
  verifyNowBtn.textContent = "Checking...";
  let res = null;
  try {
    res = await api.runtime.sendMessage({ type: "RUN_WITNESS_NOW" });
  } catch (err) {
    res = { ok: false, error: err instanceof Error ? err.message : "Network error" };
  } finally {
    verifyNowBtn.disabled = false;
    verifyNowBtn.textContent = "Check Now";
  }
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
  const nextVal = syncKeyInput.value.trim();
  const payload = nextVal
    ? { type: "SAVE_SETTINGS", livingHistorySyncKey: nextVal }
    : { type: "SAVE_SETTINGS", unlinkSyncKey: true };
  const res = await api.runtime.sendMessage(payload);
  if (!res?.ok) {
    showToast(res?.error || "Invalid Sync Key", true);
    return;
  }
  syncKeyInput.value = "";
  appState.settings = res.settings;
  renderSettings();
  if (appState.settings.livingHistorySyncKeyLinked) {
    void loadContextGrants();
    if (Array.isArray(appState.savedOptInSubjectHashes) && appState.savedOptInSubjectHashes.length > 0) {
      void runComplianceLookup(appState.savedOptInSubjectHashes, { quiet: true, persistHashes: false });
    }
  } else {
    currentOfferBoxOffers = [];
    currentOptInItems = [];
    optInChecked = false;
    offerBoxLastError = "";
    renderOptInResults();
  }
  renderOfferBox();
  showToast(appState.settings.livingHistorySyncKeyLinked ? "Cloud backup linked!" : "Cloud backup unlinked");
});

saveCustomNodeBtn?.addEventListener("click", async () => {
  const raw = (customNodeUrlInput?.value || "").trim().replace(/\/+$/, "");
  if (!raw) {
    const res = await api.runtime.sendMessage({ type: "SAVE_SETTINGS", nodeUrl: "" });
    if (res?.ok) {
      appState.settings = res.settings;
      renderSettings();
      showToast("Reset to default FTDP node");
    }
    return;
  }
  const check = validateCustomNodeUrl(raw, false);
  if (!check.ok) {
    showToast(check.error || "Invalid custom node URL", true);
    return;
  }
  if (api.permissions?.request && check.permissionPattern) {
    // Call permissions.request directly in click handler so Firefox/GeckoView preserves user gesture
    const granted = await api.permissions
      .request({ origins: [check.permissionPattern] })
      .catch(() => false);
    if (!granted) {
      showToast("Host permission denied (sidebar permission prompt was dismissed) — try from full-tab view ⤢", true);
      return;
    }
  }
  const res = await api.runtime.sendMessage({ type: "SAVE_SETTINGS", nodeUrl: check.origin });
  if (!res?.ok) {
    showToast(res?.error || "Could not save custom node URL", true);
    return;
  }
  appState.settings = res.settings;
  renderSettings();
  showToast(`Custom verification node set: ${check.host}`);
});

resetCustomNodeBtn?.addEventListener("click", async () => {
  const res = await api.runtime.sendMessage({ type: "SAVE_SETTINGS", nodeUrl: "" });
  if (res?.ok) {
    appState.settings = res.settings;
    renderSettings();
    showToast("Reset to default FTDP node");
  }
});

addWatchtowerBtn?.addEventListener("click", async () => {
  const raw = (watchtowerUrlInput?.value || "").trim().replace(/\/+$/, "");
  if (!raw) return;
  const check = validateCustomNodeUrl(raw, false);
  if (!check.ok) {
    showToast(check.error || "Invalid watchtower URL", true);
    return;
  }
  const current = Array.isArray(appState.settings.watchtowerUrls) ? appState.settings.watchtowerUrls : [];
  if (current.some((u) => u.toLowerCase() === check.origin.toLowerCase())) {
    if (watchtowerUrlInput) watchtowerUrlInput.value = "";
    showToast("Watchtower replica already added");
    return;
  }
  if (current.length >= 5) {
    showToast("Maximum of 5 secondary watchtower replicas reached", true);
    return;
  }
  if (api.permissions?.request && check.permissionPattern) {
    // Call permissions.request directly in click handler so Firefox/GeckoView preserves user gesture
    const granted = await api.permissions
      .request({ origins: [check.permissionPattern] })
      .catch(() => false);
    if (!granted) {
      showToast("Host permission denied — try adding from full-tab view ⤢", true);
      return;
    }
  }
  const res = await api.runtime.sendMessage({
    type: "SAVE_SETTINGS",
    watchtowerUrls: [...current, check.origin],
  });
  if (!res?.ok) {
    showToast(res?.error || "Could not save watchtower URL", true);
    return;
  }
  appState.settings = res.settings;
  if (watchtowerUrlInput) watchtowerUrlInput.value = "";
  renderSettings();
  showToast(`Added watchtower replica: ${check.host}`);
});

forceRevokeBtn?.addEventListener("click", async () => {
  forceRevokeBtn.disabled = true;
  forceRevokeBtn.textContent = "Pausing...";
  try {
    const pubkey = (forceRevokePubkeyInput?.value || "").trim();
    const res = await api.runtime.sendMessage({
      type: "PREPARE_FORCE_REVOKE",
      userSolanaPubkey: pubkey,
      unionId: "*",
    });
    if (res?.ok) {
      appState.settings = { ...appState.settings, selectedUnionIds: [] };
      renderSettings();
      const tmpl = res.data?.memoTemplate;
      const expectedMsg =
        tmpl &&
        tmpl.p === "ftdp" &&
        tmpl.v === 1 &&
        tmpl.t === "revoke" &&
        tmpl.u === "*" &&
        tmpl.w === pubkey &&
        typeof tmpl.ch === "string" &&
        /^0x[0-9a-f]{64}$/i.test(tmpl.ch) &&
        typeof tmpl.ts === "number" &&
        Number.isFinite(tmpl.ts) &&
        typeof tmpl.n === "string" &&
        /^[0-9a-f]{8,64}$/i.test(tmpl.n)
          ? `ftdp:revoke:v1|u=${tmpl.u}|w=${tmpl.w}|ch=${tmpl.ch}|ts=${tmpl.ts}|n=${tmpl.n}`
          : "";
      if (tmpl && expectedMsg && res.data?.signingMessage === expectedMsg && forceRevokeOutputEl) {
        const memoJson = JSON.stringify(tmpl, null, 2);
        forceRevokeOutputEl.style.display = "block";
        forceRevokeOutputEl.textContent = `Unsigned message — sign with your Solana wallet & place Base58 signature in "s":\n${expectedMsg}\n\nSPL Memo (${res.data.estimatedSignedBytes}/${res.data.maxBytes}B):\n${memoJson}`;
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(expectedMsg).catch(() => {});
        }
        showToast("Unions paused + unsigned revoke memo ready (copied)!");
      } else {
        showToast(res.message || "All Data Unions paused locally");
      }
    } else {
      showToast(res?.error || "Local unions paused; L1 memo prep failed", true);
    }
  } finally {
    forceRevokeBtn.disabled = false;
    forceRevokeBtn.textContent = "Pause & Prep Memo";
  }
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

let confirmClearArmed = false;
clearHistoryBtn.addEventListener("click", async () => {
  if (!confirmClearArmed) {
    confirmClearArmed = true;
    clearHistoryBtn.textContent = "Confirm Clear?";
    setTimeout(() => {
      confirmClearArmed = false;
      clearHistoryBtn.textContent = "Clear All";
    }, 4000);
    return;
  }
  confirmClearArmed = false;
  clearHistoryBtn.textContent = "Clear All";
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
    renderSavedOptInHashes();
    renderOptInResults();
    renderOfferBox();
    void loadContextGrants();
    if (
      appState.settings.livingHistorySyncKeyLinked &&
      Array.isArray(appState.savedOptInSubjectHashes) &&
      appState.savedOptInSubjectHashes.length > 0
    ) {
      void runComplianceLookup(appState.savedOptInSubjectHashes, {
        quiet: true,
        persistHashes: false,
      });
    }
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

function renderByocVaultControls() {
  if (traitTopicSelect) {
    const counts = new Map();
    for (const s of appState.localSessions || []) {
      for (const t of s.topics || []) {
        const slug = String(t || "").trim().toLowerCase();
        if (!slug || slug === "general-web") continue;
        counts.set(slug, (counts.get(slug) || 0) + 1);
      }
    }
    const sortedTopics = Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([slug]) => slug);
    const prev = traitTopicSelect.value;
    traitTopicSelect.replaceChildren();
    if (sortedTopics.length === 0) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "Browse a topic first...";
      traitTopicSelect.appendChild(opt);
    } else {
      for (const slug of sortedTopics) {
        const opt = document.createElement("option");
        opt.value = slug;
        opt.textContent = `${slug} (${counts.get(slug)})`;
        traitTopicSelect.appendChild(opt);
      }
      if (prev && sortedTopics.includes(prev)) traitTopicSelect.value = prev;
    }
  }

  if (traitProofListEl) {
    traitProofListEl.replaceChildren();
    for (const p of (appState.localTraitProofs || []).slice(0, 4)) {
      const row = document.createElement("div");
      row.style.cssText =
        "background: rgba(5,150,105,0.12); border: 1px solid rgba(52,211,153,0.35); border-radius: 7px; padding: 6px 8px; display: flex; flex-direction: column; gap: 3px";
      const txt = document.createElement("div");
      txt.style.color = "#86efac";
      txt.textContent = `${p.localGroth16Verified ? "✓ Groth16" : "⚠ Unverified"} · ${p.claimText}`;
      const btnRow = document.createElement("div");
      btnRow.style.cssText = "display: flex; flex-wrap: wrap; gap: 6px; align-items: center";
      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "btn-link";
      copyBtn.textContent = "Copy Verify URL";
      copyBtn.addEventListener("click", () => {
        void navigator.clipboard?.writeText(p.verifyUrl || "").then(() => showToast("Copied ZK trait verify URL"));
      });
      const sizeSpan = document.createElement("span");
      sizeSpan.style.cssText = "color: #94a3b8; font-size: 8.5px";
      sizeSpan.textContent = `${p.proofByteLength || 196} B · 0 PII`;
      btnRow.appendChild(copyBtn);
      btnRow.appendChild(sizeSpan);
      row.appendChild(txt);
      row.appendChild(btnRow);
      traitProofListEl.appendChild(row);
    }
  }

  const hasSync = Boolean(appState.settings.livingHistorySyncKeyLinked);
  if (byocGrantsSection) byocGrantsSection.hidden = !hasSync;
  if (contextGrantsListEl && hasSync) {
    contextGrantsListEl.replaceChildren();
    for (const g of (appState.contextGrants || []).slice(0, 6)) {
      const card = document.createElement("div");
      card.style.cssText =
        "background: rgba(2,16,25,0.55); border: 1px solid rgba(148,163,184,0.22); border-radius: 7px; padding: 5px 7px; font-size: 9px; color: #cde6f2; display: flex; flex-direction: column; gap: 4px";
      const head = document.createElement("div");
      head.style.cssText = "display: flex; flex-wrap: wrap; justify-content: space-between; gap: 6px";
      const title = document.createElement("strong");
      title.textContent = `${g.appName} (${g.scope})`;
      const st = document.createElement("span");
      st.style.color = g.status === "active" ? "#86efac" : "#fca5a5";
      st.textContent = g.status;
      head.appendChild(title);
      head.appendChild(st);
      card.appendChild(head);
      if (g.status === "active") {
        const actions = document.createElement("div");
        actions.style.cssText = "display: flex; flex-wrap: wrap; gap: 6px";
        const revBtn = document.createElement("button");
        revBtn.type = "button";
        revBtn.className = "btn-danger-soft";
        revBtn.style.marginLeft = "0";
        revBtn.textContent = "Revoke";
        revBtn.addEventListener("click", async () => {
          const r = await api.runtime.sendMessage({ type: "REVOKE_CONTEXT_GRANT", grantId: g.id });
          if (r?.ok) {
            showToast(`Revoked ${g.appName}`);
            void loadContextGrants();
          } else {
            showToast(r?.error || "Revoke failed", true);
          }
        });
        const ksBtn = document.createElement("button");
        ksBtn.type = "button";
        ksBtn.className = "btn-soft";
        ksBtn.textContent = "⚡ Solana Kill Switch";
        ksBtn.addEventListener("click", async () => {
          const pubkey = (forceRevokePubkeyInput?.value || "").trim();
          if (!pubkey) {
            showToast("Enter your Solana address in Advanced · Escape Hatch first", true);
            return;
          }
          const r = await api.runtime.sendMessage({
            type: "PREPARE_GRANT_KILL_SWITCH",
            grantId: g.id,
            solanaPubkey: pubkey,
          });
          if (r?.ok && r.data?.memoTemplate) {
            const tmpl = r.data.memoTemplate;
            const memoJson = JSON.stringify(tmpl, null, 2);
            const signingMsg = typeof r.data.signingMessage === "string" && r.data.signingMessage.trim()
              ? r.data.signingMessage.trim()
              : "";
            if (signingMsg) {
              void navigator.clipboard?.writeText(signingMsg).catch(() => {});
              if (forceRevokeOutputEl) {
                forceRevokeOutputEl.style.display = "block";
                forceRevokeOutputEl.textContent = `Unsigned message — sign with your Solana wallet & place Base58 signature in "s":\n${signingMsg}\n\nSPL Memo:\n${memoJson}`;
              }
              showToast("Copied unsigned revoke signing message");
            } else {
              void navigator.clipboard?.writeText(memoJson).catch(() => {});
              if (forceRevokeOutputEl) {
                forceRevokeOutputEl.style.display = "block";
                forceRevokeOutputEl.textContent = memoJson;
              }
              showToast("Copied unsigned Solana SPL Memo kill switch");
            }
          } else {
            showToast(r?.error || "Kill switch prep failed", true);
          }
        });
        actions.appendChild(revBtn);
        actions.appendChild(ksBtn);
        card.appendChild(actions);
      }
      contextGrantsListEl.appendChild(card);
    }
  }
}

async function loadContextGrants() {
  if (!appState.settings.livingHistorySyncKeyLinked) return;
  const res = await api.runtime.sendMessage({ type: "LIST_CONTEXT_GRANTS" });
  if (res?.ok && Array.isArray(res.data?.data)) {
    appState.contextGrants = res.data.data;
    renderByocVaultControls();
  }
}

copyTasteGraphBtn?.addEventListener("click", async () => {
  const res = await api.runtime.sendMessage({ type: "COPY_PORTABLE_CONTEXT", scope: "traits_only" });
  if (res?.ok && res.summary?.markdown) {
    await navigator.clipboard?.writeText(res.summary.markdown);
    showToast("Copied zero-URL taste graph! Paste into any AI app.");
  } else {
    showToast("Could not build taste graph", true);
  }
});

generateTraitProofBtn?.addEventListener("click", async () => {
  const topic = traitTopicSelect?.value || "";
  if (!topic) {
    showToast("Browse a site first so there is a topic to prove", true);
    return;
  }
  generateTraitProofBtn.disabled = true;
  try {
    const res = await api.runtime.sendMessage({
      type: "PROVE_LOCAL_TRAIT",
      topic,
      regionCohort: (traitRegionInput?.value || "").trim().toUpperCase() || undefined,
    });
    if (res?.ok) {
      appState.localTraitProofs = res.localTraitProofs || [];
      renderByocVaultControls();
      showToast(res.proof?.localGroth16Verified ? "ZK trait proof verified locally!" : "ZK trait proof generated");
    } else {
      showToast(res?.error || "Trait proof failed", true);
    }
  } finally {
    generateTraitProofBtn.disabled = false;
  }
});

exportEncryptedVaultBtn?.addEventListener("click", async () => {
  const passphrase = vaultPassphraseInput?.value || "";
  if (passphrase.length < 8) {
    showToast("Enter a passphrase of at least 8 characters", true);
    return;
  }
  const res = await api.runtime.sendMessage({ type: "EXPORT_ENCRYPTED_VAULT", passphrase });
  if (res?.ok && res.bundle) {
    const blob = new Blob([JSON.stringify(res.bundle, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `living-history-vault-${new Date().toISOString().slice(0, 10)}.ftdp-vault.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`Exported ${res.bundle.sessionCount} AES-256-GCM encrypted session(s)`);
  } else {
    showToast(res?.error || "Export failed", true);
  }
});

importEncryptedVaultInput?.addEventListener("change", async () => {
  const file = importEncryptedVaultInput.files?.[0];
  importEncryptedVaultInput.value = "";
  if (!file) return;
  const passphrase = vaultPassphraseInput?.value || "";
  if (passphrase.length < 8) {
    showToast("Enter the vault passphrase (8+ chars) before importing", true);
    return;
  }
  try {
    const parsed = JSON.parse(await file.text());
    const res = await api.runtime.sendMessage({ type: "IMPORT_ENCRYPTED_VAULT", bundle: parsed, passphrase });
    if (res?.ok) {
      showToast(`Imported ${res.importedCount} encrypted session(s)!`);
      void loadAll();
    } else {
      showToast(res?.error || "Import failed", true);
    }
  } catch {
    showToast("Invalid .ftdp-vault.json file", true);
  }
});

refreshGrantsBtn?.addEventListener("click", () => void loadContextGrants());

async function sha256PrefixedLocal(str) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
  return "0x" + Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function normalizeE164Local(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  const hasPlus = s.startsWith("+");
  let digits = s.replace(/\D/g, "");
  if (!digits) return "";
  if (!hasPlus && digits.length === 10) digits = "1" + digits;
  const out = "+" + digits;
  return /^\+[1-9]\d{6,14}$/.test(out) ? out : "";
}

async function deriveLocalSubjectHashes(depIdRaw, identifierRaw) {
  const rawId = String(identifierRaw || "").trim();
  const depId = String(depIdRaw || "").trim();
  if (!rawId) {
    return { ok: false, error: "Enter an email, +1 phone, or 0x subjectHash" };
  }
  if (/^0x[0-9a-f]{64}$/i.test(rawId)) {
    return { ok: true, hashes: [rawId.toLowerCase()] };
  }
  if (!depId) {
    return {
      ok: false,
      error: "Enter the site Deployment ID to hash email/phone locally, or paste a 0x subjectHash.",
    };
  }
  if (rawId.includes("@")) {
    return { ok: true, hashes: [await sha256PrefixedLocal(`${depId}:contact:${rawId.toLowerCase()}`)] };
  }
  const e164 = normalizeE164Local(rawId);
  if (!e164) {
    return { ok: false, error: "Enter a valid email, phone number, or 0x SHA-256 hash" };
  }
  return { ok: true, hashes: [await sha256PrefixedLocal(`${depId}:phone:${e164}`)] };
}

let currentLocalMatchedOffers = [];
let currentCohortPasses = [];
let currentBlindFollows = [];
let currentBlindDrops = [];
let activeVerifiedSiteDomain = "";

function isSafeHttpsUrlLocal(raw) {
  try {
    const u = new URL(String(raw || "").trim());
    if (u.protocol !== "https:") return false;
    if (u.username || u.password) return false;
    const h = u.hostname.toLowerCase();
    if (!h || !h.includes(".") || h.includes(":")) return false;
    if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return false;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) {
      const [a, b] = h.split(".").map(Number);
      if (a === 10 || a === 127 || a === 0 || (a === 169 && b === 254)) return false;
      if ((a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return false;
      if (a === 100 && b >= 64 && b <= 127) return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function refreshLocalRetargeting(forceRefresh = false) {
  try {
    const res = await api.runtime.sendMessage({
      type: "SYNC_LOCAL_RETARGETING_OFFERS",
      forceRefresh,
      vaultPassphrase: String(personalVaultPassphraseInput?.value || ""),
    });
    if (res?.ok) {
      currentLocalMatchedOffers = Array.isArray(res.matchedOffers) ? res.matchedOffers : [];
      currentCohortPasses = Array.isArray(res.cohortPasses) ? res.cohortPasses : [];
      currentBlindFollows = Array.isArray(res.blindFollows) ? res.blindFollows : [];
      currentBlindDrops = Array.isArray(res.blindDrops) ? res.blindDrops : [];
      renderOfferBox();
      renderBlindFollowCard();
      renderCohortPasses();
    }
  } catch {
    // non-fatal
  }
}

function renderBlindFollowCard() {
  if (!blindFollowCard || !blindFollowDomainEl || !toggleBlindFollowBtn) return;
  if (!activeVerifiedSiteDomain) {
    blindFollowCard.hidden = true;
    return;
  }
  const cleanHost = activeVerifiedSiteDomain.toLowerCase().replace(/^www\./, "");
  const isFollowing = currentBlindFollows.some((f) => f && f.domain === cleanHost);
  blindFollowCard.hidden = false;
  blindFollowDomainEl.textContent = cleanHost;
  if (blindFollowSubEl) {
    blindFollowSubEl.textContent = isFollowing
      ? "✓ Alerts active (domain shared on subscribe · 0 email)"
      : "Verified site · domain shared on subscribe · 0 email";
  }
  toggleBlindFollowBtn.textContent = isFollowing ? "Unfollow" : "🔔 Notify me (0 email)";
}

function renderCohortPasses() {
  if (!cohortPassListEl) return;
  cohortPassListEl.replaceChildren();
  if (currentCohortPasses.length === 0) {
    const empty = document.createElement("div");
    empty.className = "setting-desc";
    empty.textContent = "Browse normally to derive anonymous weekly cohorts (0 URLs shared).";
    cohortPassListEl.appendChild(empty);
    return;
  }
  for (const c of currentCohortPasses) {
    const pill = document.createElement("div");
    pill.className = "cohort-pass-pill";
    const keySpan = document.createElement("strong");
    keySpan.textContent = c.cohortKey;
    const metaSpan = document.createElement("span");
    metaSpan.textContent = `${c.dwellTier} · ${c.sessionBucket} sessions`;
    pill.append(keySpan, metaSpan);
    cohortPassListEl.appendChild(pill);
  }
}

toggleBlindFollowBtn?.addEventListener("click", async () => {
  if (!activeVerifiedSiteDomain) return;
  toggleBlindFollowBtn.disabled = true;
  try {
    const res = await api.runtime.sendMessage({
      type: "TOGGLE_BLIND_DOMAIN_FOLLOW",
      domain: activeVerifiedSiteDomain,
    });
    if (res?.ok) {
      await refreshLocalRetargeting(false);
    } else {
      offerBoxLastError = res?.error || "Could not update follow status";
      renderOfferBox();
    }
  } finally {
    toggleBlindFollowBtn.disabled = false;
  }
});

function setOfferBoxDrawerOpen(open) {
  if (!offerBoxDrawer || !offerBoxBtn) return;
  const next = Boolean(open);
  offerBoxDrawer.hidden = !next;
  offerBoxBtn.setAttribute("aria-expanded", next ? "true" : "false");
  if (next) {
    renderOfferBox();
    void refreshLocalRetargeting(true);
  }
}

function openOptInConsentSettings() {
  setOfferBoxDrawerOpen(false);
  switchTab("settings");
  if (complianceOptInsDetails) complianceOptInsDetails.open = true;
  complianceOptInsDetails?.scrollIntoView({ behavior: "smooth" });
}

function renderSavedOptInHashes() {
  if (!savedOptInHashesRow || !savedOptInHashesText) return;
  const count = Array.isArray(appState.savedOptInSubjectHashes)
    ? appState.savedOptInSubjectHashes.length
    : 0;
  savedOptInHashesRow.hidden = count === 0;
  savedOptInHashesText.textContent =
    count === 1
      ? "1 local SHA-256 hash saved for OfferBox alerts"
      : `${count} local SHA-256 hashes saved for OfferBox alerts`;
}

function openSolanaForceRevokePanel(siteHint = "") {
  const details = forceRevokePubkeyInput?.closest("details");
  if (details) details.open = true;
  forceRevokePubkeyInput?.scrollIntoView({ behavior: "smooth", block: "center" });
  forceRevokePubkeyInput?.focus();
  if (siteHint) {
    showToast(`Site requires signed override — enter your Solana pubkey to force-revoke ${siteHint}`);
  }
}

function getUnifiedOptInReceipts() {
  const stored = Array.isArray(appState.localOptInReceipts) ? appState.localOptInReceipts : [];
  if (stored.length > 0) return stored;
  return Array.isArray(currentOptInItems)
    ? currentOptInItems.map((it) => ({
        ...it,
        id: it.id || `rcp_${it.consentId || it.deploymentId || it.consentProofHash || Math.random()}`,
      }))
    : [];
}

function renderOptInResults() {
  if (!optInResultsListEl) return;
  optInResultsListEl.replaceChildren();
  const items = getUnifiedOptInReceipts();
  const activeCount = items.filter((i) => i.status !== "revoked").length;
  const revokedCount = items.filter((i) => i.status === "revoked").length;

  if (optInSummaryRow && optInSummaryText) {
    optInSummaryRow.hidden = items.length === 0;
    optInSummaryText.textContent = `${activeCount} active · ${revokedCount} revoked`;
  }
  if (revokeAllOptInsBtn) {
    revokeAllOptInsBtn.hidden = activeCount === 0;
    revokeAllOptInsBtn.disabled = false;
  }

  if (items.length === 0) {
    const empty = document.createElement("div");
    empty.className = "setting-desc";
    empty.textContent = optInChecked
      ? "No matching opt-in proofs found for this hash."
      : "No saved opt-in receipts yet. Sites using data-ftdp-compliance-list forms appear here automatically when you opt in.";
    optInResultsListEl.appendChild(empty);
    return;
  }

  for (const item of items) {
    const row = document.createElement("div");
    row.style.cssText =
      "padding:7px 8px;border-radius:8px;background:rgba(2,16,25,0.65);border:1px solid rgba(104,199,189,0.25);display:flex;flex-direction:column;gap:4px";

    const headRow = document.createElement("div");
    headRow.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:6px";
    const title = document.createElement("div");
    title.style.fontWeight = "700";
    title.style.color =
      item.status === "revoked"
        ? "#fca5a5"
        : item.status === "revoke_requested"
          ? "#fcd34d"
          : "#86efac";
    const statusLabel =
      item.status === "revoked"
        ? "REVOKED"
        : item.status === "revoke_requested"
          ? "REVOKE REQUESTED"
          : "ACTIVE";
    title.textContent = `${item.siteName || item.domain || item.deploymentId} · ${statusLabel}`;

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn-link";
    delBtn.textContent = "×";
    delBtn.title = "Remove from local inbox";
    delBtn.addEventListener("click", async () => {
      const res = await api.runtime.sendMessage({ type: "DELETE_LOCAL_OPTIN_RECEIPT", receiptId: item.id });
      if (res?.ok && Array.isArray(res.localOptInReceipts)) {
        appState.localOptInReceipts = res.localOptInReceipts;
        renderOptInResults();
      }
    });
    headRow.append(title, delBtn);

    const meta = document.createElement("div");
    meta.style.color = "#9ec0d4";
    meta.style.fontSize = "8.8px";
    const metaParts = [];
    if (item.consentTimestampIso) {
      const dt = new Date(item.consentTimestampIso);
      if (!Number.isNaN(dt.getTime())) metaParts.push(dt.toLocaleDateString());
    }
    if (item.jurisdiction) metaParts.push(item.jurisdiction);
    if (item.listSlug) metaParts.push(item.listSlug);
    if (Array.isArray(item.purposes) && item.purposes.length > 0) metaParts.push(item.purposes.join(", "));
    const legalVer = item.status === "revoked" ? item.revocationTextVersion : item.consentTextVersion;
    if (legalVer) metaParts.push(`text ${legalVer}`);
    meta.textContent = metaParts.join(" · ");

    row.append(headRow, meta);

    const proofHash = item.status === "revoked" ? item.revocationProofHash || item.consentProofHash : item.consentProofHash;
    if (proofHash) {
      const hashLine = document.createElement("div");
      hashLine.style.cssText = "font-size:8.4px;color:#7fb2c8;font-family:monospace;word-break:break-all";
      hashLine.textContent = `Proof: ${String(proofHash).slice(0, 18)}…`;
      if (isSafeHttpsUrlLocal(item.verifyUrl)) {
        const verifyLink = document.createElement("a");
        verifyLink.href = item.verifyUrl;
        verifyLink.target = "_blank";
        verifyLink.rel = "noopener noreferrer";
        verifyLink.textContent = " Verify ↗";
        verifyLink.style.cssText = "color:#67e8f9;font-family:sans-serif;text-decoration:underline";
        hashLine.appendChild(verifyLink);
      }
      row.appendChild(hashLine);
    }

    if (item.revokeNote && item.status === "revoke_requested") {
      const noteLine = document.createElement("div");
      noteLine.style.cssText = "font-size:8.4px;color:#fcd34d";
      noteLine.textContent = String(item.revokeNote).slice(0, 180);
      row.appendChild(noteLine);
    }

    if (item.status !== "revoked") {
      const btnRow = document.createElement("div");
      btnRow.style.cssText = "display:flex;flex-wrap:wrap;gap:5px;margin-top:2px";
      const revokeBtn = document.createElement("button");
      revokeBtn.type = "button";
      revokeBtn.className = "btn-danger-soft";
      revokeBtn.style.marginLeft = "0";
      revokeBtn.textContent = item.status === "revoke_requested" ? "Retry Direct Revoke" : "Request Revoke";
      revokeBtn.addEventListener("click", async () => {
        revokeBtn.disabled = true;
        revokeBtn.textContent = "Requesting...";
        const res = await api.runtime.sendMessage({
          type: "REVOKE_COMPLIANCE_OPTIN",
          receiptId: item.id,
        });
        if (res?.ok && Array.isArray(res.localOptInReceipts)) {
          appState.localOptInReceipts = res.localOptInReceipts;
          renderOptInResults();
          if (res.mode === "api_revoked") {
            showToast(`Direct revoke confirmed on ${item.siteName || item.domain}`);
          } else if (res.metadataOnlyCount > 0 && res.directApiAttemptedCount === 0) {
            showToast(
              `Local receipt has no subjectHash — look up with email/phone below or use ⚡ Solana Force-Revoke.`,
              true
            );
          } else {
            showToast(
              `Marked opt-out requested (direct API requires site auth: ${res.detail || "401/403"}). Use ⚡ Solana Force-Revoke.`,
              true
            );
          }
        } else {
          revokeBtn.disabled = false;
          revokeBtn.textContent = "Request Revoke";
          showToast(res?.error || "Could not request opt-out", true);
        }
      });
      btnRow.appendChild(revokeBtn);

      if (item.needsForceRevoke || item.status === "revoke_requested") {
        const forceBtn = document.createElement("button");
        forceBtn.type = "button";
        forceBtn.className = "btn-soft";
        forceBtn.textContent = "⚡ Solana Force-Revoke";
        forceBtn.addEventListener("click", () => {
          openSolanaForceRevokePanel(item.siteName || item.domain || "this site");
        });
        btnRow.appendChild(forceBtn);
      }
      row.appendChild(btnRow);
    }

    optInResultsListEl.appendChild(row);
  }
}

function renderOfferBox() {
  const offerCount =
    currentOfferBoxOffers.length + currentLocalMatchedOffers.length + currentBlindDrops.length;
  const syncLinked = Boolean(appState.settings.livingHistorySyncKeyLinked);
  const savedCount = Array.isArray(appState.savedOptInSubjectHashes)
    ? appState.savedOptInSubjectHashes.length
    : 0;

  if (offerBoxBadge) {
    offerBoxBadge.hidden = offerCount === 0;
    offerBoxBadge.textContent = offerCount > 99 ? "99+" : String(offerCount);
  }
  if (offerBoxBtn) {
    offerBoxBtn.classList.toggle("has-offers", offerCount > 0);
    offerBoxBtn.title =
      offerCount > 0
        ? `Quiet OfferBox — ${offerCount} private offer${offerCount === 1 ? "" : "s"} (0 emails / cookies)`
        : "Quiet OfferBox (0 emails / cookies)";
  }

  if (offerBoxStatusHint) {
    offerBoxStatusHint.replaceChildren();
    if (offerBoxLastError) {
      offerBoxStatusHint.hidden = false;
      offerBoxStatusHint.className = "offerbox-hint error";
      offerBoxStatusHint.textContent = offerBoxLastError;
    } else if (!syncLinked && offerCount === 0) {
      offerBoxStatusHint.hidden = false;
      offerBoxStatusHint.className = "offerbox-hint";
      offerBoxStatusHint.appendChild(
        document.createTextNode(
          "Matched offers appear locally here with 0 cookies or emails. Link a Sync Key only if you also want cross-site receipt OfferBox alerts."
        )
      );
      const linkBtn = document.createElement("button");
      linkBtn.type = "button";
      linkBtn.className = "btn-soft";
      linkBtn.style.alignSelf = "flex-start";
      linkBtn.textContent = "Go to Sync Key";
      linkBtn.addEventListener("click", () => {
        setOfferBoxDrawerOpen(false);
        switchTab("settings");
        syncKeyInput?.scrollIntoView({ behavior: "smooth" });
        syncKeyInput?.focus();
      });
      offerBoxStatusHint.appendChild(linkBtn);
    } else {
      offerBoxStatusHint.hidden = true;
    }
  }

  if (localMatchedOffersListEl) {
    localMatchedOffersListEl.replaceChildren();
    for (const offer of currentLocalMatchedOffers) {
      const card = document.createElement("div");
      card.className = "offerbox-card";
      const top = document.createElement("div");
      top.className = "offerbox-card-top";
      const title = document.createElement("div");
      title.className = "offerbox-card-title";
      title.textContent = `${offer.sponsorName}: ${offer.headline}`;
      top.appendChild(title);
      if (Number(offer.offerUsdc) > 0) {
        const pill = document.createElement("span");
        pill.className = "offerbox-usdc-pill";
        pill.textContent = `$${Number(offer.offerUsdc).toFixed(2)} USDC`;
        top.appendChild(pill);
      }
      const tag = document.createElement("div");
      tag.className = "offerbox-local-tag";
      const tierLabel = offer.attentionTier ? ` · ${offer.attentionTier} (${offer.attentionMultiplier}×)` : "";
      const regionLabel = offer.matchedRegion ? ` · ${offer.matchedRegion}` : "";
      const matchPrefix = offer.heVerified
        ? "HE-Matched"
        : offer.vaultEnriched
          ? "Vault-Matched"
          : "Local Match";
      const sigNote = offer.catalogSignatureVerified
        ? (offer.catalogPinned ? " · sig pinned" : " · sig unpinned")
        : " · unsigned";
      tag.textContent = `${matchPrefix} (${offer.topic}${regionLabel})${tierLabel}${sigNote} · 0 PII sent · ${offer.remainingImpressionsThisWeek}/${offer.maxImpressionsPerWeek} left`;
      const body = document.createElement("div");
      body.className = "offerbox-card-body";
      body.textContent = offer.bodyText || "";
      const actions = document.createElement("div");
      actions.className = "offerbox-card-actions";
      if (isSafeHttpsUrlLocal(offer.ctaUrl)) {
        const cta = document.createElement("a");
        cta.className = "offerbox-cta-link";
        cta.href = offer.ctaUrl;
        cta.target = "_blank";
        cta.rel = "noopener noreferrer";
        cta.textContent = "View offer ↗";
        cta.addEventListener("click", () => {
          void api.runtime.sendMessage({
            type: "RECORD_OFFER_NULLIFIER",
            offerId: offer.offerId,
            eventType: "click",
          });
        });
        actions.appendChild(cta);
      }
      const boughtBtn = document.createElement("button");
      boughtBtn.type = "button";
      boughtBtn.className = "btn-link";
      boughtBtn.textContent = "Already bought";
      boughtBtn.title = "Suppress this offer permanently via blinded nullifier (0 email)";
      boughtBtn.addEventListener("click", async () => {
        await api.runtime.sendMessage({
          type: "RECORD_OFFER_NULLIFIER",
          offerId: offer.offerId,
          eventType: "conversion",
        });
        currentLocalMatchedOffers = currentLocalMatchedOffers.filter((i) => i.offerId !== offer.offerId);
        renderOfferBox();
      });
      actions.appendChild(boughtBtn);
      const dismissBtn = document.createElement("button");
      dismissBtn.type = "button";
      dismissBtn.className = "btn-link";
      dismissBtn.textContent = "Dismiss";
      dismissBtn.addEventListener("click", async () => {
        const dRes = await api.runtime.sendMessage({
          type: "DISMISS_LOCAL_OFFER",
          offerId: offer.offerId,
        });
        if (dRes?.ok) {
          currentLocalMatchedOffers = currentLocalMatchedOffers.filter((i) => i.offerId !== offer.offerId);
          renderOfferBox();
        }
      });
      actions.appendChild(dismissBtn);
      card.append(top, tag, body, actions);
      localMatchedOffersListEl.appendChild(card);
    }
  }

  if (blindDropsListEl) {
    blindDropsListEl.replaceChildren();
    for (const drop of currentBlindDrops) {
      const card = document.createElement("div");
      card.className = "offerbox-card";
      const top = document.createElement("div");
      top.className = "offerbox-card-top";
      const title = document.createElement("div");
      title.className = "offerbox-card-title";
      title.textContent = `${drop.domain} (${drop.alertType.replace("_", " ")}): ${drop.headline}`;
      top.appendChild(title);
      if (Number(drop.offerUsdc) > 0) {
        const pill = document.createElement("span");
        pill.className = "offerbox-usdc-pill";
        pill.textContent = `$${Number(drop.offerUsdc).toFixed(2)} USDC`;
        top.appendChild(pill);
      }
      const body = document.createElement("div");
      body.className = "offerbox-card-body";
      body.textContent = drop.bodyText || "";
      card.append(top, body);
      if (isSafeHttpsUrlLocal(drop.ctaUrl)) {
        const cta = document.createElement("a");
        cta.className = "offerbox-cta-link";
        cta.href = drop.ctaUrl;
        cta.target = "_blank";
        cta.rel = "noopener noreferrer";
        cta.textContent = "Open ↗";
        card.appendChild(cta);
      }
      blindDropsListEl.appendChild(card);
    }
  }

  if (offerBoxLookupDetails && syncLinked && savedCount === 0 && offerCount === 0) {
    offerBoxLookupDetails.open = true;
  }

  if (!offerBoxResultsListEl) return;
  offerBoxResultsListEl.replaceChildren();
  if (offerCount === 0) {
    if (optInChecked || savedCount > 0) {
      const empty = document.createElement("div");
      empty.className = "offerbox-empty";
      empty.textContent = "No new offers right now — you're all caught up.";
      offerBoxResultsListEl.appendChild(empty);
    }
    return;
  }
  for (const offer of currentOfferBoxOffers) {
    const card = document.createElement("div");
    card.className = "offerbox-card";
    const top = document.createElement("div");
    top.className = "offerbox-card-top";
    const title = document.createElement("div");
    title.className = "offerbox-card-title";
    title.textContent = `${offer.sponsorName}: ${offer.subject}`;
    top.appendChild(title);
    if (Number(offer.offerUsdc) > 0) {
      const pill = document.createElement("span");
      pill.className = "offerbox-usdc-pill";
      pill.textContent = `$${Number(offer.offerUsdc).toFixed(2)} USDC`;
      top.appendChild(pill);
    }
    const body = document.createElement("div");
    body.className = "offerbox-card-body";
    body.textContent = offer.bodyText || "";
    const dismissBtn = document.createElement("button");
    dismissBtn.type = "button";
    dismissBtn.className = "btn-link";
    dismissBtn.style.alignSelf = "flex-start";
    dismissBtn.textContent = "Dismiss";
    dismissBtn.addEventListener("click", async () => {
      const dRes = await api.runtime.sendMessage({
        type: "DISMISS_OFFERBOX_ITEM",
        campaignId: offer.campaignId,
        subjectHash: offer.subjectHash,
      });
      if (dRes?.ok) {
        currentOfferBoxOffers = currentOfferBoxOffers.filter(
          (item) => !(item.campaignId === offer.campaignId && item.subjectHash === offer.subjectHash)
        );
        renderOfferBox();
        showToast("Offer dismissed");
      } else {
        offerBoxLastError = dRes?.error || "Could not dismiss offer";
        renderOfferBox();
        showToast(offerBoxLastError, true);
      }
    });
    card.append(top, body, dismissBtn);
    offerBoxResultsListEl.appendChild(card);
  }
}

async function runComplianceLookup(hashes, { quiet = false, persistHashes = true } = {}) {
  if (!Array.isArray(hashes) || hashes.length === 0) return { ok: false };
  offerBoxLastError = "";
  const res = await api.runtime.sendMessage({
    type: "CHECK_COMPLIANCE_OPTINS",
    subjectHashes: hashes,
    persistHashes,
  });
  if (!res?.ok) {
    const errText = res?.error || "Could not check opt-ins";
    offerBoxLastError = quiet ? "" : errText;
    renderOfferBox();
    if (!quiet) showToast(errText, true);
    return { ok: false };
  }
  optInChecked = true;
  currentOptInItems = Array.isArray(res.items) ? res.items : [];
  currentOfferBoxOffers = Array.isArray(res.offers) ? res.offers : [];
  if (Array.isArray(res.savedOptInSubjectHashes)) {
    appState.savedOptInSubjectHashes = res.savedOptInSubjectHashes;
  }
  if (Array.isArray(res.localOptInReceipts)) {
    appState.localOptInReceipts = res.localOptInReceipts;
  }
  renderSavedOptInHashes();
  renderOptInResults();
  renderOfferBox();
  if (!quiet && offerBoxLookupDetails && currentOfferBoxOffers.length > 0) {
    offerBoxLookupDetails.open = false;
  }
  return { ok: true };
}

checkOptInsBtn?.addEventListener("click", async () => {
  const derived = await deriveLocalSubjectHashes(optInDepIdInput?.value, optInIdentifierInput?.value);
  if (!derived.ok) {
    showToast(derived.error, true);
    return;
  }
  checkOptInsBtn.disabled = true;
  try {
    const result = await runComplianceLookup(derived.hashes, { quiet: false, persistHashes: true });
    if (result.ok) {
      showToast(`Loaded ${currentOptInItems.length} opt-in receipt${currentOptInItems.length === 1 ? "" : "s"}`);
    }
  } finally {
    checkOptInsBtn.disabled = false;
  }
});

offerBoxCheckBtn?.addEventListener("click", async () => {
  const derived = await deriveLocalSubjectHashes(offerBoxDepIdInput?.value, offerBoxIdentifierInput?.value);
  if (!derived.ok) {
    offerBoxLastError = derived.error;
    renderOfferBox();
    return;
  }
  offerBoxCheckBtn.disabled = true;
  try {
    await runComplianceLookup(derived.hashes, { quiet: false, persistHashes: true });
  } finally {
    offerBoxCheckBtn.disabled = false;
  }
});

revokeAllOptInsBtn?.addEventListener("click", async () => {
  revokeAllOptInsBtn.disabled = true;
  revokeAllOptInsBtn.textContent = "Requesting...";
  try {
    const res = await api.runtime.sendMessage({ type: "REVOKE_ALL_COMPLIANCE_OPTINS" });
    if (res?.ok && Array.isArray(res.localOptInReceipts)) {
      appState.localOptInReceipts = res.localOptInReceipts;
      renderOptInResults();
      if (res.forceRevokeNeededCount > 0) {
        showToast(
          `${res.apiRevokedCount} confirmed via API · ${res.forceRevokeNeededCount} marked requested (use ⚡ Solana Force-Revoke)`,
          true
        );
      } else {
        showToast(`Direct revoke confirmed for ${res.apiRevokedCount} opt-in receipt(s)`);
      }
    } else {
      showToast(res?.error || "Could not request opt-out", true);
    }
  } finally {
    revokeAllOptInsBtn.disabled = false;
    revokeAllOptInsBtn.textContent = "Request All";
  }
});

clearOptInInboxBtn?.addEventListener("click", async () => {
  const res = await api.runtime.sendMessage({ type: "CLEAR_LOCAL_OPTIN_RECEIPTS" });
  if (res?.ok) {
    appState.localOptInReceipts = [];
    currentOptInItems = [];
    renderOptInResults();
    showToast("Cleared local opt-in receipt inbox");
  }
});

forgetOptInHashesBtn?.addEventListener("click", async () => {
  const res = await api.runtime.sendMessage({ type: "FORGET_OPTIN_HASHES", clearReceipts: true });
  if (res?.ok) {
    appState.savedOptInSubjectHashes = [];
    appState.localOptInReceipts = [];
    currentOptInItems = [];
    currentOfferBoxOffers = [];
    optInChecked = false;
    offerBoxLastError = "";
    renderSavedOptInHashes();
    renderOptInResults();
    renderOfferBox();
    showToast("Cleared saved consent hashes & local receipt inbox");
  }
});

offerBoxBtn?.addEventListener("click", () => {
  setOfferBoxDrawerOpen(offerBoxDrawer?.hidden !== false);
});

runHeMatchBtn?.addEventListener("click", async () => {
  runHeMatchBtn.disabled = true;
  const origText = runHeMatchBtn.textContent;
  runHeMatchBtn.textContent = "Computing encrypted match…";
  offerBoxLastError = "";
  try {
    const res = await api.runtime.sendMessage({
      type: "RUN_HE_AUCTION_MATCH",
      vaultPassphrase: String(personalVaultPassphraseInput?.value || ""),
    });
    if (!res?.ok) {
      offerBoxLastError = res?.error || "Encrypted HE auction unavailable";
    } else {
      const heOffers = Array.isArray(res.matchedOffers) ? res.matchedOffers : [];
      const byId = new Map(currentLocalMatchedOffers.map((o) => [o.offerId, o]));
      for (const h of heOffers) {
        byId.set(h.offerId, h);
      }
      currentLocalMatchedOffers = Array.from(byId.values());
      showToast(`HE Match (${res.scheme}): ${heOffers.length} encrypted match(es) out of ${res.evaluatedCount} offer(s)`);
    }
    renderOfferBox();
  } finally {
    runHeMatchBtn.disabled = false;
    runHeMatchBtn.textContent = origText;
  }
});

closeOfferBoxBtn?.addEventListener("click", () => {
  setOfferBoxDrawerOpen(false);
});

openOptInSettingsBtn?.addEventListener("click", () => {
  openOptInConsentSettings();
});

document.addEventListener("click", (evt) => {
  if (!offerBoxDrawer || offerBoxDrawer.hidden) return;
  const target = evt.target;
  if (offerBoxDrawer.contains(target) || offerBoxBtn?.contains(target)) return;
  setOfferBoxDrawerOpen(false);
});

document.addEventListener("keydown", (evt) => {
  if (evt.key === "Escape" && offerBoxDrawer && !offerBoxDrawer.hidden) {
    setOfferBoxDrawerOpen(false);
    offerBoxBtn?.focus();
  }
});

createGrantBtn?.addEventListener("click", async () => {
  const appName = (grantAppNameInput?.value || "").trim();
  if (appName.length < 2) {
    showToast("Enter an AI app name (e.g. Claude Shopping Bot)", true);
    return;
  }
  const res = await api.runtime.sendMessage({
    type: "CREATE_CONTEXT_GRANT",
    appName,
    scope: grantScopeSelect?.value || "traits_only",
    ttlHours: 168,
  });
  if (res?.ok && res.data?.contextToken) {
    grantAppNameInput.value = "";
    if (mintedGrantTokenBox) {
      mintedGrantTokenBox.hidden = false;
      mintedGrantTokenBox.textContent = `Copy once: ${res.data.contextToken}`;
    }
    void navigator.clipboard?.writeText(res.data.contextToken);
    showToast("Created AI context grant & copied token");
    void loadContextGrants();
  } else {
    showToast(res?.error || "Could not create grant", true);
  }
});

sitePadlockBadge?.addEventListener("click", () => {
  setOfferBoxDrawerOpen(true);
});

async function refreshSitePadlock() {
  if (!sitePadlockBadge) return;
  try {
    const res = await api.runtime.sendMessage({ type: "CHECK_SITE_CONSENT_PADLOCK" });
    if (res?.ok && res.verified) {
      activeVerifiedSiteDomain = String(res.domain || "");
      sitePadlockBadge.hidden = false;
      sitePadlockBadge.textContent = `🔒 Verified Permission · ${res.domain}`;
      if (defaultFooterBadge) defaultFooterBadge.hidden = true;
    } else {
      activeVerifiedSiteDomain = "";
      sitePadlockBadge.hidden = true;
      if (defaultFooterBadge) defaultFooterBadge.hidden = false;
    }
    renderBlindFollowCard();
  } catch {
    activeVerifiedSiteDomain = "";
    sitePadlockBadge.hidden = true;
    renderBlindFollowCard();
  }
}

void refreshSitePadlock();
void refreshLocalRetargeting(false);
api.tabs?.onActivated?.addListener?.(() => void refreshSitePadlock());
api.tabs?.onUpdated?.addListener?.((_tabId, changeInfo, tab) => {
  if (tab?.active && (changeInfo?.url || changeInfo?.status === "complete")) {
    void refreshSitePadlock();
  }
});

void loadAll();

// Live-sync the persistent sidebar as browsing continues in the background (without disturbing chat or focused inputs)
api.storage?.onChanged?.addListener((changes, areaName) => {
  if (areaName !== "local") return;
  let headerDirty = false;
  let sessionsDirty = false;
  let settingsDirty = false;

  if (changes.settings?.newValue) {
    // Re-read sanitized settings from background so raw livingHistorySyncKey never enters popup state
    void api.runtime.sendMessage({ type: "GET_FULL_STATE" }).then((res) => {
      if (res?.ok) {
        appState = { ...appState, ...res };
        renderHeader();
        renderChat();
        renderSettings();
      }
    });
  }
  if (Array.isArray(changes.localSessions?.newValue)) {
    appState.localSessions = changes.localSessions.newValue;
    headerDirty = true;
    sessionsDirty = true;
  }
  if (Array.isArray(changes.auditLog?.newValue)) {
    appState.auditLog = changes.auditLog.newValue;
    settingsDirty = true;
  }
  if (changes.localCounts?.newValue) {
    appState.localCounts = changes.localCounts.newValue;
    headerDirty = true;
    settingsDirty = true;
  }
  if (changes.lastLightNodeProof?.newValue) {
    appState.lastLightNodeProof = changes.lastLightNodeProof.newValue;
    settingsDirty = true;
  }
  if (Array.isArray(changes.localTraitProofs?.newValue)) {
    appState.localTraitProofs = changes.localTraitProofs.newValue;
    settingsDirty = true;
  }
  if (Array.isArray(changes.localOptInReceipts?.newValue)) {
    appState.localOptInReceipts = changes.localOptInReceipts.newValue;
    renderOptInResults();
  }
  if (changes.cachedNetworkHealth?.newValue) {
    appState.cachedNetworkHealth = changes.cachedNetworkHealth.newValue;
    settingsDirty = true;
  }
  if (Array.isArray(changes.cachedOpenRouterModels?.newValue)) {
    appState.openRouterModels = changes.cachedOpenRouterModels.newValue;
    settingsDirty = true;
  }
  if (changes.lastOAuthStatus?.newValue) {
    const nextStatus = changes.lastOAuthStatus.newValue;
    if (nextStatus.error && nextStatus.error !== appState.aiAuth?.lastOAuthError) {
      showToast(nextStatus.error, true);
    }
    if (nextStatus.connectedAt && nextStatus.connectedAt !== appState.aiAuth?.lastOAuthConnectedAt) {
      showToast("Connected OpenRouter OAuth! Pick any model above.");
    }
    appState.aiAuth = {
      ...appState.aiAuth,
      lastOAuthError: nextStatus.error || "",
      lastOAuthConnectedAt: nextStatus.connectedAt || 0,
    };
    settingsDirty = true;
  }
  if (changes.aiCredentials) {
    // Re-read sanitized aiAuth summary from background so raw OAuth key never enters popup state
    void api.runtime.sendMessage({ type: "GET_FULL_STATE" }).then((res) => {
      if (res?.ok) {
        appState = { ...appState, ...res };
        renderChat();
        renderSettings();
      }
    });
  }

  if (headerDirty) renderHeader();
  if (sessionsDirty) renderSessions();
  if (settingsDirty) renderSettings();
});
