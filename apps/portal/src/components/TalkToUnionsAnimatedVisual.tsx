import React, { useEffect, useRef, useState } from "react";

interface ChatScenario {
  id: string;
  label: string;
  userPrompt: string;
  aiHeader: string;
  bullets: Array<{ bold: string; text: string }>;
  ctaLabel: string;
  exportedBadge: string;
}

const SCENARIOS: ChatScenario[] = [
  {
    id: "whats-inside",
    label: "1. What's Inside",
    userPrompt: "What's inside this Data Union & what can I do with it?",
    aiHeader: "Here is what's trending right now (0% Personal Data):",
    bullets: [
      { bold: "Top Topics:", text: "AI News (38%), Finance (29%), Clean Tech (21%)" },
      { bold: "Engagement:", text: "64s Avg Read Time · 78% Returning Readers" },
      { bold: "Use Cases:", text: "Ethical Panorama Ads & AI Agent Queries" },
      { bold: "Fair Split:", text: "$0.15 USDC/query · 96.5% Paid to Websites" },
    ],
    ctaLabel: "Copy to Your AI Agent",
    exportedBadge: "Markdown · JSON · MCP",
  },
  {
    id: "agent-x402",
    label: "2. AI Agent & x402",
    userPrompt: "Can my AI agent query this automatically & prove zero PII?",
    aiHeader: "Yes — ready for autonomous AI agents out of the box:",
    bullets: [
      { bold: "HTTP 402 (x402):", text: "Pay $0.25 USDC per cohort query on Solana" },
      { bold: "Remote MCP:", text: "Connect Claude, Cursor, or LangGraph at /mcp" },
      { bold: "Compliance Proof:", text: "Signed FTDP_CONSENT_V1 receipt (piiFields: 0)" },
      { bold: "Operator Safety:", text: "Steward pricing bounds + 1-click Kill Switch" },
    ],
    ctaLabel: "Copy to Your AI Agent",
    exportedBadge: "Markdown · JSON · MCP",
  },
  {
    id: "identify-trends",
    label: "3. Live Trends",
    userPrompt: "What trends can you identify in this Data Union?",
    aiHeader: "Top emerging audience trends right now (Zero PII):",
    bullets: [
      { bold: "Rising Surge:", text: "AI Infrastructure (+44% WoW) & Clean Energy (+28%)" },
      { bold: "Deepest Attention:", text: "Markets & Policy average 72s active reading time" },
      { bold: "Peak Window:", text: "Morning newsletter readers drive 2.4x completions" },
      { bold: "High-Intent Action:", text: "68% outbound clicks flow into deep research reads" },
    ],
    ctaLabel: "Copy to Your AI Agent",
    exportedBadge: "Markdown · JSON · MCP",
  },
];

interface TalkToUnionsAnimatedVisualProps {
  onJumpToLive?: () => void;
}

/**
 * Scroll-triggered animated editorial diagram matching the "Talk to Your Data Unions" illustration.
 * Messages stream in sequentially as the visitor scrolls into view, then gently cycle between
 * realistic scenarios while keeping every pixel crisp and responsive across desktop & mobile.
 */
export function TalkToUnionsAnimatedVisual({ onJumpToLive }: TalkToUnionsAnimatedVisualProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [inView, setInView] = useState(false);
  const [scenarioIdx, setScenarioIdx] = useState(0);
  // Stage progression:
  // 0 = idle, 1 = user message in, 2 = typing + conduit pulse, 3 = AI header in,
  // 4..7 = bullets 1..4 streaming in, 8 = Copy button shimmer + transfer to Agent Context card
  const [stage, setStage] = useState(0);
  const [paused, setPaused] = useState(false);

  // Trigger animation when scrolled into view
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setInView(true);
        }
      },
      { threshold: 0.2 }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  // Respect prefers-reduced-motion: show completed frame immediately
  const prefersReduced =
    typeof window !== "undefined" &&
    window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Timeline scheduler for smooth sequential message arrival
  useEffect(() => {
    if (!inView) return;
    if (prefersReduced) {
      setStage(8);
      return;
    }

    setStage(0);
    const timers: number[] = [];
    const schedule = (ms: number, fn: () => void) => {
      timers.push(window.setTimeout(fn, ms));
    };

    schedule(260, () => setStage(1));   // User question slides in
    schedule(980, () => setStage(2));   // Typing indicator + data pulses flow
    schedule(1850, () => setStage(3));  // AI reply header appears
    schedule(2300, () => setStage(4));  // Bullet 1
    schedule(2750, () => setStage(5));  // Bullet 2
    schedule(3200, () => setStage(6));  // Bullet 3
    schedule(3650, () => setStage(7));  // Bullet 4
    schedule(4250, () => setStage(8));  // Gold button glow + transfer to Your AI Agent Context

    if (!paused) {
      schedule(9600, () => {
        setScenarioIdx((i) => (i + 1) % SCENARIOS.length);
      });
    }

    return () => {
      timers.forEach((id) => window.clearTimeout(id));
    };
  }, [inView, scenarioIdx, paused, prefersReduced]);

  const scenario = SCENARIOS[scenarioIdx];
  const isPulsingConduit = stage >= 2 && stage <= 7;

  return (
    <div ref={containerRef} className="v2-talk-canvas" aria-label="Animated preview of chatting with a Fair Trade Data Union">
      {/* Top Editorial Header */}
      <div className="v2-talk-header">
        <div className="v2-talk-title">Talk to Your Data Unions</div>
        <div className="v2-talk-subtitle">
          Chat Directly With Zero-PII Web Trends &amp; Paste Insights Into Any AI Agent
        </div>
        <div className="v2-talk-controls">
          {SCENARIOS.map((s, idx) => (
            <button
              key={s.id}
              type="button"
              className={`v2-talk-chip ${scenarioIdx === idx ? "active" : ""}`}
              onClick={() => {
                setScenarioIdx(idx);
                setPaused(false);
              }}
            >
              {s.label}
            </button>
          ))}
          <button
            type="button"
            className="v2-talk-chip subtle"
            onClick={() => setPaused((p) => !p)}
            title={paused ? "Resume auto-cycling" : "Pause on this example"}
          >
            {paused ? "▶ Play" : "❚❚ Pause"}
          </button>
        </div>
      </div>

      {/* Main Stage: Left = Data Union Cube | Center = Animated Flow Conduits | Right = Live Animated Chat Window */}
      <div className="v2-talk-stage">
        {/* LEFT: Translucent Isometric DATA UNION Glass Cube */}
        <div className="v2-talk-cube-col">
          <div className="v2-talk-cube-wrap">
            <svg
              viewBox="0 0 260 285"
              className="v2-talk-cube-svg"
              role="img"
              aria-label="Translucent Data Union glass vault with zero personal info"
            >
              <defs>
                <linearGradient id="duTopFace" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0%" stopColor="#dff7f4" stopOpacity="0.95" />
                  <stop offset="100%" stopColor="#a7e6df" stopOpacity="0.72" />
                </linearGradient>
                <linearGradient id="duLeftFace" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0%" stopColor="#c7efea" stopOpacity="0.82" />
                  <stop offset="100%" stopColor="#8bd4cc" stopOpacity="0.65" />
                </linearGradient>
                <linearGradient id="duRightFace" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#94ded6" stopOpacity="0.8" />
                  <stop offset="100%" stopColor="#49a8a0" stopOpacity="0.72" />
                </linearGradient>
                <linearGradient id="duBarGold" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#fde09b" />
                  <stop offset="100%" stopColor="#d98b1e" />
                </linearGradient>
                <linearGradient id="duBarTeal" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#8ee0d6" />
                  <stop offset="100%" stopColor="#2c8c89" />
                </linearGradient>
                <filter id="duGlow" x="-20%" y="-20%" width="140%" height="140%">
                  <feGaussianBlur stdDeviation="8" result="blur" />
                  <feMerge>
                    <feMergeNode in="blur" />
                    <feMergeNode in="SourceGraphic" />
                  </feMerge>
                </filter>
              </defs>

              {/* Soft ambient shadow under cube */}
              <ellipse cx="130" cy="252" rx="92" ry="18" fill="rgba(18, 54, 77, 0.14)" />

              {/* Isometric Glass Cube Faces */}
              <polygon
                points="130,22 232,72 130,122 28,72"
                fill="url(#duTopFace)"
                stroke="#1c647d"
                strokeWidth="2"
              />
              <polygon
                points="28,72 130,122 130,242 28,192"
                fill="url(#duLeftFace)"
                stroke="#1c647d"
                strokeWidth="2"
              />
              <polygon
                points="232,72 130,122 130,242 232,192"
                fill="url(#duRightFace)"
                stroke="#1c647d"
                strokeWidth="2"
              />
              {/* Inner frosted depth lines */}
              <line x1="130" y1="22" x2="130" y2="142" stroke="#ffffff" strokeOpacity="0.45" strokeWidth="1.2" strokeDasharray="3 3" />

              {/* Rising Bar Chart Inside Right Face */}
              <g className="v2-talk-bars">
                <rect x="144" y="168" width="13" height="36" rx="2" fill="url(#duBarTeal)" />
                <rect x="163" y="152" width="13" height="52" rx="2" fill="url(#duBarGold)" />
                <rect x="182" y="136" width="13" height="68" rx="2" fill="url(#duBarTeal)" />
                <rect x="201" y="116" width="13" height="88" rx="2" fill="url(#duBarTeal)" />
                <polyline
                  points="146,154 168,136 188,122 209,98"
                  fill="none"
                  stroke="#fef3c7"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <circle cx="168" cy="136" r="3" fill="#fde09b" />
                <circle cx="188" cy="122" r="3" fill="#fde09b" />
                <circle cx="209" cy="98" r="3.6" fill="#fde09b" />
              </g>

              {/* Top Label Pill: DATA UNION */}
              <rect x="64" y="47" width="132" height="30" rx="8" fill="#ffffff" fillOpacity="0.94" stroke="#185a73" strokeWidth="1.2" />
              <text
                x="130"
                y="67"
                textAnchor="middle"
                fill="#12364d"
                fontSize="14.5"
                fontWeight="800"
                fontFamily="Inter, system-ui, sans-serif"
                letterSpacing="0.03em"
              >
                DATA UNION
              </text>

              {/* Floating Topic Pills on Left Face */}
              <g className="v2-talk-pill-float-1">
                <rect x="40" y="102" width="64" height="21" rx="10.5" fill="#ffffff" fillOpacity="0.93" stroke="#68c7bd" strokeWidth="1" />
                <text x="72" y="116" textAnchor="middle" fill="#12364d" fontSize="10.5" fontWeight="700" fontFamily="Inter, system-ui, sans-serif">
                  AI News
                </text>
              </g>
              <g className="v2-talk-pill-float-2">
                <rect x="44" y="129" width="66" height="21" rx="10.5" fill="#ffffff" fillOpacity="0.93" stroke="#68c7bd" strokeWidth="1" />
                <text x="77" y="143" textAnchor="middle" fill="#12364d" fontSize="10.5" fontWeight="700" fontFamily="Inter, system-ui, sans-serif">
                  Finance
                </text>
              </g>
              <g className="v2-talk-pill-float-3">
                <rect x="52" y="156" width="74" height="21" rx="10.5" fill="#ffffff" fillOpacity="0.93" stroke="#68c7bd" strokeWidth="1" />
                <text x="89" y="170" textAnchor="middle" fill="#12364d" fontSize="10.5" fontWeight="700" fontFamily="Inter, system-ui, sans-serif">
                  Shopping
                </text>
              </g>

              {/* Emerald Privacy Shield Badge */}
              <g filter="url(#duGlow)">
                <rect x="64" y="200" width="132" height="40" rx="10" fill="#16a34a" stroke="#dcfce7" strokeWidth="1.8" />
                <path
                  d="M82 212 l8 3 v6 c0 5.5 -3.5 9.5 -8 11 c-4.5 -1.5 -8 -5.5 -8 -11 v-6 l8 -3 z"
                  fill="none"
                  stroke="#ffffff"
                  strokeWidth="1.9"
                />
                <path d="M78.5 220 l2.5 2.5 l4.5 -4.5" fill="none" stroke="#ffffff" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                <text x="140" y="217" textAnchor="middle" fill="#ffffff" fontSize="10.8" fontWeight="700" fontFamily="Inter, system-ui, sans-serif">
                  Zero Personal
                </text>
                <text x="140" y="231" textAnchor="middle" fill="#dcfce7" fontSize="10.5" fontWeight="700" fontFamily="Inter, system-ui, sans-serif">
                  Info · 0 PII
                </text>
              </g>
            </svg>
          </div>
        </div>

        {/* CENTER: Animated Glowing Conduit Arrows (Desktop) */}
        <div className="v2-talk-conduit-col" aria-hidden="true">
          <svg viewBox="0 0 92 180" className={`v2-talk-conduit-svg ${isPulsingConduit ? "is-active" : ""}`}>
            <path d="M4,66 C34,66 44,30 84,30" fill="none" stroke="#85d7ce" strokeWidth="5" strokeOpacity="0.32" strokeLinecap="round" />
            <path d="M4,66 C34,66 44,30 84,30" fill="none" stroke="#2fb4a7" strokeWidth="2.4" strokeDasharray="6 6" className="v2-talk-dash" />
            <polygon points="80,25 90,30 80,35" fill="#2fb4a7" />

            <path d="M4,114 C34,114 44,150 84,150" fill="none" stroke="#85d7ce" strokeWidth="5" strokeOpacity="0.32" strokeLinecap="round" />
            <path d="M4,114 C34,114 44,150 84,150" fill="none" stroke="#2fb4a7" strokeWidth="2.4" strokeDasharray="6 6" className="v2-talk-dash delay" />
            <polygon points="80,145 90,150 80,155" fill="#2fb4a7" />
          </svg>
        </div>

        {/* RIGHT: Dark Navy Animated Chat Window + Export to Agent Context */}
        <div className="v2-talk-window-col">
          <div className="v2-talk-window">
            {/* Window Top Bar */}
            <div className="v2-talk-win-bar">
              <div className="v2-talk-win-dots" aria-hidden="true">
                <span />
                <span />
                <span />
              </div>
              <div className="v2-talk-win-title">
                <span className="v2-live-dot" />
                <span>Data Union AI Assistant</span>
              </div>
              <span className="v2-talk-win-pill">piiFields: 0</span>
            </div>

            {/* Animated Chat Thread */}
            <div className="v2-talk-thread">
              {/* 1. User Bubble */}
              <div className={`v2-talk-user-bubble ${stage >= 1 ? "is-visible" : ""}`}>
                {scenario.userPrompt}
              </div>

              {/* 2. Typing Indicator (shown while stage === 2) */}
              {stage === 2 && (
                <div className="v2-talk-typing">
                  <span className="v2-talk-avatar" aria-hidden="true">⬡</span>
                  <div className="v2-talk-typing-bubble">
                    <span className="v2-talk-dot" />
                    <span className="v2-talk-dot" />
                    <span className="v2-talk-dot" />
                    <span className="v2-talk-typing-label">Reading live zero-PII trends…</span>
                  </div>
                </div>
              )}

              {/* 3. AI Reply Card with Sequentially Streaming Bullets */}
              <div className={`v2-talk-ai-row ${stage >= 3 ? "is-visible" : ""}`}>
                <span className="v2-talk-avatar" aria-hidden="true">⬡</span>
                <div className="v2-talk-ai-bubble">
                  <div className="v2-talk-ai-head">{scenario.aiHeader}</div>
                  <ul className="v2-talk-ai-list">
                    {scenario.bullets.map((b, i) => (
                      <li
                        key={b.bold}
                        className={`v2-talk-ai-item ${stage >= 4 + i ? "is-visible" : ""}`}
                      >
                        <strong>{b.bold}</strong> {b.text}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>

            {/* Bottom Action Bar inside Window + Floating Agent Context Destination Card */}
            <div className="v2-talk-export-row">
              <button
                type="button"
                className={`v2-talk-gold-btn ${stage >= 8 ? "is-highlighted" : ""}`}
                onClick={onJumpToLive}
              >
                <span aria-hidden="true">⧉</span>
                <span>{scenario.ctaLabel}</span>
              </button>

              <div className={`v2-talk-export-arrow ${stage >= 8 ? "is-active" : ""}`} aria-hidden="true">
                <svg viewBox="0 0 64 28" width="56" height="24">
                  <path d="M2,14 Q28,14 54,14" fill="none" stroke="#e49c30" strokeWidth="2.4" strokeDasharray="5 4" className="v2-talk-dash" />
                  <polygon points="51,9 61,14 51,19" fill="#e49c30" />
                </svg>
              </div>

              <div className={`v2-talk-agent-card ${stage >= 8 ? "is-active" : ""}`}>
                <div className="v2-talk-agent-card-head">
                  <span aria-hidden="true">🤖</span>
                  <strong>Your AI Agent Context</strong>
                  {stage >= 8 && <span className="v2-talk-ready-tag">✓ Ready</span>}
                </div>
                <div className="v2-talk-agent-tags">
                  <span className="tag-gold">Markdown</span>
                  <span className="tag-sand">JSON</span>
                  <span className="tag-aqua">MCP</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
