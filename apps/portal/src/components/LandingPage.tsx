import React, { useState } from "react";
import { LearnTopic } from "./LearnPages";
import {
  DEFAULT_NODE_URL,
  GITHUB_URL,
  SOLANA_MAINNET_PROGRAMS,
  SOLANA_MAINNET_USDC_MINT,
} from "../lib/constants";
import { truncateAddress } from "../lib/format";

interface LandingPageProps {
  isSignedIn: boolean;
  privyEnabled: boolean;
  nodeOnline?: boolean;
  defradbConnected?: boolean;
  onSignIn: () => void;
  onOpenDashboard: () => void;
  onOpenOnboard: () => void;
  onOpenUseCases: () => void;
  onOpenLearn: (topic: LearnTopic) => void;
  onOpenDevelopers: () => void;
  copyText?: (label: string, text: string) => void;
}

const PROTOCOL_LAYERS = [
  {
    num: "01",
    tag: "Browser Edge",
    title: "Client-Side Privacy Firewall",
    subtitle: "Zero-dependency <head> snippet shreds sensitive inputs before any byte leaves the browser.",
    guarantees: [
      "Hard-blocks passwords, credit card numbers, CVVs, SSNs, file uploads, and auth/session/JWT cookies locally",
      "Hashes session identifiers one-way with SHA-256 / Keccak256 before transmission",
      "Auto-enforces visitor consent bitmasks (Analytics, News Union, AI Training, Ad Personalization, Karma)",
      "Origin-locked to your DNS TXT verified domain (_ftdp-verify.<yourdomain.com>)",
    ],
    codeTitle: "ftdp-snippet.js · Browser Output",
    code: `// Transmitted to FTDP Node (0 bytes raw PII)
{
  "deploymentId": "0x8a4f...92c1",
  "uidHash": "0x7f1e...4d8a",
  "flags": "11", // Analytics + News + Ad Cohorts
  "anon": {
    "event": "product_category_view",
    "topic": "running-shoes",
    "scrollDepth": 78
  }
}`,
  },
  {
    num: "02",
    tag: "Consent & Verification",
    title: "FTDP Reference Node & Merkle Proofs",
    subtitle: "Verifies domain ownership, isolates PII, and commits verifiable opt-in Merkle roots.",
    guarantees: [
      "DNS TXT challenge verification locks CORS and prevents spoofed ingestion from third-party origins",
      "Double-hashed opt-in Consent Merkle Tree generates cryptographic inclusion proofs per session",
      "Deterministic Hashed-PII CSV export lets operators audit and download their own behavioral streams",
      "Open JSON REST API + Bearer JWT auth + optional self-hosted Docker deployment",
    ],
    codeTitle: "GET /api/v1/deployments/:id/merkle/root",
    code: `{
  "deploymentId": "0x8a4f...92c1",
  "merkleRoot": "0x4c9b82a1...f713e9",
  "leafCount": 14820,
  "rawPiiShared": 0,
  "defradbConnected": true
}`,
  },
  {
    num: "03",
    tag: "Decentralized Storage",
    title: "Source Network defradb.rs + Local PII Vault",
    subtitle: "P2P Merkle-CRDT behavioral streams physically separated from AES-256-GCM encrypted operator vaults.",
    guarantees: [
      "FtdpAnonRecord collection syncs anonymized consented cohorts across peer nodes via Merkle-CRDT",
      "FtdpPiiVault is strictly LOCAL-ONLY (blocked from P2P sync and buyer queries) with HKDF + AES-256-GCM",
      "LensVM WebAssembly schema lenses allow zero-downtime data schema evolution",
      "Supports Compute-to-Data aggregate queries without exposing raw event rows",
    ],
    codeTitle: "defradb.rs v0.20.0 · Schema Isolation",
    code: `type FtdpAnonRecord @replicated(p2p: true) {
  recordId: String @index
  uidHash: String
  flags: String
  anonPayload: JSON  // 100% privacy-safe signals
}

type FtdpPiiVault @replicated(p2p: false) {
  ciphertext: String // HKDF + AES-256-GCM per site
}`,
  },
  {
    num: "04",
    tag: "On-Chain Settlement",
    title: "Solana Mainnet-Beta USDC MultiSplitter",
    subtitle: "Audited O(1) constant-time revenue distribution in canonical USDC — zero volatile tokens.",
    guarantees: [
      "96.5% of advertiser campaign revenue flows to publishers; 3.5% funds Fair Trade Data Foundation public goods",
      "Checked u128 fixed-point math prevents rounding traps and guarantees zero retroactive dilution",
      "O(1) claim complexity scales to 100,000+ publishers at <$0.001 per Solana settlement",
      "Stored in canonical Solana USDC; withdraw directly to Solana USDC or Ethereum USDC",
    ],
    codeTitle: "Solana Mainnet-Beta · Canonical Program IDs",
    code: `ADMIN_UNION_PROGRAM = "${SOLANA_MAINNET_PROGRAMS.adminUnion.programId}"
SPL_UNION_PROGRAM   = "${SOLANA_MAINNET_PROGRAMS.splUnion.programId}"
CANONICAL_USDC_MINT = "${SOLANA_MAINNET_USDC_MINT}"
SPLIT_RATIO         = "96.5% Publishers / 3.5% Foundation"`,
  },
];

const HERO_TABS = [
  {
    id: "snippet",
    label: "1. Embed Tag",
    code: `<!-- Drop 1 lightweight tag into your website <head> -->
<script
  src="${DEFAULT_NODE_URL}/sdk/ftdp-snippet.js"
  data-deployment="your-verified-site-id"
  data-union="ftdp-panorama-behavioral-ad-union"
  data-payout-rail="solana-usdc"
  async
></script>`,
  },
  {
    id: "sdk",
    label: "2. @ftdp/sdk",
    code: `import { SolanaDataUnionClient, isClaimableSolanaWallet } from "@ftdp/sdk";

const union = new SolanaDataUnionClient({
  cluster: "mainnet-beta",
  programId: "${SOLANA_MAINNET_PROGRAMS.adminUnion.programId}",
  splitterPda: "YOUR_SPLITTER_PDA",
  variant: "admin",
});

// Pure-JS Ed25519 PDA derivation + Anchor tx instructions
const [shareholderPda] = union.deriveShareholderPda(publisherWallet);`,
  },
  {
    id: "payout",
    label: "3. USDC Split",
    code: `// Canonical Solana Mainnet-Beta USDC Settlement
{
  "advertiser": "Panorama Protocol Campaign #412",
  "campaignDeposit": "10,000.00 USDC",
  "publisherPool (96.5%)": "9,650.00 USDC",
  "foundationGoods (3.5%)": "350.00 USDC",
  "payoutRails": ["Solana USDC (<$0.001)", "Ethereum USDC"],
  "rawPiiExposed": 0
}`,
  },
];

const FAQ_ITEMS = [
  {
    q: "Which Data Union should I pick if I am connecting a real website today?",
    a: "Choose Panorama Behavioral Ad Data Union (Solana Mainnet-Beta — USDC MultiSplitter). It is live on Solana Mainnet-Beta, settles 100% in USDC with zero tokens, and connects your anonymized behavioral stream directly to Panorama Protocol advertisers.",
  },
  {
    q: "Do we need to buy, hold, or manage a custom crypto token?",
    a: "No. FTDP settles 100% in USDC (digital US dollars). Campaign funds land in audited canonical Solana USDC vaults and pay out to your Solana USDC or Ethereum USDC wallet — automatically provisioned when you sign in with Email or Google.",
  },
  {
    q: "What guarantees that passwords, credit cards, or customer emails are never shared?",
    a: "Our browser-side Privacy Firewall strips passwords, card numbers, CVVs, SSNs, file uploads, and auth/session/JWT cookies inside the visitor's browser before any network request is made. Any optional operator-side PII is encrypted per website with AES-256-GCM inside a local-only Source Network defradb.rs vault that never syncs over P2P and is inaccessible to data buyers.",
  },
  {
    q: "Can I connect multiple websites under a single publisher account?",
    a: "Yes. Your publisher dashboard supports an unlimited multi-website portfolio under one login. Each website gets its own DNS TXT lock, consent bitmask rules, real-time analytics charts, and one-click Hashed-PII CSV export.",
  },
  {
    q: "How does O(1) payout math scale to thousands of publishers?",
    a: "Both our Solana Rust Anchor MultiSplitters and our standalone EVM splitters track cumulative revenue-per-share (RPS) using checked u128 / 1e27 fixed-point arithmetic. Every publisher claims their exact accrued USDC in a single constant-time O(1) transaction — regardless of whether 10 or 100,000 websites are in the union.",
  },
];

export function LandingPage({
  isSignedIn,
  privyEnabled,
  nodeOnline = true,
  defradbConnected = true,
  onSignIn,
  onOpenDashboard,
  onOpenOnboard,
  onOpenUseCases,
  onOpenLearn,
  onOpenDevelopers,
  copyText,
}: LandingPageProps) {
  const [heroTab, setHeroTab] = useState<string>("snippet");
  const [activeLayer, setActiveLayer] = useState<number>(0);
  const [showStagingUnions, setShowStagingUnions] = useState(false);
  const [openFaq, setOpenFaq] = useState<number>(0);

  // Interactive Privacy Firewall state
  const [sampleEmail, setSampleEmail] = useState("buyer@acme-store.com");
  const [sampleTopic, setSampleTopic] = useState("trail-running-shoes");
  const [sampleIntent, setSampleIntent] = useState("high-intent-compare");
  const [samplePassword, setSamplePassword] = useState("SuperSecret99!");
  const [sampleCvv, setSampleCvv] = useState("842");
  const [userConsented, setUserConsented] = useState(true);

  const currentHeroTab = HERO_TABS.find((t) => t.id === heroTab) || HERO_TABS[0];
  const currentLayer = PROTOCOL_LAYERS[activeLayer];

  function handleCopy(label: string, text: string) {
    if (copyText) {
      copyText(label, text);
    } else if (navigator.clipboard) {
      void navigator.clipboard.writeText(text);
    }
  }

  return (
    <main>
      {/* ==================== 1. MODERN WEB3 HERO ==================== */}
      <section className="v2-hero">
        <div className="v2-container">
          <div className="v2-hero-grid">
            <div>
              <div className="v2-eyebrow dark">
                <span className="v2-live-dot" />
                Live on Solana Mainnet-Beta · 100% USDC Settlement
              </div>

              <h1 className="v2-hero-title">
                The Privacy-First{" "}
                <span className="v2-gradient-text">Behavioral Data Layer</span>{" "}
                for the Open Web.
              </h1>

              <p className="v2-hero-sub">
                Fair Trade Data Protocol turns consented, zero-PII website traffic into transparent{" "}
                <strong style={{ color: "#ffffff" }}>USDC revenue</strong>. Connect your domain in
                under 5 minutes, pool privacy-safe signals into audited on-chain Data Unions, and
                keep <strong style={{ color: "#fde09b" }}>96.5% of campaign payouts</strong> — with
                zero volatile tokens.
              </p>

              <div className="v2-hero-actions">
                <button type="button" className="v2-btn v2-btn-gold v2-btn-lg" onClick={onOpenOnboard}>
                  Connect Your Website →
                </button>
                <button type="button" className="v2-btn v2-btn-glass v2-btn-lg" onClick={onOpenDevelopers}>
                  Read Developer Docs
                </button>
                {isSignedIn ? (
                  <button type="button" className="v2-btn v2-btn-glass v2-btn-lg" onClick={onOpenDashboard}>
                    Open Dashboard
                  </button>
                ) : (
                  <button
                    type="button"
                    className="v2-btn v2-btn-glass v2-btn-lg"
                    onClick={onSignIn}
                    data-testid="hero-privy-login"
                  >
                    {privyEnabled ? "Log In" : "Connect Wallet"}
                  </button>
                )}
              </div>

              <div className="v2-hero-trust-row">
                <span className="v2-hero-trust-item">✓ Solana &amp; Ethereum USDC Payouts</span>
                <span className="v2-hero-trust-item">✓ Browser-Side PII Firewall</span>
                <span className="v2-hero-trust-item">✓ Audited Open-Source (MIT / Apache-2.0)</span>
              </div>
            </div>

            {/* Interactive Protocol Console */}
            <div className="v2-hero-console">
              <div className="v2-console-topbar">
                <div className="v2-console-dots" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </div>
                <div className="v2-console-tabs">
                  {HERO_TABS.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      className={`v2-console-tab ${heroTab === t.id ? "active" : ""}`}
                      onClick={() => setHeroTab(t.id)}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="v2-console-body">
                <div className="v2-console-emblem-row">
                  <img
                    src="/images/hero-logo.png"
                    alt="Fair Trade Data Protocol Emblem"
                    className="v2-console-emblem"
                  />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <strong style={{ fontFamily: "var(--ftd-font-display)", fontSize: "0.96rem", color: "#ffffff" }}>
                        FTDP Mainnet Stack
                      </strong>
                      <span className="v2-pill dark-live">
                        {nodeOnline ? "Node Online" : "Mainnet"}
                      </span>
                    </div>
                    <div style={{ fontSize: "0.75rem", color: "#a8cadc", marginTop: 3 }}>
                      Source Network <code>defradb.rs</code> {defradbConnected ? "Synced" : "Ready"} · Canonical USDC Vault
                    </div>
                  </div>
                </div>

                <pre className="v2-console-code">{currentHeroTab.code}</pre>

                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 12, gap: 10 }}>
                  <span style={{ fontFamily: "var(--v2-mono)", fontSize: "0.7rem", color: "#8ee0d6" }}>
                    {truncateAddress(SOLANA_MAINNET_PROGRAMS.adminUnion.programId, 10, 6)} · Mainnet-Beta
                  </span>
                  <button
                    type="button"
                    className="v2-copy-btn"
                    onClick={() => handleCopy(currentHeroTab.label, currentHeroTab.code)}
                  >
                    Copy Code
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Live Protocol Telemetry Strip */}
          <div className="v2-telemetry-bar">
            <div className="v2-metric-tile">
              <div className="v2-metric-label">Publisher Revenue Split</div>
              <div className="v2-metric-value">96.5% / 3.5%</div>
              <div className="v2-metric-sub">96.5% Sites · 3.5% Foundation</div>
            </div>
            <div className="v2-metric-tile">
              <div className="v2-metric-label">Settlement Currency</div>
              <div className="v2-metric-value">100% USDC</div>
              <div className="v2-metric-sub">Solana &amp; Ethereum Rails</div>
            </div>
            <div className="v2-metric-tile">
              <div className="v2-metric-label">Claim Complexity</div>
              <div className="v2-metric-value">O(1)</div>
              <div className="v2-metric-sub">&lt;$0.001 Solana Gas Fee</div>
            </div>
            <div className="v2-metric-tile">
              <div className="v2-metric-label">Raw PII Shared</div>
              <div className="v2-metric-value">0 Bytes</div>
              <div className="v2-metric-sub">Browser Shred + AES-256-GCM</div>
            </div>
            <div className="v2-metric-tile">
              <div className="v2-metric-label">Mainnet Programs</div>
              <div className="v2-metric-value">2 Live</div>
              <div className="v2-metric-sub">Audited Anchor MultiSplitters</div>
            </div>
          </div>
        </div>
      </section>

      {/* ==================== 2. INTERACTIVE 4-LAYER PROTOCOL STACK ==================== */}
      <section className="v2-band v2-band-cream">
        <div className="v2-container">
          <span className="v2-eyebrow">Protocol Architecture</span>
          <h2 className="v2-section-h2">Four Verifiable Layers. Zero Black Boxes.</h2>
          <p className="v2-section-lead">
            Every step from a visitor&apos;s browser event to your USDC payout is cryptographically
            verifiable, open-source, and engineered so personal identity never leaks to data buyers.
          </p>

          <div className="v2-stack-layout">
            <div className="v2-stack-list">
              {PROTOCOL_LAYERS.map((layer, idx) => (
                <button
                  key={layer.num}
                  type="button"
                  className={`v2-stack-btn ${activeLayer === idx ? "active" : ""}`}
                  onClick={() => setActiveLayer(idx)}
                >
                  <span className="v2-stack-num">{layer.num}</span>
                  <div>
                    <div
                      style={{
                        fontFamily: "var(--v2-mono)",
                        fontSize: "0.68rem",
                        textTransform: "uppercase",
                        letterSpacing: "0.06em",
                        opacity: activeLayer === idx ? 0.85 : 0.65,
                        color: activeLayer === idx ? "#8ee0d6" : "var(--v2-navy)",
                      }}
                    >
                      {layer.tag}
                    </div>
                    <div
                      style={{
                        fontFamily: "var(--ftd-font-display)",
                        fontSize: "1.02rem",
                        fontWeight: 600,
                        margin: "2px 0 3px",
                      }}
                    >
                      {layer.title}
                    </div>
                    <div style={{ fontSize: "0.84rem", opacity: 0.82, lineHeight: 1.42 }}>
                      {layer.subtitle}
                    </div>
                  </div>
                </button>
              ))}
            </div>

            <div className="v2-stack-detail">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, marginBottom: 12 }}>
                <span className="v2-eyebrow gold" style={{ marginBottom: 0 }}>
                  Layer {currentLayer.num} · {currentLayer.tag}
                </span>
                <button
                  type="button"
                  className="v2-copy-btn"
                  onClick={onOpenDevelopers}
                >
                  Full Spec in Docs →
                </button>
              </div>
              <h3 style={{ color: "#ffffff", fontFamily: "var(--ftd-font-display)", fontSize: "1.35rem", margin: "0 0 10px" }}>
                {currentLayer.title}
              </h3>
              <ul style={{ margin: "0 0 18px", paddingLeft: 18, color: "rgba(230, 242, 249, 0.86)", fontSize: "0.9rem", lineHeight: 1.65 }}>
                {currentLayer.guarantees.map((g) => (
                  <li key={g} style={{ marginBottom: 6 }}>{g}</li>
                ))}
              </ul>
              <div className="v2-code-card" style={{ margin: 0 }}>
                <div className="v2-code-header">
                  <span>{currentLayer.codeTitle}</span>
                  <button
                    type="button"
                    className="v2-copy-btn"
                    onClick={() => handleCopy(currentLayer.codeTitle, currentLayer.code)}
                  >
                    Copy
                  </button>
                </div>
                <pre className="v2-code-pre">{currentLayer.code}</pre>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ==================== 3. LIVE DATA UNIONS EXPLORER ==================== */}
      <section className="v2-band v2-band-sand">
        <div className="v2-container">
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", justifyContent: "space-between", gap: 16, marginBottom: 24 }}>
            <div>
              <span className="v2-eyebrow">Live On-Chain Data Unions</span>
              <h2 className="v2-section-h2" style={{ marginBottom: 8 }}>
                Choose the Right Data Union for Your Website
              </h2>
              <p className="v2-section-lead" style={{ marginBottom: 0 }}>
                Two audited production pools are live on Solana Mainnet-Beta today. Most websites and
                publishers join Pool #1 for automatic zero-token USDC metering.
              </p>
            </div>
            <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={() => onOpenLearn("data-unions")}>
              Compare All 5 Unions →
            </button>
          </div>

          <div className="v2-grid-2">
            {/* Union #1: Flagship Recommended */}
            <div className="v2-card v2-card-primary">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
                <span className="v2-pill live">● Live Mainnet · Recommended Default</span>
                <span className="v2-pill gold">Zero Tokens · 100% USDC</span>
              </div>
              <h3 style={{ fontFamily: "var(--ftd-font-display)", fontSize: "1.25rem", color: "var(--v2-navy)", margin: "0 0 8px" }}>
                1. Panorama Behavioral Ad Data Union
              </h3>
              <p style={{ fontSize: "0.92rem", color: "var(--v2-slate)", marginBottom: 14 }}>
                The flagship B2B publisher pool. Stream anonymized browsing, category, and reading signals
                directly to Panorama Protocol advertisers. Your USDC share updates dynamically as your
                consented event volume grows.
              </p>
              <div style={{ fontSize: "0.84rem", marginBottom: 14, padding: "10px 12px", borderRadius: 9, background: "rgba(22, 163, 74, 0.06)", border: "1px solid rgba(22, 163, 74, 0.2)" }}>
                <strong>Best fit:</strong> E-commerce stores (Shopify, WooCommerce), news &amp; media sites
                (e.g. Top News), blogs, review platforms, and SaaS communities.
              </div>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8, paddingTop: 12, borderTop: "1px solid var(--v2-border)" }}>
                <code style={{ fontSize: "0.74rem", color: "var(--v2-navy)" }}>
                  {truncateAddress(SOLANA_MAINNET_PROGRAMS.adminUnion.programId, 12, 8)}
                </code>
                <div style={{ display: "flex", gap: 8 }}>
                  <a
                    className="v2-btn v2-btn-outline v2-btn-sm"
                    href={SOLANA_MAINNET_PROGRAMS.adminUnion.solscanUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Solscan ↗
                  </a>
                  <button type="button" className="v2-btn v2-btn-primary v2-btn-sm" onClick={onOpenOnboard}>
                    Join This Union
                  </button>
                </div>
              </div>
            </div>

            {/* Union #2: Token-2022 Transfer-Hook */}
            <div className="v2-card">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
                <span className="v2-pill aqua">● Live Mainnet · Institutional</span>
                <span className="v2-pill">Solana Token-2022 Hook</span>
              </div>
              <h3 style={{ fontFamily: "var(--ftd-font-display)", fontSize: "1.25rem", color: "var(--v2-navy)", margin: "0 0 8px" }}>
                2. FTDP Token-2022 Transfer-Hook Data Union
              </h3>
              <p style={{ fontSize: "0.92rem", color: "var(--v2-slate)", marginBottom: 14 }}>
                Fixed-supply transferable share certificates backed by canonical USDC. A built-in Solana
                Token-2022 Transfer Hook checkpoints rewards on every share transfer and reconciles burns
                automatically so payouts always follow current owners.
              </p>
              <div style={{ fontSize: "0.84rem", marginBottom: 14, padding: "10px 12px", borderRadius: 9, background: "var(--v2-sand)", border: "1px solid var(--v2-border)" }}>
                <strong>Best fit:</strong> Multi-partner data syndicates, media alliances with contractual
                ownership splits (e.g. 40% / 35% / 25%), AI training consortia, and DAOs.
              </div>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8, paddingTop: 12, borderTop: "1px solid var(--v2-border)" }}>
                <code style={{ fontSize: "0.74rem", color: "var(--v2-navy)" }}>
                  {truncateAddress(SOLANA_MAINNET_PROGRAMS.splUnion.programId, 12, 8)}
                </code>
                <div style={{ display: "flex", gap: 8 }}>
                  <a
                    className="v2-btn v2-btn-outline v2-btn-sm"
                    href={SOLANA_MAINNET_PROGRAMS.splUnion.solscanUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Solscan ↗
                  </a>
                  <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={onOpenDevelopers}>
                    Inspect Contract
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Collapsible Reference Cascading EVM Unions (clearly distinguished from Mainnet!) */}
          <div style={{ marginTop: 18 }}>
            <button
              type="button"
              className="v2-btn v2-btn-outline v2-btn-sm"
              onClick={() => setShowStagingUnions((s) => !s)}
            >
              {showStagingUnions
                ? "Hide Staging/Reference EVM Cascading Architecture (Unions #3–#5) ▴"
                : "Show Staging/Reference EVM Cascading Architecture (Tier-1 Root → Tier-2 AutoPull) ▾"}
            </button>

            {showStagingUnions && (
              <div className="v2-grid-3" style={{ marginTop: 14 }}>
                <div className="v2-card" style={{ padding: 18 }}>
                  <span className="v2-pill demo" style={{ marginBottom: 8 }}>Staging Demo · Tier-1 Root</span>
                  <h4 style={{ margin: "0 0 6px", color: "var(--v2-navy)" }}>News &amp; Curation Data Union</h4>
                  <p style={{ fontSize: "0.84rem", marginBottom: 0 }}>
                    Reference umbrella EVM parent pool showing how an industry alliance receives a single
                    buyer deposit and routes proportional shares to downstream child pools.
                  </p>
                </div>
                <div className="v2-card" style={{ padding: 18 }}>
                  <span className="v2-pill demo" style={{ marginBottom: 8 }}>Staging Demo · Tier-2 AutoPull</span>
                  <h4 style={{ margin: "0 0 6px", color: "var(--v2-navy)" }}>Panorama Contributor Pool</h4>
                  <p style={{ fontSize: "0.84rem", marginBottom: 0 }}>
                    Reference child sub-splitter demonstrating atomic AutoPull withdrawals from the Tier-1
                    Root in one transaction without double-gas overhead.
                  </p>
                </div>
                <div className="v2-card" style={{ padding: 18 }}>
                  <span className="v2-pill demo" style={{ marginBottom: 8 }}>Staging Demo · Tier-2 AutoPull</span>
                  <h4 style={{ margin: "0 0 6px", color: "var(--v2-navy)" }}>Top News Contributor Pool</h4>
                  <p style={{ fontSize: "0.84rem", marginBottom: 0 }}>
                    Reference flagship app sub-pool illustrating how a publication splits umbrella revenue
                    among its own writers and domains. <em>(On Mainnet, join Live Pool #1.)</em>
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* ==================== 4. REAL-WORLD USE CASES BENTO ==================== */}
      <section className="v2-band v2-band-cream">
        <div className="v2-container">
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", justifyContent: "space-between", gap: 16, marginBottom: 28 }}>
            <div>
              <span className="v2-eyebrow">Built for Real B2B Revenue</span>
              <h2 className="v2-section-h2" style={{ marginBottom: 8 }}>
                Who Uses Fair Trade Data Protocol?
              </h2>
              <p className="v2-section-lead" style={{ marginBottom: 0 }}>
                From independent e-commerce stores and high-traffic newsrooms to institutional data
                collectives and privacy-first ad networks.
              </p>
            </div>
            <button type="button" className="v2-btn v2-btn-primary" onClick={onOpenUseCases}>
              Explore All Use Cases &amp; ROI Calculator →
            </button>
          </div>

          <div className="v2-grid-4">
            <div className="v2-card" style={{ padding: 20 }}>
              <span className="v2-pill gold" style={{ marginBottom: 10 }}>E-Commerce</span>
              <h3 style={{ fontFamily: "var(--ftd-font-display)", fontSize: "1.08rem", color: "var(--v2-navy)", margin: "0 0 8px" }}>
                Online Stores &amp; Marketplaces
              </h3>
              <p style={{ fontSize: "0.86rem", color: "var(--v2-slate)", marginBottom: 12 }}>
                Monetize anonymized product category &amp; shopping-intent telemetry on Shopify,
                WooCommerce, or custom storefronts while keeping checkout data 100% private.
              </p>
              <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={onOpenUseCases}>
                See E-Commerce Flow →
              </button>
            </div>

            <div className="v2-card" style={{ padding: 20 }}>
              <span className="v2-pill live" style={{ marginBottom: 10 }}>News &amp; Media</span>
              <h3 style={{ fontFamily: "var(--ftd-font-display)", fontSize: "1.08rem", color: "var(--v2-navy)", margin: "0 0 8px" }}>
                Publishers &amp; Editorial Sites
              </h3>
              <p style={{ fontSize: "0.86rem", color: "var(--v2-slate)", marginBottom: 12 }}>
                Turn topic interest, scroll depth, and reader curation (like Top News) into recurring
                USDC revenue without third-party spyware pixels slowing down pages.
              </p>
              <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={onOpenUseCases}>
                See Publisher Flow →
              </button>
            </div>

            <div className="v2-card" style={{ padding: 20 }}>
              <span className="v2-pill aqua" style={{ marginBottom: 10 }}>Data Syndicates</span>
              <h3 style={{ fontFamily: "var(--ftd-font-display)", fontSize: "1.08rem", color: "var(--v2-navy)", margin: "0 0 8px" }}>
                AI Consortia &amp; Media Alliances
              </h3>
              <p style={{ fontSize: "0.86rem", color: "var(--v2-slate)", marginBottom: 12 }}>
                Issue fixed-supply Solana Token-2022 revenue certificates so partner collectives and
                licensed AI dataset pools split USDC proceeds automatically on-chain.
              </p>
              <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={onOpenUseCases}>
                See Syndicate Flow →
              </button>
            </div>

            <div className="v2-card" style={{ padding: 20 }}>
              <span className="v2-pill" style={{ marginBottom: 10 }}>Demand Side</span>
              <h3 style={{ fontFamily: "var(--ftd-font-display)", fontSize: "1.08rem", color: "var(--v2-navy)", margin: "0 0 8px" }}>
                Panorama Protocol Advertisers
              </h3>
              <p style={{ fontSize: "0.86rem", color: "var(--v2-slate)", marginBottom: 12 }}>
                Target high-intent behavioral cohorts backed by cryptographic Merkle consent proofs —
                verified compliance, zero broker markup, and transparent USDC settlement.
              </p>
              <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={onOpenUseCases}>
                See Buyer Flow →
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* ==================== 5. INTERACTIVE CLIENT-SIDE PRIVACY FIREWALL ==================== */}
      <section className="v2-band v2-band-dark">
        <div className="v2-container">
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", justifyContent: "space-between", gap: 16, marginBottom: 22 }}>
            <div>
              <span className="v2-eyebrow dark">Interactive Proof · Try It Live</span>
              <h2 className="v2-section-h2" style={{ marginBottom: 8 }}>
                Live Client-Side Privacy Firewall Simulator
              </h2>
              <p className="v2-section-lead" style={{ marginBottom: 0 }}>
                Edit any simulated visitor form field below to see exactly how FTDP classifies,
                encrypts, and shreds data inside the browser before a single byte hits the wire.
              </p>
            </div>
            <label
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 10,
                padding: "10px 14px",
                borderRadius: 10,
                background: "rgba(255, 255, 255, 0.08)",
                border: "1px solid rgba(104, 199, 189, 0.32)",
                cursor: "pointer",
                fontSize: "0.86rem",
                fontWeight: 600,
              }}
            >
              <span>Visitor Consent = {userConsented ? "OPTED IN" : "OPTED OUT"}</span>
              <input
                type="checkbox"
                checked={userConsented}
                onChange={(e) => setUserConsented(e.target.checked)}
              />
            </label>
          </div>

          <div
            className="v2-card-dark"
            style={{
              marginBottom: 18,
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))",
              gap: 12,
            }}
          >
            <label style={{ fontSize: "0.76rem", color: "#a8cadc" }}>
              Customer Email (PII)
              <input className="ftd-input" style={{ width: "100%", marginTop: 5 }} value={sampleEmail} onChange={(e) => setSampleEmail(e.target.value)} />
            </label>
            <label style={{ fontSize: "0.76rem", color: "#a8cadc" }}>
              Product / Reading Topic (Anon)
              <input className="ftd-input" style={{ width: "100%", marginTop: 5 }} value={sampleTopic} onChange={(e) => setSampleTopic(e.target.value)} />
            </label>
            <label style={{ fontSize: "0.76rem", color: "#a8cadc" }}>
              Behavioral Cohort (Anon)
              <input className="ftd-input" style={{ width: "100%", marginTop: 5 }} value={sampleIntent} onChange={(e) => setSampleIntent(e.target.value)} />
            </label>
            <label style={{ fontSize: "0.76rem", color: "#fca5a5" }}>
              Account Password (Hard-Blocked)
              <input className="ftd-input" type="password" style={{ width: "100%", marginTop: 5 }} value={samplePassword} onChange={(e) => setSamplePassword(e.target.value)} />
            </label>
            <label style={{ fontSize: "0.76rem", color: "#fca5a5" }}>
              Card CVV (Hard-Blocked)
              <input className="ftd-input" style={{ width: "100%", marginTop: 5 }} value={sampleCvv} onChange={(e) => setSampleCvv(e.target.value)} />
            </label>
          </div>

          <div className="v2-grid-3">
            <div className="v2-card-dark" style={{ borderColor: "rgba(34, 197, 94, 0.35)" }}>
              <span className="v2-pill dark-live" style={{ marginBottom: 8 }}>1. Streamed to Data Union</span>
              <p style={{ fontSize: "0.82rem", color: "#b6d4e4", marginBottom: 10 }}>
                Earns USDC payouts on Panorama Protocol. Zero personal identifiers.
              </p>
              <pre className="v2-console-code">
                {userConsented
                  ? JSON.stringify(
                      {
                        event: "behavioral_signal",
                        flags: "11",
                        anon: { topic: sampleTopic, intent: sampleIntent },
                      },
                      null,
                      2
                    )
                  : "// Visitor opted out — 0 bytes streamed."}
              </pre>
            </div>

            <div className="v2-card-dark" style={{ borderColor: "rgba(104, 199, 189, 0.35)" }}>
              <span className="v2-pill" style={{ background: "rgba(104, 199, 189, 0.16)", color: "#9ae8df", borderColor: "rgba(104, 199, 189, 0.35)", marginBottom: 8 }}>
                2. Isolated Operator Vault
              </span>
              <p style={{ fontSize: "0.82rem", color: "#b6d4e4", marginBottom: 10 }}>
                Encrypted per site (AES-256-GCM). Local-only in <code>defradb.rs</code>; blocked from P2P &amp; buyers.
              </p>
              <pre className="v2-console-code">
                {userConsented
                  ? JSON.stringify(
                      {
                        collection: "FtdpPiiVault",
                        p2pReplication: false,
                        encryptedFields: ["email"],
                        cipher: "v1:aes256gcm:9c4e...a10b",
                      },
                      null,
                      2
                    )
                  : "// Visitor opted out — vault untouched."}
              </pre>
            </div>

            <div className="v2-card-dark" style={{ borderColor: "rgba(239, 68, 68, 0.4)" }}>
              <span className="v2-pill" style={{ background: "rgba(239, 68, 68, 0.18)", color: "#fca5a5", borderColor: "rgba(239, 68, 68, 0.38)", marginBottom: 8 }}>
                3. Shredded in Browser
              </span>
              <p style={{ fontSize: "0.82rem", color: "#b6d4e4", marginBottom: 10 }}>
                Never serialized, never transmitted, never stored anywhere.
              </p>
              <pre className="v2-console-code">
                {JSON.stringify(
                  {
                    droppedInputs: [
                      samplePassword ? "password (DROPPED)" : null,
                      sampleCvv ? "cvv (DROPPED)" : null,
                    ].filter(Boolean),
                    droppedCookies: ["session_id", "jwt", "csrf"],
                    bytesTransmitted: 0,
                  },
                  null,
                  2
                )}
              </pre>
            </div>
          </div>
        </div>
      </section>

      {/* ==================== 6. SECURITY, AUDITS & OPEN-SOURCE PROOF ==================== */}
      <section className="v2-band v2-band-cream">
        <div className="v2-container">
          <span className="v2-eyebrow">Audited &amp; Open Source</span>
          <h2 className="v2-section-h2">Engineered for Security-First Institutional Review</h2>
          <p className="v2-section-lead">
            Every smart contract, SDK helper, and node service is publicly auditable across three
            clean MIT / Apache-2.0 repositories with automated CI verification.
          </p>

          <div className="v2-grid-3">
            <div className="v2-card">
              <span className="v2-pill live" style={{ marginBottom: 10 }}>Audit Verified</span>
              <h3 style={{ fontFamily: "var(--ftd-font-display)", fontSize: "1.1rem", color: "var(--v2-navy)", margin: "0 0 8px" }}>
                Zero Rounding Traps &amp; Burn Safety
              </h3>
              <p style={{ fontSize: "0.88rem", color: "var(--v2-slate)", marginBottom: 0 }}>
                Checked <code>u128</code> Solana fixed-point RPS math, <code>1e27</code> EVM remainder
                carry-forward, Token-2022 transfer-hook burn reconciliation, and zero-share reserve
                accounting verified across unit &amp; Devnet E2E suites.
              </p>
            </div>

            <div className="v2-card">
              <span className="v2-pill aqua" style={{ marginBottom: 10 }}>Modular Repositories</span>
              <h3 style={{ fontFamily: "var(--ftd-font-display)", fontSize: "1.1rem", color: "var(--v2-navy)", margin: "0 0 8px" }}>
                Standalone Solana &amp; EVM Splitters
              </h3>
              <p style={{ fontSize: "0.88rem", color: "var(--v2-slate)", marginBottom: 12 }}>
                <code>ftdp-sol-splitter</code> (Anchor 0.30.1 + 0.32.1) and <code>ftdp-eth-splitter</code>{" "}
                live as clean public MIT submodules with automated ABI drift guards in <code>@ftdp/sdk</code>.
              </p>
              <a className="v2-btn v2-btn-outline v2-btn-sm" href={GITHUB_URL} target="_blank" rel="noreferrer">
                Inspect on GitHub ↗
              </a>
            </div>

            <div className="v2-card">
              <span className="v2-pill gold" style={{ marginBottom: 10 }}>Non-Custodial Auth</span>
              <h3 style={{ fontFamily: "var(--ftd-font-display)", fontSize: "1.1rem", color: "var(--v2-navy)", margin: "0 0 8px" }}>
                Cryptographic Consent &amp; Claim Guards
              </h3>
              <p style={{ fontSize: "0.88rem", color: "var(--v2-slate)", marginBottom: 0 }}>
                Double-hashed Merkle leaves prevent second-preimage attacks, signer checks protect
                withdrawals, and <code>isClaimableSolanaWallet()</code> rejects executable program IDs
                before payout routing.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* ==================== 7. FAQ & FINAL CTA ==================== */}
      <section className="v2-band v2-band-sand">
        <div className="v2-container">
          <div style={{ maxWidth: 820, margin: "0 auto" }}>
            <div style={{ textAlign: "center", marginBottom: 28 }}>
              <span className="v2-eyebrow">Questions &amp; Answers</span>
              <h2 className="v2-section-h2">Frequently Asked Questions</h2>
            </div>

            {FAQ_ITEMS.map((item, idx) => {
              const isOpen = openFaq === idx;
              return (
                <div key={item.q} className="v2-faq-item">
                  <button
                    type="button"
                    className="v2-faq-trigger"
                    aria-expanded={isOpen}
                    onClick={() => setOpenFaq(isOpen ? -1 : idx)}
                  >
                    <span>{item.q}</span>
                    <span style={{ fontSize: "1.2rem", color: "var(--v2-gold)", fontWeight: 700 }}>
                      {isOpen ? "−" : "+"}
                    </span>
                  </button>
                  {isOpen && <div className="v2-faq-body">{item.a}</div>}
                </div>
              );
            })}
          </div>

          {/* Final Web3 CTA Card */}
          <div
            className="v2-band-dark"
            style={{
              marginTop: 48,
              borderRadius: 18,
              padding: "38px 34px",
              border: "1px solid rgba(104, 199, 189, 0.3)",
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 24,
            }}
          >
            <div style={{ maxWidth: 620 }}>
              <span className="v2-eyebrow gold" style={{ marginBottom: 10 }}>
                Ready in Under 5 Minutes
              </span>
              <h2 className="v2-section-h2" style={{ color: "#ffffff", marginBottom: 8 }}>
                Start Monetizing Privacy-Safe Website Data in Real USDC
              </h2>
              <p style={{ color: "rgba(235, 245, 250, 0.82)", marginBottom: 0 }}>
                Sign in with Email or Google, verify one DNS TXT record, drop in one script tag, and
                track live analytics + Hashed-PII CSV exports from your dashboard.
              </p>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
              <button type="button" className="v2-btn v2-btn-gold v2-btn-lg" onClick={onOpenOnboard}>
                Connect Website Now →
              </button>
              <button type="button" className="v2-btn v2-btn-glass v2-btn-lg" onClick={onOpenDevelopers}>
                Explore Developer Docs
              </button>
            </div>
          </div>
        </div>
      </section>
    </main>
  );
}
