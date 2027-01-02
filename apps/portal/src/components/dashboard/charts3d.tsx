import React, { useMemo, useState } from "react";
import { AnalyticsPayload } from "../../lib/types";
import { buildSmoothSpline } from "./charts";

const PALETTE_3D = [
  { top: "#FCD34D", front: "#E49C30", side: "#B46D12", glow: "rgba(228, 156, 48, 0.45)" }, // Gold
  { top: "#7CE5DA", front: "#2BB5A7", side: "#187E74", glow: "rgba(43, 181, 167, 0.45)" }, // Aqua
  { top: "#7DD3FC", front: "#0EA5E9", side: "#0369A1", glow: "rgba(14, 165, 233, 0.45)" }, // Sky
  { top: "#86EFAC", front: "#22C55E", side: "#15803D", glow: "rgba(34, 197, 94, 0.45)" }, // Emerald
  { top: "#C4B5FD", front: "#8B5CF6", side: "#6D28D9", glow: "rgba(139, 92, 246, 0.45)" }, // Violet
  { top: "#FDA4AF", front: "#F43F5E", side: "#BE123C", glow: "rgba(244, 63, 94, 0.45)" }, // Coral
  { top: "#FDBA74", front: "#F97316", side: "#C2410C", glow: "rgba(249, 115, 22, 0.45)" }, // Amber
  { top: "#93C5FD", front: "#3B82F6", side: "#1D4ED8", glow: "rgba(59, 130, 246, 0.45)" }, // Cobalt
];

// Geographic coordinates in 960x440 equirectangular map projection
interface RegionCoord {
  code: string;
  label: string;
  x: number;
  y: number;
}

const REGION_COORDS: Record<string, RegionCoord> = {
  US: { code: "US", label: "United States", x: 215, y: 158 },
  CA: { code: "CA", label: "Canada", x: 222, y: 108 },
  MX: { code: "MX", label: "Mexico", x: 205, y: 205 },
  BR: { code: "BR", label: "Brazil", x: 335, y: 298 },
  AR: { code: "AR", label: "Argentina", x: 306, y: 365 },
  GB: { code: "GB", label: "United Kingdom", x: 468, y: 122 },
  FR: { code: "FR", label: "France", x: 482, y: 142 },
  ES: { code: "ES", label: "Spain", x: 465, y: 162 },
  NL: { code: "NL", label: "Netherlands", x: 492, y: 124 },
  DE: { code: "DE", label: "Germany", x: 506, y: 132 },
  IT: { code: "IT", label: "Italy", x: 512, y: 160 },
  SE: { code: "SE", label: "Nordics", x: 520, y: 92 },
  PL: { code: "PL", label: "Central Europe", x: 530, y: 128 },
  TR: { code: "TR", label: "Turkey", x: 564, y: 166 },
  AE: { code: "AE", label: "Middle East", x: 612, y: 206 },
  NG: { code: "NG", label: "West Africa", x: 498, y: 248 },
  ZA: { code: "ZA", label: "South Africa", x: 545, y: 344 },
  IN: { code: "IN", label: "India", x: 682, y: 214 },
  SG: { code: "SG", label: "Southeast Asia", x: 752, y: 258 },
  CN: { code: "CN", label: "East Asia", x: 758, y: 170 },
  KR: { code: "KR", label: "South Korea", x: 806, y: 166 },
  JP: { code: "JP", label: "Japan", x: 834, y: 168 },
  AU: { code: "AU", label: "Australia & NZ", x: 822, y: 334 },
};

// Stylized clean world continent silhouettes (960x440 projection)
const WORLD_LANDMASS_PATHS = [
  // North America
  "M 84,84 L 132,68 L 195,58 L 258,64 L 304,88 L 312,112 L 288,128 L 274,154 L 254,174 L 240,192 L 222,190 L 210,206 L 230,224 L 246,238 L 236,245 L 214,230 L 188,214 L 166,184 L 142,162 L 122,138 L 96,118 L 76,102 Z",
  // Greenland
  "M 318,36 L 372,30 L 398,52 L 382,82 L 348,90 L 324,68 Z",
  // South America
  "M 252,248 L 296,244 L 344,264 L 372,292 L 362,326 L 336,362 L 314,394 L 296,410 L 282,396 L 280,358 L 266,320 L 248,284 Z",
  // Europe
  "M 454,166 L 456,144 L 474,132 L 494,116 L 516,84 L 548,74 L 584,86 L 594,114 L 582,144 L 560,156 L 542,166 L 526,158 L 514,172 L 502,164 L 486,158 L 468,172 Z",
  // UK & Ireland
  "M 458,116 L 472,110 L 476,128 L 462,132 Z",
  // Africa
  "M 454,186 L 498,178 L 548,186 L 578,208 L 604,242 L 592,276 L 578,318 L 552,360 L 524,366 L 506,332 L 494,288 L 478,262 L 448,248 L 438,216 Z",
  // Madagascar
  "M 596,312 L 608,308 L 610,338 L 596,342 Z",
  // Middle East & Asia
  "M 578,154 L 612,148 L 632,126 L 672,102 L 732,88 L 802,94 L 866,112 L 880,136 L 844,158 L 822,188 L 792,216 L 764,238 L 740,248 L 722,226 L 704,208 L 684,238 L 664,234 L 648,204 L 626,196 L 614,224 L 586,220 L 570,192 L 560,170 Z",
  // Japan
  "M 830,150 L 846,144 L 850,170 L 832,182 L 824,168 Z",
  // Southeast Asia / Indonesia Archipelago
  "M 738,256 L 774,258 L 796,268 L 778,278 L 742,272 Z",
  "M 792,228 L 806,226 L 812,248 L 798,250 Z",
  // Australia
  "M 764,306 L 816,294 L 862,312 L 876,346 L 856,374 L 818,378 L 776,362 L 758,334 Z",
  // New Zealand
  "M 896,374 L 912,366 L 916,388 L 898,396 Z",
];

// ==================== 1. 3D VELOCITY BAR + SPLINE CHART ====================
export function Velocity3DChart({ timeline }: { timeline: AnalyticsPayload["timeline"] }) {
  const [chartMetric, setChartMetric] = useState<"events" | "visitors">("events");
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const chartValues = timeline.map((t) => (chartMetric === "events" ? t.events : t.uniqueSessions ?? 0));
  const maxVal = Math.max(...chartValues, 5);

  const svgW = 680;
  const svgH = 268;
  const padL = 52;
  const padR = 32;
  const padT = 34;
  const padB = 42;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;
  const baselineY = padT + plotH;

  // 3D isometric offset vector for prism depth
  const dx = 11;
  const dy = -8;
  const barW = 28;

  const points = timeline.map((t, i) => {
    const visitors = t.uniqueSessions ?? 0;
    const val = chartMetric === "events" ? t.events : visitors;
    const x = padL + 22 + (i / Math.max(1, timeline.length - 1)) * (plotW - 44);
    const h = Math.max(val > 0 ? 10 : 3, (val / maxVal) * (plotH - 14));
    const y = baselineY - h;
    return { x, y, h, val, label: t.label, events: t.events, visitors };
  });

  const splinePts = points.map((p) => ({ x: p.x + dx * 0.5, y: p.y + dy * 0.5 - 6 }));
  const { line: splineLine, area: splineArea } = buildSmoothSpline(splinePts, baselineY, padT - 10);

  const theme =
    chartMetric === "events"
      ? {
          top: "#FDE08B",
          frontStart: "#F2AE3D",
          frontEnd: "#A8620B",
          side: "#8A4D06",
          stroke: "#FCD34D",
          glow: "rgba(242, 174, 61, 0.5)",
        }
      : {
          top: "#7CE5DA",
          frontStart: "#2BB5A7",
          frontEnd: "#14534C",
          side: "#0E3C37",
          stroke: "#7CE5DA",
          glow: "rgba(124, 229, 218, 0.5)",
        };

  const activePt = hoveredIdx !== null ? points[hoveredIdx] : null;

  return (
    <div className="ftd-viz3d-card">
      <div className="ftd-row ftd-between" style={{ marginBottom: "0.95em", gap: "0.75em", flexWrap: "wrap" }}>
        <div>
          <div className="ftd-viz3d-eyebrow">3D ISOMETRIC TELEMETRY · 24H WINDOW</div>
          <h3 className="ftd-viz3d-title">Stream Velocity &amp; Anon Visitors</h3>
          <div className="ftd-viz3d-sub">100% real ingested records grouped across 3-hour buckets</div>
        </div>
        <div className="ftd-viz3d-toggle">
          <button
            type="button"
            className={chartMetric === "events" ? "active" : ""}
            onClick={() => setChartMetric("events")}
          >
            Events
          </button>
          <button
            type="button"
            className={chartMetric === "visitors" ? "active" : ""}
            onClick={() => setChartMetric("visitors")}
          >
            Anon Visitors
          </button>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${svgW} ${svgH}`}
        role="img"
        aria-label="3D 24-hour behavioral stream velocity and USDC chart"
        style={{ width: "100%", height: "auto", display: "block" }}
      >
        <defs>
          <linearGradient id="vel3dFront" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={theme.frontStart} />
            <stop offset="100%" stopColor={theme.frontEnd} stopOpacity="0.88" />
          </linearGradient>
          <linearGradient id="vel3dArea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={theme.stroke} stopOpacity="0.24" />
            <stop offset="100%" stopColor={theme.stroke} stopOpacity="0.0" />
          </linearGradient>
          <linearGradient id="vel3dFloor" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="rgba(104, 199, 189, 0.12)" />
            <stop offset="100%" stopColor="rgba(104, 199, 189, 0.02)" />
          </linearGradient>
          <filter id="vel3dGlow" x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="3.5" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* 3D Floor Perspective Plane */}
        <polygon
          points={`${padL},${baselineY} ${padL + dx + 8},${baselineY + dy - 4} ${svgW - padR + dx},${baselineY + dy - 4} ${svgW - padR},${baselineY}`}
          fill="url(#vel3dFloor)"
          stroke="rgba(146, 186, 211, 0.22)"
          strokeWidth="1"
        />

        {/* Horizontal 3D Back Wall Gridlines */}
        {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
          const y = baselineY - frac * (plotH - 14);
          const tickVal = maxVal * frac;
          return (
            <g key={frac}>
              <line
                x1={padL + dx}
                y1={y + dy}
                x2={svgW - padR + dx}
                y2={y + dy}
                stroke="rgba(146, 186, 211, 0.14)"
                strokeDasharray={frac === 0 ? undefined : "4 5"}
              />
              <line
                x1={padL}
                y1={y}
                x2={padL + dx}
                y2={y + dy}
                stroke="rgba(146, 186, 211, 0.14)"
              />
              <text x={padL - 8} y={y + 4} textAnchor="end" fontSize="10.5" fill="rgba(182, 212, 230, 0.72)">
                {Math.round(tickVal)}
              </text>
            </g>
          );
        })}

        {/* Floating Soft Area Glow Behind Pillars */}
        {splineArea && <path d={splineArea} fill="url(#vel3dArea)" />}

        {/* 3D Isometric Prism Pillars */}
        {points.map((p, idx) => {
          const isHot = hoveredIdx === idx;
          const lift = isHot ? -5 : 0;
          const x0 = p.x - barW / 2;
          const x1 = p.x + barW / 2;
          const yTop = p.y + lift;
          const yBot = baselineY;
          const opacity = hoveredIdx === null || isHot ? 1 : 0.45;
          return (
            <g
              key={p.label}
              onMouseEnter={() => setHoveredIdx(idx)}
              onMouseLeave={() => setHoveredIdx(null)}
              style={{ cursor: "pointer", transition: "opacity 160ms ease" }}
              opacity={opacity}
            >
              {/* Invisible wide hover target */}
              <rect x={p.x - 32} y={padT} width="64" height={plotH + 26} fill="transparent" />

              {/* Soft shadow ellipse on floor */}
              <ellipse
                cx={p.x + dx * 0.45}
                cy={baselineY + 2}
                rx={barW * 0.62}
                ry="4.5"
                fill="rgba(0, 0, 0, 0.45)"
              />

              {/* Right 3D Shaded Face */}
              <polygon
                points={`${x1},${yTop} ${x1 + dx},${yTop + dy} ${x1 + dx},${yBot + dy} ${x1},${yBot}`}
                fill={theme.side}
              />

              {/* Front Lit Face */}
              <rect
                x={x0}
                y={yTop}
                width={barW}
                height={Math.max(2, yBot - yTop)}
                fill="url(#vel3dFront)"
                stroke={isHot ? "#FFFFFF" : "rgba(255,255,255,0.16)"}
                strokeWidth={isHot ? 1.1 : 0.6}
              />

              {/* Top Specular Facet */}
              <polygon
                points={`${x0},${yTop} ${x0 + dx},${yTop + dy} ${x1 + dx},${yTop + dy} ${x1},${yTop}`}
                fill={theme.top}
                stroke="rgba(255,255,255,0.35)"
                strokeWidth="0.6"
              />

              {/* Specular edge highlight */}
              <line
                x1={x0 + 1}
                y1={yTop + 1}
                x2={x0 + 1}
                y2={yBot - 1}
                stroke="rgba(255,255,255,0.28)"
                strokeWidth="1"
              />

              {/* X-Axis label */}
              <text
                x={p.x + 2}
                y={svgH - 14}
                textAnchor="middle"
                fontSize="11"
                fontWeight={isHot ? "700" : "500"}
                fill={isHot ? "#FFFFFF" : "rgba(182, 212, 230, 0.72)"}
              >
                {p.label}
              </text>
            </g>
          );
        })}

        {/* Glowing Floating Spline Ribbon */}
        {splineLine && (
          <path
            d={splineLine}
            fill="none"
            stroke={theme.stroke}
            strokeWidth="2.6"
            strokeLinecap="round"
            filter="url(#vel3dGlow)"
            pointerEvents="none"
          />
        )}
        {splinePts.map((sp, idx) => (
          <circle
            key={`orb-${idx}`}
            cx={sp.x}
            cy={sp.y}
            r={hoveredIdx === idx ? 5 : 3.2}
            fill={hoveredIdx === idx ? "#FFFFFF" : theme.top}
            stroke="#0F2331"
            strokeWidth="1.6"
            pointerEvents="none"
          />
        ))}

        {/* Floating Glass Tooltip */}
        {activePt && (() => {
          const tipW = 172;
          const tipH = 48;
          const tipX = Math.min(svgW - padR - tipW, Math.max(padL, activePt.x - tipW / 2));
          const tipY = Math.max(4, activePt.y - tipH - 18);
          return (
            <g pointerEvents="none">
              <rect
                x={tipX}
                y={tipY}
                width={tipW}
                height={tipH}
                rx="8"
                fill="rgba(10, 24, 35, 0.94)"
                stroke={theme.stroke}
                strokeOpacity="0.65"
                strokeWidth="1.2"
              />
              <text x={tipX + 12} y={tipY + 18} fill="#7CE5DA" fontSize="10" fontWeight="700" letterSpacing="0.06em">
                WINDOW · {activePt.label.toUpperCase()}
              </text>
              <text x={tipX + 12} y={tipY + 36} fill="#FFFFFF" fontSize="12" fontWeight="600">
                {activePt.events} events · {activePt.visitors} anon visitors
              </text>
            </g>
          );
        })()}
      </svg>
    </div>
  );
}

// ==================== 2. 3D EXTRUDED SIGNAL MIX DONUT ====================
export function SignalMix3DDonut({
  eventMix,
  totalEvents,
}: {
  eventMix: AnalyticsPayload["byEventType"];
  totalEvents: number;
}) {
  const [hovered, setHovered] = useState<string | null>(null);
  const totalMix = eventMix.reduce((acc, s) => acc + s.count, 0);

  const slices = useMemo(() => {
    let startAngle = -Math.PI / 2;
    return eventMix.map((item, idx) => {
      const frac = totalMix > 0 ? item.count / totalMix : 0;
      const sweep = Math.max(0.02, frac * Math.PI * 2);
      const endAngle = startAngle + sweep;
      const midAngle = (startAngle + endAngle) / 2;
      const pal = PALETTE_3D[idx % PALETTE_3D.length];
      const seg = { ...item, startAngle, endAngle, midAngle, pal };
      startAngle = endAngle;
      return seg;
    });
  }, [eventMix, totalMix]);

  const cx = 115;
  const cy = 92;
  const rxOut = 78;
  const ryOut = 54;
  const rxIn = 44;
  const ryIn = 30;
  const depth = 16;

  function ringArcPath(a0: number, a1: number, yShift = 0): string {
    // Handle near-full circle safely
    const clampedA1 = a1 - a0 >= Math.PI * 2 - 0.001 ? a0 + Math.PI * 2 - 0.002 : a1;
    const large = clampedA1 - a0 > Math.PI ? 1 : 0;
    const ox0 = cx + Math.cos(a0) * rxOut;
    const oy0 = cy + yShift + Math.sin(a0) * ryOut;
    const ox1 = cx + Math.cos(clampedA1) * rxOut;
    const oy1 = cy + yShift + Math.sin(clampedA1) * ryOut;
    const ix1 = cx + Math.cos(clampedA1) * rxIn;
    const iy1 = cy + yShift + Math.sin(clampedA1) * ryIn;
    const ix0 = cx + Math.cos(a0) * rxIn;
    const iy0 = cy + yShift + Math.sin(a0) * ryIn;
    return [
      `M ${ox0.toFixed(1)} ${oy0.toFixed(1)}`,
      `A ${rxOut} ${ryOut} 0 ${large} 1 ${ox1.toFixed(1)} ${oy1.toFixed(1)}`,
      `L ${ix1.toFixed(1)} ${iy1.toFixed(1)}`,
      `A ${rxIn} ${ryIn} 0 ${large} 0 ${ix0.toFixed(1)} ${iy0.toFixed(1)}`,
      "Z",
    ].join(" ");
  }

  const activeSlice = slices.find((s) => s.event === hovered) || null;

  return (
    <div className="ftd-viz3d-card">
      <div className="ftd-viz3d-eyebrow">3D PERSPECTIVE RING · ZERO PII</div>
      <h3 className="ftd-viz3d-title">Behavioral Signal Mix</h3>
      <div className="ftd-viz3d-sub" style={{ marginBottom: "0.8em" }}>
        Auto-captured v1.8.0 events (reads, SPA views, outbound &amp; search)
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: "1em", flexWrap: "wrap" }}>
        <svg
          width="230"
          height="198"
          viewBox="0 0 230 198"
          role="img"
          aria-label="3D behavioral signal mix ring chart"
          style={{ flexShrink: 0, margin: "0 auto" }}
        >
          <defs>
            <radialGradient id="ringFloorShadow" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="rgba(0,0,0,0.55)" />
              <stop offset="100%" stopColor="rgba(0,0,0,0)" />
            </radialGradient>
          </defs>

          {/* Ambient 3D shadow underneath the floating ring */}
          <ellipse cx={cx} cy={cy + depth + 16} rx={rxOut + 8} ry={ryOut * 0.72} fill="url(#ringFloorShadow)" />

          {slices.length === 0 ? (
            <>
              <ellipse cx={cx} cy={cy + depth} rx={rxOut} ry={ryOut} fill="none" stroke="rgba(146,186,211,0.12)" strokeWidth="24" />
              <ellipse cx={cx} cy={cy} rx={rxOut} ry={ryOut} fill="none" stroke="rgba(146,186,211,0.22)" strokeWidth="24" />
            </>
          ) : (
            <>
              {/* Extruded 3D bottom thickness layers */}
              {[16, 13, 10, 7, 4].map((layerY) =>
                slices.map((seg) => {
                  const isHot = hovered === seg.event;
                  const popX = isHot ? Math.cos(seg.midAngle) * 6 : 0;
                  const popY = isHot ? Math.sin(seg.midAngle) * 4 - 4 : 0;
                  return (
                    <path
                      key={`ext-${layerY}-${seg.event}`}
                      d={ringArcPath(seg.startAngle, seg.endAngle, layerY)}
                      transform={`translate(${popX.toFixed(1)}, ${popY.toFixed(1)})`}
                      fill={seg.pal.side}
                      opacity={!hovered || isHot ? 0.92 : 0.35}
                      style={{ transition: "transform 180ms ease, opacity 180ms ease" }}
                    />
                  );
                })
              )}

              {/* Lit Top 3D Facets */}
              {slices.map((seg) => {
                const isHot = hovered === seg.event;
                const popX = isHot ? Math.cos(seg.midAngle) * 6 : 0;
                const popY = isHot ? Math.sin(seg.midAngle) * 4 - 4 : 0;
                return (
                  <path
                    key={`top-${seg.event}`}
                    d={ringArcPath(seg.startAngle, seg.endAngle, 0)}
                    transform={`translate(${popX.toFixed(1)}, ${popY.toFixed(1)})`}
                    fill={seg.pal.front}
                    stroke={isHot ? "#FFFFFF" : "rgba(255,255,255,0.28)"}
                    strokeWidth={isHot ? 1.4 : 0.8}
                    opacity={!hovered || isHot ? 1 : 0.38}
                    style={{ cursor: "pointer", transition: "transform 180ms ease, opacity 180ms ease" }}
                    onMouseEnter={() => setHovered(seg.event)}
                    onMouseLeave={() => setHovered(null)}
                  />
                );
              })}
            </>
          )}

          {/* Center HUD Counter */}
          <text
            x={cx}
            y={cy - 2}
            textAnchor="middle"
            fontFamily="Plus Jakarta Sans, sans-serif"
            fontSize="24"
            fontWeight="600"
            fill="#FFFFFF"
          >
            {activeSlice ? `${activeSlice.pct}%` : totalEvents}
          </text>
          <text
            x={cx}
            y={cy + 14}
            textAnchor="middle"
            fontSize="9"
            fontWeight="700"
            letterSpacing="0.06em"
            fill="#7CE5DA"
          >
            {activeSlice ? activeSlice.event.slice(0, 16).toUpperCase() : "REAL SIGNALS"}
          </text>
        </svg>

        {/* Interactive Legend */}
        <div style={{ flex: 1, minWidth: 165 }}>
          {slices.length === 0 ? (
            <div style={{ fontSize: "0.84rem", color: "rgba(200, 224, 240, 0.72)", lineHeight: 1.55 }}>
              Waiting for live traffic from your installed tag (or click{" "}
              <strong style={{ color: "#FCD34D" }}>⚡ Send Test Event</strong> above).
            </div>
          ) : (
            slices.slice(0, 6).map((seg) => {
              const isHot = hovered === seg.event;
              return (
                <div
                  key={seg.event}
                  onMouseEnter={() => setHovered(seg.event)}
                  onMouseLeave={() => setHovered(null)}
                  style={{
                    marginBottom: "0.45em",
                    padding: "0.28em 0.5em",
                    borderRadius: 7,
                    background: isHot ? "rgba(255,255,255,0.09)" : "transparent",
                    cursor: "pointer",
                    transition: "background 150ms ease",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      fontSize: "0.78rem",
                      marginBottom: "0.22em",
                      color: "#E8F4FA",
                    }}
                  >
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                      <span
                        style={{
                          width: 9,
                          height: 9,
                          borderRadius: 3,
                          background: seg.pal.front,
                          boxShadow: `0 0 8px ${seg.pal.glow}`,
                          flexShrink: 0,
                        }}
                      />
                      <code style={{ color: "#FFFFFF", fontSize: "0.76rem", overflow: "hidden", textOverflow: "ellipsis" }}>
                        {seg.event}
                      </code>
                    </span>
                    <strong style={{ color: seg.pal.top, marginLeft: 8 }}>{seg.pct}%</strong>
                  </div>
                  <div style={{ height: 5, background: "rgba(255,255,255,0.08)", borderRadius: 999, overflow: "hidden" }}>
                    <div
                      style={{
                        width: `${Math.max(4, seg.pct)}%`,
                        height: "100%",
                        background: `linear-gradient(90deg, ${seg.pal.front}, ${seg.pal.top})`,
                        borderRadius: 999,
                      }}
                    />
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

// ==================== 3. GLOBAL & US STATE-BY-STATE PRIVACY-SAFE AUDIENCE MAP ====================
// Standard 12x8 US tile-grid coordinates (col, row) for all 50 states + DC.
const US_STATE_TILES: ReadonlyArray<{ abbr: string; name: string; col: number; row: number }> = [
  { abbr: "AK", name: "Alaska", col: 0, row: 0 },
  { abbr: "ME", name: "Maine", col: 11, row: 0 },
  { abbr: "VT", name: "Vermont", col: 10, row: 1 },
  { abbr: "NH", name: "New Hampshire", col: 11, row: 1 },
  { abbr: "WA", name: "Washington", col: 1, row: 2 },
  { abbr: "ID", name: "Idaho", col: 2, row: 2 },
  { abbr: "MT", name: "Montana", col: 3, row: 2 },
  { abbr: "ND", name: "North Dakota", col: 4, row: 2 },
  { abbr: "MN", name: "Minnesota", col: 5, row: 2 },
  { abbr: "IL", name: "Illinois", col: 6, row: 2 },
  { abbr: "WI", name: "Wisconsin", col: 7, row: 2 },
  { abbr: "MI", name: "Michigan", col: 8, row: 2 },
  { abbr: "NY", name: "New York", col: 9, row: 2 },
  { abbr: "RI", name: "Rhode Island", col: 10, row: 2 },
  { abbr: "MA", name: "Massachusetts", col: 11, row: 2 },
  { abbr: "OR", name: "Oregon", col: 1, row: 3 },
  { abbr: "NV", name: "Nevada", col: 2, row: 3 },
  { abbr: "WY", name: "Wyoming", col: 3, row: 3 },
  { abbr: "SD", name: "South Dakota", col: 4, row: 3 },
  { abbr: "IA", name: "Iowa", col: 5, row: 3 },
  { abbr: "IN", name: "Indiana", col: 6, row: 3 },
  { abbr: "OH", name: "Ohio", col: 7, row: 3 },
  { abbr: "PA", name: "Pennsylvania", col: 8, row: 3 },
  { abbr: "NJ", name: "New Jersey", col: 9, row: 3 },
  { abbr: "CT", name: "Connecticut", col: 10, row: 3 },
  { abbr: "CA", name: "California", col: 1, row: 4 },
  { abbr: "UT", name: "Utah", col: 2, row: 4 },
  { abbr: "CO", name: "Colorado", col: 3, row: 4 },
  { abbr: "NE", name: "Nebraska", col: 4, row: 4 },
  { abbr: "MO", name: "Missouri", col: 5, row: 4 },
  { abbr: "KY", name: "Kentucky", col: 6, row: 4 },
  { abbr: "WV", name: "West Virginia", col: 7, row: 4 },
  { abbr: "VA", name: "Virginia", col: 8, row: 4 },
  { abbr: "MD", name: "Maryland", col: 9, row: 4 },
  { abbr: "DE", name: "Delaware", col: 10, row: 4 },
  { abbr: "AZ", name: "Arizona", col: 2, row: 5 },
  { abbr: "NM", name: "New Mexico", col: 3, row: 5 },
  { abbr: "KS", name: "Kansas", col: 4, row: 5 },
  { abbr: "AR", name: "Arkansas", col: 5, row: 5 },
  { abbr: "TN", name: "Tennessee", col: 6, row: 5 },
  { abbr: "NC", name: "North Carolina", col: 7, row: 5 },
  { abbr: "SC", name: "South Carolina", col: 8, row: 5 },
  { abbr: "DC", name: "District of Columbia", col: 9, row: 5 },
  { abbr: "OK", name: "Oklahoma", col: 4, row: 6 },
  { abbr: "LA", name: "Louisiana", col: 5, row: 6 },
  { abbr: "MS", name: "Mississippi", col: 6, row: 6 },
  { abbr: "AL", name: "Alabama", col: 7, row: 6 },
  { abbr: "GA", name: "Georgia", col: 8, row: 6 },
  { abbr: "HI", name: "Hawaii", col: 0, row: 7 },
  { abbr: "TX", name: "Texas", col: 4, row: 7 },
  { abbr: "FL", name: "Florida", col: 9, row: 7 },
];

export function AudienceWorldMap3D({
  regions,
  subregions = [],
  totalEvents,
}: {
  regions: NonNullable<AnalyticsPayload["byRegion"]>;
  subregions?: NonNullable<AnalyticsPayload["bySubregion"]>;
  totalEvents: number;
}) {
  const [mapScope, setMapScope] = useState<"world" | "us-states">("world");
  const [is3dTilt, setIs3dTilt] = useState(true);
  const [hoveredCode, setHoveredCode] = useState<string | null>(null);
  const [hoveredState, setHoveredState] = useState<string | null>(null);

  const usStateRows = useMemo(
    () => subregions.filter((s) => s.parentCountry === "US" && s.kind === "state"),
    [subregions]
  );
  const usTzRows = useMemo(
    () => subregions.filter((s) => s.parentCountry === "US" && s.kind === "timezone"),
    [subregions]
  );
  const usStateMap = useMemo(() => {
    const m = new Map<string, NonNullable<AnalyticsPayload["bySubregion"]>[number]>();
    for (const s of usStateRows) {
      const abbr = s.code.split("-")[1];
      if (abbr) m.set(abbr, s);
    }
    return m;
  }, [usStateRows]);
  const maxStateEvents = Math.max(...usStateRows.map((s) => s.events), 1);

  const hub = { x: 215, y: 158, label: "Solana Mainnet USDC Hub" };
  const maxEvents = Math.max(...regions.map((r) => r.events), 1);

  const activeMarkers = useMemo(() => {
    return regions
      .map((reg, idx) => {
        const coord = REGION_COORDS[reg.code];
        if (!coord) return null;
        const pal = PALETTE_3D[idx % PALETTE_3D.length];
        const pillarH = Math.max(16, Math.round((reg.events / maxEvents) * 58));
        return { ...reg, ...coord, pal, pillarH };
      })
      .filter((m): m is NonNullable<typeof m> => m !== null);
  }, [regions, maxEvents]);

  const activeSet = useMemo(() => new Set(activeMarkers.map((m) => m.code)), [activeMarkers]);
  const hoveredMarker = activeMarkers.find((m) => m.code === hoveredCode) || activeMarkers[0] || null;
  const activeStateTile =
    (hoveredState && US_STATE_TILES.find((t) => t.abbr === hoveredState)) ||
    (usStateRows[0] && US_STATE_TILES.find((t) => t.abbr === usStateRows[0].code.split("-")[1])) ||
    null;
  const activeStateData = activeStateTile ? usStateMap.get(activeStateTile.abbr) || null : null;

  return (
    <section className="ftd-viz3d-card ftd-viz3d-map-card" style={{ marginBottom: "1.35em" }}>
      <div className="ftd-row ftd-between" style={{ marginBottom: "0.9em", gap: "0.75em", flexWrap: "wrap" }}>
        <div>
          <div className="ftd-viz3d-eyebrow">
            {mapScope === "us-states" ? "US STATE & TIMEZONE COHORTS · ZERO IP STORED" : "GLOBAL AUDIENCE COHORTS · ZERO IP STORED"}
          </div>
          <h3 className="ftd-viz3d-title">
            {mapScope === "us-states" ? "Privacy-Safe US State Audience Map" : "Privacy-Safe World Audience Map"}
          </h3>
          <div className="ftd-viz3d-sub">
            Derived in memory from edge CDN state headers (<code>cf-region-code</code> / <code>x-vercel-ip-country-region</code>) &amp; coarse browser locale/timezone — 0 raw IP addresses ever stored. Public Data Unions auto-rollup states below <code>k=20</code> to <code>US</code>.
          </div>
        </div>
        <div className="ftd-row" style={{ gap: "0.5em", alignItems: "center", flexWrap: "wrap" }}>
          <span className="ftd-dash-pill-dark live" style={{ fontSize: "0.72rem" }}>
            <span className="ftd-dash-live-dot" />
            {mapScope === "us-states"
              ? usStateRows.length > 0
                ? `${usStateRows.length} Active US States`
                : "Standby · Ready"
              : activeMarkers.length > 0
                ? `${activeMarkers.length} Active Regions`
                : "Standby · Ready"}
          </span>
          <div className="ftd-viz3d-toggle">
            <button type="button" className={mapScope === "world" ? "active" : ""} onClick={() => setMapScope("world")}>
              World
            </button>
            <button type="button" className={mapScope === "us-states" ? "active" : ""} onClick={() => setMapScope("us-states")}>
              US States{usStateRows.length > 0 ? ` (${usStateRows.length})` : ""}
            </button>
          </div>
          {mapScope === "world" && (
            <div className="ftd-viz3d-toggle">
              <button type="button" className={is3dTilt ? "active" : ""} onClick={() => setIs3dTilt(true)}>
                3D Tilt
              </button>
              <button type="button" className={!is3dTilt ? "active" : ""} onClick={() => setIs3dTilt(false)}>
                Flat Atlas
              </button>
            </div>
          )}
        </div>
      </div>

      {mapScope === "us-states" ? (
        <div className="ftd-map-layout">
          <div className="ftd-map-stage">
            <div className="ftd-map-plane">
              <svg
                viewBox="0 0 660 440"
                role="img"
                aria-label="US state-by-state privacy-safe audience tile map"
                style={{ width: "100%", height: "auto", display: "block" }}
              >
                <rect x="0" y="0" width="660" height="440" rx="14" fill="rgba(10, 26, 38, 0.55)" />
                {US_STATE_TILES.map((tile) => {
                  const row = usStateMap.get(tile.abbr);
                  const ratio = row ? Math.max(0.22, Math.min(1, row.events / maxStateEvents)) : 0;
                  const isHot = hoveredState === tile.abbr;
                  const x = 18 + tile.col * 52;
                  const y = 16 + tile.row * 51;
                  const fill = row
                    ? ratio > 0.66
                      ? "#14B8A6"
                      : ratio > 0.36
                        ? "#0EA5E9"
                        : "#2563EB"
                    : "rgba(38, 72, 98, 0.55)";
                  return (
                    <g
                      key={tile.abbr}
                      onMouseEnter={() => setHoveredState(tile.abbr)}
                      onMouseLeave={() => setHoveredState(null)}
                      style={{ cursor: "pointer" }}
                    >
                      <rect
                        x={x}
                        y={y}
                        width={46}
                        height={45}
                        rx={8}
                        fill={fill}
                        fillOpacity={row ? 0.35 + ratio * 0.6 : 0.72}
                        stroke={isHot ? "#FCD34D" : row ? "#7CE5DA" : "rgba(146, 186, 211, 0.22)"}
                        strokeWidth={isHot ? 2 : row ? 1.3 : 0.9}
                      />
                      <text
                        x={x + 23}
                        y={row ? y + 20 : y + 27}
                        textAnchor="middle"
                        fontSize="12"
                        fontWeight="700"
                        fill={row ? "#FFFFFF" : "rgba(210, 230, 244, 0.72)"}
                      >
                        {tile.abbr}
                      </text>
                      {row && (
                        <text
                          x={x + 23}
                          y={y + 35}
                          textAnchor="middle"
                          fontSize="9.5"
                          fontWeight="600"
                          fill="#E2FBF7"
                        >
                          {row.events}
                        </text>
                      )}
                    </g>
                  );
                })}
              </svg>
            </div>

            {usTzRows.length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 10 }}>
                {usTzRows.map((tz) => (
                  <span
                    key={tz.code}
                    style={{
                      fontFamily: "var(--v2-mono)",
                      fontSize: "0.7rem",
                      color: "#99F6E4",
                      background: "rgba(20, 184, 166, 0.14)",
                      border: "1px solid rgba(124, 229, 218, 0.28)",
                      borderRadius: 999,
                      padding: "3px 9px",
                    }}
                  >
                    {tz.code}: {tz.events} ({tz.pct}%)
                  </span>
                ))}
              </div>
            )}

            <div className="ftd-map-hud-bar">
              {activeStateTile ? (
                <>
                  <span style={{ color: "#7CE5DA", fontWeight: 700 }}>
                    ● {activeStateTile.name} (US-{activeStateTile.abbr})
                  </span>
                  {activeStateData ? (
                    <>
                      <span>{activeStateData.events.toLocaleString()} events</span>
                      <span>{activeStateData.sessions.toLocaleString()} anon visitors</span>
                      <span style={{ color: "#FCD34D", fontWeight: 700 }}>{activeStateData.pct}% share</span>
                    </>
                  ) : (
                    <span style={{ color: "rgba(200, 224, 240, 0.75)" }}>No edge-tagged events yet for this state</span>
                  )}
                </>
              ) : (
                <span style={{ color: "rgba(200, 224, 240, 0.76)" }}>
                  Hover any state tile — live edge state cohorts appear automatically as traffic arrives behind Cloudflare/Vercel (0 IPs stored).
                </span>
              )}
            </div>
          </div>

          <div className="ftd-map-sidebar">
            <div className="ftd-viz3d-eyebrow" style={{ marginBottom: "0.65em" }}>
              TOP US STATES
            </div>
            {usStateRows.length === 0 ? (
              <div style={{ fontSize: "0.82rem", color: "rgba(200, 224, 240, 0.72)", lineHeight: 1.55 }}>
                State-by-state counts populate automatically for every new website visit carrying{" "}
                <code>cf-region-code</code> or <code>x-vercel-ip-country-region</code> headers — with{" "}
                <strong>0 IP addresses stored</strong>. Public Data Unions roll up any state under{" "}
                <code>k=20</code> back into <code>US</code>.
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: "0.55em" }}>
                {usStateRows.slice(0, 10).map((s, idx) => {
                  const abbr = s.code.split("-")[1] || "";
                  const pal = PALETTE_3D[idx % PALETTE_3D.length];
                  return (
                    <div
                      key={s.code}
                      onMouseEnter={() => setHoveredState(abbr)}
                      onMouseLeave={() => setHoveredState(null)}
                      style={{
                        padding: "0.46em 0.6em",
                        borderRadius: 8,
                        background: hoveredState === abbr ? "rgba(255,255,255,0.09)" : "rgba(255,255,255,0.03)",
                        border: "1px solid rgba(146,186,211,0.15)",
                        cursor: "pointer",
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.8rem", marginBottom: "0.26em" }}>
                        <span style={{ color: "#FFFFFF", fontWeight: 600 }}>
                          <span style={{ color: pal.top, marginRight: 6 }}>{abbr}</span>
                          {s.label}
                        </span>
                        <strong style={{ color: pal.top }}>{s.pct}%</strong>
                      </div>
                      <div style={{ height: 5, background: "rgba(255,255,255,0.08)", borderRadius: 999, overflow: "hidden" }}>
                        <div
                          style={{
                            width: `${Math.max(6, s.pct)}%`,
                            height: "100%",
                            background: `linear-gradient(90deg, ${pal.front}, ${pal.top})`,
                            borderRadius: 999,
                          }}
                        />
                      </div>
                      <div style={{ fontSize: "0.7rem", color: "rgba(182, 212, 230, 0.68)", marginTop: "0.22em" }}>
                        {s.events} events · {s.sessions} anon sessions
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ) : (

      <div className="ftd-map-layout">
        {/* Interactive 3D Map Stage */}
        <div className="ftd-map-stage">
          <div className={`ftd-map-plane ${is3dTilt ? "is-3d" : ""}`}>
            <svg
              viewBox="0 0 960 440"
              role="img"
              aria-label="Global privacy-safe audience distribution world map"
              style={{ width: "100%", height: "auto", display: "block", overflow: "visible" }}
            >
              <defs>
                <radialGradient id="mapOceanGlow" cx="50%" cy="46%" r="58%">
                  <stop offset="0%" stopColor="#1A425C" stopOpacity="0.65" />
                  <stop offset="100%" stopColor="#091722" stopOpacity="0.1" />
                </radialGradient>
                <linearGradient id="mapLandGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#2A5876" />
                  <stop offset="100%" stopColor="#18364A" />
                </linearGradient>
                <linearGradient id="mapArcGrad" x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0%" stopColor="#7CE5DA" stopOpacity="0.9" />
                  <stop offset="50%" stopColor="#FCD34D" stopOpacity="0.95" />
                  <stop offset="100%" stopColor="#4ADE80" stopOpacity="0.9" />
                </linearGradient>
                <filter id="mapBeaconGlow" x="-60%" y="-60%" width="220%" height="220%">
                  <feGaussianBlur stdDeviation="4" result="blur" />
                  <feMerge>
                    <feMergeNode in="blur" />
                    <feMergeNode in="SourceGraphic" />
                  </feMerge>
                </filter>
              </defs>

              {/* Ocean atmosphere backdrop */}
              <rect x="0" y="0" width="960" height="440" rx="14" fill="url(#mapOceanGlow)" />

              {/* Latitude & Longitude Graticule */}
              {[88, 154, 220, 286, 352].map((y) => (
                <line key={`lat-${y}`} x1="16" y1={y} x2="944" y2={y} stroke="rgba(146, 186, 211, 0.1)" strokeDasharray="3 6" />
              ))}
              {[120, 240, 360, 480, 600, 720, 840].map((x) => (
                <line key={`lon-${x}`} x1={x} y1="16" x2={x} y2="424" stroke="rgba(146, 186, 211, 0.1)" strokeDasharray="3 6" />
              ))}

              {/* 3D Extruded Continent Drop Shadow */}
              <g transform="translate(0, 7)" opacity="0.45">
                {WORLD_LANDMASS_PATHS.map((d, i) => (
                  <path key={`sh-${i}`} d={d} fill="#050F17" />
                ))}
              </g>

              {/* Continents Surface */}
              <g>
                {WORLD_LANDMASS_PATHS.map((d, i) => (
                  <path
                    key={`land-${i}`}
                    d={d}
                    fill="url(#mapLandGrad)"
                    stroke="rgba(124, 229, 218, 0.34)"
                    strokeWidth="1.2"
                    strokeLinejoin="round"
                  />
                ))}
              </g>

              {/* Subtle Ambient Standby Nodes for Inactive Regions */}
              {Object.values(REGION_COORDS)
                .filter((c) => !activeSet.has(c.code))
                .map((c) => (
                  <circle
                    key={`idle-${c.code}`}
                    cx={c.x}
                    cy={c.y}
                    r="2.6"
                    fill="rgba(146, 186, 211, 0.28)"
                  />
                ))}

              {/* Curved Glowing Stream Arcs Between Active Regions and Hub */}
              {activeMarkers.map((m) => {
                if (m.code === "US") return null;
                const midX = (m.x + hub.x) / 2;
                const dist = Math.hypot(m.x - hub.x, m.y - hub.y);
                const arcLift = Math.min(130, dist * 0.28);
                const ctrlY = Math.min(m.y, hub.y) - arcLift;
                return (
                  <path
                    key={`arc-${m.code}`}
                    d={`M ${m.x} ${m.y} Q ${midX} ${ctrlY} ${hub.x} ${hub.y}`}
                    fill="none"
                    stroke="url(#mapArcGrad)"
                    strokeWidth={hoveredCode === m.code ? 2.4 : 1.5}
                    strokeOpacity={hoveredCode && hoveredCode !== m.code ? 0.25 : 0.72}
                    className="ftd-stream-flow-line"
                  />
                );
              })}

              {/* 3D Vertical Data Pillars + Pulsing Sonar Beacons */}
              {activeMarkers.map((m) => {
                const isHot = hoveredCode === m.code;
                const w = isHot ? 11 : 8.5;
                const topY = m.y - m.pillarH;
                return (
                  <g
                    key={`beacon-${m.code}`}
                    onMouseEnter={() => setHoveredCode(m.code)}
                    onMouseLeave={() => setHoveredCode(null)}
                    style={{ cursor: "pointer" }}
                  >
                    {/* Pulsing Radar Ring */}
                    <circle
                      cx={m.x}
                      cy={m.y}
                      r={isHot ? 18 : 13}
                      fill={m.pal.front}
                      fillOpacity="0.18"
                      className="ftd-map-pulse"
                    />
                    <circle cx={m.x} cy={m.y} r="5.5" fill={m.pal.top} filter="url(#mapBeaconGlow)" />

                    {/* 3D Rising Luminous Pillar */}
                    <rect
                      x={m.x - w / 2}
                      y={topY}
                      width={w}
                      height={m.pillarH}
                      rx="2"
                      fill={m.pal.front}
                      fillOpacity="0.92"
                      stroke="rgba(255,255,255,0.4)"
                      strokeWidth="0.7"
                    />
                    {/* Shaded Side Facet */}
                    <polygon
                      points={`${m.x + w / 2},${topY} ${m.x + w / 2 + 4},${topY - 3} ${m.x + w / 2 + 4},${m.y - 3} ${m.x + w / 2},${m.y}`}
                      fill={m.pal.side}
                    />
                    {/* Lit Top Diamond Cap */}
                    <polygon
                      points={`${m.x - w / 2},${topY} ${m.x - w / 2 + 4},${topY - 3} ${m.x + w / 2 + 4},${topY - 3} ${m.x + w / 2},${topY}`}
                      fill={m.pal.top}
                    />
                    {/* Floating Region Tag */}
                    <text
                      x={m.x + 2}
                      y={topY - 8}
                      textAnchor="middle"
                      fontSize="10"
                      fontWeight="700"
                      fill={isHot ? "#FFFFFF" : m.pal.top}
                    >
                      {m.code} · {m.pct}%
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>

          {/* Selected Region HUD Pill */}
          <div className="ftd-map-hud-bar">
            {hoveredMarker ? (
              <>
                <span style={{ color: hoveredMarker.pal.top, fontWeight: 700 }}>
                  ● {hoveredMarker.label} ({hoveredMarker.code})
                </span>
                <span>{hoveredMarker.events.toLocaleString()} events</span>
                <span>{hoveredMarker.sessions.toLocaleString()} anon visitors</span>
                <span style={{ color: "#7CE5DA", fontWeight: 700 }}>{hoveredMarker.pct}% share</span>
              </>
            ) : (
              <span style={{ color: "rgba(200, 224, 240, 0.76)" }}>
                {totalEvents > 0
                  ? "Locale-based regional beacons appear as v1.8.0 traffic streams in (zero IP tracking)."
                  : "Send a test event or stream live site traffic to light up privacy-safe regional beacons."}
              </span>
            )}
          </div>
        </div>

        {/* Regional Breakdown Leaderboard */}
        <div className="ftd-map-sidebar">
          <div className="ftd-viz3d-eyebrow" style={{ marginBottom: "0.65em" }}>
            TOP AUDIENCE REGIONS
          </div>
          {activeMarkers.length === 0 ? (
            <div style={{ fontSize: "0.82rem", color: "rgba(200, 224, 240, 0.72)", lineHeight: 1.55 }}>
              As visitors browse your site with <code>ftdp-snippet.js v1.8.0</code>, coarse browser locale
              cohorts automatically populate this regional leaderboard — with <strong>0 IP logs</strong>.
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "0.6em" }}>
              {activeMarkers.slice(0, 6).map((m) => (
                <div
                  key={m.code}
                  onMouseEnter={() => setHoveredCode(m.code)}
                  onMouseLeave={() => setHoveredCode(null)}
                  style={{
                    padding: "0.48em 0.6em",
                    borderRadius: 8,
                    background: hoveredCode === m.code ? "rgba(255,255,255,0.09)" : "rgba(255,255,255,0.03)",
                    border: "1px solid rgba(146,186,211,0.15)",
                    cursor: "pointer",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.8rem", marginBottom: "0.28em" }}>
                    <span style={{ color: "#FFFFFF", fontWeight: 600 }}>
                      <span style={{ color: m.pal.top, marginRight: 6 }}>{m.code}</span>
                      {m.label}
                    </span>
                    <strong style={{ color: m.pal.top }}>{m.pct}%</strong>
                  </div>
                  <div style={{ height: 5, background: "rgba(255,255,255,0.08)", borderRadius: 999, overflow: "hidden" }}>
                    <div
                      style={{
                        width: `${Math.max(6, m.pct)}%`,
                        height: "100%",
                        background: `linear-gradient(90deg, ${m.pal.front}, ${m.pal.top})`,
                        borderRadius: 999,
                      }}
                    />
                  </div>
                  <div style={{ fontSize: "0.7rem", color: "rgba(182, 212, 230, 0.68)", marginTop: "0.25em" }}>
                    {m.events} events · {m.sessions} anon sessions
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      )}
    </section>
  );
}

// ==================== 4. 3D ISOMETRIC NEWS & AD TOPIC PILLARS ====================
export function TopicCohorts3DChart({
  topics,
  totalEvents,
}: {
  topics: AnalyticsPayload["byTopic"];
  totalEvents: number;
}) {
  const [hoveredTopic, setHoveredTopic] = useState<string | null>(null);
  const topTopics = topics.slice(0, 7);
  const maxCount = Math.max(...topTopics.map((t) => t.count), 1);
  const denom = Math.max(totalEvents, topTopics.reduce((a, t) => a + t.count, 0), 1);

  const svgW = 680;
  const svgH = 248;
  const baseY = 196;
  const maxH = 136;
  const barW = 42;
  const dx = 14;
  const dy = -10;

  const activeObj = topTopics.find((t) => t.topic === hoveredTopic) || null;

  return (
    <div className="ftd-viz3d-card">
      <div className="ftd-row ftd-between" style={{ marginBottom: "0.75em", gap: "0.5em", flexWrap: "wrap" }}>
        <div>
          <div className="ftd-viz3d-eyebrow">3D ISOMETRIC COHORT PILLARS · AUTO-EXTRACTED</div>
          <h3 className="ftd-viz3d-title">Top News &amp; Behavioral Topics</h3>
          <div className="ftd-viz3d-sub">
            Extracted automatically from OpenGraph, JSON-LD &amp; URL categories for Panorama ad targeting
          </div>
        </div>
        {activeObj && (
          <div className="ftd-dash-pill-dark gold" style={{ fontSize: "0.74rem" }}>
            {activeObj.topic}: {activeObj.count} events
            {activeObj.avgReadSeconds ? ` · ${activeObj.avgReadSeconds}s avg read` : ""}
          </div>
        )}
      </div>

      {topTopics.length === 0 ? (
        <div
          style={{
            padding: "2.4em 1.2em",
            textAlign: "center",
            color: "rgba(182, 212, 230, 0.72)",
            fontSize: "0.86rem",
            border: "1px dashed rgba(146,186,211,0.22)",
            borderRadius: 10,
          }}
        >
          No topic cohorts ingested yet. Send a test event or stream live pages with <code>v1.8.0</code> to see 3D topic pillars rise in real time.
        </div>
      ) : (
        <svg viewBox={`0 0 ${svgW} ${svgH}`} role="img" aria-label="3D isometric topic cohort pillars" style={{ width: "100%", height: "auto", display: "block" }}>
          {/* Perspective floor grid */}
          <polygon
            points={`24,${baseY + 2} 54,${baseY - 14} ${svgW - 18},${baseY - 14} ${svgW - 44},${baseY + 2}`}
            fill="rgba(124, 229, 218, 0.06)"
            stroke="rgba(146, 186, 211, 0.18)"
            strokeWidth="1"
          />

          {topTopics.map((tp, idx) => {
            const pal = PALETTE_3D[idx % PALETTE_3D.length];
            const slotW = (svgW - 88) / Math.max(topTopics.length, 1);
            const cx = 44 + slotW * idx + slotW / 2;
            const h = Math.max(18, Math.round((tp.count / maxCount) * maxH));
            const isHot = hoveredTopic === tp.topic;
            const lift = isHot ? -7 : 0;
            const x0 = cx - barW / 2;
            const x1 = cx + barW / 2;
            const yTop = baseY - h + lift;
            const pct = Math.round((tp.count / denom) * 100);
            const shortLabel = tp.topic.length > 13 ? `${tp.topic.slice(0, 12)}…` : tp.topic;

            return (
              <g
                key={tp.topic}
                onMouseEnter={() => setHoveredTopic(tp.topic)}
                onMouseLeave={() => setHoveredTopic(null)}
                style={{ cursor: "pointer" }}
                opacity={!hoveredTopic || isHot ? 1 : 0.48}
              >
                <ellipse cx={cx + dx * 0.4} cy={baseY + 3} rx={barW * 0.65} ry="5" fill="rgba(0,0,0,0.45)" />

                {/* Right 3D Side */}
                <polygon
                  points={`${x1},${yTop} ${x1 + dx},${yTop + dy} ${x1 + dx},${baseY + dy} ${x1},${baseY}`}
                  fill={pal.side}
                />
                {/* Front Face */}
                <rect
                  x={x0}
                  y={yTop}
                  width={barW}
                  height={baseY - yTop}
                  fill={pal.front}
                  stroke={isHot ? "#FFFFFF" : "rgba(255,255,255,0.2)"}
                  strokeWidth={isHot ? 1.2 : 0.6}
                />
                {/* Top Diamond */}
                <polygon
                  points={`${x0},${yTop} ${x0 + dx},${yTop + dy} ${x1 + dx},${yTop + dy} ${x1},${yTop}`}
                  fill={pal.top}
                />

                {/* Percentage Cap */}
                <text
                  x={cx + dx * 0.45}
                  y={yTop + dy - 7}
                  textAnchor="middle"
                  fontSize="11"
                  fontWeight="700"
                  fill={isHot ? "#FFFFFF" : pal.top}
                >
                  {pct}%
                </text>

                {/* Topic Label */}
                <text
                  x={cx + 2}
                  y={baseY + 22}
                  textAnchor="middle"
                  fontSize="10.5"
                  fontWeight={isHot ? "700" : "500"}
                  fill={isHot ? "#FFFFFF" : "rgba(200, 224, 240, 0.85)"}
                >
                  {shortLabel}
                </text>
                {tp.avgReadSeconds ? (
                  <text
                    x={cx + 2}
                    y={baseY + 36}
                    textAnchor="middle"
                    fontSize="9.2"
                    fill="rgba(124, 229, 218, 0.78)"
                  >
                    {tp.avgReadSeconds}s read
                  </text>
                ) : null}
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
}

// ==================== 5. READER ENGAGEMENT 3D GAUGES & CHANNEL SUITE ====================
function Radial3DGauge({
  label,
  valueText,
  pct,
  color,
  glow,
}: {
  label: string;
  valueText: string;
  pct: number;
  color: string;
  glow: string;
}) {
  const clamped = Math.max(0, Math.min(100, pct));
  const r = 34;
  const circ = 2 * Math.PI * r;
  const dash = (clamped / 100) * circ;
  return (
    <div style={{ textAlign: "center", flex: "1 1 95px" }}>
      <svg width="92" height="92" viewBox="0 0 92 92" style={{ display: "block", margin: "0 auto" }}>
        {/* 3D recessed shadow track */}
        <circle cx="46" cy="48" r={r} fill="none" stroke="rgba(0,0,0,0.45)" strokeWidth="9" />
        <circle cx="46" cy="46" r={r} fill="none" stroke="rgba(255,255,255,0.09)" strokeWidth="8.5" />
        <circle
          cx="46"
          cy="46"
          r={r}
          fill="none"
          stroke={color}
          strokeWidth="8.5"
          strokeLinecap="round"
          strokeDasharray={`${dash.toFixed(1)} ${circ.toFixed(1)}`}
          transform="rotate(-90 46 46)"
          style={{ filter: `drop-shadow(0 0 6px ${glow})` }}
        />
        <text x="46" y="50" textAnchor="middle" fontFamily="Plus Jakarta Sans, sans-serif" fontSize="16" fontWeight="600" fill="#FFFFFF">
          {valueText}
        </text>
      </svg>
      <div style={{ fontSize: "0.74rem", fontWeight: 600, color: "rgba(200, 224, 240, 0.85)", marginTop: 4 }}>
        {label}
      </div>
    </div>
  );
}

export function ReaderEngagement3DSuite({ analytics }: { analytics: AnalyticsPayload | null }) {
  const [bottomTab, setBottomTab] = useState<"outbound" | "search">("outbound");

  const eng = analytics?.engagement || {
    avgActiveReadSeconds: 0,
    avgScrollDepthPct: 0,
    completedReads: 0,
    returningReaders: 0,
    newReaders: 0,
    returningReaderPct: 0,
    outboundClicks: 0,
    searchQueriesCount: 0,
  };
  const channels = analytics?.byTrafficChannel || [];
  const devices = analytics?.byDeviceClass || [];
  const dayparts = analytics?.byTimeOfDay || [
    { bucket: "morning" as const, count: 0 },
    { bucket: "afternoon" as const, count: 0 },
    { bucket: "evening" as const, count: 0 },
    { bucket: "night" as const, count: 0 },
  ];
  const outboundHosts = analytics?.topOutboundHosts || [];
  const searchTerms = analytics?.topSearchTerms || [];

  const maxDaypart = Math.max(...dayparts.map((d) => d.count), 1);

  return (
    <section className="ftd-grid-2" style={{ gap: "1.25em", marginBottom: "1.35em" }}>
      {/* Card A: Reading Depth, Loyalty & 3D Daypart Prisms */}
      <div className="ftd-viz3d-card">
        <div className="ftd-viz3d-eyebrow">ACTIVE ATTENTION &amp; LOYALTY · V1.8.0</div>
        <h3 className="ftd-viz3d-title">Reading Depth &amp; Daypart Rhythm</h3>
        <div className="ftd-viz3d-sub" style={{ marginBottom: "1em" }}>
          Tab-visible reading dwell time, scroll completion &amp; repeat reader loyalty
        </div>

        <div style={{ display: "flex", gap: "0.75em", flexWrap: "wrap", marginBottom: "1.1em" }}>
          <Radial3DGauge
            label="Avg Active Read"
            valueText={`${eng.avgActiveReadSeconds}s`}
            pct={Math.min(100, Math.round((eng.avgActiveReadSeconds / 90) * 100))}
            color="#FCD34D"
            glow="rgba(252, 211, 77, 0.5)"
          />
          <Radial3DGauge
            label="Avg Scroll Depth"
            valueText={`${eng.avgScrollDepthPct}%`}
            pct={eng.avgScrollDepthPct}
            color="#2BB5A7"
            glow="rgba(43, 181, 167, 0.5)"
          />
          <Radial3DGauge
            label="Returning Readers"
            valueText={`${eng.returningReaderPct}%`}
            pct={eng.returningReaderPct}
            color="#38BDF8"
            glow="rgba(56, 189, 248, 0.5)"
          />
        </div>

        {/* Micro KPI Strip */}
        <div className="ftd-viz3d-micro-strip">
          <div>
            <span>Read Completions</span>
            <strong style={{ color: "#86EFAC" }}>{eng.completedReads}</strong>
          </div>
          <div>
            <span>Outbound Stories</span>
            <strong style={{ color: "#FCD34D" }}>{eng.outboundClicks}</strong>
          </div>
          <div>
            <span>Sanitized Searches</span>
            <strong style={{ color: "#7DD3FC" }}>{eng.searchQueriesCount}</strong>
          </div>
        </div>

        {/* 3D Daypart Prisms */}
        <div style={{ marginTop: "1.05em" }}>
          <div className="ftd-viz3d-eyebrow" style={{ marginBottom: "0.55em" }}>
            AUDIENCE DAYPART COHORTS (LOCAL TIME BUCKET)
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: "0.65em", alignItems: "end" }}>
            {dayparts.map((dp, idx) => {
              const pal = PALETTE_3D[idx % PALETTE_3D.length];
              const barH = Math.max(12, Math.round((dp.count / maxDaypart) * 56));
              const icon = dp.bucket === "morning" ? "🌅" : dp.bucket === "afternoon" ? "☀️" : dp.bucket === "evening" ? "🌆" : "🌙";
              return (
                <div key={dp.bucket} style={{ textAlign: "center" }}>
                  <div style={{ fontSize: "0.74rem", fontWeight: 700, color: pal.top, marginBottom: 4 }}>
                    {dp.count}
                  </div>
                  <div
                    style={{
                      height: 62,
                      display: "flex",
                      alignItems: "flex-end",
                      justifyContent: "center",
                    }}
                  >
                    <div
                      style={{
                        width: "70%",
                        height: barH,
                        borderRadius: "6px 6px 3px 3px",
                        background: `linear-gradient(180deg, ${pal.top} 0%, ${pal.front} 38%, ${pal.side} 100%)`,
                        boxShadow: `4px 5px 12px rgba(0,0,0,0.45), inset 0 2px 3px rgba(255,255,255,0.45)`,
                        transition: "height 220ms ease",
                      }}
                    />
                  </div>
                  <div style={{ fontSize: "0.72rem", color: "rgba(200, 224, 240, 0.82)", marginTop: 6, textTransform: "capitalize" }}>
                    {icon} {dp.bucket}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Card B: Traffic Channels, Devices, Outbound & Search */}
      <div className="ftd-viz3d-card">
        <div className="ftd-viz3d-eyebrow">ACQUISITION, DEVICES &amp; CURATION PULSE</div>
        <h3 className="ftd-viz3d-title">Channels, Devices &amp; Story Actions</h3>
        <div className="ftd-viz3d-sub" style={{ marginBottom: "1em" }}>
          Where readers arrive from, what they read on, and top curated stories
        </div>

        {/* Traffic Channels 3D Glass Capsule Bars */}
        <div style={{ marginBottom: "1em" }}>
          <div className="ftd-viz3d-eyebrow" style={{ marginBottom: "0.45em" }}>
            TRAFFIC CHANNELS
          </div>
          {channels.length === 0 ? (
            <div style={{ fontSize: "0.8rem", color: "rgba(182, 212, 230, 0.65)" }}>
              Waiting for referral &amp; UTM cohorts (search, social, direct, newsletter).
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "0.45em" }}>
              {channels.slice(0, 5).map((ch, idx) => {
                const pal = PALETTE_3D[idx % PALETTE_3D.length];
                return (
                  <div key={ch.channel}>
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.78rem", marginBottom: 3 }}>
                      <span style={{ color: "#FFFFFF", textTransform: "capitalize", fontWeight: 600 }}>{ch.channel}</span>
                      <span style={{ color: pal.top, fontWeight: 700 }}>{ch.pct}% ({ch.count})</span>
                    </div>
                    <div style={{ height: 8, background: "rgba(255,255,255,0.08)", borderRadius: 999, overflow: "hidden" }}>
                      <div
                        style={{
                          width: `${Math.max(6, ch.pct)}%`,
                          height: "100%",
                          borderRadius: 999,
                          background: `linear-gradient(90deg, ${pal.side}, ${pal.front}, ${pal.top})`,
                          boxShadow: `0 0 10px ${pal.glow}`,
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Device Class Split */}
        <div style={{ marginBottom: "1.05em" }}>
          <div className="ftd-viz3d-eyebrow" style={{ marginBottom: "0.45em" }}>
            DEVICE CLASS (ZERO FINGERPRINTING)
          </div>
          {devices.length === 0 ? (
            <div style={{ fontSize: "0.8rem", color: "rgba(182, 212, 230, 0.65)" }}>
              Desktop / Mobile / Tablet split populates automatically on live page views.
            </div>
          ) : (
            <>
              <div style={{ display: "flex", height: 12, borderRadius: 999, overflow: "hidden", gap: 3, marginBottom: "0.5em" }}>
                {devices.map((d, idx) => {
                  const pal = PALETTE_3D[(idx + 1) % PALETTE_3D.length];
                  return (
                    <div
                      key={d.device}
                      title={`${d.device}: ${d.pct}%`}
                      style={{
                        width: `${Math.max(8, d.pct)}%`,
                        background: `linear-gradient(180deg, ${pal.top}, ${pal.front})`,
                      }}
                    />
                  );
                })}
              </div>
              <div style={{ display: "flex", gap: "0.9em", flexWrap: "wrap", fontSize: "0.76rem", color: "#E8F4FA" }}>
                {devices.map((d, idx) => {
                  const pal = PALETTE_3D[(idx + 1) % PALETTE_3D.length];
                  return (
                    <span key={d.device} style={{ display: "inline-flex", alignItems: "center", gap: 6, textTransform: "capitalize" }}>
                      <span style={{ width: 8, height: 8, borderRadius: "50%", background: pal.front }} />
                      <strong>{d.device}</strong> {d.pct}%
                    </span>
                  );
                })}
              </div>
            </>
          )}
        </div>

        {/* Tabbed Outbound Story Hosts vs Sanitized Search Queries */}
        <div style={{ borderTop: "1px solid rgba(146,186,211,0.16)", paddingTop: "0.85em" }}>
          <div className="ftd-row ftd-between" style={{ marginBottom: "0.6em", gap: "0.5em" }}>
            <div className="ftd-viz3d-toggle">
              <button
                type="button"
                className={bottomTab === "outbound" ? "active" : ""}
                onClick={() => setBottomTab("outbound")}
              >
                Outbound Stories ({outboundHosts.length})
              </button>
              <button
                type="button"
                className={bottomTab === "search" ? "active" : ""}
                onClick={() => setBottomTab("search")}
              >
                Sanitized Searches ({searchTerms.length})
              </button>
            </div>
          </div>

          {bottomTab === "outbound" ? (
            outboundHosts.length === 0 ? (
              <div style={{ fontSize: "0.78rem", color: "rgba(182, 212, 230, 0.65)" }}>
                External curated story destinations clicked by readers appear here (query strings stripped).
              </div>
            ) : (
              <div style={{ display: "flex", flexWrap: "wrap", gap: "0.45em" }}>
                {outboundHosts.map((h) => (
                  <span key={h.host} className="ftd-viz3d-chip">
                    <span>↗ {h.host}</span>
                    <strong>{h.count}</strong>
                  </span>
                ))}
              </div>
            )
          ) : searchTerms.length === 0 ? (
            <div style={{ fontSize: "0.78rem", color: "rgba(182, 212, 230, 0.65)" }}>
              On-site searches scrubbed of emails, phones, SSNs &amp; cards appear here.
            </div>
          ) : (
            <div style={{ display: "flex", flexWrap: "wrap", gap: "0.45em" }}>
              {searchTerms.map((s) => (
                <span key={s.query} className="ftd-viz3d-chip">
                  <span>🔍 {s.query}</span>
                  <strong>{s.count}</strong>
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
