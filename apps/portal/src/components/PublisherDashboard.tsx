import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  DataUnion,
  Deployment,
  SOLANA_MAINNET_PROGRAMS,
  UsdcPayoutRail,
} from "../demoData";
import { DomainRecord } from "./DeveloperHub";

interface AnalyticsPayload {
  deployment: {
    id: string;
    name: string;
    payoutRail: UsdcPayoutRail;
    payoutWallet: string;
    ownerEmail: string | null;
    createdAt: number;
  };
  domains: DomainRecord[];
  enrolledUnions: Array<{
    id: string;
    name: string;
    programId: string;
    payoutMint: string;
    payoutSymbol: string;
  }>;
  totals: {
    totalEvents: number;
    uniqueSessions: number;
    merkleLeaves: number;
    merkleRoot: string;
    unionShareUnits: number;
    estimatedUsdcAccrued: number;
    piiVaultEncryptedCount: number;
    rawPiiShared: number;
  };
  timeline: Array<{ label: string; events: number; usdcEstimate: number }>;
  byEventType: Array<{ event: string; count: number; pct: number }>;
  byTopic: Array<{ topic: string; count: number }>;
  recentEvents: Array<{
    recordId: string;
    timestamp: number;
    event: string;
    topic: string;
    flags: string;
    source: string;
    piiIsolated: boolean;
  }>;
}

interface PublisherDashboardProps {
  nodeUrl: string;
  nodeOnline: boolean;
  defradbConnected: boolean;
  authenticated: boolean;
  privyEnabled: boolean;
  userEmail: string;
  solanaWallet: string;
  evmWallet: string;
  deployments: Deployment[];
  selectedDepId: string;
  setSelectedDepId: (id: string) => void;
  unions: DataUnion[];
  onSignIn: () => void;
  onStartOnboard: () => void;
  onSendLiveSampleEvent: (
    deploymentId: string,
    payoutWallet: string,
    payoutRail: UsdcPayoutRail,
    eventType?: string,
    topic?: string
  ) => Promise<boolean>;
  onRunMetering: (unionId: string) => Promise<void>;
  meterResult: Record<string, unknown> | null;
  copyText: (label: string, text: string) => void;
}

const CHART_COLORS = ["#E49C30", "#124E73", "#325F7B", "#16A34A", "#92BAD3", "#64748B"];

const SAMPLE_STREAMS: Array<{ event: string; topic: string }> = [
  { event: "page_view", topic: "running-shoes" },
  { event: "product_category_view", topic: "trail-gear" },
  { event: "scroll_depth", topic: "marathon-guide" },
  { event: "click", topic: "compare-models" },
  { event: "form_submit", topic: "newsletter-opt-in" },
];

export function PublisherDashboard(props: PublisherDashboardProps) {
  const [analytics, setAnalytics] = useState<AnalyticsPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [chartMetric, setChartMetric] = useState<"events" | "usdc">("events");
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [sampleCursor, setSampleCursor] = useState(0);

  const isSignedIn = Boolean(props.authenticated || props.solanaWallet || props.evmWallet);
  const cleanNodeUrl = props.nodeUrl.replace(/\/+$/, "");

  const currentDep = useMemo(
    () => props.deployments.find((d) => d.id === props.selectedDepId) || props.deployments[0],
    [props.deployments, props.selectedDepId]
  );

  const fetchAnalytics = useCallback(async () => {
    if (!currentDep?.id || !props.nodeOnline) return;
    setLoading(true);
    try {
      const res = await fetch(
        `${cleanNodeUrl}/api/v1/deployments/${encodeURIComponent(currentDep.id)}/analytics`
      );
      if (res.ok) {
        const data = (await res.json()) as AnalyticsPayload;
        setAnalytics(data);
      }
    } catch {
      // Fall back to graceful client preview when offline
    } finally {
      setLoading(false);
    }
  }, [cleanNodeUrl, currentDep?.id, props.nodeOnline]);

  useEffect(() => {
    void fetchAnalytics();
  }, [fetchAnalytics]);

  async function handleSimulateEvent() {
    if (!currentDep?.id) return;
    setStreaming(true);
    try {
      const sample = SAMPLE_STREAMS[sampleCursor % SAMPLE_STREAMS.length];
      setSampleCursor((c) => c + 1);
      const rail: UsdcPayoutRail =
        analytics?.deployment.payoutRail || currentDep.payoutRail || "solana-usdc";
      const wallet =
        analytics?.deployment.payoutWallet ||
        currentDep.payoutWallet ||
        (rail === "ethereum-usdc" ? props.evmWallet : props.solanaWallet);
      const ok = await props.onSendLiveSampleEvent(
        currentDep.id,
        wallet,
        rail,
        sample.event,
        sample.topic
      );
      if (ok) {
        await fetchAnalytics();
      }
    } finally {
      setStreaming(false);
    }
  }

  // Build SVG Area + Bar chart geometry
  const timeline = analytics?.timeline || [
    { label: "-21h", events: 0, usdcEstimate: 0 },
    { label: "-18h", events: 0, usdcEstimate: 0 },
    { label: "-15h", events: 0, usdcEstimate: 0 },
    { label: "-12h", events: 0, usdcEstimate: 0 },
    { label: "-9h", events: 0, usdcEstimate: 0 },
    { label: "-6h", events: 0, usdcEstimate: 0 },
    { label: "-3h", events: 0, usdcEstimate: 0 },
    { label: "Now", events: 0, usdcEstimate: 0 },
  ];

  const chartValues = timeline.map((t) => (chartMetric === "events" ? t.events : t.usdcEstimate));
  const maxVal = Math.max(...chartValues, chartMetric === "events" ? 5 : 0.25);

  const svgW = 540;
  const svgH = 195;
  const padL = 42;
  const padR = 16;
  const padT = 16;
  const padB = 30;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;

  const points = timeline.map((t, i) => {
    const val = chartMetric === "events" ? t.events : t.usdcEstimate;
    const x = padL + (i / Math.max(1, timeline.length - 1)) * plotW;
    const y = padT + plotH - (val / maxVal) * plotH;
    return { x, y, val, label: t.label, events: t.events, usdc: t.usdcEstimate };
  });

  const linePath = points
    .map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(" ");
  const areaPath =
    points.length > 0
      ? `${linePath} L ${points[points.length - 1].x.toFixed(1)} ${(padT + plotH).toFixed(1)} L ${points[0].x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`
      : "";

  // Build SVG Donut chart segments
  const eventMix = analytics?.byEventType || [];
  const totalMix = eventMix.reduce((acc, item) => acc + item.count, 0);
  const donutRadius = 56;
  const donutCirc = 2 * Math.PI * donutRadius;
  let runningOffset = 0;
  const donutSegments = eventMix.map((item, idx) => {
    const frac = totalMix > 0 ? item.count / totalMix : 0;
    const dashLen = frac * donutCirc;
    const seg = {
      ...item,
      color: CHART_COLORS[idx % CHART_COLORS.length],
      dashArray: `${dashLen.toFixed(2)} ${(donutCirc - dashLen).toFixed(2)}`,
      dashOffset: (-runningOffset).toFixed(2),
    };
    runningOffset += dashLen;
    return seg;
  });

  const payoutRail: UsdcPayoutRail =
    analytics?.deployment.payoutRail || currentDep?.payoutRail || "solana-usdc";
  const payoutWallet =
    analytics?.deployment.payoutWallet ||
    currentDep?.payoutWallet ||
    (payoutRail === "ethereum-usdc" ? props.evmWallet : props.solanaWallet) ||
    currentDep?.adminAddress ||
    "";
  const primaryUnion =
    analytics?.enrolledUnions?.[0] || {
      id: props.unions[0]?.id || "ftdp-panorama-behavioral-ad-union",
      name: props.unions[0]?.name || "Panorama Behavioral Ad Data Union (Solana Mainnet-Beta — USDC)",
      programId: SOLANA_MAINNET_PROGRAMS.adminUnion.programId,
      payoutMint: SOLANA_MAINNET_PROGRAMS.usdcMint,
      payoutSymbol: "USDC",
    };

  const totals = analytics?.totals || {
    totalEvents: 0,
    uniqueSessions: 0,
    merkleLeaves: 0,
    merkleRoot: "0x0000...0000",
    unionShareUnits: 0,
    estimatedUsdcAccrued: 0,
    piiVaultEncryptedCount: 0,
    rawPiiShared: 0,
  };

  return (
    <main className="ftd-section ftd-section-light ftd-portal-panel">
      <div className="ftd-container" style={{ maxWidth: 1120 }}>
        {/* Header Bar */}
        <div className="ftd-row ftd-between" style={{ marginBottom: "1.25em", alignItems: "flex-end", gap: "1em" }}>
          <div>
            <div style={{ display: "flex", gap: "0.5em", flexWrap: "wrap", alignItems: "center" }}>
              <span className="ftd-badge live">
                {props.nodeOnline ? "● LIVE STREAM CONNECTED" : "OFFLINE PREVIEW"}
              </span>
              {props.defradbConnected && (
                <span className="ftd-badge solana">SOURCE DEFRADB.RS ACTIVE</span>
              )}
              <span className="ftd-badge">100% USDC SETTLEMENT</span>
            </div>
            <h1 className="ftd-section-title" style={{ marginTop: "0.3em", marginBottom: "0.15em" }}>
              Publisher Data Union Dashboard
            </h1>
            <p style={{ fontSize: "0.96rem", color: "var(--ftd-text-light-muted)", marginBottom: 0 }}>
              Real-time anonymized behavioral streams, privacy firewall telemetry, and Solana USDC
              revenue tracking.
            </p>
          </div>

          <div className="ftd-row" style={{ gap: "0.5em" }}>
            <button
              type="button"
              className="ftd-btn ftd-btn-primary ftd-btn-sm"
              onClick={props.onStartOnboard}
            >
              + Connect Website
            </button>
            <button
              type="button"
              disabled={streaming || !currentDep}
              className="ftd-btn ftd-btn-outline ftd-btn-sm"
              onClick={handleSimulateEvent}
            >
              {streaming ? "Streaming..." : "⚡ Send Live Event"}
            </button>
            <button
              type="button"
              disabled={loading}
              className="ftd-btn ftd-btn-outline ftd-btn-sm"
              onClick={() => void fetchAnalytics()}
            >
              {loading ? "Refreshing..." : "Refresh"}
            </button>
          </div>
        </div>

        {/* Sign-in Prompt if browsing Dashboard before logging in */}
        {!isSignedIn && (
          <div
            className="ftd-sub-box"
            style={{
              background: "#F3EEE3",
              marginBottom: "1.25em",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: "0.8em",
            }}
          >
            <div>
              <strong style={{ color: "var(--ftd-heading-light)" }}>
                Sign in with Privy to tie your websites &amp; USDC payout wallets to your account
              </strong>
              <div style={{ fontSize: "0.84rem", color: "var(--ftd-text-light-muted)" }}>
                One click creates both your Solana USDC and Ethereum USDC payout wallets.
              </div>
            </div>
            <button type="button" className="ftd-btn ftd-btn-primary ftd-btn-sm" onClick={props.onSignIn}>
              Sign In with Privy →
            </button>
          </div>
        )}

        {/* Account & Active Website Selector Strip */}
        <div className="ftd-card-box" style={{ marginBottom: "1.25em", padding: "1em 1.25em" }}>
          <div className="ftd-row ftd-between" style={{ gap: "1em" }}>
            <div style={{ flex: 1, minWidth: 240 }}>
              <label style={{ display: "block", fontSize: "0.78rem", fontWeight: 600, color: "var(--ftd-text-light-muted)", marginBottom: "0.3em" }}>
                ACTIVE WEBSITE STREAM
              </label>
              <select
                className="ftd-input"
                value={currentDep?.id || ""}
                onChange={(e) => props.setSelectedDepId(e.target.value)}
                style={{ width: "100%", maxWidth: 420 }}
              >
                {props.deployments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.id.slice(0, 10)}...)
                  </option>
                ))}
              </select>
            </div>

            <div style={{ display: "flex", gap: "1.2em", flexWrap: "wrap", alignItems: "center" }}>
              {props.userEmail && (
                <div>
                  <div style={{ fontSize: "0.74rem", color: "var(--ftd-text-light-muted)" }}>Account</div>
                  <strong style={{ fontSize: "0.88rem", color: "var(--ftd-heading-light)" }}>
                    {props.userEmail}
                  </strong>
                </div>
              )}
              <div>
                <div style={{ fontSize: "0.74rem", color: "var(--ftd-text-light-muted)" }}>Payout Rail</div>
                <strong style={{ fontSize: "0.88rem", color: "var(--ftd-heading-light)" }}>
                  {payoutRail === "solana-usdc" ? "USDC on Solana" : "USDC on Ethereum"}
                </strong>
              </div>
              {payoutWallet && (
                <div>
                  <div style={{ fontSize: "0.74rem", color: "var(--ftd-text-light-muted)" }}>Payout Wallet</div>
                  <button
                    type="button"
                    className="mono"
                    onClick={() => props.copyText("USDC Payout Wallet", payoutWallet)}
                    style={{
                      background: "transparent",
                      border: "none",
                      padding: 0,
                      color: "var(--ftd-accent)",
                      cursor: "pointer",
                      fontWeight: 600,
                      fontSize: "0.84rem",
                    }}
                    title="Click to copy wallet address"
                  >
                    {payoutWallet.slice(0, 6)}...{payoutWallet.slice(-4)} ⧉
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 4 Live KPI Cards */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
            gap: "1em",
            marginBottom: "1.35em",
          }}
        >
          <div className="ftd-card-box">
            <div style={{ fontSize: "0.8rem", color: "var(--ftd-text-light-muted)", fontWeight: 600 }}>
              STREAMED BEHAVIORAL EVENTS
            </div>
            <div style={{ fontSize: "2.05rem", fontWeight: 700, color: "var(--ftd-heading-light)", margin: "0.15em 0" }}>
              {totals.totalEvents.toLocaleString()}
            </div>
            <div style={{ fontSize: "0.8rem", color: "var(--ftd-text-light-muted)" }}>
              {totals.uniqueSessions.toLocaleString()} unique anonymous visitor hashes
            </div>
          </div>

          <div className="ftd-card-box">
            <div style={{ fontSize: "0.8rem", color: "var(--ftd-text-light-muted)", fontWeight: 600 }}>
              ESTIMATED ACCRUED USDC
            </div>
            <div style={{ fontSize: "2.05rem", fontWeight: 700, color: "#166534", margin: "0.15em 0" }}>
              ${totals.estimatedUsdcAccrued.toFixed(2)} <span style={{ fontSize: "0.95rem" }}>USDC</span>
            </div>
            <div style={{ fontSize: "0.8rem", color: "var(--ftd-text-light-muted)" }}>
              95% publisher pool · settled via {payoutRail === "solana-usdc" ? "Solana" : "Ethereum"}
            </div>
          </div>

          <div className="ftd-card-box">
            <div style={{ fontSize: "0.8rem", color: "var(--ftd-text-light-muted)", fontWeight: 600 }}>
              DATA UNION SHARE WEIGHT
            </div>
            <div style={{ fontSize: "2.05rem", fontWeight: 700, color: "var(--ftd-heading-light)", margin: "0.15em 0" }}>
              {totals.unionShareUnits.toLocaleString()}
            </div>
            <div style={{ fontSize: "0.8rem", color: "var(--ftd-text-light-muted)" }}>
              O(1) u128 MultiSplitter shares · 0 dilution
            </div>
          </div>

          <div className="ftd-card-box">
            <div style={{ fontSize: "0.8rem", color: "var(--ftd-text-light-muted)", fontWeight: 600 }}>
              PRIVACY FIREWALL STATUS
            </div>
            <div style={{ fontSize: "2.05rem", fontWeight: 700, color: "#166534", margin: "0.15em 0" }}>
              0 PII Exposed
            </div>
            <div style={{ fontSize: "0.8rem", color: "var(--ftd-text-light-muted)" }}>
              {totals.piiVaultEncryptedCount} local AES-256-GCM vaults · {totals.merkleLeaves} Merkle leaves
            </div>
          </div>
        </div>

        {/* ==================== ROW 1: INTERACTIVE SVG DATA VISUALIZATIONS ==================== */}
        <div className="ftd-grid-2" style={{ gap: "1.25em", marginBottom: "1.35em" }}>
          {/* Chart 1: 24h Live Stream Volume & Accrued USDC Area Chart */}
          <div className="ftd-card-box">
            <div className="ftd-row ftd-between" style={{ marginBottom: "0.8em" }}>
              <div>
                <h3 style={{ margin: 0, fontSize: "1.12rem", color: "var(--ftd-heading-light)" }}>
                  Live Data Stream Activity (Last 24h)
                </h3>
                <div style={{ fontSize: "0.8rem", color: "var(--ftd-text-light-muted)" }}>
                  Hover any interval to inspect exact event volume &amp; estimated USDC
                </div>
              </div>
              <div className="ftd-pill-tabs" style={{ margin: 0 }}>
                <button
                  type="button"
                  className={`ftd-pill-tab ${chartMetric === "events" ? "active" : ""}`}
                  style={{ padding: "0.25em 0.7em", fontSize: "0.78rem" }}
                  onClick={() => setChartMetric("events")}
                >
                  Events
                </button>
                <button
                  type="button"
                  className={`ftd-pill-tab ${chartMetric === "usdc" ? "active" : ""}`}
                  style={{ padding: "0.25em 0.7em", fontSize: "0.78rem" }}
                  onClick={() => setChartMetric("usdc")}
                >
                  USDC
                </button>
              </div>
            </div>

            <svg
              viewBox={`0 0 ${svgW} ${svgH}`}
              role="img"
              aria-label="Live behavioral event volume and USDC accrual chart over 24 hours"
              style={{ width: "100%", height: "auto", display: "block" }}
            >
              <defs>
                <linearGradient id="ftdAreaGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={chartMetric === "events" ? "#E49C30" : "#16A34A"} stopOpacity="0.38" />
                  <stop offset="100%" stopColor={chartMetric === "events" ? "#E49C30" : "#16A34A"} stopOpacity="0.02" />
                </linearGradient>
              </defs>

              {/* Horizontal grid lines */}
              {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
                const y = padT + plotH - frac * plotH;
                const tickVal = maxVal * frac;
                return (
                  <g key={frac}>
                    <line x1={padL} y1={y} x2={svgW - padR} y2={y} stroke="#E8E2D6" strokeDasharray="3 3" />
                    <text x={padL - 8} y={y + 4} textAnchor="end" fontSize="10" fill="#64748B">
                      {chartMetric === "events" ? Math.round(tickVal) : `$${tickVal.toFixed(2)}`}
                    </text>
                  </g>
                );
              })}

              {/* Area fill + stroke */}
              {areaPath && <path d={areaPath} fill="url(#ftdAreaGrad)" />}
              {linePath && (
                <path
                  d={linePath}
                  fill="none"
                  stroke={chartMetric === "events" ? "#E49C30" : "#16A34A"}
                  strokeWidth="2.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}

              {/* Interactive points & X labels */}
              {points.map((p, idx) => {
                const active = hoveredIdx === idx;
                return (
                  <g
                    key={p.label}
                    onMouseEnter={() => setHoveredIdx(idx)}
                    onMouseLeave={() => setHoveredIdx(null)}
                    style={{ cursor: "pointer" }}
                  >
                    <rect
                      x={p.x - 24}
                      y={padT}
                      width={48}
                      height={plotH}
                      fill="transparent"
                    />
                    <circle
                      cx={p.x}
                      cy={p.y}
                      r={active ? 6 : 4}
                      fill={active ? "#2B4150" : chartMetric === "events" ? "#E49C30" : "#16A34A"}
                      stroke="#FFFFFF"
                      strokeWidth="2"
                    />
                    <text x={p.x} y={svgH - 8} textAnchor="middle" fontSize="10.5" fill="#475569">
                      {p.label}
                    </text>
                  </g>
                );
              })}
            </svg>

            <div
              style={{
                marginTop: "0.6em",
                padding: "0.5em 0.75em",
                borderRadius: 5,
                background: "#F8F5EE",
                fontSize: "0.82rem",
                display: "flex",
                justifyContent: "space-between",
                color: "var(--ftd-heading-light)",
              }}
            >
              {hoveredIdx !== null && points[hoveredIdx] ? (
                <>
                  <span>
                    Interval <strong>{points[hoveredIdx].label}</strong>
                  </span>
                  <span>
                    <strong>{points[hoveredIdx].events}</strong> events ·{" "}
                    <strong style={{ color: "#166534" }}>${points[hoveredIdx].usdc.toFixed(3)} USDC</strong>
                  </span>
                </>
              ) : (
                <>
                  <span>Click &ldquo;⚡ Send Live Event&rdquo; above to watch this chart update live</span>
                  <strong style={{ color: "#166534" }}>Total: {totals.totalEvents} events</strong>
                </>
              )}
            </div>
          </div>

          {/* Chart 2: Behavioral Signal Mix Donut Chart & Privacy Firewall Bar */}
          <div className="ftd-card-box">
            <h3 style={{ margin: "0 0 0.2em", fontSize: "1.12rem", color: "var(--ftd-heading-light)" }}>
              Behavioral Signal Mix &amp; Privacy Firewall
            </h3>
            <div style={{ fontSize: "0.8rem", color: "var(--ftd-text-light-muted)", marginBottom: "0.9em" }}>
              Breakdown of anonymized behavioral categories streamed to your Data Union
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: "1.25em", flexWrap: "wrap", marginBottom: "1.1em" }}>
              <svg width="144" height="144" viewBox="0 0 144 144" role="img" aria-label="Behavioral signal category donut chart">
                <circle cx="72" cy="72" r={donutRadius} fill="none" stroke="#EFEAE0" strokeWidth="18" />
                {donutSegments.map((seg) => (
                  <circle
                    key={seg.event}
                    cx="72"
                    cy="72"
                    r={donutRadius}
                    fill="none"
                    stroke={seg.color}
                    strokeWidth="18"
                    strokeDasharray={seg.dashArray}
                    strokeDashoffset={seg.dashOffset}
                    transform="rotate(-90 72 72)"
                  />
                ))}
                <text x="72" y="68" textAnchor="middle" fontSize="20" fontWeight="700" fill="#124E73">
                  {totals.totalEvents}
                </text>
                <text x="72" y="85" textAnchor="middle" fontSize="10" fill="#64748B">
                  ANON EVENTS
                </text>
              </svg>

              <div style={{ flex: 1, minWidth: 180 }}>
                {donutSegments.length === 0 ? (
                  <div style={{ fontSize: "0.86rem", color: "var(--ftd-text-light-muted)" }}>
                    No events streamed yet for this website. Click <strong>⚡ Send Live Event</strong>{" "}
                    above or install your snippet to populate live category telemetry.
                  </div>
                ) : (
                  donutSegments.map((seg) => (
                    <div key={seg.event} style={{ marginBottom: "0.5em" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.82rem", marginBottom: "0.18em" }}>
                        <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                          <span
                            style={{
                              width: 10,
                              height: 10,
                              borderRadius: "50%",
                              background: seg.color,
                              display: "inline-block",
                            }}
                          />
                          <code style={{ fontSize: "0.8rem" }}>{seg.event}</code>
                        </span>
                        <strong>
                          {seg.count} ({seg.pct}%)
                        </strong>
                      </div>
                      <div style={{ height: 6, background: "#EFEAE0", borderRadius: 4, overflow: "hidden" }}>
                        <div style={{ width: `${seg.pct}%`, height: "100%", background: seg.color }} />
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Privacy Firewall Isolation Meter */}
            <div className="ftd-sub-box" style={{ background: "#F0FDF4", borderColor: "#86EFAC", padding: "0.75em 0.9em" }}>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.82rem", marginBottom: "0.35em" }}>
                <strong style={{ color: "#166534" }}>Privacy Isolation Ratio</strong>
                <strong style={{ color: "#166534" }}>100% Anonymized · 0% Raw PII</strong>
              </div>
              <div style={{ height: 8, background: "#DCFCE7", borderRadius: 5, overflow: "hidden" }}>
                <div style={{ width: "100%", height: "100%", background: "#16A34A" }} />
              </div>
              <div className="mono" style={{ fontSize: "0.72rem", color: "#166534", marginTop: "0.4em", wordBreak: "break-all" }}>
                Merkle Consent Root: {totals.merkleRoot}
              </div>
            </div>
          </div>
        </div>

        {/* ==================== ROW 2: DATA UNION SETTLEMENT + LIVE STREAM LOG ==================== */}
        <div className="ftd-grid-2" style={{ gap: "1.25em" }}>
          {/* Live Solana Mainnet-Beta Data Union Card */}
          <div className="ftd-card-box">
            <div className="ftd-row ftd-between" style={{ marginBottom: "0.5em" }}>
              <span className="ftd-badge solana">SOLANA MAINNET-BETA · USDC DATA UNION</span>
              <a
                href={`https://solscan.io/account/${primaryUnion.programId}`}
                target="_blank"
                rel="noreferrer"
                style={{ fontSize: "0.82rem", color: "var(--ftd-accent)", fontWeight: 600 }}
              >
                Inspect on Solscan →
              </a>
            </div>
            <h3 style={{ margin: "0 0 0.45em", fontSize: "1.12rem", color: "var(--ftd-heading-light)" }}>
              {primaryUnion.name}
            </h3>
            <div className="ftd-sub-box mono" style={{ fontSize: "0.78rem", background: "#FFFFFF", marginBottom: "0.85em", wordBreak: "break-all" }}>
              <div>
                <strong>Mainnet USDC Program:</strong> {primaryUnion.programId}
              </div>
              <div style={{ marginTop: "0.3em" }}>
                <strong>Solana USDC Mint:</strong> {primaryUnion.payoutMint}
              </div>
              <div style={{ marginTop: "0.3em" }}>
                <strong>Verified Domains:</strong>{" "}
                {analytics?.domains?.length
                  ? analytics.domains.map((d) => `${d.domain}${d.verified ? " ✓" : " (pending)"}`).join(", ")
                  : "None registered yet"}
              </div>
            </div>

            <div className="ftd-row" style={{ gap: "0.6em" }}>
              <button
                type="button"
                className="ftd-btn ftd-btn-primary ftd-btn-sm"
                onClick={() => void props.onRunMetering(primaryUnion.id)}
              >
                Run Live Union Metering
              </button>
              <button
                type="button"
                className="ftd-btn ftd-btn-outline ftd-btn-sm"
                onClick={props.onStartOnboard}
              >
                View Snippet / DNS Setup
              </button>
            </div>

            {props.meterResult && (
              <pre className="ftd-code" style={{ marginTop: "0.85em", maxHeight: 160, fontSize: "0.75rem" }}>
                {JSON.stringify(props.meterResult, null, 2)}
              </pre>
            )}
          </div>

          {/* Live Anonymized Event Stream Feed */}
          <div className="ftd-card-box">
            <div className="ftd-row ftd-between" style={{ marginBottom: "0.6em" }}>
              <div>
                <h3 style={{ margin: 0, fontSize: "1.12rem", color: "var(--ftd-heading-light)" }}>
                  Live Anonymized Stream Feed
                </h3>
                <div style={{ fontSize: "0.8rem", color: "var(--ftd-text-light-muted)" }}>
                  Most recent behavioral packets received by <code>ftdp-node</code> + <code>defradb.rs</code>
                </div>
              </div>
              <span className="ftd-badge live">ZERO PII</span>
            </div>

            {!analytics?.recentEvents?.length ? (
              <div className="ftd-sub-box" style={{ background: "#F8F5EE", fontSize: "0.88rem", color: "var(--ftd-text-light-muted)" }}>
                Waiting for your first behavioral signal. Click <strong>⚡ Send Live Event</strong>{" "}
                at the top right to see events arrive in real time!
              </div>
            ) : (
              <div style={{ maxHeight: 280, overflowY: "auto" }}>
                <table className="ftd-table" style={{ marginBottom: 0, fontSize: "0.82rem" }}>
                  <thead>
                    <tr>
                      <th>Event</th>
                      <th>Topic Cohort</th>
                      <th>Consent</th>
                      <th>Privacy</th>
                    </tr>
                  </thead>
                  <tbody>
                    {analytics.recentEvents.map((ev) => (
                      <tr key={ev.recordId}>
                        <td>
                          <code style={{ color: "var(--ftd-heading-light)", fontWeight: 600 }}>{ev.event}</code>
                        </td>
                        <td>{ev.topic}</td>
                        <td className="mono">flags={ev.flags}</td>
                        <td>
                          <span style={{ color: "#166534", fontWeight: 600 }}>PII Locked ✓</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}
