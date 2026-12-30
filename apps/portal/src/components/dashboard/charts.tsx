import React, { useState } from "react";
import { CHART_COLORS } from "../../lib/constants";
import { AnalyticsPayload } from "../../lib/types";

export function buildSmoothSpline(
  pts: Array<{ x: number; y: number }>,
  baselineY: number,
  minY = 0
): { line: string; area: string } {
  if (pts.length === 0) return { line: "", area: "" };
  if (pts.length === 1) {
    return { line: `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`, area: "" };
  }
  const clampY = (y: number) => Math.max(minY, Math.min(baselineY, y));
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = clampY(p1.y + (p2.y - p0.y) / 6);
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = clampY(p2.y - (p3.y - p1.y) / 6);
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  const area = `${d} L ${pts[pts.length - 1].x.toFixed(1)} ${baselineY.toFixed(1)} L ${pts[0].x.toFixed(1)} ${baselineY.toFixed(1)} Z`;
  return { line: d, area };
}

export function MiniSparkline({ values, color }: { values: number[]; color: string }) {
  const w = 78;
  const h = 26;
  const max = Math.max(...values, 1);
  const pts = values.map((v, i) => ({
    x: 2 + (i / Math.max(1, values.length - 1)) * (w - 4),
    y: h - 3 - (v / max) * (h - 6),
  }));
  const { line } = buildSmoothSpline(pts, h - 2, 2);
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true" style={{ flexShrink: 0 }}>
      <path d={line} fill="none" stroke={color} strokeWidth="2.2" strokeLinecap="round" />
      {pts.length > 0 && (
        <circle cx={pts[pts.length - 1].x} cy={pts[pts.length - 1].y} r="2.8" fill={color} />
      )}
    </svg>
  );
}

export function VelocityChart({ timeline }: { timeline: AnalyticsPayload["timeline"] }) {
  const [chartMetric, setChartMetric] = useState<"events" | "usdc">("events");
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const chartValues = timeline.map((t) => (chartMetric === "events" ? t.events : t.usdcEstimate));
  const maxVal = Math.max(...chartValues, chartMetric === "events" ? 5 : 0.25);

  const svgW = 680;
  const svgH = 235;
  const padL = 48;
  const padR = 24;
  const padT = 26;
  const padB = 34;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;
  const baselineY = padT + plotH;

  const points = timeline.map((t, i) => {
    const val = chartMetric === "events" ? t.events : t.usdcEstimate;
    const x = padL + (i / Math.max(1, timeline.length - 1)) * plotW;
    const y = baselineY - (val / maxVal) * plotH;
    return { x, y, val, label: t.label, events: t.events, usdc: t.usdcEstimate };
  });

  const { line: splineLine, area: splineArea } = buildSmoothSpline(points, baselineY, padT);
  const strokeColor = chartMetric === "events" ? "#E49C30" : "#16A34A";
  const activeHoverPoint = hoveredIdx !== null ? points[hoveredIdx] : null;

  return (
    <div className="ftd-viz-card">
      <div className="ftd-row ftd-between" style={{ marginBottom: "0.9em" }}>
        <div>
          <h3 className="ftd-viz-title">24-Hour Stream Velocity &amp; USDC Accrual</h3>
          <div className="ftd-viz-sub">Real ingested records grouped into 3-hour buckets</div>
        </div>
        <div className="ftd-pill-tabs" style={{ margin: 0 }}>
          <button
            type="button"
            className={`ftd-pill-tab ${chartMetric === "events" ? "active" : ""}`}
            style={{ padding: "0.28em 0.78em", fontSize: "0.78rem" }}
            onClick={() => setChartMetric("events")}
          >
            Events
          </button>
          <button
            type="button"
            className={`ftd-pill-tab ${chartMetric === "usdc" ? "active" : ""}`}
            style={{ padding: "0.28em 0.78em", fontSize: "0.78rem" }}
            onClick={() => setChartMetric("usdc")}
          >
            USDC ($)
          </button>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${svgW} ${svgH}`}
        role="img"
        aria-label="24h behavioral events and USDC chart"
        style={{ width: "100%", height: "auto", display: "block" }}
      >
        <defs>
          <linearGradient id="ftdSplineArea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={strokeColor} stopOpacity="0.34" />
            <stop offset="100%" stopColor={strokeColor} stopOpacity="0.01" />
          </linearGradient>
          <linearGradient id="ftdBarGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={strokeColor} stopOpacity="0.22" />
            <stop offset="100%" stopColor={strokeColor} stopOpacity="0.04" />
          </linearGradient>
        </defs>
        {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
          const y = baselineY - frac * plotH;
          const tickVal = maxVal * frac;
          return (
            <g key={frac}>
              <line
                x1={padL}
                y1={y}
                x2={svgW - padR}
                y2={y}
                stroke="#EAE4D8"
                strokeDasharray={frac === 0 ? undefined : "4 4"}
              />
              <text x={padL - 10} y={y + 4} textAnchor="end" fontSize="10.5" fill="#64748B">
                {chartMetric === "events" ? Math.round(tickVal) : `$${tickVal.toFixed(2)}`}
              </text>
            </g>
          );
        })}
        {points.map((p, idx) => (
          <rect
            key={`bar-${p.label}`}
            x={p.x - 14}
            y={p.y}
            width="28"
            height={Math.max(0, baselineY - p.y)}
            rx="5"
            fill={hoveredIdx === idx ? strokeColor : "url(#ftdBarGrad)"}
            fillOpacity={hoveredIdx === idx ? 0.25 : 1}
          />
        ))}
        {splineArea && <path d={splineArea} fill="url(#ftdSplineArea)" />}
        {splineLine && (
          <path
            d={splineLine}
            fill="none"
            stroke={strokeColor}
            strokeWidth="3.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
        {activeHoverPoint && (
          <line
            x1={activeHoverPoint.x}
            y1={padT}
            x2={activeHoverPoint.x}
            y2={baselineY}
            stroke="#2B4150"
            strokeWidth="1.2"
            strokeDasharray="3 3"
            opacity="0.55"
          />
        )}
        {points.map((p, idx) => {
          const active = hoveredIdx === idx;
          return (
            <g
              key={p.label}
              onMouseEnter={() => setHoveredIdx(idx)}
              onMouseLeave={() => setHoveredIdx(null)}
              style={{ cursor: "pointer" }}
            >
              <rect x={p.x - 32} y={padT} width="64" height={plotH + 22} fill="transparent" />
              {active && <circle cx={p.x} cy={p.y} r="11" fill={strokeColor} fillOpacity="0.22" />}
              <circle
                cx={p.x}
                cy={p.y}
                r={active ? 5.5 : 4}
                fill={active ? "#1B3446" : strokeColor}
                stroke="#FFFFFF"
                strokeWidth="2.2"
              />
              <text
                x={p.x}
                y={svgH - 10}
                textAnchor="middle"
                fontSize="11"
                fontWeight={active ? "700" : "500"}
                fill={active ? "#124E73" : "#64748B"}
              >
                {p.label}
              </text>
            </g>
          );
        })}
        {activeHoverPoint && (() => {
          const tipW = 154;
          const tipH = 44;
          const tipX = Math.min(svgW - padR - tipW, Math.max(padL, activeHoverPoint.x - tipW / 2));
          const tipY = Math.max(4, activeHoverPoint.y - tipH - 14);
          return (
            <g pointerEvents="none">
              <rect
                x={tipX}
                y={tipY}
                width={tipW}
                height={tipH}
                rx="7"
                fill="#1B3446"
                stroke="rgba(255,255,255,0.22)"
              />
              <text x={tipX + 10} y={tipY + 17} fill="#92BAD3" fontSize="10" fontWeight="700">
                WINDOW {activeHoverPoint.label.toUpperCase()}
              </text>
              <text x={tipX + 10} y={tipY + 34} fill="#FFFFFF" fontSize="11.5" fontWeight="600">
                {activeHoverPoint.events} events · ${activeHoverPoint.usdc.toFixed(3)} USDC
              </text>
            </g>
          );
        })()}
      </svg>
    </div>
  );
}

export function buildDonutSegments(eventMix: AnalyticsPayload["byEventType"]) {
  const totalMix = eventMix.reduce((acc, item) => acc + item.count, 0);
  const donutRadius = 62;
  const donutCirc = 2 * Math.PI * donutRadius;
  let runningOffset = 0;
  return eventMix.map((item, idx) => {
    const frac = totalMix > 0 ? item.count / totalMix : 0;
    const dashLen = Math.max(0, frac * donutCirc - (eventMix.length > 1 ? 4 : 0));
    const seg = {
      ...item,
      color: CHART_COLORS[idx % CHART_COLORS.length],
      dashArray: `${dashLen.toFixed(2)} ${(donutCirc - dashLen).toFixed(2)}`,
      dashOffset: (-runningOffset).toFixed(2),
    };
    runningOffset += frac * donutCirc;
    return seg;
  });
}

export function SignalMixDonut({
  eventMix,
  topics,
  totalEvents,
}: {
  eventMix: AnalyticsPayload["byEventType"];
  topics: AnalyticsPayload["byTopic"];
  totalEvents: number;
}) {
  const [hoveredSlice, setHoveredSlice] = useState<string | null>(null);
  const donutRadius = 62;
  const donutSegments = buildDonutSegments(eventMix);
  const activeSlice = donutSegments.find((s) => s.event === hoveredSlice) || null;
  const topicDenominator = Math.max(
    totalEvents,
    topics.reduce((sum, t) => sum + t.count, 0),
    1
  );

  return (
    <div className="ftd-viz-card">
      <h3 className="ftd-viz-title">Signal Mix &amp; Ad Cohorts</h3>
      <div className="ftd-viz-sub" style={{ marginBottom: "0.9em" }}>
        Live distribution of anonymized behavioral signals
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: "1.1em", flexWrap: "wrap", marginBottom: "1em" }}>
        <svg
          width="156"
          height="156"
          viewBox="0 0 156 156"
          role="img"
          aria-label="Behavioral signal mix donut"
          style={{ flexShrink: 0 }}
        >
          <circle cx="78" cy="78" r={donutRadius} fill="none" stroke="#F1ECE1" strokeWidth="18" />
          {donutSegments.map((seg) => (
            <circle
              key={seg.event}
              cx="78"
              cy="78"
              r={donutRadius}
              fill="none"
              stroke={seg.color}
              strokeWidth={hoveredSlice === seg.event ? 21 : 18}
              strokeLinecap="round"
              strokeDasharray={seg.dashArray}
              strokeDashoffset={seg.dashOffset}
              transform="rotate(-90 78 78)"
              opacity={!hoveredSlice || hoveredSlice === seg.event ? 1 : 0.3}
              style={{ cursor: "pointer", transition: "opacity 160ms ease, stroke-width 160ms ease" }}
              onMouseEnter={() => setHoveredSlice(seg.event)}
              onMouseLeave={() => setHoveredSlice(null)}
            />
          ))}
          <text x="78" y="72" textAnchor="middle" fontFamily="Plus Jakarta Sans, sans-serif" fontSize="22" fontWeight="600" fill="#124E73">
            {activeSlice ? `${activeSlice.pct}%` : totalEvents}
          </text>
          <text x="78" y="90" textAnchor="middle" fontSize="9.5" fontWeight="700" fill="#64748B">
            {activeSlice ? activeSlice.event.slice(0, 14).toUpperCase() : "REAL EVENTS"}
          </text>
        </svg>
        <div style={{ flex: 1, minWidth: 155 }}>
          {donutSegments.length === 0 ? (
            <div style={{ fontSize: "0.84rem", color: "var(--ftd-text-light-muted)" }}>
              Waiting for live traffic from your installed tag (or click <strong>⚡ Send Test Event</strong> above).
            </div>
          ) : (
            donutSegments.map((seg) => (
              <div
                key={seg.event}
                onMouseEnter={() => setHoveredSlice(seg.event)}
                onMouseLeave={() => setHoveredSlice(null)}
                style={{
                  marginBottom: "0.48em",
                  padding: "0.22em 0.4em",
                  borderRadius: 6,
                  background: hoveredSlice === seg.event ? "#FAF7F0" : "transparent",
                  cursor: "pointer",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.8rem", marginBottom: "0.18em" }}>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                    <span style={{ width: 9, height: 9, borderRadius: "50%", background: seg.color }} />
                    <code>{seg.event}</code>
                  </span>
                  <strong>{seg.pct}%</strong>
                </div>
                <div style={{ height: 5, background: "#F1ECE1", borderRadius: 4, overflow: "hidden" }}>
                  <div style={{ width: `${seg.pct}%`, height: "100%", background: seg.color, borderRadius: 4 }} />
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {topics.length > 0 && (
        <div style={{ borderTop: "1px solid #EFEAE0", paddingTop: "0.8em" }}>
          <div
            style={{
              fontSize: "0.74rem",
              fontWeight: 700,
              letterSpacing: "0.05em",
              color: "var(--ftd-text-light-muted)",
              marginBottom: "0.45em",
            }}
          >
            TOP PANORAMA PROTOCOL AD COHORTS
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "0.45em" }}>
            {topics.map((tp, idx) => (
              <span
                key={tp.topic}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "6px",
                  padding: "4px 10px",
                  borderRadius: 999,
                  fontSize: "0.78rem",
                  background: "#F8F5EE",
                  border: "1px solid #E5DEC9",
                  color: "var(--ftd-heading-light)",
                }}
              >
                <span
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: "50%",
                    background: CHART_COLORS[idx % CHART_COLORS.length],
                  }}
                />
                <strong>{tp.topic}</strong>
                <span style={{ opacity: 0.7 }}>
                  ({Math.round((tp.count / topicDenominator) * 100)}%)
                </span>
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
