import React from "react";

/** Exact FontAwesome-Light style 45x45 thin-line icons matching original fairtradedata.org */
export function FeatureIcon({ kind }: { kind: "shield" | "dlt" | "key" | "bars" }) {
  if (kind === "shield") {
    return (
      <svg className="ftd-feature-icon" viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M24 5.5L39 11.2V22.4C39 32.3 32.5 39.7 24 43C15.5 39.7 9 32.3 9 22.4V11.2L24 5.5Z" />
      </svg>
    );
  }
  if (kind === "dlt") {
    return (
      <svg className="ftd-feature-icon" viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M24 4.5L40.5 14V34L24 43.5L7.5 34V14L24 4.5Z" />
        <text x="24" y="27.5" textAnchor="middle" fill="currentColor" stroke="none" fontFamily="Source Sans 3, sans-serif" fontWeight="600" fontSize="11.5" letterSpacing="0.5">
          DLT
        </text>
      </svg>
    );
  }
  if (kind === "key") {
    return (
      <svg className="ftd-feature-icon" viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="30" cy="18" r="9.5" />
        <circle cx="32.5" cy="15.5" r="2" fill="currentColor" stroke="none" />
        <path d="M23 25L9 39V43H15V39H19V35H23L25.5 32.5" />
      </svg>
    );
  }
  return (
    <svg className="ftd-feature-icon" viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="8" y="25" width="7" height="16" rx="1.8" />
      <rect x="20.5" y="9" width="7" height="32" rx="1.8" />
      <rect x="33" y="17" width="7" height="24" rx="1.8" />
    </svg>
  );
}

/**
 * 4-Stage Horizontal End-to-End Flow Graphic (matching fairtradedata.org palette)
 * Explains: Website/App -> Privacy Firewall & DefraDB -> Consent Merkle Gate -> Solana O(1) Payouts
 */
export function ProtocolFlowDiagram({ dark = true }: { dark?: boolean }) {
  const cardFill = dark ? "#223440" : "#FFFFFF";
  const cardStroke = dark ? "rgba(146,186,211,0.45)" : "#D9D4C9";
  const heading = dark ? "#FFFFFF" : "#124E73";
  const sub = dark ? "rgba(255,255,255,0.78)" : "#2B4150";
  const accent = dark ? "#92BAD3" : "#325F7B";
  const pillFill = dark ? "rgba(146,186,211,0.16)" : "#F3EEE3";

  const steps = [
    {
      x: 12,
      badge: "STEP 1 • COLLECT",
      title: "Website / App",
      line1: "DNS TXT verified domain",
      line2: "1-tag <head> snippet",
      line3: "User chooses consent flags",
    },
    {
      x: 256,
      badge: "STEP 2 • SEGREGATE",
      title: "Source defradb.rs",
      line1: "Splits anon vs encrypted PII",
      line2: "Passwords/CVV hard-dropped",
      line3: "PII vault never replicated",
    },
    {
      x: 500,
      badge: "STEP 3 • VERIFY",
      title: "Consent Gate",
      line1: "Opt-in Merkle proof check",
      line2: "Time-bounded buyer grants",
      line3: "Auto-revoked on expiry",
    },
    {
      x: 744,
      badge: "STEP 4 • USDC PAYOUT",
      title: "Solana USDC Union",
      line1: "Buyer pays in USDC",
      line2: "O(1) u128 MultiSplitter",
      line3: "Claim USDC (SOL or ETH)",
    },
  ];

  return (
    <svg
      viewBox="0 0 980 212"
      role="img"
      aria-label="Fair Trade Data Protocol 4-stage flow: Website Snippet to Source Network DefraDB to Consent Gate to Solana Data Union Payouts"
      style={{ width: "100%", height: "auto", display: "block" }}
    >
      <defs>
        <marker id={dark ? "ftdArrowDark" : "ftdArrowLight"} markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
          <path d="M0,0 L8,4 L0,8 Z" fill={accent} />
        </marker>
      </defs>

      {steps.map((s, i) => (
        <g key={s.title}>
          <rect
            x={s.x}
            y="14"
            width="224"
            height="182"
            rx="6"
            fill={cardFill}
            stroke={cardStroke}
            strokeWidth="1.5"
          />
          <rect x={s.x + 14} y="28" width={s.badge.length > 18 ? 172 : 138} height="22" rx="11" fill={pillFill} />
          <text
            x={s.x + 24}
            y="43"
            fill={accent}
            fontFamily="Inter, Source Sans 3, sans-serif"
            fontSize="10.5"
            fontWeight="700"
            letterSpacing="0.5"
          >
            {s.badge}
          </text>
          <text
            x={s.x + 14}
            y="78"
            fill={heading}
            fontFamily="Plus Jakarta Sans, sans-serif"
            fontSize="19"
            fontWeight="500"
          >
            {s.title}
          </text>
          <text x={s.x + 14} y="108" fill={sub} fontFamily="Source Sans 3, sans-serif" fontSize="13">
            • {s.line1}
          </text>
          <text x={s.x + 14} y="132" fill={sub} fontFamily="Source Sans 3, sans-serif" fontSize="13">
            • {s.line2}
          </text>
          <text x={s.x + 14} y="156" fill={sub} fontFamily="Source Sans 3, sans-serif" fontSize="13">
            • {s.line3}
          </text>
          {i < steps.length - 1 && (
            <line
              x1={s.x + 226}
              y1="105"
              x2={s.x + 252}
              y2="105"
              stroke={accent}
              strokeWidth="2"
              markerEnd={`url(#${dark ? "ftdArrowDark" : "ftdArrowLight"})`}
            />
          )}
        </g>
      ))}
    </svg>
  );
}

/**
 * Layered Data Union Co-op Ecosystem Diagram (SVG)
 * Visualizes how everyday sites & apps pool anonymized signals into Solana O(1) Data Unions.
 */
export function DataUnionCoopDiagram() {
  return (
    <svg
      viewBox="0 0 960 360"
      role="img"
      aria-label="Fair Trade Data Union Cooperative Architecture"
      style={{ width: "100%", height: "auto", display: "block" }}
    >
      <defs>
        <marker id="coopArrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
          <path d="M0,0 L8,4 L0,8 Z" fill="#325F7B" />
        </marker>
      </defs>

      {/* Top Row: Data Producers (Apps & Websites) */}
      <text x="16" y="22" fill="#124E73" fontFamily="Source Sans 3, sans-serif" fontSize="12" fontWeight="600" letterSpacing="1">
        1. CONSENTED DATA PRODUCERS (WEBSITES, PUBLISHERS &amp; APPS)
      </text>
      {[
        { x: 16, title: "Client Websites", sub: "DNS TXT + <head> snippet" },
        { x: 252, title: "E-Commerce Stores", sub: "Privacy-safe shopping intent" },
        { x: 488, title: "Streamy Video & Ads", sub: "View receipts & ad choices" },
        { x: 724, title: "TTN / Comment Boards", sub: "Threads, votes & karma" },
      ].map((b) => (
        <g key={b.title}>
          <rect x={b.x} y="34" width="220" height="70" rx="5" fill="#FFFFFF" stroke="#D9D4C9" strokeWidth="1.5" />
          <text x={b.x + 14} y="62" fill="#124E73" fontFamily="Plus Jakarta Sans, sans-serif" fontSize="15.5" fontWeight="500">
            {b.title}
          </text>
          <text x={b.x + 14} y="85" fill="#2B4150" fontFamily="Source Sans 3, sans-serif" fontSize="12.5">
            {b.sub}
          </text>
          <line x1={b.x + 110} y1="104" x2={b.x + 110} y2="140" stroke="#325F7B" strokeWidth="1.8" markerEnd="url(#coopArrow)" />
        </g>
      ))}

      {/* Middle Band: Privacy Firewall + Source Network DefraDB */}
      <rect x="16" y="144" width="928" height="74" rx="6" fill="#2B4150" />
      <text x="36" y="174" fill="#FFFFFF" fontFamily="Plus Jakarta Sans, sans-serif" fontSize="18" fontWeight="500">
        FTDP Reference Node + Source Network defradb.rs (Apache-2.0 / MIT)
      </text>
      <text x="36" y="200" fill="#92BAD3" fontFamily="Source Sans 3, sans-serif" fontSize="13.5">
        Hard-blocks passwords/CVV/auth cookies  •  AES-256-GCM isolates PII locally  •  Pools only opted-in anonymized signals + Merkle proofs
      </text>

      {/* Arrows down to Solana Layer */}
      <line x1="250" y1="218" x2="250" y2="256" stroke="#325F7B" strokeWidth="2" markerEnd="url(#coopArrow)" />
      <line x1="710" y1="218" x2="710" y2="256" stroke="#325F7B" strokeWidth="2" markerEnd="url(#coopArrow)" />

      {/* Bottom Row: Solana MultiSplitter Data Unions + Buyers */}
      <rect x="16" y="260" width="452" height="86" rx="6" fill="#F3EEE3" stroke="#325F7B" strokeWidth="1.5" />
      <text x="34" y="288" fill="#124E73" fontFamily="Plus Jakarta Sans, sans-serif" fontSize="17" fontWeight="500">
        Solana O(1) MultiSplitter Data Unions (Live on Mainnet-Beta)
      </text>
      <text x="34" y="312" fill="#2B4150" fontFamily="Source Sans 3, sans-serif" fontSize="13">
        Admin USDC Union (u128 RPS) &amp; Transfer-Hook USDC Union
      </text>
      <text x="34" y="332" fill="#325F7B" fontFamily="Source Sans 3, sans-serif" fontSize="12.5" fontWeight="600">
        96.5% streams directly to contributors &amp; publishers • 3.5% FTDF public goods
      </text>

      <rect x="492" y="260" width="452" height="86" rx="6" fill="#FFFFFF" stroke="#D9D4C9" strokeWidth="1.5" />
      <text x="510" y="288" fill="#124E73" fontFamily="Plus Jakarta Sans, sans-serif" fontSize="17" fontWeight="500">
        Ethical Data Buyers (AI Labs, Advertisers, Agents)
      </text>
      <text x="510" y="312" fill="#2B4150" fontFamily="Source Sans 3, sans-serif" fontSize="13">
        License anonymized datasets or run privacy-safe Compute-to-Data jobs
      </text>
      <text x="510" y="332" fill="#325F7B" fontFamily="Source Sans 3, sans-serif" fontSize="12.5" fontWeight="600">
        Payments settle directly into the Data Union — zero middleman brokers
      </text>
    </svg>
  );
}

/**
 * Horizontal Protocol Roadmap Timeline Diagram (SVG)
 * Visualizes M1-M4 Live -> Gate 1-3 Mainnet Launch -> Phase 2 Decentralized Network Upgrades.
 */
export function RoadmapTimelineDiagram() {
  const nodes = [
    { x: 16, phase: "M1–M2", status: "LIVE", done: true, title: "Core + DefraDB", sub1: "Open-source CI green", sub2: "Zero-RAM SQL + DA" },
    { x: 204, phase: "M3", status: "E2E PASS", done: true, title: "Solana Devnet", sub1: "9 pre-audit fixes", sub2: "0 dust & 0 dilution" },
    { x: 392, phase: "M4–M4.9", status: "LIVE NOW", done: true, title: "Mainnet + ZK", sub1: "Solana USDC + x402", sub2: "Arweave DA + v3.13" },
    { x: 580, phase: "M5–M6", status: "NEXT", done: false, title: "MPC & Squads", sub1: "3+ party MPC + Audit", sub2: "Squads v4 + npm 1.0" },
    { x: 768, phase: "PHASE 2", status: "DECENTRALIZE", done: false, title: "Boundless + P2P", sub1: "Boundless ZK proofs", sub2: "P2P, Orbis & IPFS" },
  ];

  return (
    <svg
      viewBox="0 0 960 198"
      role="img"
      aria-label="Fair Trade Data Protocol Roadmap from Devnet E2E to Mainnet-Beta, MPC Ceremony, Boundless ZK Proving, and Full Decentralization"
      style={{ width: "100%", height: "auto", display: "block" }}
    >
      {/* Track line */}
      <line x1="90" y1="36" x2="870" y2="36" stroke="rgba(146,186,211,0.35)" strokeWidth="4" strokeLinecap="round" />
      <line x1="90" y1="36" x2="540" y2="36" stroke="#92BAD3" strokeWidth="4" strokeLinecap="round" />

      {nodes.map((n) => (
        <g key={n.phase}>
          <circle
            cx={n.x + 88}
            cy="36"
            r="11"
            fill={n.done ? "#92BAD3" : "#223440"}
            stroke="#92BAD3"
            strokeWidth="2.5"
          />
          {n.done && (
            <path
              d={`M${n.x + 83} 36 L${n.x + 87} 40 L${n.x + 94} 32`}
              fill="none"
              stroke="#124E73"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}
          <rect
            x={n.x}
            y="60"
            width="176"
            height="122"
            rx="6"
            fill={n.done ? "#223440" : "rgba(34,52,64,0.62)"}
            stroke={n.done ? "#92BAD3" : "rgba(146,186,211,0.35)"}
            strokeWidth="1.5"
          />
          <text x={n.x + 12} y="82" fill="#92BAD3" fontFamily="Source Sans 3, sans-serif" fontSize="10.5" fontWeight="600" letterSpacing="0.5">
            {n.phase} • {n.status}
          </text>
          <text x={n.x + 12} y="108" fill="#FFFFFF" fontFamily="Plus Jakarta Sans, sans-serif" fontSize="16" fontWeight="500">
            {n.title}
          </text>
          <text x={n.x + 12} y="134" fill="rgba(255,255,255,0.82)" fontFamily="Source Sans 3, sans-serif" fontSize="12.2">
            • {n.sub1}
          </text>
          <text x={n.x + 12} y="156" fill="rgba(255,255,255,0.82)" fontFamily="Source Sans 3, sans-serif" fontSize="12.2">
            • {n.sub2}
          </text>
        </g>
      ))}
    </svg>
  );
}

/**
 * Interactive 6-Stage B2B Publisher -> Data Union -> Panorama Protocol Advertiser SVG Diagram
 * Highlights the active stage (0..5) as visitors step through the B2B Fair Trade Data journey.
 */
export function UserJourneyDiagram({
  activeStep,
  onSelectStep,
}: {
  activeStep: number;
  onSelectStep?: (idx: number) => void;
}) {
  const nodes = [
    { x: 14, num: "1", title: "Sign Up", sub: "Create deployment" },
    { x: 172, num: "2", title: "DNS & Tag", sub: "TXT + <head> tag" },
    { x: 330, num: "3", title: "Stream Data", sub: "PII-free signals" },
    { x: 488, num: "4", title: "Panorama Ads", sub: "Behavioral target" },
    { x: 646, num: "5", title: "O(1) Payout", sub: "Publisher split" },
    { x: 804, num: "6", title: "Scale", sub: "Audit & control" },
  ];

  const progressX = 85 + activeStep * 158;

  return (
    <svg
      viewBox="0 0 960 166"
      role="img"
      aria-label="B2B Fair Trade Data User Journey from Website Signup and DNS TXT Snippet to Privacy-Safe Panorama Protocol Ad Targeting and Solana O(1) Payouts"
      style={{ width: "100%", height: "auto", display: "block" }}
    >
      {/* Background & Active Progress Line */}
      <line x1="85" y1="34" x2="875" y2="34" stroke="rgba(146,186,211,0.3)" strokeWidth="4" strokeLinecap="round" />
      <line x1="85" y1="34" x2={progressX} y2="34" stroke="#92BAD3" strokeWidth="4" strokeLinecap="round" />

      {nodes.map((n, idx) => {
        const isDone = idx < activeStep;
        const isActive = idx === activeStep;
        return (
          <g
            key={n.num}
            role={onSelectStep ? "button" : undefined}
            tabIndex={onSelectStep ? 0 : undefined}
            aria-label={`Step ${n.num}: ${n.title}`}
            onClick={() => onSelectStep?.(idx)}
            onKeyDown={(e) => {
              if (onSelectStep && (e.key === "Enter" || e.key === " ")) {
                e.preventDefault();
                onSelectStep(idx);
              }
            }}
            style={{ cursor: onSelectStep ? "pointer" : "default", outline: "none" }}
          >
            <circle
              cx={n.x + 71}
              cy="34"
              r={isActive ? 15 : 12}
              fill={isActive ? "#FFFFFF" : isDone ? "#92BAD3" : "#223440"}
              stroke="#92BAD3"
              strokeWidth={isActive ? 3 : 2}
            />
            <text
              x={n.x + 71}
              y="38.5"
              textAnchor="middle"
              fill={isActive || isDone ? "#124E73" : "#FFFFFF"}
              fontFamily="Source Sans 3, sans-serif"
              fontSize="12.5"
              fontWeight="700"
            >
              {isDone ? "✓" : n.num}
            </text>

            <rect
              x={n.x}
              y="60"
              width="142"
              height="92"
              rx="6"
              fill={isActive ? "#FFFFFF" : isDone ? "#223440" : "rgba(34,52,64,0.58)"}
              stroke={isActive ? "#92BAD3" : isDone ? "rgba(146,186,211,0.65)" : "rgba(146,186,211,0.28)"}
              strokeWidth={isActive ? 2.2 : 1.3}
            />
            <text
              x={n.x + 71}
              y="84"
              textAnchor="middle"
              fill={isActive ? "#325F7B" : "#92BAD3"}
              fontFamily="Source Sans 3, sans-serif"
              fontSize="10.5"
              fontWeight="600"
              letterSpacing="0.5"
            >
              STEP {n.num}
            </text>
            <text
              x={n.x + 71}
              y="110"
              textAnchor="middle"
              fill={isActive ? "#124E73" : "#FFFFFF"}
              fontFamily="Plus Jakarta Sans, sans-serif"
              fontSize="16"
              fontWeight="500"
            >
              {n.title}
            </text>
            <text
              x={n.x + 71}
              y="133"
              textAnchor="middle"
              fill={isActive ? "#2B4150" : "rgba(255,255,255,0.78)"}
              fontFamily="Source Sans 3, sans-serif"
              fontSize="12"
            >
              {n.sub}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
