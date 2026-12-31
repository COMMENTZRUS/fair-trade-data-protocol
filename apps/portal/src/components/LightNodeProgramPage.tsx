import React from "react";
import { GITHUB_URL, LIVE_ZK_VALIDIUM_PROOFS } from "../lib/constants";
import { LightNodeGuideBar } from "./LightNodeGuideBar";

interface LightNodeProgramPageProps {
  onOpenOnboard: () => void;
  onSelectRoadmap: () => void;
}

const ACCENTS = {
  navy: "#0f293b",
  teal: "#0f766e",
  aqua: "#14b8a6",
  gold: "#e49c30",
  blue: "#1d4ed8",
  red: "#c2410c",
  slate: "#334155",
  muted: "#475569",
  line: "#cbd5e1",
  surface: "#f8fafc",
};

const TOP_STRIPE_COLORS = ["#0f293b", "#14b8a6", "#e49c30", "#c2410c", "#1d4ed8"];

const SECTIONS = [
  { num: "01", id: "lnp-firewall", color: "#0f766e", title: "Client-Side Privacy Firewall" },
  { num: "02", id: "lnp-unions", color: "#e49c30", title: "Data Unions & MultiSplitter" },
  { num: "03", id: "lnp-zk", color: "#1d4ed8", title: "ZK Proofs & Dual Anchors" },
  { num: "04", id: "lnp-nodes", color: "#c2410c", title: "Browser Light Nodes" },
  { num: "05", id: "lnp-map", color: "#0f293b", title: "System Map & Trust Model" },
];

function scrollToSection(id: string) {
  if (typeof document === "undefined") return;
  const el = document.getElementById(id);
  if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
}

function HeroVisualSvg() {
  return (
    <svg
      viewBox="0 0 920 300"
      role="img"
      aria-label="A private local vault sends only anonymous zero-PII tiles through a cryptographic proof crystal to independent browser light nodes."
      style={{ width: "100%", height: "auto", display: "block" }}
    >
      <defs>
        <linearGradient id="lnpStreamGrad" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#0f766e" stopOpacity="0.2" />
          <stop offset="50%" stopColor="#14b8a6" stopOpacity="0.55" />
          <stop offset="100%" stopColor="#1d4ed8" stopOpacity="0.2" />
        </linearGradient>
        <linearGradient id="lnpCrystalGrad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#99f6e4" />
          <stop offset="50%" stopColor="#2dd4bf" />
          <stop offset="100%" stopColor="#0f766e" />
        </linearGradient>
      </defs>
      <rect x="0" y="0" width="920" height="300" rx="14" fill="#f8fafc" stroke="#e2e8f0" />

      {/* Subtle grid */}
      <g stroke="#e2e8f0" strokeWidth="1" opacity="0.6">
        <line x1="0" y1="75" x2="920" y2="75" />
        <line x1="0" y1="150" x2="920" y2="150" />
        <line x1="0" y1="225" x2="920" y2="225" />
      </g>

      {/* Anonymous tile ribbon from vault to crystal */}
      <path
        d="M 285 110 C 350 38, 435 55, 495 142"
        fill="none"
        stroke="url(#lnpStreamGrad)"
        strokeWidth="36"
        strokeLinecap="round"
      />
      <g fill="#5eead4" stroke="#0f766e" strokeWidth="1.2">
        <rect x="305" y="74" width="16" height="16" rx="3" transform="rotate(-12 313 82)" />
        <rect x="342" y="54" width="16" height="16" rx="3" transform="rotate(6 350 62)" />
        <rect x="382" y="52" width="16" height="16" rx="3" transform="rotate(14 390 60)" />
        <rect x="422" y="66" width="16" height="16" rx="3" transform="rotate(24 430 74)" />
        <rect x="456" y="92" width="16" height="16" rx="3" transform="rotate(32 464 100)" />
      </g>
      <g fill="#fde68a" stroke="#b45309" strokeWidth="1.2">
        <circle cx="332" cy="96" r="5.5" />
        <circle cx="408" cy="84" r="5.5" />
        <circle cx="472" cy="126" r="5.5" />
      </g>

      {/* User laptop */}
      <g transform="translate(55,148)">
        <rect x="0" y="0" width="96" height="62" rx="6" fill="#1e293b" />
        <rect x="7" y="7" width="82" height="48" rx="3" fill="#e0f2fe" />
        <line x1="18" y1="22" x2="72" y2="22" stroke="#0f766e" strokeWidth="4" strokeLinecap="round" />
        <line x1="18" y1="34" x2="58" y2="34" stroke="#64748b" strokeWidth="3" strokeLinecap="round" />
        <line x1="18" y1="44" x2="44" y2="44" stroke="#94a3b8" strokeWidth="3" strokeLinecap="round" />
        <polygon points="-10,62 106,62 118,76 -22,76" fill="#475569" />
        <text x="48" y="102" textAnchor="middle" fill="#0f293b" fontSize="12" fontWeight="700">
          Your Browser
        </text>
      </g>

      {/* Connector from laptop to vault */}
      <line x1="168" y1="184" x2="196" y2="184" stroke="#0f293b" strokeWidth="2.5" strokeDasharray="4 4" />

      {/* Local encrypted safe */}
      <g transform="translate(198,84)">
        <rect x="0" y="0" width="118" height="148" rx="12" fill="#334155" stroke="#0f293b" strokeWidth="2.5" />
        <rect x="12" y="14" width="94" height="120" rx="8" fill="#475569" stroke="#64748b" strokeWidth="1.5" />
        {/* Dial + gold key */}
        <circle cx="48" cy="60" r="19" fill="#1e293b" stroke="#94a3b8" strokeWidth="2" />
        <circle cx="48" cy="60" r="7" fill="#cbd5e1" />
        <rect x="76" y="42" width="18" height="18" rx="3" fill="#fef3c7" stroke="#e49c30" strokeWidth="1.5" />
        <circle cx="85" cy="49" r="3" fill="#b45309" />
        {/* Locked PII badges */}
        <rect x="28" y="92" width="62" height="24" rx="4" fill="#1e293b" />
        <text x="59" y="108" textAnchor="middle" fill="#fde09b" fontSize="10" fontWeight="700">
          PII LOCKED
        </text>
        <text x="59" y="170" textAnchor="middle" fill="#0f293b" fontSize="12" fontWeight="700">
          Local Encrypted Safe
        </text>
      </g>

      {/* Central Groth16 Crystal */}
      <g transform="translate(495,150)">
        <circle cx="0" cy="0" r="64" fill="#ccfbf1" opacity="0.5" />
        <polygon points="0,-60 44,-8 0,60 -44,-8" fill="url(#lnpCrystalGrad)" stroke="#0f766e" strokeWidth="2.2" />
        <polygon points="0,-60 18,-8 0,60 -18,-8" fill="#ffffff" opacity="0.35" />
        <line x1="-44" y1="-8" x2="44" y2="-8" stroke="#0f766e" strokeWidth="1.4" opacity="0.7" />
        <text x="0" y="84" textAnchor="middle" fill="#0f293b" fontSize="12" fontWeight="700">
          196B Groth16 Proof
        </text>
        <text x="0" y="100" textAnchor="middle" fill="#475569" fontSize="10.5" fontFamily="monospace">
          piiFields: 0
        </text>
      </g>

      {/* Verification rays to independent browser light nodes */}
      <g stroke="#0f766e" strokeWidth="2" strokeDasharray="6 5">
        <line x1="546" y1="122" x2="672" y2="66" />
        <line x1="550" y1="150" x2="672" y2="150" />
        <line x1="546" y1="178" x2="672" y2="232" />
      </g>

      {/* 3 Independent browser light nodes */}
      {[
        { y: 34, label: "Browser Node #1", sub: "Chrome / Brave" },
        { y: 118, label: "Browser Node #2", sub: "Firefox Desktop" },
        { y: 202, label: "Browser Node #3", sub: "Firefox Android" },
      ].map((n) => (
        <g key={n.label} transform={`translate(674,${n.y})`}>
          <rect x="0" y="0" width="194" height="64" rx="10" fill="#ffffff" stroke="#0f766e" strokeWidth="2" />
          <circle cx="30" cy="32" r="16" fill="#ccfbf1" stroke="#0f766e" strokeWidth="1.8" />
          <path
            d="M23 32 L28 37 L38 26"
            fill="none"
            stroke="#0f766e"
            strokeWidth="2.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <text x="58" y="29" fill="#0f293b" fontSize="12.5" fontWeight="700">
            {n.label}
          </text>
          <text x="58" y="46" fill="#475569" fontSize="11">
            {n.sub} · Verified
          </text>
        </g>
      ))}
    </svg>
  );
}

function FirewallSvg() {
  return (
    <svg
      viewBox="0 0 920 250"
      role="img"
      aria-label="Sensitive envelopes, keys, and payment cards rebound into the local encrypted safe while zero-PII geometric tiles pass through the privacy firewall."
      style={{ width: "100%", height: "auto", display: "block" }}
    >
      <rect x="0" y="0" width="920" height="250" rx="14" fill="#f8fafc" stroke="#e2e8f0" />

      {/* Left: user activity */}
      <g transform="translate(36,70)">
        <rect x="0" y="0" width="128" height="90" rx="10" fill="#1e293b" />
        <rect x="10" y="10" width="108" height="64" rx="4" fill="#e0f2fe" />
        <text x="64" y="46" textAnchor="middle" fill="#0f293b" fontSize="12" fontWeight="700">
          Raw Page Events
        </text>
        <text x="64" y="114" textAnchor="middle" fill="#475569" fontSize="11">
          Inside your browser
        </text>
      </g>

      {/* Incoming mixed items */}
      <g>
        {/* Sensitive cards/envelopes bouncing down into safe */}
        <path
          d="M 180 96 C 280 90, 390 100, 415 112 C 365 130, 315 148, 302 162"
          fill="none"
          stroke="#c2410c"
          strokeWidth="2.5"
          strokeDasharray="6 4"
        />
        <rect x="230" y="64" width="38" height="26" rx="4" fill="#fee2e2" stroke="#c2410c" strokeWidth="1.6" />
        <path d="M230 66 L249 80 L268 66" fill="none" stroke="#c2410c" strokeWidth="1.5" />
        <rect x="292" y="54" width="42" height="26" rx="4" fill="#fef3c7" stroke="#b45309" strokeWidth="1.6" />
        <line x1="292" y1="63" x2="334" y2="63" stroke="#b45309" strokeWidth="4" />
        <rect x="356" y="72" width="34" height="24" rx="4" fill="#dbeafe" stroke="#1d4ed8" strokeWidth="1.6" />
        <text x="373" y="88" textAnchor="middle" fill="#1d4ed8" fontSize="9.5" fontWeight="700">
          KEY
        </text>
      </g>

      {/* Rebound chute to Local Safe */}
      <g transform="translate(230,158)">
        <rect x="0" y="0" width="144" height="66" rx="10" fill="#334155" stroke="#0f293b" strokeWidth="2" />
        <circle cx="34" cy="33" r="16" fill="#475569" stroke="#cbd5e1" strokeWidth="2" />
        <text x="90" y="29" textAnchor="middle" fill="#fde09b" fontSize="11.5" fontWeight="700">
          FtdpPiiVault
        </text>
        <text x="90" y="45" textAnchor="middle" fill="#e2e8f0" fontSize="10">
          AES-256-GCM · Local
        </text>
      </g>

      {/* Translucent Privacy Firewall Shield Wall */}
      <g transform="translate(446,24)">
        <rect x="0" y="0" width="32" height="202" rx="8" fill="#14b8a6" fillOpacity="0.24" stroke="#0f766e" strokeWidth="2.4" />
        <line x1="16" y1="12" x2="16" y2="190" stroke="#0f766e" strokeWidth="1.4" strokeDasharray="5 5" />
        <text
          x="16"
          y="-6"
          textAnchor="middle"
          fill="#0f766e"
          fontSize="10.5"
          fontWeight="700"
          fontFamily="monospace"
        >
          FIREWALL
        </text>
      </g>

      {/* Clean zero-PII tiles crossing through */}
      <g stroke="#0f766e" strokeWidth="2" fill="none">
        <line x1="488" y1="90" x2="640" y2="90" />
        <line x1="488" y1="128" x2="640" y2="128" />
        <line x1="488" y1="166" x2="640" y2="166" />
      </g>
      <g fill="#5eead4" stroke="#0f766e" strokeWidth="1.5">
        <rect x="526" y="79" width="22" height="22" rx="4" />
        <polygon points="578,116 592,128 578,140 564,128" />
        <rect x="546" y="155" width="22" height="22" rx="11" />
      </g>

      {/* Output box */}
      <g transform="translate(650,62)">
        <rect x="0" y="0" width="228" height="126" rx="12" fill="#ffffff" stroke="#0f766e" strokeWidth="2" />
        <text x="114" y="34" textAnchor="middle" fill="#0f766e" fontSize="11" fontWeight="700" fontFamily="monospace">
          ZERO-PII STREAM
        </text>
        <text x="114" y="58" textAnchor="middle" fill="#0f293b" fontSize="14" fontWeight="700">
          Coarse Topic Buckets
        </text>
        <text x="114" y="80" textAnchor="middle" fill="#475569" fontSize="11.5">
          Optional Edge LDP (edge-ldp-krr)
        </text>
        <rect x="54" y="94" width="120" height="22" rx="4" fill="#ccfbf1" />
        <text x="114" y="109" textAnchor="middle" fill="#0f293b" fontSize="11" fontWeight="700" fontFamily="monospace">
          piiFields: 0
        </text>
      </g>
    </svg>
  );
}

function MultiSplitterSvg() {
  return (
    <svg
      viewBox="0 0 920 246"
      role="img"
      aria-label="Independent websites stream anonymous tiles into a cooperative Data Union and O(1) MultiSplitter that returns 96.5% of AI licensing USDC to websites and 3.5% to FTDF."
      style={{ width: "100%", height: "auto", display: "block" }}
    >
      <rect x="0" y="0" width="920" height="246" rx="14" fill="#f8fafc" stroke="#e2e8f0" />

      {/* 3 Independent publishers */}
      {[
        { y: 26, name: "News & Blogs" },
        { y: 92, name: "E-Commerce" },
        { y: 158, name: "Creator Apps" },
      ].map((p) => (
        <g key={p.name} transform={`translate(34,${p.y})`}>
          <rect x="0" y="0" width="156" height="52" rx="10" fill="#ffffff" stroke="#0f766e" strokeWidth="1.8" />
          <text x="78" y="25" textAnchor="middle" fill="#0f293b" fontSize="12.5" fontWeight="700">
            {p.name}
          </text>
          <text x="78" y="41" textAnchor="middle" fill="#0f766e" fontSize="10.5" fontFamily="monospace">
            96.5% USDC back
          </text>
        </g>
      ))}

      {/* Inbound teal pipes (anonymous trends) */}
      <g fill="none" stroke="#14b8a6" strokeWidth="4">
        <path d="M 192 48 C 260 48, 280 96, 360 112" />
        <path d="M 192 114 L 360 118" />
        <path d="M 192 180 C 260 180, 280 140, 360 124" />
      </g>
      {/* Outbound gold payout pipes */}
      <g fill="none" stroke="#e49c30" strokeWidth="3.5" strokeDasharray="6 4">
        <path d="M 360 134 C 280 148, 260 62, 192 62" />
        <path d="M 360 136 L 192 126" />
        <path d="M 360 140 C 280 162, 260 194, 192 194" />
      </g>

      {/* Center O(1) MultiSplitter */}
      <g transform="translate(362,56)">
        <rect x="0" y="0" width="210" height="134" rx="14" fill="#0f293b" />
        <text x="105" y="34" textAnchor="middle" fill="#99f6e4" fontSize="10.5" fontWeight="700" fontFamily="monospace">
          O(1) MULTISPLITTER
        </text>
        <text x="105" y="60" textAnchor="middle" fill="#ffffff" fontSize="16" fontWeight="700">
          Data Union Vault
        </text>
        <rect x="26" y="76" width="158" height="14" rx="7" fill="#1e3a4c" />
        <rect x="26" y="76" width="149" height="14" rx="7" fill="#14b8a6" />
        <rect x="175" y="76" width="9" height="14" rx="4" fill="#e49c30" />
        <text x="105" y="112" textAnchor="middle" fill="#fde09b" fontSize="11.5" fontWeight="700">
          96.5% Sites · 3.5% FTDF
        </text>
      </g>

      {/* AI / Buyer USDC payment pipe */}
      <path d="M 692 122 L 576 122" fill="none" stroke="#1d4ed8" strokeWidth="5" />
      <polygon points="576,122 590,114 590,130" fill="#1d4ed8" />
      <text x="634" y="108" textAnchor="middle" fill="#1d4ed8" fontSize="10.5" fontWeight="700" fontFamily="monospace">
        x402 USDC
      </text>

      {/* AI & Enterprise Buyers */}
      <g transform="translate(696,62)">
        <rect x="0" y="0" width="188" height="122" rx="12" fill="#1e293b" stroke="#1d4ed8" strokeWidth="2" />
        <text x="94" y="34" textAnchor="middle" fill="#93c5fd" fontSize="10.5" fontWeight="700" fontFamily="monospace">
          BUYERS &amp; AGENTS
        </text>
        <text x="94" y="60" textAnchor="middle" fill="#ffffff" fontSize="14.5" fontWeight="700">
          AI, Ads &amp; Warehouses
        </text>
        <text x="94" y="84" textAnchor="middle" fill="#cbd5e1" fontSize="11">
          MCP · REST · Snowflake
        </text>
        <text x="94" y="102" textAnchor="middle" fill="#99f6e4" fontSize="10.5" fontFamily="monospace">
          zero raw PII licensed
        </text>
      </g>
    </svg>
  );
}

function ZkAnchorSvg() {
  return (
    <svg
      viewBox="0 0 920 240"
      role="img"
      aria-label="Epoch Merkle commitments compress into a 196-byte Groth16 proof stamped on Solana and permanently archived on Arweave."
      style={{ width: "100%", height: "auto", display: "block" }}
    >
      <rect x="0" y="0" width="920" height="240" rx="14" fill="#f8fafc" stroke="#e2e8f0" />

      {/* Left: Merkle tree leaves */}
      <g transform="translate(42,36)">
        {[0, 1, 2, 3].map((i) => (
          <g key={i}>
            <circle cx="24" cy={20 + i * 44} r="10" fill="#dbeafe" stroke="#1d4ed8" strokeWidth="1.8" />
            <line x1="34" y1={20 + i * 44} x2="108" y2={i < 2 ? 42 : 130} stroke="#1d4ed8" strokeWidth="1.8" />
          </g>
        ))}
        <rect x="108" y="28" width="44" height="28" rx="6" fill="#1d4ed8" />
        <rect x="108" y="116" width="44" height="28" rx="6" fill="#1d4ed8" />
        <line x1="152" y1="42" x2="210" y2="86" stroke="#1d4ed8" strokeWidth="2" />
        <line x1="152" y1="130" x2="210" y2="86" stroke="#1d4ed8" strokeWidth="2" />
        <text x="86" y="190" textAnchor="middle" fill="#0f293b" fontSize="11.5" fontWeight="700">
          Consent Merkle Roots
        </text>
      </g>

      {/* Prover box */}
      <g transform="translate(258,64)">
        <rect x="0" y="0" width="166" height="114" rx="12" fill="#0f293b" stroke="#1d4ed8" strokeWidth="2" />
        <text x="83" y="34" textAnchor="middle" fill="#93c5fd" fontSize="10.5" fontWeight="700" fontFamily="monospace">
          R1CS + RISC ZERO
        </text>
        <text x="83" y="60" textAnchor="middle" fill="#ffffff" fontSize="14.5" fontWeight="700">
          Groth16 Prover
        </text>
        <text x="83" y="84" textAnchor="middle" fill="#99f6e4" fontSize="11" fontFamily="monospace">
          piiFields == 0
        </text>
      </g>

      <line x1="426" y1="120" x2="478" y2="120" stroke="#0f766e" strokeWidth="2.5" />

      {/* 196B crystal */}
      <g transform="translate(514,120)">
        <polygon points="0,-48 34,-6 0,48 -34,-6" fill="#5eead4" stroke="#0f766e" strokeWidth="2.2" />
        <text x="0" y="72" textAnchor="middle" fill="#0f293b" fontSize="11.5" fontWeight="700">
          196B Proof
        </text>
      </g>

      {/* Dual arrows */}
      <g stroke="#334155" strokeWidth="2" strokeDasharray="5 4">
        <line x1="552" y1="100" x2="646" y2="68" />
        <line x1="552" y1="140" x2="646" y2="172" />
      </g>

      {/* Solana anchor */}
      <g transform="translate(650,28)">
        <rect x="0" y="0" width="228" height="76" rx="10" fill="#eef2ff" stroke="#1d4ed8" strokeWidth="2" />
        <text x="114" y="28" textAnchor="middle" fill="#1d4ed8" fontSize="10.5" fontWeight="700" fontFamily="monospace">
          SOLANA MAINNET-BETA
        </text>
        <text x="114" y="52" textAnchor="middle" fill="#0f293b" fontSize="13.5" fontWeight="700">
          SPL Memo + L1 Force-Revoke
        </text>
      </g>

      {/* Arweave permanent receipt */}
      <g transform="translate(650,136)">
        <rect x="0" y="0" width="228" height="76" rx="10" fill="#fff7ed" stroke="#c2410c" strokeWidth="2" />
        <text x="114" y="28" textAnchor="middle" fill="#c2410c" fontSize="10.5" fontWeight="700" fontFamily="monospace">
          ARWEAVE PERMANENT DA
        </text>
        <text x="114" y="52" textAnchor="middle" fill="#0f293b" fontSize="13.5" fontWeight="700">
          &lt;100 KB Receipt ($0.00 Turbo)
        </text>
      </g>
    </svg>
  );
}

function LightNodesTriangulationSvg() {
  return (
    <svg
      viewBox="0 0 920 220"
      role="img"
      aria-label="Everyday browsers verify the Groth16 proof crystal and cross-check two independent Solana RPC beacons."
      style={{ width: "100%", height: "auto", display: "block" }}
    >
      <rect x="0" y="0" width="920" height="220" rx="14" fill="#f8fafc" stroke="#e2e8f0" />

      {/* Left RPC beacon */}
      <g transform="translate(48,34)">
        <rect x="0" y="0" width="166" height="60" rx="10" fill="#eef2ff" stroke="#1d4ed8" strokeWidth="1.8" />
        <text x="83" y="26" textAnchor="middle" fill="#1d4ed8" fontSize="10.5" fontWeight="700" fontFamily="monospace">
          RPC BEACON 1
        </text>
        <text x="83" y="45" textAnchor="middle" fill="#0f293b" fontSize="11.5" fontWeight="700">
          api.mainnet-beta.solana
        </text>
      </g>

      {/* Center Groth16 Crystal */}
      <g transform="translate(460,64)">
        <polygon points="0,-38 28,-4 0,38 -28,-4" fill="#5eead4" stroke="#0f766e" strokeWidth="2.2" />
        <text x="0" y="54" textAnchor="middle" fill="#0f293b" fontSize="10.5" fontWeight="700" fontFamily="monospace">
          pinnedTrustAnchor.js
        </text>
      </g>

      {/* Right RPC beacon */}
      <g transform="translate(706,34)">
        <rect x="0" y="0" width="166" height="60" rx="10" fill="#eef2ff" stroke="#1d4ed8" strokeWidth="1.8" />
        <text x="83" y="26" textAnchor="middle" fill="#1d4ed8" fontSize="10.5" fontWeight="700" fontFamily="monospace">
          RPC BEACON 2
        </text>
        <text x="83" y="45" textAnchor="middle" fill="#0f293b" fontSize="11.5" fontWeight="700">
          api.tatum.io Solana
        </text>
      </g>

      {/* Rays down to 5 browsers */}
      {[120, 290, 460, 630, 800].map((x, idx) => (
        <g key={x}>
          <line x1="131" y1="94" x2={x} y2="148" stroke="#1d4ed8" strokeWidth="1.2" opacity="0.35" strokeDasharray="4 4" />
          <line x1="460" y1="104" x2={x} y2="148" stroke="#0f766e" strokeWidth="1.5" opacity="0.6" />
          <line x1="789" y1="94" x2={x} y2="148" stroke="#1d4ed8" strokeWidth="1.2" opacity="0.35" strokeDasharray="4 4" />
          <rect x={x - 62} y="148" width="124" height="46" rx="8" fill="#ffffff" stroke="#0f766e" strokeWidth="1.8" />
          <circle cx={x - 42} cy="171" r="10" fill="#ccfbf1" />
          <path d={`M${x - 47} 171 L${x - 43} 175 L${x - 36} 167`} fill="none" stroke="#0f766e" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          <text x={x + 8} y="168" textAnchor="middle" fill="#0f293b" fontSize="11" fontWeight="700">
            Light Node {idx + 1}
          </text>
          <text x={x + 8} y="182" textAnchor="middle" fill="#475569" fontSize="9.5">
            1-of-N audit
          </text>
        </g>
      ))}
    </svg>
  );
}

export function LightNodeProgramPage({
  onOpenOnboard,
  onSelectRoadmap,
}: LightNodeProgramPageProps) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "2.4rem" }}>
      {/* ==================== PAGE 1: HERO & MENTAL MODEL ==================== */}
      <section
        style={{
          background: "#ffffff",
          border: `1px solid ${ACCENTS.line}`,
          borderRadius: 16,
          overflow: "hidden",
          boxShadow: "0 14px 36px -24px rgba(15, 41, 59, 0.35)",
        }}
      >
        <div style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", height: 6 }} aria-hidden="true">
          {TOP_STRIPE_COLORS.map((c) => (
            <div key={c} style={{ background: c }} />
          ))}
        </div>

        <div style={{ padding: "1.6rem 1.8rem 1.8rem" }}>
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "space-between",
              gap: "0.5rem 1rem",
              paddingBottom: "0.85rem",
              marginBottom: "1.1rem",
              borderBottom: `1px solid ${ACCENTS.line}`,
              fontFamily: "var(--v2-mono)",
              fontSize: "0.75rem",
              fontWeight: 700,
              letterSpacing: "0.06em",
              color: ACCENTS.navy,
            }}
          >
            <span>■ FAIR TRADE DATA PROTOCOL · VISUAL EXPLAINER</span>
            <span>LIVING HISTORY V3.14 · MIT / APACHE-2.0</span>
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
              gap: "1.5rem",
              alignItems: "start",
              marginBottom: "1.4rem",
            }}
          >
            <div>
              <div
                style={{
                  fontFamily: "var(--v2-mono)",
                  fontSize: "0.76rem",
                  fontWeight: 700,
                  letterSpacing: "0.1em",
                  color: ACCENTS.red,
                  marginBottom: "0.45rem",
                }}
              >
                ILLUSTRATED PROTOCOL GUIDE · LIGHT NODE PROGRAM
              </div>
              <h1
                className="ftd-section-title"
                style={{
                  margin: "0 0 0.45rem",
                  lineHeight: 1.08,
                  fontSize: "clamp(2rem, 3.8vw, 2.9rem)",
                  color: ACCENTS.navy,
                }}
              >
                How Light Nodes &amp;{" "}
                <span style={{ color: ACCENTS.teal }}>Data Unions</span> Work
              </h1>
              <p style={{ margin: 0, fontSize: "1.05rem", color: ACCENTS.muted, maxWidth: 560, lineHeight: 1.55 }}>
                A clear visual walkthrough of client-side privacy firewalls, cooperative zero-PII
                Data Unions, constant-time USDC revenue splitting, Groth16 proofs, and 1-of-N
                browser verification.
              </p>
            </div>

            <div
              style={{
                border: `1.5px solid ${ACCENTS.navy}`,
                borderRadius: 10,
                background: ACCENTS.surface,
                overflow: "hidden",
                maxWidth: 340,
                width: "100%",
                justifySelf: "end",
              }}
            >
              {[
                { k: "PRIVACY", v: "piiFields: 0", color: ACCENTS.navy },
                { k: "REVENUE", v: "96.5% / 3.5%", color: ACCENTS.navy },
                { k: "ZK PROOF", v: "196 Bytes", color: ACCENTS.navy },
                { k: "AUDITING", v: "1-of-N", color: ACCENTS.red },
              ].map((row, idx) => (
                <div
                  key={row.k}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    padding: "0.58rem 0.9rem",
                    borderTop: idx > 0 ? `1px solid ${ACCENTS.line}` : undefined,
                    fontFamily: "var(--v2-mono)",
                    fontSize: "0.84rem",
                  }}
                >
                  <span style={{ color: ACCENTS.muted, fontWeight: 600 }}>{row.k}</span>
                  <strong style={{ color: row.color }}>{row.v}</strong>
                </div>
              ))}
            </div>
          </div>

          <figure
            style={{
              margin: "0 auto",
              maxWidth: 560,
              background: "#ffffff",
              borderRadius: 14,
              border: `1px solid ${ACCENTS.line}`,
              overflow: "hidden",
              padding: "0.5rem",
            }}
          >
            <img
              src="/images/light-node-hero.jpg"
              alt="Illustration showing a user's browser linked to an encrypted local safe, sending only anonymous zero-PII tiles through a cryptographic proof crystal to independent browser light verification nodes."
              style={{ width: "100%", height: "auto", display: "block", borderRadius: 10 }}
            />
          </figure>

          {/* Mental model callout */}
          <div
            style={{
              marginTop: "1.3rem",
              background: "#0b1721",
              color: "#f8fafc",
              borderRadius: 12,
              padding: "1.05rem 1.35rem",
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              gap: "0.75rem 1.3rem",
            }}
          >
            <span
              style={{
                fontFamily: "var(--v2-mono)",
                fontSize: "0.74rem",
                fontWeight: 700,
                letterSpacing: "0.09em",
                color: "#5eead4",
                minWidth: 112,
                paddingRight: "0.9rem",
                borderRight: "1px solid rgba(148,163,184,0.35)",
              }}
            >
              THE MENTAL MODEL
            </span>
            <p style={{ margin: 0, flex: "1 1 320px", fontSize: "0.97rem", lineHeight: 1.5, color: "#e2e8f0" }}>
              <strong style={{ color: "#ffffff" }}>
                A private local vault paired with a public cryptographic receipt.
              </strong>{" "}
              Sensitive user data stays locked on the device; only anonymous trends pool into
              USDC-paying Data Unions, while independent browsers verify the zero-PII math
              themselves.
            </p>
          </div>

          {/* 5-section jump strip */}
          <nav
            aria-label="Light Node guide sections"
            style={{
              marginTop: "1.25rem",
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
              gap: "0.85rem",
            }}
          >
            {SECTIONS.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => scrollToSection(s.id)}
                style={{
                  textAlign: "left",
                  background: "#ffffff",
                  border: "none",
                  borderTop: `4px solid ${s.color}`,
                  padding: "0.65rem 0.25rem 0.2rem",
                  cursor: "pointer",
                  font: "inherit",
                  color: ACCENTS.navy,
                }}
              >
                <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.76rem", fontWeight: 700, color: s.color }}>
                  {s.num}
                </div>
                <div style={{ fontSize: "0.9rem", fontWeight: 700, lineHeight: 1.25, marginTop: 2 }}>
                  {s.title}
                </div>
              </button>
            ))}
          </nav>
        </div>
      </section>

      <LightNodeGuideBar variant="inline" />

      {/* ==================== SECTION 01: CLIENT-SIDE PRIVACY FIREWALL ==================== */}
      <section
        id="lnp-firewall"
        style={{
          background: "#ffffff",
          border: `1px solid ${ACCENTS.line}`,
          borderRadius: 16,
          padding: "1.6rem 1.8rem",
          scrollMarginTop: 90,
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: "0.4rem",
            paddingBottom: "0.6rem",
            marginBottom: "0.9rem",
            borderBottom: `1px solid ${ACCENTS.line}`,
            fontFamily: "var(--v2-mono)",
            fontSize: "0.75rem",
            fontWeight: 700,
            color: ACCENTS.teal,
          }}
        >
          <span>■ 01 · CLIENT-SIDE PRIVACY FIREWALL</span>
          <span style={{ color: ACCENTS.navy }}>STORAGE LAYER SECURITY</span>
        </div>

        <h2 style={{ fontSize: "clamp(1.55rem, 2.7vw, 2.15rem)", color: ACCENTS.navy, margin: "0 0 0.4rem" }}>
          Filter Personal Data Before It Leaves the Browser
        </h2>
        <p style={{ margin: "0 0 1.2rem", color: ACCENTS.muted, maxWidth: 760, fontSize: "1rem" }}>
          Privacy is enforced locally at the edge—never as a promise on someone else&apos;s server.
          Identifying details bounce straight into an encrypted local safe while only anonymous data
          tiles pass through.
        </p>

        <FirewallSvg />
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: "0.4rem",
            margin: "0.55rem 0 1.25rem",
            fontSize: "0.84rem",
            color: ACCENTS.muted,
          }}
        >
          <span>
            <strong>FIG. 01</strong> Envelopes, keys, and payment cards rebound into the local safe;
            only zero-PII geometric tiles cross the barrier.
          </span>
          <span className="mono" style={{ fontWeight: 600 }}>SLS v2</span>
        </div>

        <div className="ftd-grid-3" style={{ gap: "1rem" }}>
          <div style={{ background: "#ecfdf5", border: "1.5px solid #0f766e", borderRadius: 12, padding: "1.1rem" }}>
            <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.72rem", fontWeight: 700, color: "#0f766e", marginBottom: 6 }}>
              01 · BROWSER SHIELD
            </div>
            <h3 style={{ margin: "0 0 0.45rem", fontSize: "1.08rem", color: ACCENTS.navy }}>Local Privacy Shield</h3>
            <p style={{ margin: 0, fontSize: "0.9rem", color: ACCENTS.slate, lineHeight: 1.5 }}>
              Inside the Living History App, banking, medical, webmail, login/checkout routes, crypto
              wallets, government sites, and Incognito windows are blocked locally. Zero keystroke
              listeners ever attach.
            </p>
          </div>
          <div style={{ background: "#eff6ff", border: "1.5px solid #1d4ed8", borderRadius: 12, padding: "1.1rem" }}>
            <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.72rem", fontWeight: 700, color: "#1d4ed8", marginBottom: 6 }}>
              02 · STORAGE ISOLATION
            </div>
            <h3 style={{ margin: "0 0 0.45rem", fontSize: "1.08rem", color: ACCENTS.navy }}>Segregated Vaults (SLS v2)</h3>
            <p style={{ margin: 0, fontSize: "0.9rem", color: ACCENTS.slate, lineHeight: 1.5 }}>
              Records split into <code>anon</code>, <code>pii</code>, <code>flags</code>, and{" "}
              <code>meta</code>. Optional personal data stays sealed in AES-256-GCM vaults (
              <code>FtdpPiiVault</code>) that are never replicated to P2P peers or blockchains.
            </p>
          </div>
          <div style={{ background: "#fffbeb", border: "1.5px solid #b45309", borderRadius: 12, padding: "1.1rem" }}>
            <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.72rem", fontWeight: 700, color: "#b45309", marginBottom: 6 }}>
              03 · ANONYMIZED OUTPUT
            </div>
            <h3 style={{ margin: "0 0 0.45rem", fontSize: "1.08rem", color: ACCENTS.navy }}>Zero-PII Signal Stream</h3>
            <p style={{ margin: 0, fontSize: "0.9rem", color: ACCENTS.slate, lineHeight: 1.5 }}>
              Only coarse, consented topic &amp; intent buckets—with optional local differential
              privacy (<code>edge-ldp-krr</code>)—pass the filter, enforcing strict schema
              whitelists and <code>piiFields: 0</code>.
            </p>
          </div>
        </div>

        <div
          style={{
            marginTop: "1rem",
            background: "#fff7ed",
            border: "1.5px solid #c2410c",
            borderLeft: "5px solid #c2410c",
            borderRadius: 10,
            padding: "0.85rem 1.1rem",
            fontSize: "0.92rem",
            color: ACCENTS.navy,
          }}
        >
          <strong style={{ color: "#c2410c", fontFamily: "var(--v2-mono)", fontSize: "0.78rem", marginRight: 10 }}>
            HARD INVARIANT
          </strong>
          Raw browsing history, emails, and user profiles are never written to Solana, Arweave, or
          federated <code>defradb.rs</code> replicas. Public infrastructure sees only anonymous
          trends and math proofs.
        </div>
      </section>

      {/* ==================== SECTION 02: COOPERATIVE DATA UNIONS ==================== */}
      <section
        id="lnp-unions"
        style={{
          background: "#ffffff",
          border: `1px solid ${ACCENTS.line}`,
          borderRadius: 16,
          padding: "1.6rem 1.8rem",
          scrollMarginTop: 90,
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: "0.4rem",
            paddingBottom: "0.6rem",
            marginBottom: "0.9rem",
            borderBottom: `1px solid ${ACCENTS.line}`,
            fontFamily: "var(--v2-mono)",
            fontSize: "0.75rem",
            fontWeight: 700,
            color: "#b45309",
          }}
        >
          <span>■ 02 · COOPERATIVE DATA UNIONS</span>
          <span style={{ color: ACCENTS.navy }}>DATA UNIONS &amp; REVENUE SPLITTING</span>
        </div>

        <h2 style={{ fontSize: "clamp(1.55rem, 2.7vw, 2.15rem)", color: ACCENTS.navy, margin: "0 0 0.4rem" }}>
          Pool Anonymous Signals. Split USDC Automatically.
        </h2>
        <p style={{ margin: "0 0 1.2rem", color: ACCENTS.muted, maxWidth: 760, fontSize: "1rem" }}>
          Independent publishers connect into shared zero-PII Data Unions. When AI systems license
          union insights in USDC, a hardened constant-time splitter routes payouts straight back to
          every contributor.
        </p>

        <MultiSplitterSvg />
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: "0.4rem",
            margin: "0.55rem 0 1.25rem",
            fontSize: "0.84rem",
            color: ACCENTS.muted,
          }}
        >
          <span>
            <strong>FIG. 02</strong> Independent creators pool zero-PII trends; AI buyers pay USDC
            into an O(1) MultiSplitter returning 96.5% to websites and 3.5% to FTDF.
          </span>
          <span className="mono" style={{ fontWeight: 600 }}>Solana + EVM</span>
        </div>

        <div className="ftd-grid-2" style={{ gap: "1.2rem", alignItems: "start" }}>
          <div style={{ background: "#fffbeb", border: "1.5px solid #d97706", borderRadius: 12, padding: "1.25rem" }}>
            <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.72rem", fontWeight: 700, color: "#92400e", marginBottom: 4 }}>
              CONSTANT-TIME SETTLEMENT
            </div>
            <h3 style={{ margin: "0 0 0.7rem", fontSize: "1.22rem", color: ACCENTS.navy }}>
              O(1) USDC MultiSplitter
            </h3>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                fontSize: "0.86rem",
                fontWeight: 700,
                marginBottom: 6,
              }}
            >
              <span style={{ color: ACCENTS.teal }}>96.5% Websites &amp; Publishers</span>
              <span style={{ color: "#b45309" }}>3.5% FTDF</span>
            </div>
            <div style={{ display: "flex", height: 12, borderRadius: 999, overflow: "hidden", marginBottom: "0.95rem" }}>
              <div style={{ width: "96.5%", background: ACCENTS.teal }} />
              <div style={{ width: "3.5%", background: ACCENTS.gold }} />
            </div>
            <p style={{ margin: "0 0 0.7rem", fontSize: "0.91rem", color: ACCENTS.slate, lineHeight: 1.52 }}>
              Settled 100% in canonical USDC with zero consumer wallet setup. Hardened contracts run
              on Solana Mainnet-Beta (<code>admin-union</code> &amp; Token-2022 <code>spl-union</code>)
              and EVM (<code>MultiSplitter</code> / <code>AutoPullSplitter</code>).
            </p>
            <p style={{ margin: 0, fontSize: "0.9rem", color: ACCENTS.slate, lineHeight: 1.52 }}>
              Constant-time <code>O(1)</code> claim math means distributing revenue across 10,000
              publishers costs the exact same compute as distributing across 10.
            </p>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: "0.9rem" }}>
            {[
              {
                n: "01",
                title: "1-Snippet Publisher Onboarding",
                text: (
                  <>
                    Websites join via <code>ftdp-snippet.js</code> (or a self-hosted{" "}
                    <code>ftdp-node</code>) while keeping proprietary app IP and user PII strictly
                    separate.
                  </>
                ),
              },
              {
                n: "02",
                title: "Sybil-Capped Metering & Clean Rooms",
                text: "Built-in Sybil rate caps prevent signal farming, while Private Data Unions and Clean Rooms enforce k-anonymity and zCDP privacy budgets.",
              },
              {
                n: "03",
                title: "Agentic x402 & MCP Licensing",
                text: (
                  <>
                    AI systems discover unions via <code>/.well-known/agent.json</code> and scoped{" "}
                    <code>/mcp</code> tools, paying per query in USDC over HTTP <code>x402</code>.
                  </>
                ),
              },
            ].map((item) => (
              <div
                key={item.n}
                style={{
                  display: "flex",
                  gap: "0.85rem",
                  alignItems: "flex-start",
                  padding: "0.85rem 1rem",
                  borderRadius: 10,
                  background: ACCENTS.surface,
                  border: `1px solid ${ACCENTS.line}`,
                }}
              >
                <span
                  style={{
                    background: ACCENTS.navy,
                    color: "#ffffff",
                    fontFamily: "var(--v2-mono)",
                    fontSize: "0.75rem",
                    fontWeight: 700,
                    padding: "4px 8px",
                    borderRadius: 6,
                    flexShrink: 0,
                  }}
                >
                  {item.n}
                </span>
                <div>
                  <strong style={{ display: "block", color: ACCENTS.navy, marginBottom: 3 }}>
                    {item.title}
                  </strong>
                  <span style={{ fontSize: "0.9rem", color: ACCENTS.muted, lineHeight: 1.48 }}>
                    {item.text}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ==================== SECTION 03: ZK-VALIDIUM & DUAL ANCHORING ==================== */}
      <section
        id="lnp-zk"
        style={{
          background: "#ffffff",
          border: `1px solid ${ACCENTS.line}`,
          borderRadius: 16,
          padding: "1.6rem 1.8rem",
          scrollMarginTop: 90,
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: "0.4rem",
            paddingBottom: "0.6rem",
            marginBottom: "0.9rem",
            borderBottom: `1px solid ${ACCENTS.line}`,
            fontFamily: "var(--v2-mono)",
            fontSize: "0.75rem",
            fontWeight: 700,
            color: ACCENTS.blue,
          }}
        >
          <span>■ 03 · ZK-VALIDIUM &amp; DUAL ANCHORING</span>
          <span style={{ color: ACCENTS.navy }}>CRYPTOGRAPHIC PROOF &amp; ANCHOR LAYER</span>
        </div>

        <h2 style={{ fontSize: "clamp(1.55rem, 2.7vw, 2.15rem)", color: ACCENTS.navy, margin: "0 0 0.4rem" }}>
          Compress Every Epoch into 196 Bytes of Proof
        </h2>
        <p style={{ margin: "0 0 1.2rem", color: ACCENTS.muted, maxWidth: 760, fontSize: "1rem" }}>
          Instead of asking buyers, publishers, or regulators to take privacy on faith, FTDP proves
          zero-PII invariants in zero-knowledge and anchors each epoch to both Solana and Arweave.
        </p>

        <ZkAnchorSvg />
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: "0.4rem",
            margin: "0.55rem 0 1.25rem",
            fontSize: "0.84rem",
            color: ACCENTS.muted,
          }}
        >
          <span>
            <strong>FIG. 03</strong> Epoch Merkle commitments compile into a 196-byte Groth16
            crystal stamped on Solana and archived permanently on Arweave.
          </span>
          <span className="mono" style={{ fontWeight: 600 }}>ZK-Validium</span>
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
            gap: "0.95rem",
          }}
        >
          {[
            {
              tag: "A · PROVING",
              title: "Groth16 + RISC Zero",
              bg: "#ecfdf5",
              border: "#0f766e",
              text: (
                <>
                  Enforces <code>piiFields == 0</code>, consent Merkle roots, and schema hashes in
                  R1CS, producing a 196-byte BLS12-381 proof + RISC Zero claim.
                </>
              ),
            },
            {
              tag: "B · FINALITY",
              title: "Solana SPL Memo",
              bg: "#eef2ff",
              border: "#1d4ed8",
              text: (
                <>
                  Finalizes a canonical Mainnet-Beta memo locking the epoch digest, pinned{" "}
                  <code>imageId</code>, VK digest, revocation root, and Arweave tx ID.
                </>
              ),
            },
            {
              tag: "C · PERMANENT DA",
              title: "Arweave Receipt",
              bg: "#fff7ed",
              border: "#c2410c",
              text: (
                <>
                  Stores a strictly zero-PII <code>&lt;100 KB</code> JSON receipt (
                  <code>ftdp-union-epoch-receipt.v1</code>) permanently via ArDrive Turbo (
                  <code>$0.00</code>).
                </>
              ),
            },
            {
              tag: "D · EXIT HATCH",
              title: "L1 Force-Revoke",
              bg: "#fffbeb",
              border: "#b45309",
              text: "Users can broadcast a permissionless Solana L1 revocation transaction that auto-excludes their consent even if an operator disappears.",
            },
          ].map((c) => (
            <div
              key={c.tag}
              style={{
                background: c.bg,
                border: `1.5px solid ${c.border}`,
                borderRadius: 12,
                padding: "1rem",
              }}
            >
              <div
                style={{
                  fontFamily: "var(--v2-mono)",
                  fontSize: "0.7rem",
                  fontWeight: 700,
                  color: c.border,
                  marginBottom: 5,
                }}
              >
                {c.tag}
              </div>
              <h3 style={{ margin: "0 0 0.4rem", fontSize: "1.04rem", color: ACCENTS.navy }}>
                {c.title}
              </h3>
              <p style={{ margin: 0, fontSize: "0.88rem", color: ACCENTS.slate, lineHeight: 1.48 }}>
                {c.text}
              </p>
            </div>
          ))}
        </div>

        <div
          style={{
            marginTop: "1rem",
            background: "#0f172a",
            color: "#e2e8f0",
            borderRadius: 10,
            padding: "0.8rem 1rem",
            fontFamily: "var(--v2-mono)",
            fontSize: "0.78rem",
            overflowX: "auto",
            whiteSpace: "nowrap",
          }}
        >
          <span style={{ color: "#5eead4", fontWeight: 700, marginRight: 12 }}>SOLANA ANCHOR</span>
          <code>
            ftdp:zk-epoch:v1|&lt;networkDigest&gt;|img=&lt;imageId&gt;|vk=&lt;vkDigest&gt;|u=&lt;unions&gt;|pii=0|ar=&lt;arweaveTxId&gt;
          </code>
        </div>
        <div style={{ marginTop: "0.65rem", display: "flex", flexWrap: "wrap", gap: "0.9rem", fontSize: "0.86rem" }}>
          <a
            href={LIVE_ZK_VALIDIUM_PROOFS.arweaveReceiptUrl}
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: ACCENTS.teal, fontWeight: 700 }}
          >
            Inspect Live Arweave Receipt ↗
          </a>
          <a
            href={LIVE_ZK_VALIDIUM_PROOFS.solanaDualAnchorUrl}
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: ACCENTS.blue, fontWeight: 700 }}
          >
            Inspect Live Solana Memo ↗
          </a>
        </div>
      </section>

      {/* ==================== SECTION 04: BROWSER LIGHT VERIFICATION NODES ==================== */}
      <section
        id="lnp-nodes"
        style={{
          background: "#ffffff",
          border: `1px solid ${ACCENTS.line}`,
          borderRadius: 16,
          padding: "1.6rem 1.8rem",
          scrollMarginTop: 90,
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: "0.4rem",
            paddingBottom: "0.6rem",
            marginBottom: "0.9rem",
            borderBottom: `1px solid ${ACCENTS.line}`,
            fontFamily: "var(--v2-mono)",
            fontSize: "0.75rem",
            fontWeight: 700,
            color: ACCENTS.red,
          }}
        >
          <span>■ 04 · BROWSER LIGHT VERIFICATION NODES</span>
          <span style={{ color: ACCENTS.navy }}>TRUSTLESS BROWSER VERIFICATION</span>
        </div>

        <h2 style={{ fontSize: "clamp(1.55rem, 2.7vw, 2.15rem)", color: ACCENTS.navy, margin: "0 0 0.4rem" }}>
          Independent Browsers Auditing the Math in Real Time
        </h2>
        <p style={{ margin: "0 0 1.2rem", color: ACCENTS.muted, maxWidth: 760, fontSize: "1rem" }}>
          FTDP light nodes don&apos;t mine blocks or vote in consensus. They run inside everyday
          browsers—at cafés, desks, and studios—checking the Groth16 proof locally and
          cross-checking two independent Solana RPCs.
        </p>

        <LightNodesTriangulationSvg />
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: "0.4rem",
            margin: "0.55rem 0 1.25rem",
            fontSize: "0.84rem",
            color: ACCENTS.muted,
          }}
        >
          <span>
            <strong>FIG. 04</strong> Everyday browsers hold hardcoded keys, run in-browser pairing
            math, and triangulate two independent Solana RPC beacons.
          </span>
          <span className="mono" style={{ fontWeight: 600 }}>1-of-N Verification</span>
        </div>

        <div className="ftd-grid-2" style={{ gap: "1.2rem", alignItems: "stretch" }}>
          <div
            style={{
              background: ACCENTS.surface,
              border: `1.5px solid ${ACCENTS.line}`,
              borderRadius: 12,
              padding: "1.2rem",
            }}
          >
            <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.72rem", fontWeight: 700, color: ACCENTS.teal, marginBottom: "0.85rem" }}>
              EVERY 10-MINUTE VERIFICATION CYCLE
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: "0.7rem" }}>
              {[
                {
                  n: "01",
                  title: "Fetch Witness Bundle:",
                  text: (
                    <>
                      Pulls live <code>FTDP_LIGHT_WITNESS_V1</code> containing every Data
                      Union&apos;s proof and Merkle roots.
                    </>
                  ),
                },
                {
                  n: "02",
                  title: "Assert Hardcoded Keys:",
                  text: (
                    <>
                      Fails closed unless <code>imageId</code> and <code>groth16VkDigest</code>{" "}
                      match <code>pinnedTrustAnchor.js</code>.
                    </>
                  ),
                },
                {
                  n: "03",
                  title: "In-Browser Groth16 Pairing:",
                  text: (
                    <>
                      Runs pure-JS BLS12-381 pairing math on the device CPU (zero WASM, zero{" "}
                      <code>eval</code>) confirming <code>piiFields == 0</code>.
                    </>
                  ),
                },
                {
                  n: "04",
                  title: "2x Solana RPC Cross-Check:",
                  text: "Independently queries two public Solana RPCs to verify live programs, Splitter PDA, and finalized SPL Memo.",
                },
                {
                  n: "05",
                  title: "Witness Heartbeat:",
                  text: (
                    <>
                      Posts the verified <code>networkDigest</code> to{" "}
                      <code>/v1/passport/attest</code>, updating rolling <code>7d / 30d</code>{" "}
                      active-verifier counts (ephemeral 6-hour rotating IDs for unlinkability).
                    </>
                  ),
                },
              ].map((step) => (
                <div key={step.n} style={{ display: "flex", gap: "0.65rem", alignItems: "flex-start" }}>
                  <span
                    style={{
                      background: "#ffffff",
                      border: `1.5px solid ${ACCENTS.teal}`,
                      color: ACCENTS.teal,
                      fontFamily: "var(--v2-mono)",
                      fontSize: "0.72rem",
                      fontWeight: 700,
                      padding: "2px 6px",
                      borderRadius: 5,
                      flexShrink: 0,
                      marginTop: 1,
                    }}
                  >
                    {step.n}
                  </span>
                  <div style={{ fontSize: "0.9rem", color: ACCENTS.slate, lineHeight: 1.48 }}>
                    <strong style={{ color: ACCENTS.navy }}>{step.title}</strong> {step.text}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div
            style={{
              background: "#0b1721",
              color: "#e2e8f0",
              borderRadius: 12,
              padding: "1.35rem",
              display: "flex",
              flexDirection: "column",
              justifyContent: "space-between",
              gap: "1rem",
            }}
          >
            <div>
              <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.72rem", fontWeight: 700, color: "#f87171", marginBottom: 6 }}>
                SECURITY MODEL
              </div>
              <h3 style={{ margin: "0 0 0.75rem", fontSize: "1.35rem", color: "#ffffff", lineHeight: 1.25 }}>
                1-of-N Verification vs. Nakamoto Coefficient
              </h3>
              <p style={{ margin: "0 0 0.8rem", fontSize: "0.93rem", lineHeight: 1.56, color: "#cbd5e1" }}>
                The Nakamoto coefficient measures majority-rule consensus validators—which FTDP
                inherits directly from Solana and Arweave.
              </p>
              <p style={{ margin: 0, fontSize: "0.93rem", lineHeight: 1.56, color: "#cbd5e1" }}>
                Browser light nodes operate on <strong style={{ color: "#ffffff" }}>1-of-N cryptographic verification</strong>:
                because Groth16 math is deterministic, even one honest browser catches a forged
                proof or tampered epoch—no 51% vote required.
              </p>
            </div>
            <div
              style={{
                borderTop: "1px solid rgba(148,163,184,0.3)",
                paddingTop: "0.85rem",
                fontSize: "0.88rem",
                lineHeight: 1.5,
                color: "#cbd5e1",
              }}
            >
              <strong style={{ color: "#fde09b" }}>What 7d / 30d Active Light Nodes Mean:</strong>{" "}
              There is no &ldquo;3,000-node rule.&rdquo; Those metrics track ephemeral verifier
              sessions continuously auditing the protocol in real time (not human headcount).
            </div>
          </div>
        </div>
      </section>

      {/* ==================== SECTION 05: END-TO-END PROTOCOL MAP & TRUST SCORECARD ==================== */}
      <section
        id="lnp-map"
        style={{
          background: "#ffffff",
          border: `1px solid ${ACCENTS.line}`,
          borderRadius: 16,
          padding: "1.6rem 1.8rem",
          scrollMarginTop: 90,
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: "0.4rem",
            paddingBottom: "0.6rem",
            marginBottom: "0.9rem",
            borderBottom: `1px solid ${ACCENTS.line}`,
            fontFamily: "var(--v2-mono)",
            fontSize: "0.75rem",
            fontWeight: 700,
            color: ACCENTS.navy,
          }}
        >
          <span>■ 05 · END-TO-END PROTOCOL MAP &amp; TRUST SCORECARD</span>
          <span>SYSTEM OVERVIEW</span>
        </div>

        <h2 style={{ fontSize: "clamp(1.55rem, 2.7vw, 2.15rem)", color: ACCENTS.navy, margin: "0 0 0.4rem" }}>
          How All Five Layers Lock Together
        </h2>
        <p style={{ margin: "0 0 1.2rem", color: ACCENTS.muted, maxWidth: 760, fontSize: "1rem" }}>
          The complete flow from edge privacy filtering to USDC settlement and browser-side
          verification—and the exact decentralization metric that applies to each layer.
        </p>

        {/* System map boxes */}
        <div
          style={{
            border: `1.5px solid ${ACCENTS.navy}`,
            borderRadius: 14,
            padding: "1.1rem",
            background: ACCENTS.surface,
            marginBottom: "1.3rem",
          }}
        >
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(175px, 1fr))",
              gap: "0.8rem",
              marginBottom: "0.9rem",
            }}
          >
            {[
              { tag: "01 // FIREWALL", title: "Browser & Safe", s1: "PII isolated locally", s2: "piiFields: 0", bg: "#ecfdf5", border: "#0f766e" },
              { tag: "02 // COOPERATIVE", title: "Data Unions", s1: "ftdp-node + defradb.rs", s2: "x402 USDC · /mcp", bg: "#fffbeb", border: "#d97706" },
              { tag: "03 // ZK-VALIDIUM", title: "Groth16 Prover", s1: "196B BLS12-381 proof", s2: "+ RISC Zero claim", bg: "#eef2ff", border: "#1d4ed8" },
              { tag: "04 // PUBLIC ANCHOR", title: "Solana & Arweave", s1: "SPL Memo + L1 Revoke", s2: "<100 KB permanent DA", bg: "#fff7ed", border: "#c2410c" },
            ].map((b) => (
              <div
                key={b.tag}
                style={{
                  background: b.bg,
                  border: `1.5px solid ${b.border}`,
                  borderRadius: 10,
                  padding: "0.85rem",
                }}
              >
                <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.68rem", fontWeight: 700, color: b.border, marginBottom: 4 }}>
                  {b.tag}
                </div>
                <strong style={{ display: "block", color: ACCENTS.navy, fontSize: "1rem", marginBottom: 4 }}>
                  {b.title}
                </strong>
                <div style={{ fontSize: "0.8rem", color: ACCENTS.slate }}>{b.s1}</div>
                <div style={{ fontSize: "0.78rem", color: ACCENTS.muted, fontFamily: "var(--v2-mono)" }}>{b.s2}</div>
              </div>
            ))}
          </div>

          <div className="ftd-grid-2" style={{ gap: "0.8rem" }}>
            <div style={{ background: "#ffffff", border: "1.5px dashed #d97706", borderRadius: 10, padding: "0.9rem" }}>
              <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.7rem", fontWeight: 700, color: "#92400e", marginBottom: 4 }}>
                O(1) SETTLEMENT // CANONICAL USDC
              </div>
              <strong style={{ display: "block", color: ACCENTS.navy, marginBottom: 4 }}>
                MultiSplitter (Solana &amp; EVM)
              </strong>
              <div style={{ fontSize: "0.84rem", color: ACCENTS.muted }}>
                AI licensing revenue → 96.5% Websites / 3.5% FTDF · Constant-time claims for
                unlimited shareholders
              </div>
            </div>
            <div style={{ background: "#0b1721", color: "#e2e8f0", borderRadius: 10, padding: "0.9rem" }}>
              <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.7rem", fontWeight: 700, color: "#5eead4", marginBottom: 4 }}>
                05 // BROWSER LIGHT VERIFICATION NODES (1-OF-N)
              </div>
              <strong style={{ display: "block", color: "#ffffff", marginBottom: 4 }}>
                Living History App (Chrome · Brave · Firefox)
              </strong>
              <div style={{ fontSize: "0.83rem", color: "#cbd5e1" }}>
                Local BLS12-381 Groth16 pairing against hardcoded VK &amp; <code>imageId</code> ·
                Triangulates 2 independent Solana RPCs · 10-min witness heartbeat
              </div>
            </div>
          </div>
        </div>

        {/* Trust scorecard table */}
        <div style={{ overflowX: "auto", marginBottom: "1.3rem" }}>
          <table className="ftd-table" style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr style={{ background: "#0b1721", color: "#ffffff" }}>
                <th style={{ textAlign: "left", padding: "0.75rem 0.9rem", fontSize: "0.78rem", letterSpacing: "0.06em" }}>
                  PROTOCOL LAYER
                </th>
                <th style={{ textAlign: "left", padding: "0.75rem 0.9rem", fontSize: "0.78rem", letterSpacing: "0.06em" }}>
                  GOVERNING METRIC
                </th>
                <th style={{ textAlign: "left", padding: "0.75rem 0.9rem", fontSize: "0.78rem", letterSpacing: "0.06em" }}>
                  WHAT IT GUARANTEES IN PRACTICE
                </th>
              </tr>
            </thead>
            <tbody>
              {[
                {
                  layer: "Browser Light Nodes",
                  metric: "1-of-N Verification",
                  color: ACCENTS.teal,
                  desc: "Any single honest browser catches a forged proof or mismatched anchor. Active 7d / 30d counts measure real-time auditing, not consensus voting.",
                },
                {
                  layer: "Data Union Supply",
                  metric: "Gini / HHI Diversity",
                  color: "#b45309",
                  desc: "Tracks whether zero-PII signals come from diverse independent publishers and opt-in contributors rather than concentrated Sybil clusters.",
                },
                {
                  layer: "USDC Settlement",
                  metric: "Solana & EVM Consensus",
                  color: ACCENTS.blue,
                  desc: "Inherits L1 Nakamoto security; hardened O(1) MultiSplitters lock in the transparent 96.5% / 3.5% split on-chain.",
                },
                {
                  layer: "Receipts & Opt-Out",
                  metric: "Arweave + L1 Escape Hatch",
                  color: ACCENTS.red,
                  desc: "Permanent <100 KB receipts and permissionless Solana L1 revocations survive even if an operator goes offline.",
                },
                {
                  layer: "Serving & Replicas",
                  metric: "Federated defradb.rs",
                  color: ACCENTS.teal,
                  desc: "Independent operators can run zero-PII P2P replicas (FtdpPiiVault never replicated), removing single-API lock-in.",
                },
              ].map((row) => (
                <tr key={row.layer}>
                  <td style={{ fontWeight: 700, color: ACCENTS.navy, padding: "0.75rem 0.9rem" }}>{row.layer}</td>
                  <td style={{ fontWeight: 700, color: row.color, padding: "0.75rem 0.9rem", fontFamily: "var(--v2-mono)", fontSize: "0.84rem" }}>
                    {row.metric}
                  </td>
                  <td style={{ color: ACCENTS.slate, padding: "0.75rem 0.9rem", fontSize: "0.9rem" }}>{row.desc}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* 3 roadmap upgrade cards (reflecting v3.14.0 live status honestly!) */}
        <div className="ftd-grid-3" style={{ gap: "0.95rem" }}>
          <div style={{ background: "#ecfdf5", border: "1.5px solid #0f766e", borderRadius: 12, padding: "1rem" }}>
            <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.7rem", fontWeight: 700, color: "#0f766e", marginBottom: 4 }}>
              SHIPPED IN V3.14.0
            </div>
            <h4 style={{ margin: "0 0 0.35rem", color: ACCENTS.navy }}>Direct Arweave Receipt Fetch</h4>
            <p style={{ margin: 0, fontSize: "0.86rem", color: ACCENTS.slate, lineHeight: 1.48 }}>
              Fetches and hash-verifies the full <code>&lt;100 KB</code> Arweave receipt directly
              in-browser for deterministic data availability.
            </p>
          </div>
          <div style={{ background: "#ecfdf5", border: "1.5px solid #0f766e", borderRadius: 12, padding: "1rem" }}>
            <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.7rem", fontWeight: 700, color: "#0f766e", marginBottom: 4 }}>
              SHIPPED IN V3.14.0
            </div>
            <h4 style={{ margin: "0 0 0.35rem", color: ACCENTS.navy }}>Multi-Replica Cross-Check</h4>
            <p style={{ margin: 0, fontSize: "0.86rem", color: ACCENTS.slate, lineHeight: 1.48 }}>
              Cross-checks 2+ federated <code>ftdp-node</code> watchtowers to catch equivocation
              with zero WebRTC IP leaks.
            </p>
          </div>
          <div style={{ background: "#eef2ff", border: "1.5px solid #1d4ed8", borderRadius: 12, padding: "1rem" }}>
            <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.7rem", fontWeight: 700, color: "#1d4ed8", marginBottom: 4 }}>
              NEXT UP · MPC CEREMONY
            </div>
            <h4 style={{ margin: "0 0 0.35rem", color: ACCENTS.navy }}>Public Groth16 Ceremony</h4>
            <p style={{ margin: 0, fontSize: "0.86rem", color: ACCENTS.slate, lineHeight: 1.48 }}>
              Rotate from <code>deterministic-dev-default</code> to a 3+ party MPC ceremony SRS (
              <code>ceremony-groth16</code>) for full 1-of-N soundness.
            </p>
          </div>
        </div>

        {/* Footer CTAs */}
        <div
          style={{
            marginTop: "1.5rem",
            paddingTop: "1.2rem",
            borderTop: `1px solid ${ACCENTS.line}`,
            display: "flex",
            flexWrap: "wrap",
            gap: "0.75rem",
            alignItems: "center",
          }}
        >
          <a href="/living-history" className="ftd-btn ftd-btn-primary">
            Run a Light Node (Free Extension) →
          </a>
          <button type="button" className="ftd-btn ftd-btn-outline" onClick={onOpenOnboard}>
            Connect Your Website
          </button>
          <button type="button" className="ftd-btn ftd-btn-outline" onClick={onSelectRoadmap}>
            View Full Roadmap
          </button>
          <a
            href={GITHUB_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="ftd-btn ftd-btn-outline"
          >
            Inspect Source on GitHub ↗
          </a>
        </div>
      </section>
    </div>
  );
}
