import React, { useCallback, useEffect, useState } from "react";
import { BrowserDownloadButtons } from "./BrowserDownloadButtons";
import { DEFAULT_NODE_URL, GITHUB_URL } from "../lib/constants";

interface LivingHistoryEntry {
  host: string;
  pathClean: string;
  cleanUrl?: string;
  titleClean: string;
  topic: string;
  intentChannel?: "ecommerce" | "search" | "video" | "social" | "news" | "web";
  intentStage?: string;
  dwellSeconds: number;
  visitedAt: number;
}

interface LivingHistorySession {
  sessionId: string;
  startedAt: number;
  endedAt: number;
  monthKey: string;
  topics: string[];
  entries: LivingHistoryEntry[];
  summary: string;
  note?: string;
  totalDwellSeconds: number;
  lightNodeVerified: boolean;
  source: "extension" | "manual-note" | "import";
}

interface LivingHistoryListResponse {
  sessions: LivingHistorySession[];
  totalInVault: number;
  matchedCount: number;
  timeline: {
    earliestAt: number | null;
    latestAt: number | null;
    totalEntries: number;
    topTopics: Array<{ topic: string; count: number }>;
    monthlyBuckets: Array<{ month: string; count: number }>;
  };
  syncKeyStatus: {
    hasSyncKey: boolean;
    keyPrefix?: string;
    createdAt?: number;
    lastUsedAt?: number;
  };
  vaultEncryption: string;
}

interface LivingHistoryChatMessage {
  role: "user" | "assistant";
  content: string;
  timeWindowLabel?: string;
  matchedSessions?: Array<{
    sessionId: string;
    date: string;
    topics: string[];
    summary: string;
    entryCount: number;
  }>;
  mode?: string;
}

interface LivingHistoryPageProps {
  nodeUrl?: string;
  isSignedIn: boolean;
  authJwt: string;
  onSignIn: () => void;
  onNotify?: (text: string, isError?: boolean) => void;
}

const TIME_PRESETS = [
  { id: "all", label: "All Time", monthsAgo: undefined },
  { id: "1m", label: "1 Month Ago", monthsAgo: 1 },
  { id: "3m", label: "3 Months Ago", monthsAgo: 3 },
  { id: "6m", label: "6 Months Ago", monthsAgo: 6 },
  { id: "12m", label: "1 Year Ago", monthsAgo: 12 },
];

const SUGGESTED_CHAT_PROMPTS = [
  "What was I doing and thinking about 6 months ago?",
  "Summarize my recent browsing sessions and research",
  "What topics have I spent the most time exploring?",
  "Compare what I was reading last month vs. earlier this year",
];

function formatDate(unixSec: number): string {
  try {
    return new Date(unixSec * 1000).toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  } catch {
    return "";
  }
}

function formatDateTime(unixSec: number): string {
  try {
    return new Date(unixSec * 1000).toLocaleString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

export function LivingHistoryPage({
  nodeUrl = DEFAULT_NODE_URL,
  isSignedIn,
  authJwt,
  onSignIn,
  onNotify,
}: LivingHistoryPageProps) {
  const apiBase = (nodeUrl || DEFAULT_NODE_URL).replace(/\/+$/, "");

  const [networkHealth, setNetworkHealth] = useState<{
    activeLightNodes: number;
    totalWitnessAttestations: number;
    totalVerifiedUnions: number;
    groth16VerifiedUnions?: number;
    zeroPiiIntegrityPct: number;
    bonusSharesPerAttestation: number;
  } | null>(null);

  const [vaultData, setVaultData] = useState<LivingHistoryListResponse | null>(null);
  const [loadingVault, setLoadingVault] = useState(false);
  const [vaultError, setVaultError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [selectedTopic, setSelectedTopic] = useState("");
  const [activePreset, setActivePreset] = useState("all");
  const [expandedSessionId, setExpandedSessionId] = useState<string | null>(null);
  const [focusedSessionId, setFocusedSessionId] = useState<string | null>(null);

  // Sync key minting state
  const [mintedSyncKey, setMintedSyncKey] = useState<string | null>(null);
  const [mintingKey, setMintingKey] = useState(false);

  // Quick manual reflection/session check-in form
  const [showAddForm, setShowAddForm] = useState(false);
  const [noteText, setNoteText] = useState("");
  const [noteTopic, setNoteTopic] = useState("ai-research");
  const [noteUrl, setNoteUrl] = useState("");
  const [noteDate, setNoteDate] = useState("");
  const [savingNote, setSavingNote] = useState(false);

  // Living History AI Chat state
  const [chatInput, setChatInput] = useState("");
  const [chatLoading, setChatLoading] = useState(false);
  const [chatMessages, setChatMessages] = useState<LivingHistoryChatMessage[]>([
    {
      role: "assistant",
      content:
        'Ask me anything about your saved browser sessions — for example, **"What was I doing and thinking about 6 months ago?"** or **"What articles did I spend the most time reading?"** Everything stays encrypted in your private Living History Vault.',
    },
  ]);

  // Fetch public Light Node network stats
  useEffect(() => {
    let cancelled = false;
    fetch(`${apiBase}/v1/passport/network`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data) setNetworkHealth(data);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [apiBase]);

  const fetchSessions = useCallback(async () => {
    if (!authJwt) {
      setVaultData(null);
      return;
    }
    setLoadingVault(true);
    setVaultError(null);
    try {
      const params = new URLSearchParams();
      if (searchQuery.trim()) params.set("q", searchQuery.trim());
      if (selectedTopic.trim()) params.set("topic", selectedTopic.trim());
      const presetObj = TIME_PRESETS.find((p) => p.id === activePreset);
      if (presetObj?.monthsAgo) params.set("monthsAgo", String(presetObj.monthsAgo));
      params.set("limit", "60");

      const res = await fetch(`${apiBase}/v1/living-history/sessions?${params.toString()}`, {
        headers: { Authorization: `Bearer ${authJwt}` },
      });
      const json = await res.json();
      if (!res.ok) {
        setVaultError(json.error || `Could not load Living History Vault (HTTP ${res.status})`);
      } else {
        setVaultData(json);
      }
    } catch (err) {
      setVaultError(err instanceof Error ? err.message : "Network error loading Living History Vault");
    } finally {
      setLoadingVault(false);
    }
  }, [apiBase, authJwt, searchQuery, selectedTopic, activePreset]);

  useEffect(() => {
    void fetchSessions();
  }, [fetchSessions]);

  async function handleGenerateSyncKey() {
    if (!authJwt) return;
    setMintingKey(true);
    try {
      const res = await fetch(`${apiBase}/v1/living-history/sync-key`, {
        method: "POST",
        headers: { Authorization: `Bearer ${authJwt}` },
      });
      const json = await res.json();
      if (!res.ok) {
        onNotify?.(json.error || "Failed to generate Sync Key", true);
        return;
      }
      setMintedSyncKey(json.syncKey);
      onNotify?.("Generated new Living History Sync Key! Copy & paste it into your browser extension.");
      void fetchSessions();
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : "Failed to generate Sync Key", true);
    } finally {
      setMintingKey(false);
    }
  }

  async function handleCopyText(label: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      onNotify?.(`Copied ${label} to clipboard!`);
    } catch {
      onNotify?.(`Could not copy ${label}`, true);
    }
  }

  async function handleSaveManualSession(e: React.FormEvent) {
    e.preventDefault();
    if (!authJwt || (!noteText.trim() && !noteUrl.trim())) return;
    setSavingNote(true);
    try {
      const tsSec = noteDate
        ? Math.floor(new Date(`${noteDate}T12:00:00Z`).getTime() / 1000)
        : Math.floor(Date.now() / 1000);
      const entries = noteUrl.trim()
        ? [
            {
              url: noteUrl.trim().startsWith("http") ? noteUrl.trim() : `https://${noteUrl.trim()}`,
              titleClean: noteText.trim().slice(0, 90) || noteUrl.trim(),
              topic: noteTopic.trim() || "personal-reflection",
              dwellSeconds: 180,
              visitedAt: tsSec,
            },
          ]
        : [];

      const res = await fetch(`${apiBase}/v1/living-history/sessions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authJwt}`,
        },
        body: JSON.stringify({
          startedAt: tsSec,
          endedAt: tsSec + 180,
          topics: [noteTopic.trim() || "personal-reflection"],
          note: noteText.trim() || undefined,
          entries,
          source: "manual-note",
          lightNodeVerified: true,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        onNotify?.(json.error || "Could not save session", true);
        return;
      }
      setNoteText("");
      setNoteUrl("");
      setNoteDate("");
      setShowAddForm(false);
      onNotify?.("Saved encrypted session to your Living History Vault!");
      void fetchSessions();
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : "Could not save session", true);
    } finally {
      setSavingNote(false);
    }
  }

  async function handleDeleteSession(sessionId: string) {
    if (!authJwt) return;
    try {
      const res = await fetch(`${apiBase}/v1/living-history/sessions/${encodeURIComponent(sessionId)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${authJwt}` },
      });
      if (res.ok) {
        onNotify?.("Permanently deleted session from your encrypted vault.");
        void fetchSessions();
      }
    } catch {
      onNotify?.("Failed to delete session", true);
    }
  }

  async function handleSendChat(overridePrompt?: string) {
    const prompt = (overridePrompt ?? chatInput).trim();
    if (!prompt || !authJwt || chatLoading) return;

    const historyPayload = chatMessages.slice(-6).map((m) => ({ role: m.role, content: m.content }));
    setChatMessages((prev) => [...prev, { role: "user", content: prompt }]);
    if (!overridePrompt) setChatInput("");
    setChatLoading(true);

    try {
      const res = await fetch(`${apiBase}/v1/living-history/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authJwt}`,
        },
        body: JSON.stringify({
          message: prompt,
          ...(focusedSessionId ? { sessionId: focusedSessionId } : {}),
          history: historyPayload,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setChatMessages((prev) => [
          ...prev,
          { role: "assistant", content: json.error || "Could not query your Living History Vault right now." },
        ]);
      } else {
        setChatMessages((prev) => [
          ...prev,
          {
            role: "assistant",
            content: json.reply,
            timeWindowLabel: json.timeWindowLabel,
            matchedSessions: json.matchedSessions,
            mode: json.mode,
          },
        ]);
      }
    } catch (err) {
      setChatMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          content: err instanceof Error ? err.message : "Network error talking to Living History AI.",
        },
      ]);
    } finally {
      setChatLoading(false);
    }
  }

  return (
    <main style={{ background: "#f7f3ea", minHeight: "85vh" }}>
      {/* ==================== 1. JOIN THE LIGHT NODE PROGRAM HERO ==================== */}
      <section
        style={{
          background: "linear-gradient(155deg, #061b29 0%, #0d3247 55%, #114358 100%)",
          color: "#ffffff",
          padding: "54px 0 46px",
          borderBottom: "1px solid rgba(104, 199, 189, 0.22)",
        }}
      >
        <div className="v2-container">
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))",
              gap: 32,
              alignItems: "center",
            }}
          >
            <div>
              <div className="v2-eyebrow dark" style={{ marginBottom: 14 }}>
                <span className="v2-live-dot" />
                JOIN THE LIGHT NODE PROGRAM · LIVING HISTORY APP v3.0 · BUILT-IN AI CHAT
              </div>
              <h1
                style={{
                  fontSize: "clamp(1.9rem, 3.4vw, 2.75rem)",
                  lineHeight: 1.12,
                  color: "#ffffff",
                  marginBottom: 14,
                  fontWeight: 800,
                }}
              >
                Your Private, Searchable{" "}
                <span style={{ color: "#68c7bd" }}>Living History</span> — Powered by a 1-Click Light Node.
              </h1>
              <p style={{ color: "#cce2ee", fontSize: "1rem", lineHeight: 1.65, marginBottom: 20 }}>
                Install the <strong>Living History App</strong> in 1 click with{" "}
                <strong>zero wallet setup</strong>. Your private <strong>AES-256-GCM vault</strong> keeps
                clean clickable URLs &amp; sessions so you can search or chat with what you were
                researching <strong>6 months ago</strong> — while Swash-style{" "}
                <strong>E-Commerce, Search &amp; Video intent detectors</strong> (<code>piiFields: 0</code>)
                and your <strong>RISC Zero Light Node</strong> power B2B Data Unions where{" "}
                <strong>100% of USDC goes to verified websites &amp; publishers</strong>.
              </p>

              {/* Live Light Node Network Stats Bar */}
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))",
                  gap: 10,
                  padding: "12px 14px",
                  borderRadius: 14,
                  background: "rgba(246, 185, 76, 0.1)",
                  border: "1px solid rgba(246, 185, 76, 0.3)",
                  marginBottom: 20,
                }}
              >
                <div>
                  <div style={{ fontSize: "0.66rem", textTransform: "uppercase", color: "#9ec0d4" }}>
                    Active Light Nodes
                  </div>
                  <div style={{ fontSize: "1.12rem", fontWeight: 800, color: "#fde68a" }}>
                    {networkHealth ? networkHealth.activeLightNodes : "Live"}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: "0.66rem", textTransform: "uppercase", color: "#9ec0d4" }}>
                    Groth16 ZK Proofs
                  </div>
                  <div style={{ fontSize: "1.12rem", fontWeight: 800, color: "#68c7bd" }}>
                    {networkHealth
                      ? `${networkHealth.groth16VerifiedUnions ?? networkHealth.totalVerifiedUnions}/${networkHealth.totalVerifiedUnions}`
                      : "10/10"}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: "0.66rem", textTransform: "uppercase", color: "#9ec0d4" }}>
                    Raw PII Shared
                  </div>
                  <div style={{ fontSize: "1.12rem", fontWeight: 800, color: "#34d399" }}>0 Bytes</div>
                </div>
                <div>
                  <div style={{ fontSize: "0.66rem", textTransform: "uppercase", color: "#9ec0d4" }}>
                    USDC Payout Model
                  </div>
                  <div style={{ fontSize: "1.12rem", fontWeight: 800, color: "#fde68a" }}>
                    100% B2B Sites
                  </div>
                </div>
              </div>

              <div style={{ marginBottom: 14 }}>
                <BrowserDownloadButtons />
              </div>

              <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                {!isSignedIn && (
                  <button type="button" className="v2-btn v2-btn-primary" onClick={onSignIn}>
                    Sign In to Open Your Vault →
                  </button>
                )}
                <a
                  href={`${GITHUB_URL}/tree/main/apps/passport-extension`}
                  target="_blank"
                  rel="noreferrer"
                  className="v2-btn v2-btn-glass"
                  style={{ textDecoration: "none" }}
                >
                  Inspect Open-Source Extension Code ↗
                </a>
              </div>
            </div>

            {/* Right: 3-Step Light Node Program Card */}
            <div
              style={{
                background: "rgba(6, 22, 34, 0.72)",
                border: "1px solid rgba(104, 199, 189, 0.3)",
                borderRadius: 18,
                padding: 22,
                display: "grid",
                gap: 14,
              }}
            >
              <div style={{ fontSize: "0.82rem", fontWeight: 800, color: "#68c7bd", textTransform: "uppercase", letterSpacing: "0.06em" }}>
                How the Light Node Program Works
              </div>

              <div style={{ display: "flex", gap: 12 }}>
                <span style={{ width: 28, height: 28, borderRadius: 999, background: "#f6b94c", color: "#0b2538", fontWeight: 800, display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                  1
                </span>
                <div>
                  <div style={{ fontWeight: 700, color: "#ffffff", marginBottom: 2 }}>
                    Install Living History App (Chrome, Firefox, or Brave)
                  </div>
                  <div style={{ fontSize: "0.84rem", color: "#b6d4e4", lineHeight: 1.5 }}>
                    Starts strictly OFF. Built-in <strong>Privacy Shield</strong> automatically ignores banking, medical, email, logins, passwords, and Incognito tabs.
                  </div>
                </div>
              </div>

              <div style={{ display: "flex", gap: 12 }}>
                <span style={{ width: 28, height: 28, borderRadius: 999, background: "#68c7bd", color: "#0b2538", fontWeight: 800, display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                  2
                </span>
                <div>
                  <div style={{ fontWeight: 700, color: "#ffffff", marginBottom: 2 }}>
                    Link Your Private Encrypted Sync Key
                  </div>
                  <div style={{ fontSize: "0.84rem", color: "#b6d4e4", lineHeight: 1.5 }}>
                    Sign in below, generate a personal <code>ftdp_lh_...</code> Sync Key, and paste it into the extension. Sessions are encrypted with per-user AES-256-GCM keys — only you can ever search or read them.
                  </div>
                </div>
              </div>

              <div style={{ display: "flex", gap: 12 }}>
                <span style={{ width: 28, height: 28, borderRadius: 999, background: "#34d399", color: "#0b2538", fontWeight: 800, display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                  3
                </span>
                <div>
                  <div style={{ fontWeight: 700, color: "#ffffff", marginBottom: 2 }}>
                    Chat With Your Past Self &amp; Power Verified Publishers
                  </div>
                  <div style={{ fontSize: "0.84rem", color: "#b6d4e4", lineHeight: 1.5 }}>
                    Revisit clean URLs or ask <em>&quot;What products was I comparing 6 months ago?&quot;</em> Meanwhile, zero-PII E-Commerce, Search &amp; Video intent cohorts + your RISC Zero Light Node strengthen B2B Data Unions (100% USDC to verified websites, zero consumer wallet required).
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ==================== 2. AUTHENTICATED LIVING HISTORY VAULT & AI CHAT ==================== */}
      <section style={{ padding: "42px 0 64px" }}>
        <div className="v2-container">
          {!isSignedIn || !authJwt ? (
            <div
              className="v2-card"
              style={{
                textAlign: "center",
                padding: "44px 24px",
                maxWidth: 720,
                margin: "0 auto",
                border: "1px solid rgba(11, 41, 66, 0.14)",
              }}
            >
              <div style={{ fontSize: "2rem", marginBottom: 10 }}>🔐</div>
              <h2 style={{ color: "#0b2538", marginBottom: 10, fontSize: "1.45rem" }}>
                Sign In to Open Your Private Living History Vault
              </h2>
              <p style={{ color: "#445c6e", fontSize: "0.95rem", lineHeight: 1.6, marginBottom: 22 }}>
                Your browsing sessions are strictly private and encrypted with your account&apos;s
                isolated AES-256-GCM key. Sign in with your FTDP account to generate your browser
                extension Sync Key, search past sessions, and chat with your history from months ago.
              </p>
              <button type="button" className="v2-btn v2-btn-primary" onClick={onSignIn}>
                Sign In to Living History Vault →
              </button>
            </div>
          ) : (
            <div style={{ display: "grid", gap: 22 }}>
              {/* Extension Sync Key + Vault Summary Bar */}
              <div
                className="v2-card"
                style={{
                  background: "linear-gradient(155deg, #0b2538, #103850)",
                  color: "#ffffff",
                  border: "1px solid rgba(104, 199, 189, 0.32)",
                  padding: 22,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 16,
                  }}
                >
                  <div>
                    <div style={{ fontSize: "0.72rem", fontWeight: 800, color: "#68c7bd", textTransform: "uppercase", letterSpacing: "0.06em" }}>
                      Encrypted Personal Memory Vault · AES-256-GCM
                    </div>
                    <h2 style={{ color: "#ffffff", fontSize: "1.3rem", margin: "4px 0 4px" }}>
                      Living History Extension Sync Key
                    </h2>
                    <div style={{ fontSize: "0.84rem", color: "#b8d5e4" }}>
                      {vaultData?.syncKeyStatus.hasSyncKey ? (
                        <>
                          Active key prefix: <code style={{ color: "#fde68a" }}>{vaultData.syncKeyStatus.keyPrefix}...</code>
                          {vaultData.syncKeyStatus.lastUsedAt
                            ? ` · Last synced ${formatDateTime(vaultData.syncKeyStatus.lastUsedAt)}`
                            : " · Ready for extension sync"}
                        </>
                      ) : (
                        "Generate a personal Sync Key and paste it into your Living History App browser extension to start saving sessions automatically."
                      )}
                    </div>
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                    <button
                      type="button"
                      className="v2-btn v2-btn-primary v2-btn-sm"
                      onClick={() => void handleGenerateSyncKey()}
                      disabled={mintingKey}
                    >
                      {mintingKey
                        ? "Generating..."
                        : vaultData?.syncKeyStatus.hasSyncKey
                        ? "Rotate Sync Key"
                        : "Generate Sync Key"}
                    </button>
                    <button
                      type="button"
                      className="v2-btn v2-btn-glass v2-btn-sm"
                      onClick={() => setShowAddForm((v) => !v)}
                    >
                      {showAddForm ? "Close Note Form" : "+ Log Session / Note"}
                    </button>
                  </div>
                </div>

                {mintedSyncKey && (
                  <div
                    style={{
                      marginTop: 14,
                      padding: "12px 14px",
                      borderRadius: 12,
                      background: "rgba(5, 150, 105, 0.16)",
                      border: "1px solid rgba(52, 211, 153, 0.45)",
                      display: "flex",
                      flexWrap: "wrap",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 10,
                    }}
                  >
                    <div style={{ fontSize: "0.82rem", color: "#d1fae5" }}>
                      <strong>Copy this Sync Key once</strong> (hashed with SHA-256 on server — never shown again):{" "}
                      <code style={{ color: "#ffffff", background: "rgba(0,0,0,0.35)", padding: "3px 7px", borderRadius: 6 }}>
                        {mintedSyncKey}
                      </code>
                    </div>
                    <button
                      type="button"
                      className="v2-btn v2-btn-primary v2-btn-sm"
                      onClick={() => void handleCopyText("Living History Sync Key", mintedSyncKey)}
                    >
                      Copy Sync Key
                    </button>
                  </div>
                )}

                {showAddForm && (
                  <form
                    onSubmit={(e) => void handleSaveManualSession(e)}
                    style={{
                      marginTop: 16,
                      paddingTop: 16,
                      borderTop: "1px solid rgba(104, 199, 189, 0.22)",
                      display: "grid",
                      gap: 10,
                    }}
                  >
                    <div style={{ fontSize: "0.84rem", fontWeight: 700, color: "#fde68a" }}>
                      Log a Personal Session or Memory Check-In (Encrypted in Your Vault)
                    </div>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 10 }}>
                      <input
                        className="ftd-input"
                        placeholder="Topic (e.g. ai-research, clean-energy)"
                        value={noteTopic}
                        onChange={(e) => setNoteTopic(e.target.value)}
                      />
                      <input
                        className="ftd-input"
                        placeholder="Optional URL (query strings stripped)"
                        value={noteUrl}
                        onChange={(e) => setNoteUrl(e.target.value)}
                      />
                      <input
                        className="ftd-input"
                        type="date"
                        title="Optional session date (leave blank for today)"
                        value={noteDate}
                        onChange={(e) => setNoteDate(e.target.value)}
                      />
                    </div>
                    <textarea
                      className="ftd-input"
                      rows={2}
                      placeholder="What were you researching, reading, or thinking about in this session?"
                      value={noteText}
                      onChange={(e) => setNoteText(e.target.value)}
                      style={{ resize: "vertical" }}
                    />
                    <div style={{ display: "flex", justifyContent: "flex-end" }}>
                      <button type="submit" className="v2-btn v2-btn-primary v2-btn-sm" disabled={savingNote}>
                        {savingNote ? "Encrypting & Saving..." : "Save to Encrypted Vault"}
                      </button>
                    </div>
                  </form>
                )}
              </div>

              {/* Main 2-Column Workspace: Searchable Sessions (Left) + Chat With Your History (Right) */}
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))",
                  gap: 22,
                  alignItems: "start",
                }}
              >
                {/* LEFT: Searchable Living History Timeline */}
                <div className="v2-card" style={{ padding: 22 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
                    <div>
                      <h3 style={{ color: "#0b2538", margin: 0, fontSize: "1.15rem" }}>
                        Search Your Living History
                      </h3>
                      <div style={{ fontSize: "0.8rem", color: "#526b7d" }}>
                        {vaultData
                          ? `${vaultData.matchedCount} matching · ${vaultData.totalInVault} total encrypted session${vaultData.totalInVault === 1 ? "" : "s"}`
                          : "Loading encrypted sessions..."}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="v2-btn v2-btn-outline v2-btn-sm"
                      onClick={() => void fetchSessions()}
                      disabled={loadingVault}
                    >
                      {loadingVault ? "Refreshing..." : "Refresh"}
                    </button>
                  </div>

                  {/* Search & Topic Controls */}
                  <div style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: 8, marginBottom: 10 }}>
                    <input
                      className="ftd-input"
                      placeholder="Search keywords, sites, notes, topics..."
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      style={{ background: "#ffffff", color: "#0b2538", borderColor: "#cbd5e1" }}
                    />
                    <select
                      className="ftd-input"
                      value={selectedTopic}
                      onChange={(e) => setSelectedTopic(e.target.value)}
                      style={{ background: "#ffffff", color: "#0b2538", borderColor: "#cbd5e1" }}
                    >
                      <option value="">All Topics</option>
                      {(vaultData?.timeline.topTopics || []).map((t) => (
                        <option key={t.topic} value={t.topic}>
                          {t.topic} ({t.count})
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Time-Travel Preset Buttons */}
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 16 }}>
                    {TIME_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => setActivePreset(preset.id)}
                        style={{
                          padding: "5px 11px",
                          borderRadius: 999,
                          fontSize: "0.76rem",
                          fontWeight: 700,
                          cursor: "pointer",
                          border: activePreset === preset.id ? "1px solid #0b2538" : "1px solid #cbd5e1",
                          background: activePreset === preset.id ? "#0b2538" : "#ffffff",
                          color: activePreset === preset.id ? "#ffffff" : "#334155",
                        }}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>

                  {vaultError && (
                    <div
                      style={{
                        padding: 12,
                        borderRadius: 10,
                        background: "#fef2f2",
                        color: "#b91c1c",
                        fontSize: "0.84rem",
                        marginBottom: 12,
                      }}
                    >
                      {vaultError}
                    </div>
                  )}

                  {!loadingVault && vaultData && vaultData.sessions.length === 0 ? (
                    <div
                      style={{
                        padding: "28px 18px",
                        textAlign: "center",
                        borderRadius: 12,
                        background: "#f8fafc",
                        border: "1px dashed #cbd5e1",
                        color: "#475569",
                        fontSize: "0.88rem",
                        lineHeight: 1.6,
                      }}
                    >
                      {vaultData.totalInVault === 0 ? (
                        <>
                          <strong>No saved browser sessions yet.</strong>
                          <br />
                          Generate a Sync Key above and paste it into your <strong>Living History App</strong>{" "}
                          browser extension — or click <strong>+ Log Session / Note</strong> to save your first
                          encrypted memory right now!
                        </>
                      ) : (
                        <>No sessions matched your current search or timeframe filter. Try selecting <strong>All Time</strong>.</>
                      )}
                    </div>
                  ) : (
                    <div style={{ display: "grid", gap: 10, maxHeight: 540, overflowY: "auto", paddingRight: 4 }}>
                      {(vaultData?.sessions || []).map((s) => {
                        const isOpen = expandedSessionId === s.sessionId;
                        return (
                          <div
                            key={s.sessionId}
                            style={{
                              borderRadius: 12,
                              border: "1px solid #e2e8f0",
                              background: "#ffffff",
                              padding: "12px 14px",
                            }}
                          >
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
                              <div>
                                <div style={{ fontSize: "0.75rem", fontWeight: 700, color: "#0f766e", marginBottom: 4 }}>
                                  {formatDate(s.startedAt)} · {s.entries.length} page{s.entries.length === 1 ? "" : "s"} ·{" "}
                                  {Math.max(1, Math.round(s.totalDwellSeconds / 60))}m
                                  {s.lightNodeVerified ? " · ✓ Light Node" : ""}
                                </div>
                                <div style={{ fontSize: "0.88rem", color: "#0b2538", fontWeight: 600, lineHeight: 1.45 }}>
                                  {s.summary}
                                </div>
                                {s.note && (
                                  <div
                                    style={{
                                      marginTop: 6,
                                      fontSize: "0.82rem",
                                      color: "#334155",
                                      background: "#f8fafc",
                                      borderLeft: "3px solid #68c7bd",
                                      padding: "6px 10px",
                                      borderRadius: 6,
                                    }}
                                  >
                                    &ldquo;{s.note}&rdquo;
                                  </div>
                                )}
                              </div>
                              <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setFocusedSessionId(s.sessionId);
                                    onNotify?.(`Chat focused on session from ${formatDate(s.startedAt)}`);
                                  }}
                                  style={{
                                    fontSize: "0.72rem",
                                    padding: "4px 8px",
                                    borderRadius: 6,
                                    border: "1px solid #f6b94c",
                                    background: focusedSessionId === s.sessionId ? "#f6b94c" : "#fffbeb",
                                    color: "#0b2538",
                                    fontWeight: 700,
                                    cursor: "pointer",
                                  }}
                                >
                                  💬 Chat
                                </button>
                                {s.entries.length > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => setExpandedSessionId(isOpen ? null : s.sessionId)}
                                    style={{
                                      fontSize: "0.72rem",
                                      padding: "4px 8px",
                                      borderRadius: 6,
                                      border: "1px solid #cbd5e1",
                                      background: "#f8fafc",
                                      color: "#0b2538",
                                      cursor: "pointer",
                                    }}
                                  >
                                    {isOpen ? "Hide" : "Pages"}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteSession(s.sessionId)}
                                  title="Permanently delete this session"
                                  style={{
                                    fontSize: "0.72rem",
                                    padding: "4px 8px",
                                    borderRadius: 6,
                                    border: "1px solid #fecaca",
                                    background: "#fef2f2",
                                    color: "#b91c1c",
                                    cursor: "pointer",
                                  }}
                                >
                                  Delete
                                </button>
                              </div>
                            </div>

                            <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginTop: 8 }}>
                              {s.topics.map((t) => (
                                <span
                                  key={t}
                                  style={{
                                    fontSize: "0.7rem",
                                    fontWeight: 700,
                                    background: "#eef6fb",
                                    color: "#0b4668",
                                    padding: "2px 8px",
                                    borderRadius: 999,
                                  }}
                                >
                                  #{t}
                                </span>
                              ))}
                            </div>

                            {isOpen && s.entries.length > 0 && (
                              <div style={{ marginTop: 10, paddingTop: 10, borderTop: "1px solid #e2e8f0", display: "grid", gap: 6 }}>
                                {s.entries.map((entry, idx) => {
                                  const href = entry.cleanUrl || `https://${entry.host}${entry.pathClean}`;
                                  const channelIcon =
                                    entry.intentChannel === "ecommerce"
                                      ? "🛒"
                                      : entry.intentChannel === "search"
                                      ? "🔍"
                                      : entry.intentChannel === "video"
                                      ? "🎬"
                                      : entry.intentChannel === "news"
                                      ? "📰"
                                      : "🌐";
                                  return (
                                    <div
                                      key={`${entry.host}-${entry.visitedAt}-${idx}`}
                                      style={{
                                        fontSize: "0.78rem",
                                        color: "#334155",
                                        display: "flex",
                                        justifyContent: "space-between",
                                        gap: 8,
                                      }}
                                    >
                                      <div style={{ minWidth: 0 }}>
                                        <span style={{ marginRight: 5 }} title={entry.intentChannel || "web"}>
                                          {channelIcon}
                                        </span>
                                        <a
                                          href={href}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          style={{ color: "#0b4668", fontWeight: 700, textDecoration: "none" }}
                                        >
                                          {entry.titleClean} ↗
                                        </a>
                                        <div style={{ fontSize: "0.71rem", color: "#64748b", wordBreak: "break-all" }}>
                                          {href}
                                          {entry.intentStage ? ` · ${entry.intentStage}` : ""}
                                        </div>
                                      </div>
                                      <span style={{ color: "#0f766e", fontWeight: 700, flexShrink: 0 }}>
                                        {entry.dwellSeconds}s
                                      </span>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* RIGHT: Chat With Your Living History AI Panel */}
                <div
                  className="v2-card"
                  style={{
                    background: "#081c29",
                    color: "#ffffff",
                    border: "1px solid rgba(104, 199, 189, 0.34)",
                    padding: 22,
                    display: "flex",
                    flexDirection: "column",
                    minHeight: 540,
                  }}
                >
                  <div style={{ marginBottom: 12 }}>
                    <div style={{ fontSize: "0.7rem", fontWeight: 800, color: "#f6b94c", textTransform: "uppercase", letterSpacing: "0.06em" }}>
                      Private Memory AI · Owner-Only Decryption
                    </div>
                    <h3 style={{ color: "#ffffff", margin: "4px 0 2px", fontSize: "1.18rem" }}>
                      Chat With Your Living History
                    </h3>
                    <div style={{ fontSize: "0.8rem", color: "#9ec0d4", display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <span>
                        {focusedSessionId
                          ? "Focused on 1 selected session."
                          : "Ask what you were researching, reading, or thinking about weeks or months ago."}
                      </span>
                      {focusedSessionId && (
                        <button
                          type="button"
                          onClick={() => setFocusedSessionId(null)}
                          style={{
                            fontSize: "0.7rem",
                            padding: "2px 8px",
                            borderRadius: 999,
                            background: "rgba(246, 185, 76, 0.2)",
                            border: "1px solid rgba(246, 185, 76, 0.5)",
                            color: "#fde68a",
                            cursor: "pointer",
                          }}
                        >
                          Switch back to All History ×
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Messages Feed */}
                  <div
                    style={{
                      flex: 1,
                      display: "flex",
                      flexDirection: "column",
                      gap: 10,
                      maxHeight: 360,
                      overflowY: "auto",
                      padding: "10px 4px",
                      marginBottom: 12,
                    }}
                  >
                    {chatMessages.map((msg, i) => (
                      <div
                        key={i}
                        style={{
                          alignSelf: msg.role === "user" ? "flex-end" : "flex-start",
                          maxWidth: "90%",
                          background: msg.role === "user" ? "#1d5b79" : "#0f2d40",
                          border:
                            msg.role === "user"
                              ? "1px solid rgba(104, 199, 189, 0.45)"
                              : "1px solid rgba(255, 255, 255, 0.12)",
                          borderRadius: 12,
                          padding: "10px 13px",
                          fontSize: "0.85rem",
                          lineHeight: 1.55,
                          color: "#eef6fb",
                          whiteSpace: "pre-wrap",
                        }}
                      >
                        {msg.timeWindowLabel && (
                          <div style={{ fontSize: "0.7rem", fontWeight: 700, color: "#68c7bd", marginBottom: 4 }}>
                            Timeframe: {msg.timeWindowLabel}
                            {msg.matchedSessions ? ` · ${msg.matchedSessions.length} session(s) referenced` : ""}
                          </div>
                        )}
                        <div>{msg.content}</div>
                        {msg.matchedSessions && msg.matchedSessions.length > 0 && (
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginTop: 8 }}>
                            {msg.matchedSessions.slice(0, 4).map((ms) => (
                              <span
                                key={ms.sessionId}
                                style={{
                                  fontSize: "0.68rem",
                                  background: "rgba(104, 199, 189, 0.16)",
                                  color: "#9ae8df",
                                  padding: "2px 7px",
                                  borderRadius: 999,
                                }}
                              >
                                {ms.date} · {ms.topics[0] || "session"}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                    {chatLoading && (
                      <div style={{ fontSize: "0.8rem", color: "#68c7bd", paddingLeft: 6 }}>
                        Searching your encrypted Living History Vault...
                      </div>
                    )}
                  </div>

                  {/* Quick Prompt Chips */}
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
                    {SUGGESTED_CHAT_PROMPTS.map((p) => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => void handleSendChat(p)}
                        disabled={chatLoading}
                        style={{
                          fontSize: "0.72rem",
                          padding: "5px 9px",
                          borderRadius: 999,
                          background: "rgba(104, 199, 189, 0.12)",
                          border: "1px solid rgba(104, 199, 189, 0.3)",
                          color: "#ccebf0",
                          cursor: "pointer",
                          textAlign: "left",
                        }}
                      >
                        {p}
                      </button>
                    ))}
                  </div>

                  {/* Input Bar */}
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleSendChat();
                    }}
                    style={{ display: "flex", gap: 8 }}
                  >
                    <input
                      className="ftd-input"
                      placeholder='Ask e.g. "What was I thinking about 6 months ago?"'
                      value={chatInput}
                      onChange={(e) => setChatInput(e.target.value)}
                      style={{ flex: 1 }}
                    />
                    <button type="submit" className="v2-btn v2-btn-primary v2-btn-sm" disabled={chatLoading || !chatInput.trim()}>
                      Ask →
                    </button>
                  </form>
                </div>
              </div>
            </div>
          )}
        </div>
      </section>
    </main>
  );
}
