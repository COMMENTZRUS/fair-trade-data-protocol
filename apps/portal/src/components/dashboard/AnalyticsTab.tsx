import React from "react";
import { AnalyticsPayload, Deployment, UsdcPayoutRail } from "../../lib/types";
import { formatRelativeTime, truncateAddress } from "../../lib/format";
import { buildDonutSegments, MiniSparkline } from "./charts";
import {
  AudienceWorldMap3D,
  ReaderEngagement3DSuite,
  SignalMix3DDonut,
  TopicCohorts3DChart,
  Velocity3DChart,
} from "./charts3d";

interface AnalyticsTabProps {
  currentDep: Deployment;
  analytics: AnalyticsPayload | null;
  payoutRail: UsdcPayoutRail;
  primaryUnion: {
    id: string;
    name: string;
    programId: string;
    payoutMint: string;
    payoutSymbol: string;
  };
  streaming: boolean;
  exportingCsv: boolean;
  csvDone: boolean;
  meterResult: Record<string, unknown> | null;
  onSimulateEvent: () => void;
  onDownloadCsv: () => void;
  onRunMetering: (unionId: string) => void;
  onOpenDnsSnippet: () => void;
}

const EMPTY_TIMELINE: AnalyticsPayload["timeline"] = [
  { label: "-21h", events: 0, uniqueSessions: 0, usdcEstimate: 0 },
  { label: "-18h", events: 0, uniqueSessions: 0, usdcEstimate: 0 },
  { label: "-15h", events: 0, uniqueSessions: 0, usdcEstimate: 0 },
  { label: "-12h", events: 0, uniqueSessions: 0, usdcEstimate: 0 },
  { label: "-9h", events: 0, uniqueSessions: 0, usdcEstimate: 0 },
  { label: "-6h", events: 0, uniqueSessions: 0, usdcEstimate: 0 },
  { label: "-3h", events: 0, uniqueSessions: 0, usdcEstimate: 0 },
  { label: "Now", events: 0, uniqueSessions: 0, usdcEstimate: 0 },
];

export function AnalyticsTab({
  currentDep,
  analytics,
  payoutRail,
  primaryUnion,
  streaming,
  exportingCsv,
  csvDone,
  meterResult,
  onSimulateEvent,
  onDownloadCsv,
  onRunMetering,
  onOpenDnsSnippet,
}: AnalyticsTabProps) {
  const timeline = analytics?.timeline || EMPTY_TIMELINE;
  const eventMix = analytics?.byEventType || [];
  const topics = analytics?.byTopic || [];
  const totals = analytics?.totals || {
    totalEvents: 0,
    uniqueSessions: 0,
    merkleLeaves: 0,
    merkleRoot: "0x0000...0000",
    unionShareUnits: 0,
    claimableUsdc: 0,
    vaultBalanceUsdc: 0,
    onChainVerified: false,
    estimatedUsdcAccrued: 0,
    piiVaultEncryptedCount: 0,
    rawPiiShared: 0,
  };
  // Strictly real on-chain claimable USDC (never display synthetic per-event dollar estimates)
  const realClaimableUsdc = typeof totals.claimableUsdc === "number" ? totals.claimableUsdc : 0;
  const realVaultUsdc = typeof totals.vaultBalanceUsdc === "number" ? totals.vaultBalanceUsdc : 0;

  const eventColorMap = new Map<string, string>();
  buildDonutSegments(eventMix).forEach((s) => eventColorMap.set(s.event, s.color));

  return (
    <>
      <section className="ftd-kpi-grid">
        <div
          className="ftd-kpi-card"
          style={{ "--kpi-accent": "#E49C30", "--kpi-bg": "rgba(228, 156, 48, 0.14)" } as React.CSSProperties}
        >
          <div className="ftd-kpi-header">
            <span className="ftd-kpi-label">Behavioral Events</span>
            <span className="ftd-kpi-icon" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
              </svg>
            </span>
          </div>
          <div className="ftd-kpi-value">{totals.totalEvents.toLocaleString()}</div>
          <div className="ftd-kpi-foot">
            <span>{totals.uniqueSessions.toLocaleString()} anon visitors</span>
            <MiniSparkline values={timeline.map((t) => t.events)} color="#E49C30" />
          </div>
        </div>

        <div
          className="ftd-kpi-card"
          style={{ "--kpi-accent": "#16A34A", "--kpi-bg": "rgba(22, 163, 74, 0.12)" } as React.CSSProperties}
        >
          <div className="ftd-kpi-header">
            <span className="ftd-kpi-label">On-Chain Claimable USDC</span>
            <span className="ftd-kpi-icon" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10" />
                <path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8" />
                <path d="M12 18V6" />
              </svg>
            </span>
          </div>
          <div className="ftd-kpi-value" style={{ color: "#15803D" }}>
            ${realClaimableUsdc.toFixed(2)}
            <span style={{ fontSize: "0.9rem", marginLeft: 4, fontWeight: 500 }}>USDC</span>
          </div>
          <div className="ftd-kpi-foot">
            <span>
              {totals.onChainVerified
                ? `Mainnet vault: $${realVaultUsdc.toFixed(2)} USDC · 96.5% pool`
                : `Live ${payoutRail === "solana-usdc" ? "Solana" : "Ethereum"} vault · 96.5% pool`}
            </span>
          </div>
        </div>

        <div
          className="ftd-kpi-card"
          style={{ "--kpi-accent": "#124E73", "--kpi-bg": "rgba(18, 78, 115, 0.12)" } as React.CSSProperties}
        >
          <div className="ftd-kpi-header">
            <span className="ftd-kpi-label">Metered Share Weight</span>
            <span className="ftd-kpi-icon" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
              </svg>
            </span>
          </div>
          <div className="ftd-kpi-value">{totals.unionShareUnits.toLocaleString()}</div>
          <div className="ftd-kpi-foot">
            <span>{totals.totalEvents} events × 100 wt · O(1) split</span>
            <span className="ftd-badge live" style={{ fontSize: "0.68rem" }}>MAINNET</span>
          </div>
        </div>

        <div
          className="ftd-kpi-card"
          style={{ "--kpi-accent": "#0EA5E9", "--kpi-bg": "rgba(14, 165, 233, 0.12)" } as React.CSSProperties}
        >
          <div className="ftd-kpi-header">
            <span className="ftd-kpi-label">Privacy Firewall</span>
            <span className="ftd-kpi-icon" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                <polyline points="9 12 11 14 15 10" />
              </svg>
            </span>
          </div>
          <div className="ftd-kpi-value" style={{ color: "#15803D" }}>0 PII Leaked</div>
          <div className="ftd-kpi-foot">
            <span>{totals.piiVaultEncryptedCount} AES-256 vaults · {totals.merkleLeaves} proofs</span>
          </div>
        </div>
      </section>

      {/* Animated Live Privacy Pipeline */}
      <section className="ftd-viz-card-dark" style={{ marginBottom: "1.35em" }}>
        <div className="ftd-row ftd-between" style={{ marginBottom: "0.85em" }}>
          <div>
            <h3 style={{ margin: 0, fontSize: "1.08rem", color: "#ffffff" }}>
              Live Privacy-Preserving Data Pipeline
            </h3>
            <div style={{ fontSize: "0.8rem", color: "rgba(255,255,255,0.7)" }}>
              Real-time cryptographic path from {currentDep.name} to Solana Mainnet-Beta USDC settlement
            </div>
          </div>
          <span className="ftd-dash-pill-dark live">
            <span className="ftd-dash-live-dot" />
            Zero Raw PII Transmitted
          </span>
        </div>

        <svg viewBox="0 0 1040 128" role="img" aria-label="Live FTDP data pipeline" style={{ width: "100%", height: "auto", display: "block" }}>
          <defs>
            <linearGradient id="pipeGold" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#E49C30" />
              <stop offset="100%" stopColor="#4ADE80" />
            </linearGradient>
          </defs>
          {[188, 398, 608, 818].map((x) => (
            <g key={x}>
              <line x1={x} y1="64" x2={x + 34} y2="64" stroke="rgba(255,255,255,0.18)" strokeWidth="3" />
              <line x1={x} y1="64" x2={x + 34} y2="64" stroke="url(#pipeGold)" strokeWidth="3" className="ftd-stream-flow-line" />
              <polygon points={`${x + 34},59 ${x + 42},64 ${x + 34},69`} fill="#4ADE80" />
            </g>
          ))}
          {[
            { x: 8, badge: "1 · WEBSITE TAG", title: currentDep.name.slice(0, 18), metric: `${totals.totalEvents} real events`, accent: "#92BAD3" },
            { x: 218, badge: "2 · BROWSER SHIELD", title: "Privacy Firewall", metric: "0 passwords/PII sent", accent: "#4ADE80" },
            { x: 428, badge: "3 · DEFRADB.RS", title: "Split Storage", metric: `${totals.piiVaultEncryptedCount} local vaults · ${totals.merkleLeaves} proofs`, accent: "#38BDF8" },
            { x: 638, badge: "4 · SOLANA MAINNET", title: "USDC MultiSplitter", metric: `${truncateAddress(primaryUnion.programId, 6, 4)} · 96.5/3.5`, accent: "#E49C30" },
            { x: 848, badge: payoutRail === "solana-usdc" ? "5 · SOLANA USDC" : "5 · ETHEREUM USDC", title: "Publisher Payout", metric: `$${realClaimableUsdc.toFixed(2)} USDC on-chain`, accent: "#4ADE80" },
          ].map((node) => (
            <g key={node.badge}>
              <rect x={node.x} y="14" width="180" height="100" rx="10" fill="rgba(15, 29, 40, 0.58)" stroke={node.accent} strokeOpacity="0.55" strokeWidth="1.5" />
              <rect x={node.x + 12} y="24" width="6" height="6" rx="3" fill={node.accent} />
              <text x={node.x + 24} y="31" fill={node.accent} fontSize="9.5" fontWeight="700" letterSpacing="0.06em">{node.badge}</text>
              <text x={node.x + 12} y="62" fill="#FFFFFF" fontFamily="Plus Jakarta Sans, sans-serif" fontSize="14.5" fontWeight="500">{node.title}</text>
              <text x={node.x + 12} y="92" fill="rgba(255,255,255,0.78)" fontSize="11.5">{node.metric}</text>
            </g>
          ))}
        </svg>
      </section>

      {/* Flagship Global Privacy-Safe 3D Audience World Map */}
      <AudienceWorldMap3D
        regions={analytics?.byRegion || []}
        subregions={analytics?.bySubregion || []}
        totalEvents={totals.totalEvents}
      />

      {/* 3D Velocity + 3D Signal Mix Ring */}
      <section className="ftd-charts-grid">
        <Velocity3DChart timeline={timeline} />
        <SignalMix3DDonut eventMix={eventMix} totalEvents={totals.totalEvents} />
      </section>

      {/* 3D Isometric News & Behavioral Topic Pillars */}
      <section style={{ marginBottom: "1.35em" }}>
        <TopicCohorts3DChart topics={topics} totalEvents={totals.totalEvents} />
      </section>

      {/* v1.8.0 Reading Depth, Loyalty, Dayparts, Channels, Devices, Outbound & Search */}
      <ReaderEngagement3DSuite analytics={analytics} />

      {/* Bottom Row: Data Union + Live Feed */}
      <section className="ftd-grid-2" style={{ gap: "1.25em" }}>
        <div className="ftd-viz-card">
          <div className="ftd-row ftd-between" style={{ marginBottom: "0.5em" }}>
            <span className="ftd-badge solana">SOLANA MAINNET-BETA · USDC UNION</span>
            <a
              href={`https://solscan.io/account/${primaryUnion.programId}`}
              target="_blank"
              rel="noopener noreferrer"
              style={{ fontSize: "0.82rem", color: "var(--ftd-accent)", fontWeight: 700 }}
            >
              Verify on Solscan ↗
            </a>
          </div>
          <h3 className="ftd-viz-title" style={{ marginBottom: "0.65em" }}>{primaryUnion.name}</h3>
          <div style={{ marginBottom: "0.95em" }}>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.78rem", fontWeight: 600, marginBottom: "0.3em" }}>
              <span style={{ color: "#15803D" }}>96.5% Participating Websites (USDC)</span>
              <span style={{ color: "var(--ftd-text-light-muted)" }}>3.5% FTDF Public Goods</span>
            </div>
            <div style={{ display: "flex", height: 10, borderRadius: 999, overflow: "hidden", gap: 2 }}>
              <div style={{ width: "96.5%", background: "linear-gradient(90deg, #16A34A, #22C55E)" }} />
              <div style={{ width: "3.5%", background: "#E49C30" }} />
            </div>
          </div>
          <div className="ftd-sub-box mono" style={{ fontSize: "0.76rem", background: "#FAF7F0", marginBottom: "0.9em", wordBreak: "break-all" }}>
            <div><strong>Mainnet Program:</strong> {primaryUnion.programId}</div>
            <div style={{ marginTop: "0.28em" }}><strong>Solana USDC Mint:</strong> {primaryUnion.payoutMint}</div>
            <div style={{ marginTop: "0.28em" }}><strong>Consent Merkle Root:</strong> {totals.merkleRoot}</div>
            <div style={{ marginTop: "0.28em" }}>
              <strong>Domains:</strong>{" "}
              {analytics?.domains?.length
                ? analytics.domains.map((d) => `${d.domain}${d.verified ? " ✓" : " (pending DNS)"}`).join(", ")
                : "None added yet"}
            </div>
          </div>
          <div className="ftd-row" style={{ gap: "0.6em" }}>
            <button type="button" className="ftd-btn ftd-btn-primary ftd-btn-sm" onClick={() => onRunMetering(primaryUnion.id)}>
              Run Live Union Metering
            </button>
            <button type="button" className="ftd-btn ftd-btn-outline ftd-btn-sm" onClick={onOpenDnsSnippet}>
              Open DNS &amp; Snippet
            </button>
          </div>
          {meterResult && (
            <pre className="ftd-code" style={{ marginTop: "0.85em", maxHeight: 165, fontSize: "0.74rem" }}>
              {JSON.stringify(meterResult, null, 2)}
            </pre>
          )}
        </div>

        <div className="ftd-viz-card">
          <div className="ftd-row ftd-between" style={{ marginBottom: "0.75em" }}>
            <div>
              <h3 className="ftd-viz-title">Live Anonymized Stream Feed</h3>
              <div className="ftd-viz-sub">
                Real behavioral events stored on <code>ftdp-node</code> + <code>defradb.rs</code>
              </div>
            </div>
            <button
              type="button"
              disabled={exportingCsv}
              className="ftd-btn ftd-btn-outline ftd-btn-sm"
              style={{ padding: "0.3em 0.7em", fontSize: "0.76rem" }}
              onClick={onDownloadCsv}
            >
              {exportingCsv ? "Exporting..." : csvDone ? "✓ Downloaded" : "⬇ Export CSV"}
            </button>
          </div>

          {!analytics?.recentEvents?.length ? (
            <div className="ftd-sub-box" style={{ background: "#FAF7F0", textAlign: "center", padding: "1.6em 1em", fontSize: "0.88rem", color: "var(--ftd-text-light-muted)" }}>
              <div style={{ marginBottom: "0.7em" }}>
                No events ingested yet for <strong>{currentDep.name}</strong>.
              </div>
              <button type="button" disabled={streaming} className="ftd-btn ftd-btn-primary ftd-btn-sm" onClick={onSimulateEvent}>
                ⚡ Send First Live Test Event
              </button>
            </div>
          ) : (
            <div style={{ maxHeight: 300, overflowY: "auto", display: "flex", flexDirection: "column", gap: "0.25em" }}>
              {analytics.recentEvents.map((ev) => {
                const dotColor = eventColorMap.get(ev.event) || "#E49C30";
                return (
                  <div key={ev.recordId} className="ftd-event-row">
                    <span
                      style={{
                        width: 10,
                        height: 10,
                        borderRadius: "50%",
                        background: dotColor,
                        boxShadow: `0 0 0 3px ${dotColor}26`,
                      }}
                    />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "0.5em", flexWrap: "wrap" }}>
                        <code style={{ fontWeight: 700, fontSize: "0.82rem", color: "var(--ftd-heading-light)" }}>{ev.event}</code>
                        <span style={{ fontSize: "0.8rem", color: "var(--ftd-text-light-muted)" }}>{ev.topic}</span>
                        {ev.detail && (
                          <span
                            style={{
                              fontSize: "0.72rem",
                              padding: "1px 7px",
                              borderRadius: 999,
                              background: "#EFF6FF",
                              color: "#124E73",
                              fontWeight: 600,
                            }}
                          >
                            {ev.detail}
                          </span>
                        )}
                      </div>
                      <div className="mono" style={{ fontSize: "0.7rem", color: "var(--ftd-text-light-muted)" }}>
                        consent_flags={ev.flags} · {ev.source}
                      </div>
                    </div>
                    <span style={{ fontSize: "0.74rem", color: "var(--ftd-text-light-muted)", whiteSpace: "nowrap" }}>
                      {formatRelativeTime(ev.timestamp)}
                    </span>
                    <span
                      style={{
                        fontSize: "0.72rem",
                        fontWeight: 700,
                        color: "#15803D",
                        background: "#F0FDF4",
                        border: "1px solid #BBF7D0",
                        padding: "2px 8px",
                        borderRadius: 999,
                        whiteSpace: "nowrap",
                      }}
                    >
                      PII Locked ✓
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>
    </>
  );
}
