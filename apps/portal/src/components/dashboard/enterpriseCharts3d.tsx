import React, { useId, useMemo, useState } from "react";

export interface PrivateUnion3DSummary {
  name: string;
  complianceProfile: string;
  paused: boolean;
  memberCount: number;
  buyerCount: number;
  deploymentCount: number;
  pricePerQueryUsdc: number;
  publisherSplitBps: number;
  protocolFeeBps: number;
  settlementRail: string;
  stats: { queriesCount: number; totalUsdc: number };
}

export interface CleanRoomSegmentLike {
  segment: string;
  topic: string;
  matchedCount: number | null;
  partnerACount: number | null;
  partnerBCount: number | null;
  conversionRatePct: number | null;
  affinityIndex: number | null;
  avgDwellSeconds: number | null;
  suppressed: boolean;
  suppressionReason?: string;
}

export interface CleanRoomResultLike {
  roomId: string;
  algorithm: string;
  rowsExposed: number;
  piiFields: number;
  minCohortSize: number;
  differentialPrivacy: { enabled: boolean; epsilonSpent: number; mechanism: string };
  partners: Array<{
    partnerId: string;
    partnerLabel: string;
    distinctRecords: number;
    sharePct: number;
    payoutUsdc: number;
  }>;
  summary: {
    totalUniquePartnerA: number;
    totalUniquePartnerB: number;
    matchedOverlap: number;
    overlapPctOfA: number;
    overlapPctOfB: number;
    jaccardIndexPct: number;
    incrementalReach: number;
    suppressedSegmentsCount: number;
    attributedRevenueUsdc?: number;
    conversionLiftPct?: number;
    estimatedRoas?: number;
    avgDwellSeconds?: number;
    avgScrollPct?: number;
    returningRatePct?: number;
    readinessScore?: number;
  };
  segments: CleanRoomSegmentLike[];
  settlement: { priceUsdc: number; publisherPoolUsdc: number; foundationFeeUsdc: number; splitRatio: string };
}

const PALETTE_3D = [
  { top: "#7CE5DA", front: "#2BB5A7", side: "#166E65", glow: "rgba(43, 181, 167, 0.45)" },
  { top: "#FDE08B", front: "#E49C30", side: "#A8620B", glow: "rgba(228, 156, 48, 0.45)" },
  { top: "#7DD3FC", front: "#0EA5E9", side: "#0369A1", glow: "rgba(14, 165, 233, 0.45)" },
  { top: "#86EFAC", front: "#22C55E", side: "#15803D", glow: "rgba(34, 197, 94, 0.45)" },
  { top: "#C4B5FD", front: "#8B5CF6", side: "#6D28D9", glow: "rgba(139, 92, 246, 0.45)" },
  { top: "#FDBA74", front: "#F97316", side: "#C2410C", glow: "rgba(249, 115, 22, 0.45)" },
];

function finiteOr(val: unknown, fallback: number): number {
  return typeof val === "number" && Number.isFinite(val) ? val : fallback;
}

function ringArcPath(
  cx: number,
  cy: number,
  rxOut: number,
  ryOut: number,
  rxIn: number,
  ryIn: number,
  a0: number,
  a1: number,
  yShift = 0
): string {
  if (!Number.isFinite(a0) || !Number.isFinite(a1) || a1 <= a0) return "";
  const sweep = a1 - a0;
  // Split full circles (>= 2π - ε) into two π-radian arcs to prevent visible seam/collapse at 12 o'clock
  if (sweep >= Math.PI * 2 - 0.001) {
    const mid = a0 + Math.PI;
    const ox0 = (cx + Math.cos(a0) * rxOut).toFixed(2);
    const oy0 = (cy + yShift + Math.sin(a0) * ryOut).toFixed(2);
    const oxm = (cx + Math.cos(mid) * rxOut).toFixed(2);
    const oym = (cy + yShift + Math.sin(mid) * ryOut).toFixed(2);
    const ix0 = (cx + Math.cos(a0) * rxIn).toFixed(2);
    const iy0 = (cy + yShift + Math.sin(a0) * ryIn).toFixed(2);
    const ixm = (cx + Math.cos(mid) * rxIn).toFixed(2);
    const iym = (cy + yShift + Math.sin(mid) * ryIn).toFixed(2);
    return [
      `M ${ox0} ${oy0}`,
      `A ${rxOut} ${ryOut} 0 1 1 ${oxm} ${oym}`,
      `A ${rxOut} ${ryOut} 0 1 1 ${ox0} ${oy0}`,
      `M ${ix0} ${iy0}`,
      `A ${rxIn} ${ryIn} 0 1 0 ${ixm} ${iym}`,
      `A ${rxIn} ${ryIn} 0 1 0 ${ix0} ${iy0}`,
      "Z",
    ].join(" ");
  }
  const large = sweep > Math.PI ? 1 : 0;
  const ox0 = cx + Math.cos(a0) * rxOut;
  const oy0 = cy + yShift + Math.sin(a0) * ryOut;
  const ox1 = cx + Math.cos(a1) * rxOut;
  const oy1 = cy + yShift + Math.sin(a1) * ryOut;
  const ix1 = cx + Math.cos(a1) * rxIn;
  const iy1 = cy + yShift + Math.sin(a1) * ryIn;
  const ix0 = cx + Math.cos(a0) * rxIn;
  const iy0 = cy + yShift + Math.sin(a0) * ryIn;
  return [
    `M ${ox0.toFixed(2)} ${oy0.toFixed(2)}`,
    `A ${rxOut} ${ryOut} 0 ${large} 1 ${ox1.toFixed(2)} ${oy1.toFixed(2)}`,
    `L ${ix1.toFixed(2)} ${iy1.toFixed(2)}`,
    `A ${rxIn} ${ryIn} 0 ${large} 0 ${ix0.toFixed(2)} ${iy0.toFixed(2)}`,
    "Z",
  ].join(" ");
}

function isoPrism(
  cx: number,
  baseY: number,
  w: number,
  h: number,
  dx: number,
  dy: number,
  colors: { top: string; front: string; side: string },
  stroke = "rgba(255,255,255,0.28)"
) {
  const x0 = cx - w / 2;
  const x1 = cx + w / 2;
  const topY = baseY - h;
  return (
    <g>
      <polygon points={`${x1},${topY} ${x1 + dx},${topY + dy} ${x1 + dx},${baseY + dy} ${x1},${baseY}`} fill={colors.side} />
      <rect x={x0} y={topY} width={w} height={Math.max(2, h)} fill={colors.front} stroke={stroke} strokeWidth="0.7" />
      <polygon
        points={`${x0},${topY} ${x0 + dx},${topY + dy} ${x1 + dx},${topY + dy} ${x1},${topY}`}
        fill={colors.top}
        stroke="rgba(255,255,255,0.38)"
        strokeWidth="0.7"
      />
    </g>
  );
}

// ==================== 1. PRIVATE UNION 3D VAULT TOPOLOGY & SPLIT RING ====================
export function PrivateUnionVault3D({
  union,
  totalUnions,
  isPreview,
}: {
  union: PrivateUnion3DSummary | null;
  totalUnions: number;
  isPreview?: boolean;
}) {
  const uid = useId().replace(/:/g, "");
  const [mode, setMode] = useState<"topology" | "split">("topology");
  const [hoverNode, setHoverNode] = useState<"members" | "vault" | "buyers" | null>(null);

  const memberCount = finiteOr(union?.memberCount, 0);
  const buyerCount = finiteOr(union?.buyerCount, 0);
  const depCount = finiteOr(union?.deploymentCount, 0);
  const paused = Boolean(union?.paused);
  const pubPct = union ? Math.min(100, Math.max(0, Number((finiteOr(union.publisherSplitBps, 9650) / 100).toFixed(1)))) : 96.5;
  const protoPct = Math.max(0, Number((100 - pubPct).toFixed(1)));
  const railLabel =
    union?.settlementRail === "ethereum-usdc"
      ? "Ethereum USDC"
      : union?.settlementRail === "dual"
      ? "Solana + EVM USDC"
      : "Solana USDC";

  const splitSlices = useMemo(() => {
    const startA = -Math.PI / 2;
    const pubEnd = startA + (pubPct / 100) * Math.PI * 2;
    return [
      {
        label: "Approved Members",
        pct: pubPct,
        start: startA,
        end: pubEnd,
        pal: PALETTE_3D[1],
      },
      {
        label: "FTDP Protocol Goods",
        pct: protoPct,
        start: pubEnd,
        end: startA + Math.PI * 2,
        pal: PALETTE_3D[0],
      },
    ];
  }, [pubPct, protoPct]);

  return (
    <div className="ftd-viz3d-card" style={{ marginBottom: "1.25em" }}>
      <div className="ftd-row ftd-between" style={{ marginBottom: "0.85em", gap: "0.75em", flexWrap: "wrap" }}>
        <div>
          <div className="ftd-viz3d-eyebrow" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span>3D PERMISSIONED VAULT · {union ? union.complianceProfile : `${totalUnions} PRIVATE UNIONS`}</span>
            {isPreview && (
              <span
                style={{
                  background: "rgba(253, 224, 155, 0.18)",
                  color: "#FDE08B",
                  border: "1px solid rgba(253, 224, 155, 0.45)",
                  borderRadius: 999,
                  padding: "1px 8px",
                  fontSize: "0.66rem",
                  fontWeight: 800,
                  letterSpacing: "0.06em",
                }}
              >
                PREVIEW
              </span>
            )}
          </div>
          <h3 className="ftd-viz3d-title">
            {union ? union.name : "Private Data Union Architecture"}
          </h3>
          <div className="ftd-viz3d-sub">
            {paused
              ? "Paused by administrator — all contributor & buyer gates are cryptographically locked."
              : "Invite-only PrivateDataUnionRegistry.sol gating zero-PII trends and automated USDC payouts."}
          </div>
        </div>
        <div className="ftd-viz3d-toggle">
          <button type="button" aria-pressed={mode === "topology"} className={mode === "topology" ? "active" : ""} onClick={() => setMode("topology")}>
            3D Vault Topology
          </button>
          <button type="button" aria-pressed={mode === "split"} className={mode === "split" ? "active" : ""} onClick={() => setMode("split")}>
            3D Split Ring
          </button>
        </div>
      </div>

      {mode === "topology" ? (
        <svg
          viewBox="0 0 720 260"
          role="group"
          aria-label="3D isometric Private Data Union vault topology"
          style={{ width: "100%", height: "auto", display: "block" }}
        >
          <defs>
            <linearGradient id={`pduVaultFloor-${uid}`} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="rgba(43, 181, 167, 0.14)" />
              <stop offset="100%" stopColor="rgba(228, 156, 48, 0.06)" />
            </linearGradient>
            <linearGradient id={`pduArcIn-${uid}`} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#7CE5DA" stopOpacity="0.95" />
              <stop offset="100%" stopColor={paused ? "#F43F5E" : "#4ADE80"} stopOpacity="0.9" />
            </linearGradient>
            <linearGradient id={`pduArcUsdc-${uid}`} x1="1" y1="0" x2="0" y2="0">
              <stop offset="0%" stopColor="#FDE08B" />
              <stop offset="100%" stopColor="#E49C30" />
            </linearGradient>
            <filter id={`pduVaultGlow-${uid}`} x="-40%" y="-40%" width="180%" height="180%">
              <feGaussianBlur stdDeviation="5" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          {/* Perspective grid floor */}
          <polygon
            points="44,216 118,164 606,164 676,216"
            fill={`url(#pduVaultFloor-${uid})`}
            stroke="rgba(124, 229, 218, 0.22)"
            strokeWidth="1"
          />
          {[180, 198].map((y) => (
            <line key={y} x1="78" y1={y} x2="642" y2={y} stroke="rgba(146,186,211,0.1)" strokeDasharray="4 6" />
          ))}

          {/* Stream Arcs: Contributors -> Allowlist Gate -> Vault */}
          <path
            d="M 176 132 C 232 94, 270 94, 316 122"
            fill="none"
            stroke={`url(#pduArcIn-${uid})`}
            strokeWidth="2.6"
            strokeDasharray={paused ? "5 7" : "8 6"}
            className={paused ? undefined : "ftd-stream-flow-line"}
          />
          {/* Vault -> Approved Buyers */}
          <path
            d="M 426 122 C 470 94, 506 94, 558 132"
            fill="none"
            stroke={paused ? "#F43F5E" : "#7CE5DA"}
            strokeOpacity={paused ? 0.45 : 0.9}
            strokeWidth="2.6"
            strokeDasharray={paused ? "4 8" : "8 6"}
            className={paused ? undefined : "ftd-stream-flow-line"}
          />
          {/* USDC Payout Return Arc Underneath */}
          <path
            d="M 556 174 C 460 232, 270 232, 174 174"
            fill="none"
            stroke={`url(#pduArcUsdc-${uid})`}
            strokeWidth="2.8"
            strokeDasharray="10 6"
            className={paused ? undefined : "ftd-stream-flow-line"}
          />
          <rect x="292" y="206" width="144" height="22" rx="11" fill="rgba(10, 24, 35, 0.92)" stroke="#E49C30" strokeWidth="1" />
          <text x="364" y="221" textAnchor="middle" fontSize="10" fontWeight="700" fill="#FDE08B">
            {pubPct}% {railLabel}
          </text>

          {/* Left: 3D Contributor / Website Cluster */}
          <g
            tabIndex={0}
            role="button"
            aria-label={`Approved members: ${memberCount} members and ${depCount} linked sites`}
            className="ftd-svg-focusable"
            style={{ cursor: "pointer", transition: "transform 180ms ease" }}
            transform={hoverNode === "members" ? "translate(0,-5)" : undefined}
            onMouseEnter={() => setHoverNode("members")}
            onMouseLeave={() => setHoverNode(null)}
            onFocus={() => setHoverNode("members")}
            onBlur={() => setHoverNode(null)}
          >
            <ellipse cx="142" cy="184" rx="50" ry="12" fill="rgba(0,0,0,0.45)" />
            {isoPrism(116, 172, 24, 42, 11, -8, PALETTE_3D[0])}
            {isoPrism(144, 176, 24, 62, 11, -8, PALETTE_3D[3])}
            {isoPrism(170, 172, 22, 34, 10, -7, PALETTE_3D[2])}
            <text x="144" y="96" textAnchor="middle" fontSize="10.5" fontWeight="700" fill="#7CE5DA">
              APPROVED MEMBERS
            </text>
            <text x="144" y="198" textAnchor="middle" fontSize="10" fill="#CBD5E1">
              {memberCount} Members · {depCount} Sites
            </text>
          </g>

          {/* Center: 3D Private Data Union Vault Core */}
          <g
            tabIndex={0}
            role="button"
            aria-label={`Private union vault: ${paused ? "paused and locked" : "active"}, ${union?.stats.queriesCount ?? 0} queries`}
            className="ftd-svg-focusable"
            style={{ cursor: "pointer", transition: "transform 180ms ease" }}
            transform={hoverNode === "vault" ? "translate(0,-6)" : undefined}
            onMouseEnter={() => setHoverNode("vault")}
            onMouseLeave={() => setHoverNode(null)}
            onFocus={() => setHoverNode("vault")}
            onBlur={() => setHoverNode(null)}
          >
            <ellipse cx="366" cy="184" rx="68" ry="16" fill={paused ? "rgba(244,63,94,0.28)" : "rgba(43,181,167,0.32)"} filter={`url(#pduVaultGlow-${uid})`} />
            {isoPrism(
              360,
              174,
              74,
              76,
              22,
              -16,
              paused
                ? { top: "#FDA4AF", front: "#E11D48", side: "#9F1239" }
                : { top: "#86EFAC", front: "#0E7490", side: "#0B4A5D" },
              "rgba(255,255,255,0.55)"
            )}
            {/* Lock / Allowlist Emblem on front face */}
            <circle cx="360" cy="133" r="19" fill="rgba(6, 17, 26, 0.78)" stroke={paused ? "#FDA4AF" : "#7CE5DA"} strokeWidth="1.5" />
            <text x="360" y="137" textAnchor="middle" fontSize="9.8" fontWeight="800" fill={paused ? "#FDA4AF" : "#FDE08B"}>
              {paused ? "LOCK" : "0 PII"}
            </text>
            <text x="366" y="64" textAnchor="middle" fontSize="10.5" fontWeight="700" fill={paused ? "#FDA4AF" : "#86EFAC"} letterSpacing="0.06em">
              {paused ? "PAUSED · LOCKED" : isPreview ? "ALLOWLIST VAULT (PREVIEW)" : "ALLOWLIST VAULT ACTIVE"}
            </text>
            <text x="366" y="194" textAnchor="middle" fontSize="9.5" fill="#DCEBF3">
              PrivateDataUnionRegistry.sol
            </text>
          </g>

          {/* Right: 3D Approved Buyer / AI Agent Cluster */}
          <g
            tabIndex={0}
            role="button"
            aria-label={`Vetted buyers: ${buyerCount} approved buyers`}
            className="ftd-svg-focusable"
            style={{ cursor: "pointer", transition: "transform 180ms ease" }}
            transform={hoverNode === "buyers" ? "translate(0,-5)" : undefined}
            onMouseEnter={() => setHoverNode("buyers")}
            onMouseLeave={() => setHoverNode(null)}
            onFocus={() => setHoverNode("buyers")}
            onBlur={() => setHoverNode(null)}
          >
            <ellipse cx="586" cy="184" rx="50" ry="12" fill="rgba(0,0,0,0.45)" />
            {isoPrism(564, 172, 24, 52, 11, -8, PALETTE_3D[1])}
            {isoPrism(594, 176, 26, 68, 12, -8, PALETTE_3D[4])}
            <text x="582" y="92" textAnchor="middle" fontSize="10.5" fontWeight="700" fill="#FDE08B">
              VETTED BUYERS
            </text>
            <text x="582" y="198" textAnchor="middle" fontSize="10" fill="#CBD5E1">
              {buyerCount} Buyers · {union?.stats.queriesCount ?? 0} Queries
            </text>
          </g>

          {/* Dynamic Hover Glass Tooltip */}
          {hoverNode && (
            <g pointerEvents="none">
              <rect
                x={hoverNode === "members" ? 30 : hoverNode === "buyers" ? 458 : 246}
                y={12}
                width="228"
                height="40"
                rx="8"
                fill="rgba(8, 22, 33, 0.94)"
                stroke="#7CE5DA"
                strokeWidth="1.2"
              />
              <text
                x={hoverNode === "members" ? 44 : hoverNode === "buyers" ? 472 : 260}
                y={30}
                fontSize="10"
                fontWeight="700"
                fill="#7CE5DA"
              >
                {hoverNode === "members"
                  ? "CONTRIBUTOR ALLOWLIST"
                  : hoverNode === "buyers"
                  ? "ENTERPRISE BUYER GATE"
                  : "PRIVATE UNION VAULT"}
              </text>
              <text
                x={hoverNode === "members" ? 44 : hoverNode === "buyers" ? 472 : 260}
                y={44}
                fontSize="11"
                fill="#FFFFFF"
              >
                {hoverNode === "members"
                  ? `${memberCount} approved · ${depCount} linked sites`
                  : hoverNode === "buyers"
                  ? `${buyerCount} approved · $${(union?.pricePerQueryUsdc ?? 0).toFixed(2)} USDC/query`
                  : `${union?.stats.queriesCount ?? 0} queries · $${(union?.stats.totalUsdc ?? 0).toFixed(2)} USDC`}
              </text>
            </g>
          )}
        </svg>
      ) : (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: "2em", flexWrap: "wrap", padding: "0.8em 0" }}>
          <svg viewBox="0 0 240 196" role="img" aria-label="3D revenue split ring" style={{ width: "100%", maxWidth: 240, height: "auto" }}>
            <ellipse cx="120" cy="116" rx="84" ry="52" fill="rgba(0,0,0,0.45)" />
            {[18, 14, 10, 6, 3].map((dy) =>
              splitSlices.map((s) => (
                <path
                  key={`ext-${dy}-${s.label}`}
                  d={ringArcPath(120, 92, 82, 56, 46, 31, s.start, s.end, dy)}
                  fill={s.pal.side}
                />
              ))
            )}
            {splitSlices.map((s) => (
              <path
                key={`top-${s.label}`}
                d={ringArcPath(120, 92, 82, 56, 46, 31, s.start, s.end, 0)}
                fill={s.pal.front}
                stroke="rgba(255,255,255,0.35)"
                strokeWidth="0.9"
              />
            ))}
            <text x="120" y="90" textAnchor="middle" fontFamily="Plus Jakarta Sans, sans-serif" fontSize="22" fontWeight="600" fill="#FFFFFF">
              {pubPct}%
            </text>
            <text x="120" y="106" textAnchor="middle" fontSize="9" fontWeight="700" fill="#FDE08B">
              TO MEMBERS
            </text>
          </svg>
          <div style={{ display: "grid", gap: 10, minWidth: 220 }}>
            {splitSlices.map((s) => (
              <div
                key={s.label}
                style={{
                  padding: "10px 14px",
                  borderRadius: 10,
                  background: "rgba(6, 17, 26, 0.55)",
                  border: `1px solid ${s.pal.front}`,
                }}
              >
                <div style={{ fontSize: "0.78rem", color: "#CBD5E1" }}>{s.label}</div>
                <div style={{ fontSize: "1.25rem", fontWeight: 800, color: s.pal.top }}>{s.pct}%</div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="ftd-viz3d-micro-strip" style={{ marginTop: "0.8em" }}>
        <div>
          <span>Access Gate</span>
          <strong style={{ color: paused ? "#FDA4AF" : "#7CE5DA" }}>{paused ? "Paused" : "Allowlist Only"}</strong>
        </div>
        <div>
          <span>Raw PII Shared</span>
          <strong style={{ color: "#86EFAC" }}>0 Bytes</strong>
        </div>
        <div>
          <span>Settlement Rail</span>
          <strong style={{ color: "#FDE08B" }}>{railLabel}</strong>
        </div>
      </div>
    </div>
  );
}

// ==================== 2. 3D CLEAN-ROOM INTERSECTION / OVERLAP CHAMBER ====================
export function CleanRoomOverlap3D({
  result,
  roomName,
  isSimulated,
}: {
  result: CleanRoomResultLike | null;
  roomName?: string;
  isSimulated?: boolean;
}) {
  const uid = useId().replace(/:/g, "");
  const [tilt, setTilt] = useState(true);
  const [hover, setHover] = useState<"a" | "overlap" | "b" | null>(null);

  const totalA = finiteOr(result?.summary.totalUniquePartnerA, 0);
  const totalB = finiteOr(result?.summary.totalUniquePartnerB, 0);
  const overlap = finiteOr(result?.summary.matchedOverlap, 0);
  const labelA = result?.partners?.[0]?.partnerLabel || "Partner A (Brand)";
  const labelB = result?.partners?.[1]?.partnerLabel || "Partner B (Publisher)";

  return (
    <div className="ftd-viz3d-card">
      <div className="ftd-row ftd-between" style={{ marginBottom: "0.75em", gap: "0.6em", flexWrap: "wrap" }}>
        <div>
          <div className="ftd-viz3d-eyebrow">
            3D PSI OVERLAP CHAMBER · {isSimulated ? "INTERACTIVE SIMULATOR PREVIEW" : "LIVE ROOM OUTPUT"}
          </div>
          <h3 className="ftd-viz3d-title">{roomName || "Hashed Audience Intersection"}</h3>
          <div className="ftd-viz3d-sub">
            Zero raw customer lists leave partner vaults — only matched counts exit the center prism
          </div>
        </div>
        <div className="ftd-viz3d-toggle">
          <button type="button" aria-pressed={tilt} className={tilt ? "active" : ""} onClick={() => setTilt(true)}>
            3D Tilt
          </button>
          <button type="button" aria-pressed={!tilt} className={!tilt ? "active" : ""} onClick={() => setTilt(false)}>
            Flat
          </button>
        </div>
      </div>

      <div className="ftd-map-stage" style={{ padding: "12px 8px" }}>
        <div className={`ftd-map-plane ${tilt ? "is-3d" : ""}`}>
          <svg
            viewBox="0 0 560 250"
            role="group"
            aria-label="3D intersecting cylinders showing hashed clean-room audience overlap"
            style={{ width: "100%", height: "auto", display: "block", overflow: "visible" }}
          >
            <defs>
              <radialGradient id={`dcrStageGlow-${uid}`} cx="50%" cy="54%" r="55%">
                <stop offset="0%" stopColor="rgba(43, 181, 167, 0.25)" />
                <stop offset="100%" stopColor="rgba(8, 22, 33, 0)" />
              </radialGradient>
              <filter id={`dcrOverlapGlow-${uid}`} x="-40%" y="-40%" width="180%" height="180%">
                <feGaussianBlur stdDeviation="4.5" result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>

            <ellipse cx="280" cy="148" rx="236" ry="86" fill={`url(#dcrStageGlow-${uid})`} />

            {/* Left 3D Cylinder: Partner A */}
            <g
              tabIndex={0}
              role="button"
              aria-label={`${labelA}: ${totalA.toLocaleString()} hashed keys`}
              className="ftd-svg-focusable"
              style={{ cursor: "pointer", transition: "transform 200ms ease" }}
              transform={hover === "a" ? "translate(0,-6)" : undefined}
              onMouseEnter={() => setHover("a")}
              onMouseLeave={() => setHover(null)}
              onFocus={() => setHover("a")}
              onBlur={() => setHover(null)}
            >
              {[22, 18, 14, 10, 6].map((dy) => (
                <ellipse key={`ca-${dy}`} cx="204" cy={136 + dy} rx="108" ry="62" fill="#0E5C63" fillOpacity="0.88" />
              ))}
              <ellipse cx="204" cy="136" rx="108" ry="62" fill="rgba(43, 181, 167, 0.56)" stroke="#7CE5DA" strokeWidth="1.8" />
              <text x="150" y="132" textAnchor="middle" fontSize="10" fontWeight="700" fill="#7CE5DA">
                PARTNER A
              </text>
              <text x="150" y="152" textAnchor="middle" fontFamily="Plus Jakarta Sans, sans-serif" fontSize="22" fontWeight="600" fill="#FFFFFF">
                {totalA.toLocaleString()}
              </text>
            </g>

            {/* Right 3D Cylinder: Partner B */}
            <g
              tabIndex={0}
              role="button"
              aria-label={`${labelB}: ${totalB.toLocaleString()} hashed keys`}
              className="ftd-svg-focusable"
              style={{ cursor: "pointer", transition: "transform 200ms ease" }}
              transform={hover === "b" ? "translate(0,-6)" : undefined}
              onMouseEnter={() => setHover("b")}
              onMouseLeave={() => setHover(null)}
              onFocus={() => setHover("b")}
              onBlur={() => setHover(null)}
            >
              {[22, 18, 14, 10, 6].map((dy) => (
                <ellipse key={`cb-${dy}`} cx="356" cy={136 + dy} rx="108" ry="62" fill="#8A4D06" fillOpacity="0.82" />
              ))}
              <ellipse cx="356" cy="136" rx="108" ry="62" fill="rgba(228, 156, 48, 0.5)" stroke="#FDE08B" strokeWidth="1.8" />
              <text x="410" y="132" textAnchor="middle" fontSize="10" fontWeight="700" fill="#FDE08B">
                PARTNER B
              </text>
              <text x="410" y="152" textAnchor="middle" fontFamily="Plus Jakarta Sans, sans-serif" fontSize="22" fontWeight="600" fill="#FFFFFF">
                {totalB.toLocaleString()}
              </text>
            </g>

            {/* Center Elevated 3D Emerald Intersection Prism */}
            <g
              tabIndex={0}
              role="button"
              aria-label={`Matched overlap: ${overlap.toLocaleString()} keys, 0 raw rows exposed`}
              className="ftd-svg-focusable"
              style={{ cursor: "pointer", transition: "transform 200ms ease" }}
              transform={hover === "overlap" ? "translate(0,-8)" : undefined}
              onMouseEnter={() => setHover("overlap")}
              onMouseLeave={() => setHover(null)}
              onFocus={() => setHover("overlap")}
              onBlur={() => setHover(null)}
            >
              <ellipse cx="280" cy="136" rx="46" ry="30" fill="rgba(34, 197, 94, 0.35)" filter={`url(#dcrOverlapGlow-${uid})`} />
              {isoPrism(280, 148, 56, 68, 16, -11, { top: "#BBF7D0", front: "#16A34A", side: "#14532D" }, "#FFFFFF")}
              <text x="280" y="108" textAnchor="middle" fontFamily="Plus Jakarta Sans, sans-serif" fontSize="20" fontWeight="700" fill="#FFFFFF">
                {overlap.toLocaleString()}
              </text>
              <text x="280" y="124" textAnchor="middle" fontSize="8.8" fontWeight="700" fill="#DCFCE7" letterSpacing="0.06em">
                MATCHED
              </text>
              <text x="280" y="52" textAnchor="middle" fontSize="10" fontWeight="700" fill="#86EFAC" letterSpacing="0.08em">
                0 RAW ROWS EXPOSED
              </text>
            </g>

            {/* Hover Tooltip */}
            {hover && (
              <g pointerEvents="none">
                <rect x="150" y="8" width="260" height="32" rx="8" fill="rgba(8,22,33,0.95)" stroke="#86EFAC" strokeWidth="1" />
                <text x="280" y="28" textAnchor="middle" fontSize="11" fontWeight="600" fill="#FFFFFF">
                  {hover === "a"
                    ? `${labelA.slice(0, 22)}: ${totalA.toLocaleString()} SHA-256 keys`
                    : hover === "b"
                    ? `${labelB.slice(0, 22)}: ${totalB.toLocaleString()} SHA-256 keys`
                    : `Overlap: ${overlap.toLocaleString()} (${result?.summary.overlapPctOfA ?? 0}% of A · Jaccard ${result?.summary.jaccardIndexPct ?? 0}%)`}
                </text>
              </g>
            )}
          </svg>
        </div>
      </div>

      <div className="ftd-viz3d-micro-strip" style={{ marginTop: "0.75em" }}>
        <div>
          <span>Matched Overlap</span>
          <strong style={{ color: "#86EFAC" }}>{overlap.toLocaleString()}</strong>
        </div>
        <div>
          <span>Incremental Reach</span>
          <strong style={{ color: "#FDE08B" }}>{(result?.summary.incrementalReach ?? 0).toLocaleString()}</strong>
        </div>
        <div>
          <span>Jaccard Index</span>
          <strong style={{ color: "#7CE5DA" }}>{result?.summary.jaccardIndexPct ?? 0}%</strong>
        </div>
      </div>
    </div>
  );
}

// ==================== 3. DUAL 3D PRIVACY BUDGET & PARTNER SPLIT GAUGES ====================
export function PrivacyBudget3DGauge({
  epsilonUsed,
  maxEpsilonBudget,
  minCohortSize,
  dpEnabled,
  partners,
  foundationFeeUsdc,
}: {
  epsilonUsed: number;
  maxEpsilonBudget: number;
  minCohortSize: number;
  dpEnabled: boolean;
  partners: Array<{ partnerLabel: string; sharePct: number; payoutUsdc: number }>;
  foundationFeeUsdc: number;
}) {
  const safeMax = Math.max(0.1, finiteOr(maxEpsilonBudget, 1));
  const safeUsed = Math.max(0, finiteOr(epsilonUsed, 0));
  const safeK = Math.max(10, Math.round(finiteOr(minCohortSize, 10)));
  const remaining = Math.max(0, safeMax - safeUsed);
  const remainingFrac = dpEnabled ? Math.min(1, remaining / safeMax) : 1;
  const startA = -Math.PI / 2;
  const remEnd = remainingFrac > 0 ? startA + remainingFrac * Math.PI * 2 : startA;
  const budgetColor =
    !dpEnabled
      ? PALETTE_3D[2]
      : remainingFrac > 0.45
      ? PALETTE_3D[3]
      : remainingFrac > 0.2
      ? PALETTE_3D[1]
      : { top: "#FDA4AF", front: "#F43F5E", side: "#9F1239", glow: "rgba(244,63,94,0.45)" };

  const totalPartnerPct = useMemo(() => {
    if (partners.length === 0) return 0;
    const raw = partners.reduce((acc, p) => acc + Math.max(0, finiteOr(p.sharePct, 0)), 0);
    return Number(Math.min(100, (raw / 100) * 96.5).toFixed(1));
  }, [partners]);

  const payoutSlices = useMemo(() => {
    const items = [
      ...partners.map((p, idx) => ({
        key: `${idx}-${p.partnerLabel}`,
        label: p.partnerLabel.length > 14 ? `${p.partnerLabel.slice(0, 13)}…` : p.partnerLabel,
        pct: Math.max(0, (Math.max(0, finiteOr(p.sharePct, 0)) / 100) * 96.5),
        usdc: Math.max(0, finiteOr(p.payoutUsdc, 0)),
        pal: PALETTE_3D[idx % 2],
      })),
      ...(partners.length > 0
        ? [{ key: "foundation", label: "Foundation", pct: 3.5, usdc: Math.max(0, finiteOr(foundationFeeUsdc, 0)), pal: PALETTE_3D[2] }]
        : []),
    ].filter((i) => i.pct > 0);
    const total = items.reduce((acc, i) => acc + i.pct, 0);
    if (total <= 0) return [];
    let cur = -Math.PI / 2;
    return items.map((item) => {
      const end = cur + (item.pct / total) * Math.PI * 2;
      const out = { ...item, start: cur, end };
      cur = end;
      return out;
    });
  }, [partners, foundationFeeUsdc]);

  return (
    <div className="ftd-viz3d-card" style={{ display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
      <div>
        <div className="ftd-viz3d-eyebrow">3D PRIVACY &amp; PAYOUT RINGS</div>
        <h3 className="ftd-viz3d-title">ε-DP Budget &amp; Partner Split</h3>
        <div className="ftd-viz3d-sub" style={{ marginBottom: "0.9em" }}>
          Hard mathematical privacy ceiling + automatic 96.5% / 3.5% USDC escrow split
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 14, alignItems: "center" }}>
        {/* Left Ring: DP Budget */}
        <div style={{ textAlign: "center" }}>
          <svg viewBox="0 0 168 148" role="img" aria-label="3D differential privacy budget gauge" style={{ margin: "0 auto", display: "block", width: "100%", maxWidth: 168, height: "auto" }}>
            <ellipse cx="84" cy="96" rx="60" ry="38" fill="rgba(0,0,0,0.42)" />
            {[14, 10, 6, 3].map((dy) => (
              <path
                key={`btrack-${dy}`}
                d={ringArcPath(84, 72, 58, 40, 36, 25, startA, startA + Math.PI * 2, dy)}
                fill="rgba(255,255,255,0.08)"
              />
            ))}
            {remainingFrac > 0 &&
              [14, 10, 6, 3].map((dy) => (
                <path key={`bext-${dy}`} d={ringArcPath(84, 72, 58, 40, 36, 25, startA, remEnd, dy)} fill={budgetColor.side} />
              ))}
            {remainingFrac > 0 && (
              <path d={ringArcPath(84, 72, 58, 40, 36, 25, startA, remEnd, 0)} fill={budgetColor.front} stroke="rgba(255,255,255,0.35)" strokeWidth="0.8" />
            )}
            <text x="84" y="70" textAnchor="middle" fontFamily="Plus Jakarta Sans, sans-serif" fontSize="18" fontWeight="600" fill="#FFFFFF">
              {dpEnabled ? remaining.toFixed(1) : `k≥${safeK}`}
            </text>
            <text x="84" y="84" textAnchor="middle" fontSize="8" fontWeight="700" fill={budgetColor.top}>
              {dpEnabled ? `OF ${safeMax.toFixed(1)} ε LEFT` : "K-ANON ONLY"}
            </text>
          </svg>
          <div style={{ fontSize: "0.78rem", fontWeight: 700, color: "#E2E8F0" }}>Differential Privacy</div>
        </div>

        {/* Right Ring: Partner Split */}
        <div style={{ textAlign: "center" }}>
          <svg viewBox="0 0 168 148" role="img" aria-label="3D partner USDC payout split ring" style={{ margin: "0 auto", display: "block", width: "100%", maxWidth: 168, height: "auto" }}>
            <ellipse cx="84" cy="96" rx="60" ry="38" fill="rgba(0,0,0,0.42)" />
            {payoutSlices.length === 0 &&
              [14, 10, 6, 3].map((dy) => (
                <path
                  key={`ptrack-${dy}`}
                  d={ringArcPath(84, 72, 58, 40, 36, 25, startA, startA + Math.PI * 2, dy)}
                  fill="rgba(255,255,255,0.08)"
                />
              ))}
            {[14, 10, 6, 3].map((dy) =>
              payoutSlices.map((s) => (
                <path key={`pext-${dy}-${s.key}`} d={ringArcPath(84, 72, 58, 40, 36, 25, s.start, s.end, dy)} fill={s.pal.side} />
              ))
            )}
            {payoutSlices.map((s) => (
              <path
                key={`ptop-${s.key}`}
                d={ringArcPath(84, 72, 58, 40, 36, 25, s.start, s.end, 0)}
                fill={s.pal.front}
                stroke="rgba(255,255,255,0.3)"
                strokeWidth="0.8"
              />
            ))}
            <text x="84" y="70" textAnchor="middle" fontFamily="Plus Jakarta Sans, sans-serif" fontSize="18" fontWeight="600" fill="#FFFFFF">
              {partners.length > 0 ? `${totalPartnerPct}%` : "—"}
            </text>
            <text x="84" y="84" textAnchor="middle" fontSize="8" fontWeight="700" fill="#FDE08B">
              {partners.length > 0 ? "PARTNERS USDC" : "RUN JOB FIRST"}
            </text>
          </svg>
          <div style={{ fontSize: "0.78rem", fontWeight: 700, color: "#E2E8F0" }}>Escrow Payout Split</div>
        </div>
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, justifyContent: "center", marginTop: "0.85em" }}>
        {payoutSlices.map((s) => (
          <span key={s.key} className="ftd-viz3d-chip">
            <span style={{ width: 8, height: 8, borderRadius: 2, background: s.pal.front }} />
            <span>{s.label}</span>
            <strong>${s.usdc.toFixed(2)}</strong>
          </span>
        ))}
      </div>
    </div>
  );
}

// ==================== 4. 3D COHORT K-ANONYMITY BAR CHART + LASER SHIELD PLANE ====================
export function CohortSuppression3DChart({
  segments,
  minCohortSize,
  dpEnabled,
  epsilonSpent,
}: {
  segments: CleanRoomSegmentLike[];
  minCohortSize: number;
  dpEnabled: boolean;
  epsilonSpent: number;
}) {
  const uid = useId().replace(/:/g, "");
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const safeK = Math.max(10, Math.round(finiteOr(minCohortSize, 10)));
  const svgW = 740;
  const svgH = 266;
  const padL = 56;
  const padR = 44;
  const padT = 36;
  const padB = 52;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;
  const baselineY = padT + plotH;
  const dx = 12;
  const dy = -9;

  const visibleSegments = segments.slice(0, 8);
  const hiddenCount = Math.max(0, segments.length - visibleSegments.length);
  const maxVal = Math.max(
    safeK * 1.35,
    ...visibleSegments.map((s) => (s.suppressed ? 0 : finiteOr(s.matchedCount, 0))),
    40
  );
  const kPlaneY = baselineY - Math.min(plotH - 22, Math.max(38, (safeK / maxVal) * (plotH - 14)));

  const barW = Math.min(44, Math.max(24, plotW / Math.max(1, visibleSegments.length * 1.85)));
  const items = visibleSegments.map((seg, idx) => {
    const step = plotW / Math.max(1, visibleSegments.length);
    const x = padL + step * idx + step / 2;
    const rawH = seg.suppressed
      ? Math.max(12, Math.min(baselineY - kPlaneY - 14, 22))
      : Math.max(14, (Math.max(0, finiteOr(seg.matchedCount, 0)) / maxVal) * (plotH - 14));
    const yTop = baselineY - rawH;
    const pal = seg.suppressed
      ? { top: "#64748B", front: "#334155", side: "#1E293B", glow: "rgba(244,63,94,0.4)" }
      : PALETTE_3D[idx % PALETTE_3D.length];
    return { seg, x, yTop, h: rawH, pal };
  });

  const active = hoveredIdx !== null ? items[hoveredIdx] : null;

  return (
    <div className="ftd-viz3d-card" style={{ marginTop: "1.1em" }}>
      <div className="ftd-row ftd-between" style={{ marginBottom: "0.75em", gap: "0.75em", flexWrap: "wrap" }}>
        <div>
          <div className="ftd-viz3d-eyebrow">3D ISOMETRIC COHORT SHIELD · K-ANONYMITY ENFORCED</div>
          <h3 className="ftd-viz3d-title">Matched Cohort Segments vs. k ≥ {safeK} Shield</h3>
          <div className="ftd-viz3d-sub">
            Bars above the red laser plane exit safely as aggregates; small cohorts below k={safeK} are locked automatically
            {hiddenCount > 0 ? ` (+${hiddenCount} additional cohorts)` : ""}
          </div>
        </div>
        <span className="ftd-dash-pill-dark gold" style={{ fontSize: "0.72rem" }}>
          {dpEnabled ? `Discrete Gaussian (zCDP) ε=${epsilonSpent}` : "k-Anonymity Shield"}
        </span>
      </div>

      {visibleSegments.length === 0 ? (
        <div style={{ padding: "2em", textAlign: "center", color: "rgba(203,213,225,0.75)", fontSize: "0.88rem" }}>
          Run a Clean-Room job or simulator above to render 3D cohort suppression bars.
        </div>
      ) : (
        <svg
          viewBox={`0 0 ${svgW} ${svgH}`}
          role="group"
          aria-label="3D cohort bar chart with k-anonymity threshold laser plane"
          style={{ width: "100%", height: "auto", display: "block" }}
        >
          <defs>
            <linearGradient id={`dcrKFloor-${uid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="rgba(124, 229, 218, 0.12)" />
              <stop offset="100%" stopColor="rgba(124, 229, 218, 0.02)" />
            </linearGradient>
            <linearGradient id={`dcrKLaser-${uid}`} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="rgba(244, 63, 94, 0.25)" />
              <stop offset="50%" stopColor="rgba(244, 63, 94, 0.12)" />
              <stop offset="100%" stopColor="rgba(251, 146, 60, 0.22)" />
            </linearGradient>
          </defs>

          {/* 3D Perspective Floor */}
          <polygon
            points={`${padL},${baselineY} ${padL + dx + 8},${baselineY + dy - 4} ${svgW - padR + dx},${baselineY + dy - 4} ${svgW - padR},${baselineY}`}
            fill={`url(#dcrKFloor-${uid})`}
            stroke="rgba(146, 186, 211, 0.2)"
          />

          {/* Y ticks */}
          {[0, 0.5, 1].map((frac) => {
            const y = baselineY - frac * (plotH - 14);
            return (
              <g key={frac}>
                <line
                  x1={padL + dx}
                  y1={y + dy}
                  x2={svgW - padR + dx}
                  y2={y + dy}
                  stroke="rgba(146, 186, 211, 0.12)"
                  strokeDasharray="4 6"
                />
                <text x={padL - 8} y={y + 4} textAnchor="end" fontSize="10" fill="rgba(182, 212, 230, 0.72)">
                  {Math.round(maxVal * frac)}
                </text>
              </g>
            );
          })}

          {/* 3D Cohort Prism Bars */}
          {items.map((item, idx) => {
            const isHot = hoveredIdx === idx;
            const lift = isHot ? -5 : 0;
            const labelShort = item.seg.segment.length > 13 ? `${item.seg.segment.slice(0, 12)}…` : item.seg.segment;
            return (
              <g
                key={`${idx}-${item.seg.segment}`}
                tabIndex={0}
                role="button"
                aria-label={
                  item.seg.suppressed
                    ? `Suppressed cohort below k=${safeK}`
                    : `${item.seg.segment}: ${item.seg.matchedCount?.toLocaleString() ?? 0} matched`
                }
                onMouseEnter={() => setHoveredIdx(idx)}
                onMouseLeave={() => setHoveredIdx(null)}
                onFocus={() => setHoveredIdx(idx)}
                onBlur={() => setHoveredIdx(null)}
                className="ftd-svg-focusable"
                style={{ cursor: "pointer", transition: "opacity 160ms ease" }}
                opacity={hoveredIdx === null || isHot ? 1 : 0.48}
              >
                <rect x={item.x - barW * 0.8} y={padT} width={barW * 1.6} height={plotH + 30} fill="transparent" />
                <ellipse cx={item.x + dx * 0.45} cy={baselineY + 2} rx={barW * 0.56} ry="4" fill="rgba(0,0,0,0.45)" />
                <g transform={`translate(0, ${lift})`}>
                  {isoPrism(item.x, baselineY, barW, item.h, dx, dy, item.pal, isHot ? "#FFFFFF" : "rgba(255,255,255,0.2)")}
                  <text
                    x={item.x + 2}
                    y={item.seg.suppressed ? Math.min(item.yTop - 6, baselineY - 4) : item.yTop - 13}
                    textAnchor="middle"
                    fontSize="9.2"
                    fontWeight="700"
                    fill={item.seg.suppressed ? "#FDA4AF" : item.pal.top}
                  >
                    {item.seg.suppressed ? "LOCKED" : item.seg.matchedCount?.toLocaleString()}
                  </text>
                </g>
                <text
                  x={item.x}
                  y={baselineY + 20}
                  textAnchor="middle"
                  fontSize="9.2"
                  fontWeight={isHot ? "700" : "500"}
                  fill={isHot ? "#FFFFFF" : "#CBD5E1"}
                >
                  {labelShort}
                </text>
                <text
                  x={item.x}
                  y={baselineY + 34}
                  textAnchor="middle"
                  fontSize="8.2"
                  fill={item.seg.suppressed ? "#FDA4AF" : "#86EFAC"}
                >
                  {item.seg.suppressed ? `< k=${minCohortSize}` : "SAFE"}
                </text>
              </g>
            );
          })}

          {/* Translucent 3D Horizontal k-Anonymity Laser Shield Plane */}
          <polygon
            points={`${padL},${kPlaneY} ${padL + dx},${kPlaneY + dy} ${svgW - padR + dx},${kPlaneY + dy} ${svgW - padR},${kPlaneY}`}
            fill={`url(#dcrKLaser-${uid})`}
            pointerEvents="none"
          />
          <line
            x1={padL}
            y1={kPlaneY}
            x2={svgW - padR}
            y2={kPlaneY}
            stroke="#F43F5E"
            strokeWidth="1.8"
            strokeDasharray="6 4"
            pointerEvents="none"
          />
          <rect
            x={svgW - padR - 112}
            y={kPlaneY - 19}
            width="110"
            height="17"
            rx="8.5"
            fill="rgba(127, 29, 29, 0.92)"
            stroke="#FDA4AF"
            strokeWidth="0.9"
            pointerEvents="none"
          />
          <text
            x={svgW - padR - 57}
            y={kPlaneY - 7}
            textAnchor="middle"
            fontSize="8.8"
            fontWeight="700"
            fill="#FECACA"
            pointerEvents="none"
          >
            k ≥ {minCohortSize} SHIELD
          </text>

          {/* Dynamic Hover Glass Tooltip */}
          {active && (() => {
            const tipW = 248;
            const tipH = 44;
            const tipX = Math.min(svgW - padR - tipW, Math.max(padL, active.x - tipW / 2));
            return (
              <g pointerEvents="none">
                <rect
                  x={tipX}
                  y={6}
                  width={tipW}
                  height={tipH}
                  rx="8"
                  fill="rgba(8, 22, 33, 0.95)"
                  stroke={active.seg.suppressed ? "#F43F5E" : active.pal.front}
                  strokeWidth="1.2"
                />
                <text x={tipX + 12} y={23} fontSize="10" fontWeight="700" fill={active.seg.suppressed ? "#FDA4AF" : "#7CE5DA"}>
                  {(() => {
                    const label = `${active.seg.segment.toUpperCase()} · ${active.seg.topic}`;
                    return label.length > 34 ? `${label.slice(0, 33)}…` : label;
                  })()}
                </text>
                <text x={tipX + 12} y={39} fontSize="11" fill="#FFFFFF">
                  {active.seg.suppressed
                    ? `Suppressed (k < ${minCohortSize} or complementary)`
                    : `${active.seg.matchedCount?.toLocaleString()} matched · ${active.seg.conversionRatePct ?? 0}% conv · ${active.seg.affinityIndex ?? 100}x`}
                </text>
              </g>
            );
          })()}
        </svg>
      )}
    </div>
  );
}
