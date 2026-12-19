import React, { useCallback, useEffect, useRef, useState } from "react";
import { FtdpApiClient } from "../../lib/api";
import { DataUnionChatHub } from "../DataUnionChatHub";

interface OwnerSnapshot {
  deploymentId: string;
  siteName: string;
  verifiedDomains: string[];
  pendingDomains: string[];
  merkleRoot: string;
  encryptedPiiVaultEntries: number;
  rawPiiShared: 0;
  metrics: {
    totalEvents: number;
    uniqueHashedVisitors: number;
    returningVisitors: number;
    returningReaderPct: number;
    avgActiveReadSeconds: number;
    avgScrollDepthPct: number;
    completedReads: number;
    outboundClicks: number;
    searchQueriesCount: number;
  };
  topTopics: Array<{
    topic: string;
    count: number;
    pct: number;
    avgReadSeconds: number;
    completedReads: number;
  }>;
  topOutboundDestinations: Array<{ host: string; count: number }>;
  topSearchTerms: Array<{ term: string; count: number }>;
  enrolledUnions: Array<{
    id: string;
    name: string;
    pricePerQueryUsdc: number;
    estimatedSharePct: number;
    siteEventsInUnion: number;
    unionTotalEvents: number;
  }>;
  portfolioSummary: Array<{
    deploymentId: string;
    siteName: string;
    totalEvents: number;
    uniqueVisitors: number;
    isCurrent: boolean;
  }>;
}

interface OwnerContextPack {
  schemaVersion: string;
  scope: "authenticated-owner-private";
  generatedAt: string;
  piiFields: 0;
  snapshot: OwnerSnapshot;
  formats: {
    ownerMarkdown: string;
    ownerJson: string;
    analystPrompt: string;
  };
  estimatedTokens: {
    ownerMarkdown: number;
    ownerJson: number;
    analystPrompt: number;
  };
}

interface OwnerChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  mode?: "hosted_llm" | "grounded_local";
  provider?: string;
  model?: string;
}

const DEFAULT_OWNER_PROMPTS = [
  "Give me an executive summary of my site's top topics and reading depth",
  "What are visitors searching for and clicking out to most?",
  "How is my Data Union share performing, and how can I grow USDC revenue?",
  "Break down my audience by channel, device, time of day, and region",
  "Check my privacy, DNS verification, and consent compliance posture",
];

function RenderOwnerMarkdown({ text }: { text: string }) {
  const lines = text.split("\n");
  function renderCodeOnly(segment: string, keyPrefix: string): React.ReactNode[] {
    return segment.split(/(`[^`]+`)/g).map((part, j) => {
      if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
        return (
          <code
            key={`${keyPrefix}-${j}`}
            style={{
              fontFamily: "var(--v2-mono)",
              fontSize: "0.82em",
              padding: "1px 5px",
              borderRadius: 5,
              background: "rgba(104, 199, 189, 0.16)",
              color: "#9ae8df",
              wordBreak: "break-word",
            }}
          >
            {part.slice(1, -1)}
          </code>
        );
      }
      return <React.Fragment key={`${keyPrefix}-${j}`}>{part}</React.Fragment>;
    });
  }

  function renderInline(line: string): React.ReactNode[] {
    const tokens = line.split(/(\*\*[^*]+\*\*)/g);
    return tokens.map((tok, i) => {
      if (tok.startsWith("**") && tok.endsWith("**") && tok.length > 4) {
        return (
          <strong key={i} style={{ color: "#ffffff", fontWeight: 700 }}>
            {renderCodeOnly(tok.slice(2, -2), `b-${i}`)}
          </strong>
        );
      }
      return <React.Fragment key={i}>{renderCodeOnly(tok, `t-${i}`)}</React.Fragment>;
    });
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
      {lines.map((raw, idx) => {
        const line = raw.trim();
        if (!line) return <div key={idx} style={{ height: 4 }} />;
        if (line.startsWith("- ") || line.startsWith("• ")) {
          return (
            <div key={idx} style={{ display: "flex", gap: 7, alignItems: "flex-start" }}>
              <span style={{ color: "#fde68a", fontWeight: 700, flexShrink: 0 }}>•</span>
              <span>{renderInline(line.slice(2))}</span>
            </div>
          );
        }
        return <div key={idx}>{renderInline(line)}</div>;
      })}
    </div>
  );
}

interface TalkToYourDataTabProps {
  api: FtdpApiClient;
  nodeUrl: string;
  deploymentId: string;
  siteName: string;
  defaultUnionId: string;
  copyText: (label: string, text: string) => void;
}

export function TalkToYourDataTab({
  api,
  nodeUrl,
  deploymentId,
  siteName,
  defaultUnionId,
  copyText,
}: TalkToYourDataTabProps) {
  const [subView, setSubView] = useState<"private" | "public-union">("private");
  const [pack, setPack] = useState<OwnerContextPack | null>(null);
  const [loadingPack, setLoadingPack] = useState(false);
  const [loadError, setLoadError] = useState("");

  const [exportFormat, setExportFormat] = useState<"ownerMarkdown" | "analystPrompt" | "ownerJson">(
    "ownerMarkdown"
  );
  const [copiedNote, setCopiedNote] = useState("");

  const [messages, setMessages] = useState<OwnerChatMessage[]>([]);
  const [prompts, setPrompts] = useState<string[]>(DEFAULT_OWNER_PROMPTS);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [chatError, setChatError] = useState("");
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const loadOwnerPack = useCallback(async () => {
    if (!deploymentId) return;
    setLoadingPack(true);
    setLoadError("");
    try {
      const data = await api.agenticRequest<OwnerContextPack>(
        `/api/v1/deployments/${encodeURIComponent(deploymentId)}/context-pack`
      );
      setPack(data);
      const s = data.snapshot;
      const topT = s.topTopics[0]
        ? `Top topic: **${s.topTopics[0].topic}** (${s.topTopics[0].count} events, ${s.topTopics[0].avgReadSeconds}s avg read).`
        : "Stream a few live page views or click **Send Test Event** to populate live topics.";
      const unionNote = s.enrolledUnions[0]
        ? `Enrolled in **${s.enrolledUnions[0].name}** (est. **${s.enrolledUnions[0].estimatedSharePct}%** share weight).`
        : "";
      setMessages([
        {
          id: `owner-welcome-${deploymentId}`,
          role: "assistant",
          content: `Welcome to **Talk to Your Data** for **${s.siteName}**.\n\nUnlike the public Data Union chat, I have private, owner-only access to your site's complete zero-PII behavioral telemetry: **${s.metrics.totalEvents} events**, **${s.metrics.uniqueHashedVisitors} anonymous visitors** (**${s.metrics.returningReaderPct}%** returning), **${s.metrics.outboundClicks} outbound clicks**, and **${s.metrics.searchQueriesCount} sanitized searches**. ${topT} ${unionNote}\n\nAsk me anything about your audience, content performance, Data Union share, or multi-site portfolio — or copy your **Private Owner Context Pack** on the right straight into Claude or ChatGPT.`,
          mode: "grounded_local",
          provider: "ftdp-owner-analyst",
          model: "owner-snapshot",
        },
      ]);
      if (s.portfolioSummary.length > 1) {
        setPrompts([
          ...DEFAULT_OWNER_PROMPTS.slice(0, 4),
          "Compare performance across all of my connected websites",
        ]);
      } else {
        setPrompts(DEFAULT_OWNER_PROMPTS);
      }
    } catch (err) {
      setLoadError(
        err instanceof Error
          ? err.message
          : "Sign in to load your private website data context."
      );
    } finally {
      setLoadingPack(false);
    }
  }, [api, deploymentId]);

  useEffect(() => {
    void loadOwnerPack();
    setChatError("");
  }, [loadOwnerPack]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, sending]);

  function doCopy(label: string, text: string) {
    copyText(label, text);
    setCopiedNote(`Copied ${label}!`);
    window.setTimeout(() => setCopiedNote(""), 2500);
  }

  function downloadPack() {
    if (!pack) return;
    const isJson = exportFormat === "ownerJson";
    const text = pack.formats[exportFormat];
    const blob = new Blob([text], {
      type: isJson ? "application/json;charset=utf-8" : "text/markdown;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `ftdp-${pack.snapshot.siteName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${exportFormat}.${isJson ? "json" : "md"}`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function copyOwnerContextPlusChat() {
    if (!pack) return;
    const transcript = messages
      .filter((m) => !m.id.startsWith("owner-welcome-"))
      .map((m) => `### ${m.role === "user" ? "Owner Question" : "FTDP Private Analyst"}\n${m.content}`)
      .join("\n\n");
    const combined = transcript
      ? `${pack.formats.ownerMarkdown}\n---\n\n## Private Q&A Transcript\n\n${transcript}\n`
      : pack.formats.ownerMarkdown;
    doCopy("Owner Data Pack + Q&A", combined);
  }

  async function sendQuestion(raw?: string) {
    const text = (raw ?? input).trim();
    if (!text || sending) return;
    setChatError("");
    setInput("");

    const userMsg: OwnerChatMessage = {
      id: `ou-${Date.now()}`,
      role: "user",
      content: text,
    };
    const nextHistory = [...messages.filter((m) => !m.id.startsWith("owner-welcome-")), userMsg];
    setMessages((prev) => [...prev, userMsg]);
    setSending(true);

    try {
      const res = await api.agenticRequest<{
        reply: string;
        mode: "hosted_llm" | "grounded_local";
        provider: string;
        model: string;
        suggestedPrompts?: string[];
      }>(`/api/v1/deployments/${encodeURIComponent(deploymentId)}/talk`, {
        method: "POST",
        body: {
          message: text,
          history: nextHistory.slice(-8).map((m) => ({ role: m.role, content: m.content })),
        },
      });
      if (Array.isArray(res.suggestedPrompts) && res.suggestedPrompts.length > 0) {
        setPrompts(res.suggestedPrompts);
      }
      setMessages((prev) => [
        ...prev,
        {
          id: `oa-${Date.now()}`,
          role: "assistant",
          content: res.reply,
          mode: res.mode,
          provider: res.provider,
          model: res.model,
        },
      ]);
    } catch (err) {
      setChatError(err instanceof Error ? err.message : "Talk-to-Your-Data request failed");
    } finally {
      setSending(false);
    }
  }

  const snap = pack?.snapshot;
  const activeExportText = pack?.formats[exportFormat] || "Loading your private zero-PII intelligence pack...";
  const activeTokens = pack?.estimatedTokens[exportFormat] || 0;

  return (
    <section
      style={{
        background: "linear-gradient(155deg, #0d2536, #12364d)",
        borderRadius: 16,
        padding: "20px 22px",
        border: "1px solid rgba(104, 199, 189, 0.28)",
        boxShadow: "0 18px 40px -24px rgba(8, 22, 33, 0.55)",
      }}
    >
      {/* Top Header + Private vs Public Switcher */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "flex-start",
          justifyContent: "space-between",
          gap: 12,
          marginBottom: 16,
        }}
      >
        <div>
          <span className="v2-eyebrow gold" style={{ marginBottom: 6 }}>
            Owner-Authenticated · Rich Site + Data Union Intelligence
          </span>
          <h2
            style={{
              fontFamily: "var(--ftd-font-display)",
              fontSize: "1.5rem",
              color: "#ffffff",
              margin: "0 0 4px",
            }}
          >
            Talk to Your Data — {siteName}
          </h2>
          <p style={{ color: "rgba(225, 240, 248, 0.82)", fontSize: "0.88rem", marginBottom: 0, maxWidth: 680 }}>
            Ask private questions across your website&apos;s live reading depth, outbound clicks,
            sanitized search queries, audience breakdown, Data Union share weight, and multi-site
            portfolio — with zero raw PII ever decrypted.
          </p>
        </div>

        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <button
            type="button"
            onClick={() => setSubView("private")}
            className={subView === "private" ? "v2-btn v2-btn-gold v2-btn-sm" : "v2-btn v2-btn-glass v2-btn-sm"}
          >
            Private: My Site Data
          </button>
          <button
            type="button"
            onClick={() => setSubView("public-union")}
            className={subView === "public-union" ? "v2-btn v2-btn-gold v2-btn-sm" : "v2-btn v2-btn-glass v2-btn-sm"}
          >
            Public: Data Union View
          </button>
        </div>
      </div>

      {subView === "public-union" ? (
        <DataUnionChatHub
          nodeUrl={nodeUrl}
          initialUnionId={defaultUnionId}
          compact
          copyText={copyText}
        />
      ) : (
        <>
          {/* Rich Private Telemetry KPI Strip */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(145px, 1fr))",
              gap: 10,
              marginBottom: 16,
            }}
          >
            <div className="v2-card-dark" style={{ padding: "10px 12px" }}>
              <div style={{ fontSize: "0.68rem", color: "#9cc0d4", textTransform: "uppercase", fontFamily: "var(--v2-mono)" }}>
                Site Events / Visitors
              </div>
              <div style={{ fontSize: "1.06rem", fontWeight: 700, color: "#ffffff", marginTop: 2 }}>
                {snap?.metrics.totalEvents ?? 0}{" "}
                <span style={{ fontSize: "0.78rem", color: "#8ee0d6", fontWeight: 500 }}>
                  / {snap?.metrics.uniqueHashedVisitors ?? 0} anon
                </span>
              </div>
            </div>
            <div className="v2-card-dark" style={{ padding: "10px 12px" }}>
              <div style={{ fontSize: "0.68rem", color: "#9cc0d4", textTransform: "uppercase", fontFamily: "var(--v2-mono)" }}>
                Avg Active Read
              </div>
              <div style={{ fontSize: "1.06rem", fontWeight: 700, color: "#fde68a", marginTop: 2 }}>
                {snap?.metrics.avgActiveReadSeconds ?? 0}s{" "}
                <span style={{ fontSize: "0.76rem", color: "#cde4f0", fontWeight: 500 }}>
                  ({snap?.metrics.returningReaderPct ?? 0}% return)
                </span>
              </div>
            </div>
            <div className="v2-card-dark" style={{ padding: "10px 12px" }}>
              <div style={{ fontSize: "0.68rem", color: "#9cc0d4", textTransform: "uppercase", fontFamily: "var(--v2-mono)" }}>
                Outbound / Searches
              </div>
              <div style={{ fontSize: "1.06rem", fontWeight: 700, color: "#ffffff", marginTop: 2 }}>
                {snap?.metrics.outboundClicks ?? 0}{" "}
                <span style={{ fontSize: "0.78rem", color: "#8ee0d6", fontWeight: 500 }}>
                  / {snap?.metrics.searchQueriesCount ?? 0}
                </span>
              </div>
            </div>
            <div className="v2-card-dark" style={{ padding: "10px 12px" }}>
              <div style={{ fontSize: "0.68rem", color: "#9cc0d4", textTransform: "uppercase", fontFamily: "var(--v2-mono)" }}>
                Est. Union Share
              </div>
              <div style={{ fontSize: "1.06rem", fontWeight: 700, color: "#86efac", marginTop: 2 }}>
                {snap?.enrolledUnions[0]?.estimatedSharePct ?? 0}%{" "}
                <span style={{ fontSize: "0.74rem", color: "#cde4f0", fontWeight: 500 }}>
                  (96.5% pool)
                </span>
              </div>
            </div>
            <div className="v2-card-dark" style={{ padding: "10px 12px" }}>
              <div style={{ fontSize: "0.68rem", color: "#9cc0d4", textTransform: "uppercase", fontFamily: "var(--v2-mono)" }}>
                Privacy Shield
              </div>
              <div style={{ fontSize: "1.02rem", fontWeight: 700, color: "#86efac", marginTop: 2 }}>
                0 Raw PII{" "}
                <span style={{ fontSize: "0.74rem", color: "#9cc0d4", fontWeight: 500 }}>
                  ({snap?.encryptedPiiVaultEntries ?? 0} vault)
                </span>
              </div>
            </div>
          </div>

          {loadError && (
            <div
              style={{
                padding: "10px 14px",
                borderRadius: 10,
                background: "rgba(239, 68, 68, 0.16)",
                border: "1px solid rgba(239, 68, 68, 0.35)",
                color: "#fecaca",
                fontSize: "0.84rem",
                marginBottom: 14,
              }}
            >
              {loadError}
            </div>
          )}

          {/* 2-Column Private Analyst + Owner Context Pack Export */}
          <div className="v2-grid-2" style={{ gap: 16, alignItems: "stretch" }}>
            {/* LEFT: Private Owner Chat */}
            <div
              className="v2-card-dark"
              style={{
                padding: 16,
                display: "flex",
                flexDirection: "column",
                minHeight: 470,
                borderColor: "rgba(104, 199, 189, 0.35)",
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                  marginBottom: 10,
                  paddingBottom: 10,
                  borderBottom: "1px solid rgba(104, 199, 189, 0.18)",
                }}
              >
                <div>
                  <div style={{ fontWeight: 700, fontSize: "0.95rem", color: "#ffffff" }}>
                    Private Site &amp; Data Union Analyst
                  </div>
                  <div style={{ fontSize: "0.75rem", color: "#9cc0d4" }}>
                    Sees your full site analytics, topics, outbound links, searches, share weight &amp; portfolio
                  </div>
                </div>
                <button
                  type="button"
                  className="v2-copy-btn"
                  onClick={() => void loadOwnerPack()}
                  disabled={loadingPack}
                >
                  {loadingPack ? "Syncing..." : "Refresh Data"}
                </button>
              </div>

              <div
                ref={scrollRef}
                style={{
                  flex: 1,
                  overflowY: "auto",
                  maxHeight: 295,
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                  paddingRight: 4,
                  marginBottom: 12,
                }}
              >
                {messages.map((m) => {
                  const isUser = m.role === "user";
                  return (
                    <div
                      key={m.id}
                      style={{
                        alignSelf: isUser ? "flex-end" : "flex-start",
                        maxWidth: isUser ? "86%" : "96%",
                        padding: "10px 13px",
                        borderRadius: isUser ? "13px 13px 3px 13px" : "13px 13px 13px 3px",
                        background: isUser
                          ? "linear-gradient(135deg, #1b658f, #124e73)"
                          : "rgba(9, 24, 35, 0.8)",
                        border: isUser
                          ? "1px solid rgba(142, 224, 214, 0.35)"
                          : "1px solid rgba(104, 199, 189, 0.22)",
                        color: "#eef6fa",
                        fontSize: "0.85rem",
                        lineHeight: 1.52,
                      }}
                    >
                      <RenderOwnerMarkdown text={m.content} />
                      {!isUser && (
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            marginTop: 8,
                            paddingTop: 6,
                            borderTop: "1px solid rgba(255,255,255,0.08)",
                            fontSize: "0.69rem",
                            fontFamily: "var(--v2-mono)",
                            color: "#8ee0d6",
                          }}
                        >
                          <span>
                            Owner-Only · 0 PII ·{" "}
                            {m.mode === "hosted_llm" ? `${m.provider}/${m.model}` : "Live Grounded"}
                          </span>
                          <button
                            type="button"
                            onClick={() => doCopy("Analyst Reply", m.content)}
                            style={{
                              background: "transparent",
                              border: "none",
                              color: "#fde68a",
                              cursor: "pointer",
                              fontSize: "0.7rem",
                              fontFamily: "var(--v2-mono)",
                              padding: 0,
                            }}
                          >
                            Copy
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
                {sending && (
                  <div
                    style={{
                      alignSelf: "flex-start",
                      padding: "9px 13px",
                      borderRadius: 12,
                      background: "rgba(9, 24, 35, 0.8)",
                      border: "1px solid rgba(104, 199, 189, 0.22)",
                      fontSize: "0.82rem",
                      color: "#8ee0d6",
                    }}
                  >
                    Analyzing your live website &amp; Data Union telemetry…
                  </div>
                )}
              </div>

              {/* Suggested Owner Questions */}
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
                {prompts.slice(0, 4).map((p) => (
                  <button
                    key={p}
                    type="button"
                    disabled={sending}
                    onClick={() => void sendQuestion(p)}
                    style={{
                      padding: "5px 9px",
                      borderRadius: 999,
                      border: "1px solid rgba(228, 156, 48, 0.3)",
                      background: "rgba(228, 156, 48, 0.08)",
                      color: "#fde68a",
                      fontSize: "0.72rem",
                      cursor: sending ? "not-allowed" : "pointer",
                      textAlign: "left",
                    }}
                  >
                    {p}
                  </button>
                ))}
              </div>

              {chatError && (
                <div style={{ color: "#fca5a5", fontSize: "0.78rem", marginBottom: 8 }}>
                  {chatError}
                </div>
              )}

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void sendQuestion();
                }}
                style={{ display: "flex", gap: 8 }}
              >
                <input
                  type="text"
                  className="ftd-input"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder={`Ask about ${siteName}'s topics, searches, clicks, or USDC growth...`}
                  maxLength={1500}
                  disabled={sending}
                  style={{
                    flex: 1,
                    background: "rgba(7, 19, 28, 0.85)",
                    color: "#ffffff",
                    border: "1px solid rgba(104, 199, 189, 0.34)",
                    borderRadius: 9,
                    padding: "9px 12px",
                    fontSize: "0.86rem",
                  }}
                />
                <button
                  type="submit"
                  className="v2-btn v2-btn-gold v2-btn-sm"
                  disabled={sending || !input.trim()}
                >
                  {sending ? "Thinking…" : "Ask →"}
                </button>
              </form>
            </div>

            {/* RIGHT: Private Owner Context Pack Export */}
            <div
              className="v2-card-dark"
              style={{
                padding: 16,
                display: "flex",
                flexDirection: "column",
                minHeight: 470,
                borderColor: "rgba(228, 156, 48, 0.38)",
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  justifyContent: "space-between",
                  gap: 10,
                  marginBottom: 10,
                  paddingBottom: 10,
                  borderBottom: "1px solid rgba(228, 156, 48, 0.2)",
                }}
              >
                <div>
                  <div style={{ fontWeight: 700, fontSize: "0.95rem", color: "#ffffff" }}>
                    Copy Your Private Data Context Pack
                  </div>
                  <div style={{ fontSize: "0.75rem", color: "#fde68a" }}>
                    Richer owner-only telemetry — paste into Claude, ChatGPT, or internal BI agents
                  </div>
                </div>
                <span
                  style={{
                    fontFamily: "var(--v2-mono)",
                    fontSize: "0.7rem",
                    padding: "3px 8px",
                    borderRadius: 999,
                    background: "rgba(104, 199, 189, 0.15)",
                    color: "#9ae8df",
                    whiteSpace: "nowrap",
                  }}
                >
                  ~{activeTokens} tokens
                </span>
              </div>

              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
                {(
                  [
                    ["ownerMarkdown", "Owner Report (.md)"],
                    ["analystPrompt", "Strategist Prompt + Data"],
                    ["ownerJson", "Full Telemetry (.json)"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setExportFormat(key)}
                    style={{
                      padding: "6px 10px",
                      borderRadius: 8,
                      border:
                        exportFormat === key
                          ? "1px solid #8ee0d6"
                          : "1px solid rgba(255,255,255,0.14)",
                      background:
                        exportFormat === key
                          ? "rgba(104, 199, 189, 0.2)"
                          : "rgba(255,255,255,0.04)",
                      color: exportFormat === key ? "#ffffff" : "#b5d2e2",
                      fontSize: "0.75rem",
                      fontWeight: exportFormat === key ? 700 : 500,
                      cursor: "pointer",
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <pre
                className="v2-console-code"
                style={{
                  flex: 1,
                  margin: "0 0 12px",
                  maxHeight: 275,
                  overflowY: "auto",
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                  fontSize: "0.74rem",
                  lineHeight: 1.48,
                }}
              >
                {loadingPack ? "Compiling your private zero-PII intelligence pack..." : activeExportText}
              </pre>

              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                <button
                  type="button"
                  className="v2-btn v2-btn-gold v2-btn-sm"
                  style={{ flex: 1, minWidth: 165 }}
                  disabled={!pack}
                  onClick={() =>
                    doCopy(
                      exportFormat === "ownerMarkdown"
                        ? "Private Owner Report"
                        : exportFormat === "analystPrompt"
                        ? "Strategist Prompt + Data"
                        : "Private Owner JSON",
                      activeExportText
                    )
                  }
                >
                  Copy to Your Agent
                </button>
                <button
                  type="button"
                  className="v2-btn v2-btn-glass v2-btn-sm"
                  disabled={!pack}
                  onClick={copyOwnerContextPlusChat}
                >
                  Copy Data + Chat
                </button>
                <button
                  type="button"
                  className="v2-btn v2-btn-glass v2-btn-sm"
                  disabled={!pack}
                  onClick={downloadPack}
                >
                  Download
                </button>
              </div>

              {copiedNote && (
                <div
                  style={{
                    marginTop: 8,
                    fontSize: "0.76rem",
                    color: "#86efac",
                    fontFamily: "var(--v2-mono)",
                  }}
                >
                  ✓ {copiedNote} Ready to paste into any agent&apos;s context window.
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
