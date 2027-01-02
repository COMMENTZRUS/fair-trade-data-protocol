import React, { useCallback, useEffect, useRef, useState } from "react";
import { cleanBaseUrl, safeNodeFetch } from "../lib/api";
import { DEFAULT_NODE_URL } from "../lib/constants";

interface X402UnionItem {
  id: string;
  name: string;
  category: string;
  description: string;
  pricePerQueryUsdc: number;
  contributorCount: number;
  splitBps: { publishers: number; protocol: number };
}

interface ContextPackPayload {
  schemaVersion: string;
  generatedAt: string;
  piiFields: 0;
  union: {
    id: string;
    name: string;
    category: string;
    description: string;
    pricePerQueryUsdc: number;
    minPriceUsdc: number;
    maxPriceUsdc: number;
    splitBps: { publishers: number; protocol: number };
    contributorCount: number;
    totalConsentedSignals: number;
    freshnessTimestamp: number;
    avgActiveReadSeconds: number;
    schemaHash: string;
    consentRoot: string;
    topCategories: Array<{ category: string; count: number; pct: number }>;
  };
  formats: {
    markdown: string;
    compactJson: string;
    mcpConfig: string;
  };
  estimatedTokens: {
    markdown: number;
    compactJson: number;
    mcpConfig: number;
  };
}

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  mode?: "hosted_llm" | "grounded_local";
  provider?: string;
  model?: string;
  timestamp: number;
}

const FALLBACK_UNIONS: X402UnionItem[] = [
  {
    id: "ftdp-panorama-behavioral-ad-union",
    name: "Panorama Behavioral & Shopping Intent",
    category: "behavioral-ads",
    description: "Flagship zero-PII B2B Data Union pooling open-web shopping intent, product research, browsing cohorts, and CTR benchmarks settled directly to verified websites in USDC.",
    pricePerQueryUsdc: 0.25,
    contributorCount: 1,
    splitBps: { publishers: 9500, protocol: 500 },
  },
  {
    id: "du_ecommerce_shopping_intent",
    name: "E-Commerce & Shopping Intent",
    category: "ecommerce-shopping",
    description: "Pure retail & D2C shopping intent co-op pooling zero-PII product research, comparison stages, and category-level cart demand (zero SKUs, zero PII).",
    pricePerQueryUsdc: 0.35,
    contributorCount: 1,
    splitBps: { publishers: 9500, protocol: 500 },
  },
  {
    id: "du_ai_training_verified",
    name: "Verified AI Training & RAG",
    category: "ai-training-rag",
    description: "Ethically consented, zero-PII human reading depth, scroll completion, and topic taxonomy corpora for LLM training, RLHF, and real-time RAG.",
    pricePerQueryUsdc: 0.5,
    contributorCount: 1,
    splitBps: { publishers: 9500, protocol: 500 },
  },
  {
    id: "du_topnews_crypto_pulse",
    name: "News, Media & Crypto Pulse",
    category: "crypto-news",
    description: "Local Journalism & Independent Publisher Syndication Co-op — hundreds of local newsrooms, niche blogs & Top News-style aggregators pooling zero-PII breaking news velocity, editorial dwell time & curation signals for 1-click national ad buys, proved daily at 3 AM ET with RISC Zero and settled dynamically via Solana MultiSplitter USDC without 40–60% ad-tech cuts.",
    pricePerQueryUsdc: 0.15,
    contributorCount: 1,
    splitBps: { publishers: 9500, protocol: 500 },
  },
  {
    id: "du_ugc_creator_trends",
    name: "Creator & Community Trends",
    category: "ugc-creator",
    description: "Aggregated video engagement, forum discussion velocity, and creator/community momentum cohorts.",
    pricePerQueryUsdc: 0.2,
    contributorCount: 1,
    splitBps: { publishers: 9500, protocol: 500 },
  },
];

const DEFAULT_PROMPTS = [
  "What signals and topics are inside this Data Union right now?",
  "What trends can you identify in this Data Union?",
  "What can my AI agent or ad campaign do with this data?",
  "How do I license this via x402 USDC or connect via MCP?",
];

/** Safe React markdown renderer (bold, inline code, bullet lists — zero innerHTML) */
function RenderSimpleMarkdown({ text }: { text: string }) {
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
          <strong key={i} style={{ color: "inherit", fontWeight: 700 }}>
            {renderCodeOnly(tok.slice(2, -2), `b-${i}`)}
          </strong>
        );
      }
      return <React.Fragment key={i}>{renderCodeOnly(tok, `t-${i}`)}</React.Fragment>;
    });
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
      {lines.map((rawLine, idx) => {
        const line = rawLine.trim();
        if (!line) return <div key={idx} style={{ height: 4 }} />;
        if (line.startsWith("- ") || line.startsWith("• ")) {
          return (
            <div key={idx} style={{ display: "flex", gap: 7, alignItems: "flex-start" }}>
              <span style={{ color: "#8ee0d6", fontWeight: 700, flexShrink: 0 }}>•</span>
              <span>{renderInline(line.slice(2))}</span>
            </div>
          );
        }
        return <div key={idx}>{renderInline(line)}</div>;
      })}
    </div>
  );
}

interface DataUnionChatHubProps {
  nodeUrl?: string;
  initialUnionId?: string;
  compact?: boolean;
  copyText?: (label: string, text: string) => void;
}

export function DataUnionChatHub({
  nodeUrl = DEFAULT_NODE_URL,
  initialUnionId,
  compact = false,
  copyText,
}: DataUnionChatHubProps) {
  const baseUrl = cleanBaseUrl(nodeUrl || DEFAULT_NODE_URL);
  const [unions, setUnions] = useState<X402UnionItem[]>(FALLBACK_UNIONS);
  const [selectedUnionId, setSelectedUnionId] = useState<string>(
    initialUnionId || "ftdp-panorama-behavioral-ad-union"
  );
  const [contextPack, setContextPack] = useState<ContextPackPayload | null>(null);
  const [loadingPack, setLoadingPack] = useState<boolean>(false);
  const [packError, setPackError] = useState<string>("");
  const [contextFormat, setContextFormat] = useState<"markdown" | "compactJson" | "mcpConfig">("markdown");
  const [copiedBanner, setCopiedBanner] = useState<string>("");

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState<string>("");
  const [sending, setSending] = useState<boolean>(false);
  const [chatError, setChatError] = useState<string>("");
  const [suggestedPrompts, setSuggestedPrompts] = useState<string[]>(DEFAULT_PROMPTS);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const contextPackReqIdRef = useRef(0);

  useEffect(() => {
    if (initialUnionId) {
      setSelectedUnionId(initialUnionId);
    }
  }, [initialUnionId]);

  // Load live union catalog
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await safeNodeFetch(baseUrl, "/v1/x402/unions", { timeoutMs: 8_000 });
        if (!res.ok) return;
        const json = (await res.json()) as { data?: X402UnionItem[]; unions?: X402UnionItem[] };
        const liveList = Array.isArray(json.data) ? json.data : Array.isArray(json.unions) ? json.unions : [];
        if (!cancelled && liveList.length > 0) {
          setUnions(liveList);
        }
      } catch {
        // Keep fallback union list gracefully
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [baseUrl]);

  // Load live zero-PII context pack whenever selected union changes
  const fetchContextPack = useCallback(async (unionId: string) => {
    const reqId = ++contextPackReqIdRef.current;
    setLoadingPack(true);
    setPackError("");
    try {
      const res = await safeNodeFetch(
        baseUrl,
        `/v1/unions/${encodeURIComponent(unionId)}/context-pack`,
        { timeoutMs: 8_000 }
      );
      if (reqId !== contextPackReqIdRef.current) return;
      if (res.ok) {
        const data = (await res.json()) as ContextPackPayload;
        if (reqId !== contextPackReqIdRef.current) return;
        setContextPack(data);
        setMessages([
          {
            id: `welcome-${unionId}`,
            role: "assistant",
            content: `Hi — I represent **${data.union.name}** (\`${data.union.id}\`).\n\nI hold **${data.union.totalConsentedSignals} consented zero-PII signals** across **${data.union.contributorCount} verified contributor(s)**, priced at **$${Number(data.union.pricePerQueryUsdc).toFixed(2)} USDC/query** (**${(data.union.splitBps.publishers / 100).toFixed(1)}% to websites / ${(data.union.splitBps.protocol / 100).toFixed(1)}% FTDF**).\n\nAsk me what's inside, what your ad campaign or AI agent can do with this cohort, or copy my **Agent Context Pack** on the right directly into Claude, ChatGPT, or Cursor.`,
            mode: "grounded_local",
            provider: "ftdp-grounded",
            model: "live-snapshot",
            timestamp: Date.now(),
          },
        ]);
      } else {
        setContextPack(null);
        setPackError(`Live context pack temporarily unavailable (HTTP ${res.status}).`);
      }
    } catch {
      if (reqId !== contextPackReqIdRef.current) return;
      setContextPack(null);
      setPackError("Unable to reach ftdp-node for the live context pack.");
    } finally {
      if (reqId === contextPackReqIdRef.current) setLoadingPack(false);
    }
  }, [baseUrl]);

  useEffect(() => {
    void fetchContextPack(selectedUnionId);
    setChatError("");
    return () => {
      contextPackReqIdRef.current += 1;
    };
  }, [selectedUnionId, fetchContextPack]);

  useEffect(() => {
    if (chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
    }
  }, [messages, sending]);

  function doCopy(label: string, text: string) {
    if (copyText) {
      copyText(label, text);
    } else if (navigator.clipboard) {
      void navigator.clipboard.writeText(text).catch(() => {});
    }
    setCopiedBanner(`Copied ${label}!`);
    window.setTimeout(() => setCopiedBanner(""), 2600);
  }

  function downloadContextPack() {
    if (!contextPack) return;
    const isJson = contextFormat !== "markdown";
    const text = contextPack.formats[contextFormat];
    const ext = isJson ? "json" : "md";
    const mime = isJson ? "application/json;charset=utf-8" : "text/markdown;charset=utf-8";
    const blob = new Blob([text], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `ftdp-${contextPack.union.id}-${contextFormat}.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function copyContextPlusChat() {
    if (!contextPack) return;
    const transcript = messages
      .filter((m) => !m.id.startsWith("welcome-"))
      .map((m) => `### ${m.role === "user" ? "User Question" : "Data Union Answer"}\n${m.content}`)
      .join("\n\n");
    const combined = transcript
      ? `${contextPack.formats.markdown}\n---\n\n## Data Union Q&A Transcript\n\n${transcript}\n`
      : contextPack.formats.markdown;
    doCopy("Context Pack + Chat Transcript", combined);
  }

  async function sendMessage(rawText?: string) {
    const text = (rawText ?? input).trim();
    if (!text || sending) return;
    setChatError("");
    setInput("");

    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: "user",
      content: text,
      timestamp: Date.now(),
    };
    const nextHistory = [...messages.filter((m) => !m.id.startsWith("welcome-")), userMsg];
    setMessages((prev) => [...prev, userMsg]);
    setSending(true);

    try {
      const res = await safeNodeFetch(
        baseUrl,
        `/v1/unions/${encodeURIComponent(selectedUnionId)}/chat`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          timeoutMs: 15_000,
          body: JSON.stringify({
            message: text,
            history: nextHistory.slice(-6).map((m) => ({ role: m.role, content: m.content })),
          }),
        }
      );
      const json = (await res.json()) as {
        reply?: string;
        mode?: "hosted_llm" | "grounded_local";
        provider?: string;
        model?: string;
        suggestedPrompts?: string[];
        error?: string;
        message?: string;
      };
      if (!res.ok || !json.reply) {
        setChatError(json.message || json.error || `Chat request failed (${res.status})`);
        return;
      }
      if (Array.isArray(json.suggestedPrompts) && json.suggestedPrompts.length > 0) {
        setSuggestedPrompts(json.suggestedPrompts);
      }
      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: "assistant",
          content: json.reply!,
          mode: json.mode,
          provider: json.provider,
          model: json.model,
          timestamp: Date.now(),
        },
      ]);
    } catch (err) {
      setChatError(err instanceof Error ? err.message : "Unable to reach FTDP Node");
    } finally {
      setSending(false);
    }
  }

  const activeUnion = unions.find((u) => u.id === selectedUnionId) || unions[0];
  const activeContextText = contextPack?.formats[contextFormat] || "Loading live zero-PII context pack...";
  const activeTokens = contextPack?.estimatedTokens[contextFormat] || 0;

  return (
    <div id="union-chat-studio" style={{ width: "100%" }}>
      {/* Top Union Selector Pills */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 8,
          marginBottom: 14,
          alignItems: "center",
        }}
        role="tablist"
        aria-label="Select a Data Union to chat with"
      >
        {unions.map((u) => {
          const isSelected = u.id === selectedUnionId;
          return (
            <button
              key={u.id}
              type="button"
              role="tab"
              aria-selected={isSelected}
              onClick={() => setSelectedUnionId(u.id)}
              style={{
                padding: "8px 13px",
                borderRadius: 10,
                border: isSelected
                  ? "1px solid #e49c30"
                  : "1px solid rgba(104, 199, 189, 0.28)",
                background: isSelected
                  ? "linear-gradient(135deg, rgba(228,156,48,0.22), rgba(18,78,115,0.6))"
                  : "rgba(255, 255, 255, 0.05)",
                color: isSelected ? "#ffffff" : "#cde4f0",
                fontSize: "0.82rem",
                fontWeight: isSelected ? 700 : 500,
                cursor: "pointer",
                display: "inline-flex",
                alignItems: "center",
                gap: 7,
                transition: "all 0.15s ease",
              }}
            >
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: "50%",
                  background: isSelected ? "#4ade80" : "#68c7bd",
                  flexShrink: 0,
                }}
              />
              <span>{u.name.replace(/ \(Solana Mainnet-Beta.*\)$/i, "")}</span>
              <span
                style={{
                  fontFamily: "var(--v2-mono)",
                  fontSize: "0.7rem",
                  color: "#fde68a",
                  opacity: 0.9,
                }}
              >
                ${Number(u.pricePerQueryUsdc).toFixed(2)}
              </span>
            </button>
          );
        })}
      </div>

      {/* Live Zero-PII Union Telemetry Strip */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          padding: "10px 14px",
          borderRadius: 12,
          background: "rgba(9, 24, 35, 0.72)",
          border: "1px solid rgba(104, 199, 189, 0.24)",
          marginBottom: 16,
          fontSize: "0.8rem",
          color: "#cde4f0",
        }}
      >
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
          <span className="v2-pill dark-live">● piiFields: 0 Verified</span>
          <span
            className="v2-pill"
            style={{
              background: "rgba(228, 156, 48, 0.16)",
              color: "#fde68a",
              borderColor: "rgba(228, 156, 48, 0.35)",
            }}
          >
            ${Number(contextPack?.union.pricePerQueryUsdc ?? activeUnion?.pricePerQueryUsdc ?? 0.25).toFixed(2)} USDC / query
          </span>
          <span
            className="v2-pill"
            style={{
              background: "rgba(104, 199, 189, 0.14)",
              color: "#9ae8df",
              borderColor: "rgba(104, 199, 189, 0.3)",
            }}
          >
            {contextPack?.union.contributorCount ?? activeUnion?.contributorCount ?? 1} Contributor(s) ·{" "}
            {contextPack?.union.totalConsentedSignals ?? 0} Signals
          </span>
        </div>
        <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.72rem", color: "#8ee0d6" }}>
          FTDP_CONSENT_V1 ·{" "}
          {contextPack?.union.consentRoot
            ? `${contextPack.union.consentRoot.slice(0, 18)}...`
            : "Live Merkle Root"}
        </div>
      </div>

      {/* 2-Column Interactive Studio: Left = Chat with Union, Right = Copy Agent Context Pack */}
      <div
        className="v2-grid-2"
        style={{
          alignItems: "stretch",
          gap: 16,
        }}
      >
        {/* LEFT: Direct Chat With Data Union */}
        <div
          className="v2-card-dark"
          style={{
            padding: compact ? 14 : 18,
            display: "flex",
            flexDirection: "column",
            minHeight: compact ? 440 : 490,
            borderColor: "rgba(104, 199, 189, 0.32)",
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
              <div style={{ fontWeight: 700, fontSize: "0.96rem", color: "#ffffff" }}>
                Chat Directly With This Data Union
              </div>
              <div style={{ fontSize: "0.76rem", color: "#9cc0d4" }}>
                Ask what&apos;s inside, live topics, compliance proofs, or how your agent can use it
              </div>
            </div>
            <button
              type="button"
              className="v2-copy-btn"
              onClick={() => void fetchContextPack(selectedUnionId)}
              title="Reset conversation & refresh live stats"
            >
              Reset
            </button>
          </div>

          {/* Messages Viewport */}
          <div
            ref={chatScrollRef}
            style={{
              flex: 1,
              overflowY: "auto",
              maxHeight: compact ? 270 : 310,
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
                      : "rgba(9, 24, 35, 0.78)",
                    border: isUser
                      ? "1px solid rgba(142, 224, 214, 0.35)"
                      : "1px solid rgba(104, 199, 189, 0.22)",
                    color: "#eef6fa",
                    fontSize: "0.85rem",
                    lineHeight: 1.52,
                  }}
                >
                  <RenderSimpleMarkdown text={m.content} />
                  {!isUser && (
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        marginTop: 8,
                        paddingTop: 6,
                        borderTop: "1px solid rgba(255,255,255,0.08)",
                        fontSize: "0.69rem",
                        color: "#8ee0d6",
                        fontFamily: "var(--v2-mono)",
                      }}
                    >
                      <span>
                        0 PII · {m.mode === "hosted_llm" ? `${m.provider}/${m.model}` : "Live Grounded"}
                      </span>
                      <button
                        type="button"
                        onClick={() => doCopy("Data Union Reply", m.content)}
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
                        Copy reply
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
                  background: "rgba(9, 24, 35, 0.78)",
                  border: "1px solid rgba(104, 199, 189, 0.22)",
                  fontSize: "0.82rem",
                  color: "#8ee0d6",
                }}
              >
                Querying zero-PII Data Union snapshot…
              </div>
            )}
          </div>

          {/* Starter Prompt Chips */}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
            {suggestedPrompts.slice(0, 4).map((prompt) => (
              <button
                key={prompt}
                type="button"
                disabled={sending}
                onClick={() => void sendMessage(prompt)}
                style={{
                  padding: "5px 9px",
                  borderRadius: 999,
                  border: "1px solid rgba(104, 199, 189, 0.26)",
                  background: "rgba(104, 199, 189, 0.08)",
                  color: "#cde4f0",
                  fontSize: "0.72rem",
                  cursor: sending ? "not-allowed" : "pointer",
                  textAlign: "left",
                }}
              >
                {prompt}
              </button>
            ))}
          </div>

          {chatError && (
            <div style={{ color: "#fca5a5", fontSize: "0.78rem", marginBottom: 8 }}>{chatError}</div>
          )}

          {/* Input Bar */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void sendMessage();
            }}
            style={{ display: "flex", gap: 8 }}
          >
            <input
              type="text"
              className="ftd-input"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={`Ask ${activeUnion?.name.split(" ")[0] || "Data Union"} anything (e.g. "What topics are trending?")`}
              maxLength={1200}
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
              style={{ whiteSpace: "nowrap" }}
            >
              {sending ? "Sending…" : "Ask →"}
            </button>
          </form>
        </div>

        {/* RIGHT: Copy Knowledge Pack to Your Own Agent's Context Window */}
        <div
          className="v2-card-dark"
          style={{
            padding: compact ? 14 : 18,
            display: "flex",
            flexDirection: "column",
            minHeight: compact ? 440 : 490,
            borderColor: "rgba(228, 156, 48, 0.36)",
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
              <div style={{ fontWeight: 700, fontSize: "0.96rem", color: "#ffffff" }}>
                Copy Knowledge Into Your Own Agent
              </div>
              <div style={{ fontSize: "0.76rem", color: "#fde68a" }}>
                Paste straight into Claude, ChatGPT, Gemini, Cursor, or your custom agent&apos;s context window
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

          {/* Format Switcher */}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
            {(
              [
                ["markdown", "Markdown (Claude / ChatGPT)"],
                ["compactJson", "Compact JSON (RAG)"],
                ["mcpConfig", "Live MCP Config"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setContextFormat(key)}
                style={{
                  padding: "6px 10px",
                  borderRadius: 8,
                  border:
                    contextFormat === key
                      ? "1px solid #8ee0d6"
                      : "1px solid rgba(255,255,255,0.14)",
                  background:
                    contextFormat === key
                      ? "rgba(104, 199, 189, 0.2)"
                      : "rgba(255,255,255,0.04)",
                  color: contextFormat === key ? "#ffffff" : "#b5d2e2",
                  fontSize: "0.75rem",
                  fontWeight: contextFormat === key ? 700 : 500,
                  cursor: "pointer",
                }}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Preview Box */}
          <pre
            className="v2-console-code"
            style={{
              flex: 1,
              margin: "0 0 12px",
              maxHeight: compact ? 255 : 295,
              overflowY: "auto",
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
              fontSize: "0.74rem",
              lineHeight: 1.48,
            }}
          >
            {loadingPack
              ? "Loading live zero-PII Data Union context pack..."
              : packError
              ? `${packError} Click Retry below to reload.`
              : activeContextText}
          </pre>

          {packError && !loadingPack && (
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 10, padding: "7px 10px", borderRadius: 8, background: "rgba(239,68,68,0.14)", border: "1px solid rgba(248,113,113,0.35)", fontSize: "0.76rem", color: "#fecaca" }}>
              <span>{packError}</span>
              <button
                type="button"
                className="v2-btn v2-btn-glass v2-btn-sm"
                onClick={() => void fetchContextPack(selectedUnionId)}
              >
                Retry
              </button>
            </div>
          )}

          {/* 1-Click Action Buttons */}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
            <button
              type="button"
              className="v2-btn v2-btn-gold v2-btn-sm"
              style={{ flex: 1, minWidth: 165 }}
              disabled={!contextPack}
              onClick={() =>
                doCopy(
                  contextFormat === "markdown"
                    ? "Agent Markdown Context Pack"
                    : contextFormat === "compactJson"
                    ? "Compact JSON Context Pack"
                    : "Live MCP Server Config",
                  activeContextText
                )
              }
            >
              Copy to Agent Context
            </button>
            <button
              type="button"
              className="v2-btn v2-btn-glass v2-btn-sm"
              disabled={!contextPack}
              onClick={copyContextPlusChat}
              title="Copy the union's context pack PLUS your Q&A conversation above"
            >
              Copy Context + Chat
            </button>
            <button
              type="button"
              className="v2-btn v2-btn-glass v2-btn-sm"
              disabled={!contextPack}
              onClick={downloadContextPack}
            >
              Download
            </button>
          </div>

          {copiedBanner && (
            <div
              style={{
                marginTop: 8,
                fontSize: "0.76rem",
                color: "#86efac",
                fontFamily: "var(--v2-mono)",
              }}
            >
              ✓ {copiedBanner} Ready to paste into any agent&apos;s context window.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
