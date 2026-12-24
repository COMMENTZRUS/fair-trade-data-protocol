import React, { useEffect, useState } from "react";
import { LearnTopic } from "./LearnPages";
import { DataUnionChatHub } from "./DataUnionChatHub";
import { TalkToUnionsAnimatedVisual } from "./TalkToUnionsAnimatedVisual";
import { BrowserDownloadButtons, CHROME_STORE_URL, FIREFOX_STORE_URL } from "./BrowserDownloadButtons";
import {
  DEFAULT_NODE_URL,
  GITHUB_URL,
  LIVE_ZK_VALIDIUM_PROOFS,
  SOLANA_MAINNET_PROGRAMS,
  SOLANA_MAINNET_USDC_MINT,
} from "../lib/constants";
import { truncateAddress } from "../lib/format";
import { fetchWithTimeout, isSafeArweaveUrl, isSafeSolscanUrl } from "../lib/safeUrls";

interface LandingPageProps {
  isSignedIn: boolean;
  privyEnabled: boolean;
  nodeUrl?: string;
  nodeOnline?: boolean;
  defradbConnected?: boolean;
  onSignIn: () => void;
  onOpenDashboard: () => void;
  onOpenOnboard: () => void;
  onOpenDataUnions?: () => void;
  onOpenUseCases: () => void;
  onOpenLivingHistory?: () => void;
  onOpenPrivateUnions?: () => void;
  onOpenCleanRooms?: () => void;
  onOpenComplianceProofs?: () => void;
  onOpenAntiReconstruction?: () => void;
  onOpenLearn: (topic: LearnTopic) => void;
  onOpenDevelopers: () => void;
  copyText?: (label: string, text: string) => void;
}

const WHY_BENEFITS = [
  {
    badge: "Bank-Grade Shield",
    badgeClass: "v2-pill aqua",
    title: "Credit-Card-Level Protection by Default",
    desc: "Just like payment processors never let raw credit card numbers float across the web, FTDP strips personal info inside your visitor's browser before anything leaves their device.",
  },
  {
    badge: "Customer Loyalty",
    badgeClass: "v2-pill live",
    title: "Turn Privacy Into Customer Trust",
    desc: "Shoppers and readers stick with brands that respect them. Replace creepy third-party spyware pixels with real on/off consent switches your visitors actually control.",
  },
  {
    badge: "Lower Risk",
    badgeClass: "v2-pill",
    title: "Dramatically Cut Breach & Compliance Risk",
    desc: "Because names, emails, passwords, and payment fields are never shared with advertisers, you reduce GDPR/CCPA exposure and eliminate toxic personal data leaks.",
  },
  {
    badge: "Fair Revenue",
    badgeClass: "v2-pill gold",
    title: "Keep 96.5% of the Value You Create",
    desc: "Stop handing your audience insights to ad-tech middlemen for pennies. Pool safe, anonymous browsing trends into a Data Union and earn direct US Dollar (USDC) payouts.",
  },
];

const PROTOCOL_LAYERS = [
  {
    num: "01",
    tag: "Inside the Browser",
    title: "Browser Privacy Shield",
    subtitle: "Blocks passwords, credit cards, and private cookies right on the visitor's device before anything is sent.",
    guarantees: [
      "Automatically shreds passwords, credit card numbers, CVVs, SSNs, file uploads, login cookies, and inline emails/phones locally",
      "Auto-captures news topics, SPA route changes, active reading time, outbound story clicks, sanitized search, returning-reader cohorts, and v1.5.0 timestamped compliance opt-in proofs",
      "Replaces visitor IDs with an irreversible one-way code so nobody can trace a trend back to a person",
      "Respects each visitor's exact consent switches and stays locked exclusively to your verified website domain",
    ],
    codeTitle: "ftdp-snippet.js v1.5.0 · Safe Browser Output",
    code: `// Only safe anonymous trends leave the browser (0 personal info)
{
  "deploymentId": "0x8a4f...92c1",
  "uidHash": "0x7f1e...4d8a",
  "flags": "11", // Visitor opted in to Analytics + News + Fair Ads
  "anon": {
    "event": "article_read_complete",
    "topic": "artificial-intelligence",
    "maxScrollPct": 88,
    "activeReadSeconds": 47,
    "isReturningReader": true,
    "trafficChannel": "social"
  }
}`,
  },
  {
    num: "02",
    tag: "Consent & Verification",
    title: "Verified Website & Consent Proof",
    subtitle: "Confirms you own your site, snapshots proportional shares & zero-PII RISC Zero proofs daily at 3:00 AM ET on Solana & Arweave, and honors on-chain opt-outs.",
    guarantees: [
      "One quick DNS TXT record proves domain ownership and blocks unauthorized traffic automatically",
      "Every 10 minutes, a tiny math proof (piiFields: 0) is timestamped on Solana and saved permanently on Arweave — never raw user data",
      "Even if a server goes offline or ignores a request, anyone can force-revoke consent directly on Solana with a signed message",
      "Download a clean Hashed-PII CSV anytime or connect over open-source REST & Remote MCP (/mcp)",
    ],
    codeTitle: "FTDP_CONSENT_V1 · Dual-Anchored Proof Receipt (Solana + Arweave)",
    code: `{
  "format": "FTDP_CONSENT_V1",
  "receiptId": "rcpt_9c4e71a2b8f0",
  "unionId": "du_topnews_crypto_pulse",
  "contributorCount": 42,
  "consentRoot": "0x4c9b82a1...f713e9",
  "piiFields": 0,
  "arweaveUrl": "${LIVE_ZK_VALIDIUM_PROOFS.arweaveReceiptUrl}",
  "solanaMemoAnchor": "${LIVE_ZK_VALIDIUM_PROOFS.solanaDualAnchorUrl}"
}`,
  },
  {
    num: "03",
    tag: "Two-Box Isolation",
    title: "Safe Trends Box vs. Locked Private Vault",
    subtitle: "Safe anonymous trends sync across community nodes; personal info stays locked locally — optionally with a key only you hold.",
    guarantees: [
      "Box 1 (Anonymous Trends): Safe signals like 'visitor read a tech article' pool together and sync across federated community nodes",
      "Box 2 (Locked Private Vault): Optional personal fields are bank-encrypted (AES-256) locally and blocked from buyers and peer sync",
      "Optional 'only-you-hold-the-key' mode (v1-client:) lets users wrap private vault data so not even the server operator can unlock it",
      "Powered by open-source Source Network defradb.rs — independent operators can run read/verify replicas in one command",
    ],
    codeTitle: "Two-Box Storage Isolation (Conceptual Summary — see node/defradb/schemas/)",
    code: `// Conceptual summary of FtdpAnonRecord vs local-only FtdpPiiVault
type FtdpAnonRecord {
  recordId: String @index(unique: true)
  uidHash: String @index
  flags: String
  anonJson: String   // 100% privacy-safe trends (synced peer-to-peer)
}

type FtdpPiiVault {
  piiCiphertext: String // AES-256-GCM local safe (never synced; optional v1-client: user key)
}`,
  },
  {
    num: "04",
    tag: "Direct Payouts",
    title: "Automatic US Dollar (USDC) Payouts",
    subtitle: "Advertiser payments split automatically — 96.5% straight to participating websites with zero crypto tokens.",
    guarantees: [
      "96.5% of campaign revenue goes directly to participating websites; 3.5% funds open-source public goods",
      "Transparent automated accounting prevents dilution and pays every site in exact proportion to its contribution",
      "Instant claiming scales to 100,000+ websites with less than $0.001 in network fees",
      "Withdraw in digital US Dollars (USDC) to your Solana or Ethereum wallet anytime",
    ],
    codeTitle: "Live Solana Mainnet Payout Programs",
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
    code: `<!-- Drop 1 lightweight tag into your website <head> (v1.5.0) -->
<script src="https://fairtradedata.org/sdk/ftdp-snippet.js"></script>
<script>
  FTDP.init({
    endpoint: "${DEFAULT_NODE_URL}",
    deploymentId: "your-verified-site-id",
    consentFlags: "11",
    payoutRail: "solana-usdc",
    autoCapture: { pageViews: true, clicks: true, scrollDepth: true, forms: true, cookies: true },
    compliance: { policyVersion: "2026-01", defaultListSlug: "newsletter" }
  });
</script>`,
  },
  {
    id: "sdk",
    label: "2. x402 / MCP",
    code: `import { FtdpAgentClient, createVercelAiTools } from "@ftdp/agent-sdk";

// Autonomous AI agents discover, pay via HTTP 402 USDC & verify receipts
const agent = new FtdpAgentClient({
  baseUrl: "${DEFAULT_NODE_URL}",
  agentKey: "ftdp_agt_...",
  x402Pay: panoramaUsdcPayHandler, // Automatic 402 -> Solana USDC -> retry
});

const { data, receipt } = await agent.queryUnion("du_topnews_crypto_pulse");
// receipt.format === "FTDP_CONSENT_V1" && receipt.piiFields === 0`,
  },
  {
    id: "payout",
    label: "3. USDC Split",
    code: `// Automatic US Dollar (USDC) Revenue Split (Ads + AI Agent Queries)
{
  "buyer": "Panorama Campaign #412 / x402 AI Agent Query",
  "grossSettlement": "10,000.00 USDC",
  "publisherPool (96.5%)": "9,650.00 USDC",
  "foundationGoods (3.5%)": "350.00 USDC",
  "payoutRails": ["Solana USDC (<$0.001)", "Ethereum USDC"],
  "receipt": "FTDP_CONSENT_V1 (piiFields: 0)"
}`,
  },
];

const FAQ_ITEMS = [
  {
    q: "Why should websites treat behavioral data like credit card data?",
    a: "Every click, search, and page view reveals deeply personal habits about your visitors. For decades, websites locked credit cards in secure payment vaults while letting ad trackers freely scoop up browsing behavior. Fair Trade Data applies that exact same vault-first standard to behavioral data — keeping personal identity locked away while still letting websites earn fair revenue from safe, anonymous trends.",
  },
  {
    q: "Which Data Union should I pick if I am connecting a website today?",
    a: "Pick Panorama Behavioral Ad Data Union (Solana Mainnet-Beta — USDC MultiSplitter). It is live today, pays 100% in US Dollars (USDC) with zero custom tokens, and connects your website's anonymous trends directly to ethical advertisers on Panorama Protocol.",
  },
  {
    q: "Do I need to be a crypto developer or buy a special token?",
    a: "Not at all. Sign in with Email or Google (which automatically sets up your US Dollar payout wallet), verify one DNS record, and paste one lightweight line of code into your website. There is no volatile token to buy or manage — everything settles in USDC (digital US dollars).",
  },
  {
    q: "How do I know passwords, credit cards, or customer emails are never shared?",
    a: "Our browser privacy shield permanently blocks passwords, credit card numbers, CVVs, SSNs, file uploads, and login cookies inside the visitor's browser before anything is transmitted. Personal info like customer emails stays encrypted locally inside a private vault that data buyers can never access.",
  },
  {
    q: "How do AI agents pay my website for anonymous trends?",
    a: "Autonomous AI agents discover your Data Union through /.well-known/agent.json, /llms.txt, or our hosted Remote MCP server (/mcp). When an agent requests a zero-PII cohort, FTDP replies with an HTTP 402 (x402) USDC invoice. Once paid on Solana, the agent receives the anonymous trends plus a signed FTDP_CONSENT_V1 receipt, and 96.5% of the USDC automatically flows to participating websites. You stay in complete control with Steward Agent pricing bounds, daily spend caps, and a 1-click Emergency Kill Switch in your dashboard.",
  },
  {
    q: "Can I add multiple websites under one account?",
    a: "Yes. Your publisher dashboard supports unlimited websites under a single login — each with its own domain lock, consent switches, live 3D analytics charts, Agent Economy controls, and one-click Hashed-PII CSV export.",
  },
  {
    q: "What is a ZK-Validium, and does my personal data ever go on Solana or Arweave?",
    a: "Think of it like a sealed bank vault paired with a public notary receipt. Your actual browsing data and any optional personal info stay off-chain in private, GDPR-deletable vaults — NEVER uploaded to Solana or Arweave. Only a tiny public math receipt proving zero personal info was shared (piiFields: 0) is timestamped on Solana and saved permanently on Arweave so anyone can double-check it forever.",
  },
  {
    q: "What if a server goes offline or ignores my request to stop sharing?",
    a: "Nobody gets locked in. You can point the Living History browser extension's proof checker at any independent community FTDP server, or use the Escape Hatch to pause sharing immediately and prepare an unsigned opt-out note for your Solana wallet to sign and publish on-chain. Participating nodes watch Solana automatically and drop revoked consent from future math proofs.",
  },
];

export function LandingPage({
  isSignedIn,
  nodeUrl = DEFAULT_NODE_URL,
  nodeOnline = true,
  defradbConnected = true,
  onSignIn,
  onOpenDashboard,
  onOpenOnboard,
  onOpenDataUnions,
  onOpenUseCases,
  onOpenLivingHistory,
  onOpenPrivateUnions,
  onOpenCleanRooms,
  onOpenComplianceProofs,
  onOpenAntiReconstruction,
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

  const [liveProofLinks, setLiveProofLinks] = useState<{
    arweaveUrl: string;
    solanaUrl: string;
    unionCount: number | null;
  }>({
    arweaveUrl: LIVE_ZK_VALIDIUM_PROOFS.arweaveReceiptUrl,
    solanaUrl: LIVE_ZK_VALIDIUM_PROOFS.solanaDualAnchorUrl,
    unionCount: null,
  });

  useEffect(() => {
    let cancelled = false;
    const base = (nodeUrl || DEFAULT_NODE_URL).replace(/\/+$/, "");
    (async () => {
      try {
        const res = await fetchWithTimeout(`${base}/v1/zk/receipts`);
        if (!res.ok) return;
        const json = (await res.json()) as {
          arweaveUrl?: unknown;
          unionCount?: unknown;
          solanaAnchor?: { latestEpochAnchor?: { explorerUrl?: unknown } };
        };
        if (cancelled) return;
        const nextArweave = isSafeArweaveUrl(json.arweaveUrl)
          ? json.arweaveUrl
          : LIVE_ZK_VALIDIUM_PROOFS.arweaveReceiptUrl;
        const nextSolana = isSafeSolscanUrl(json.solanaAnchor?.latestEpochAnchor?.explorerUrl)
          ? json.solanaAnchor!.latestEpochAnchor!.explorerUrl
          : LIVE_ZK_VALIDIUM_PROOFS.solanaDualAnchorUrl;
        setLiveProofLinks({
          arweaveUrl: nextArweave,
          solanaUrl: nextSolana,
          unionCount: typeof json.unionCount === "number" ? json.unionCount : null,
        });
      } catch {
        // Keep verified fallback proof links
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [nodeUrl]);

  const currentHeroTab = HERO_TABS.find((t) => t.id === heroTab) || HERO_TABS[0];
  const currentLayer = PROTOCOL_LAYERS[activeLayer];

  function handleCopy(label: string, text: string) {
    if (copyText) {
      copyText(label, text);
    } else if (navigator.clipboard) {
      void navigator.clipboard.writeText(text).catch(() => {});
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
                Solana Mainnet-Beta · 100% USDC · AI-Agent Ready (x402 &amp; MCP)
              </div>

              <h1 className="v2-hero-title">
                A Privacy-First{" "}
                <span className="v2-gradient-text">Behavioral Data Layer</span>{" "}
                for the Open Web.
              </h1>

              <p className="v2-hero-sub">
                We treat website behavioral data as carefully and securely as{" "}
                <strong style={{ color: "#ffffff" }}>credit card data</strong>. Let ethical
                advertisers and{" "}
                <strong style={{ color: "#ffffff" }}>autonomous AI agents</strong> pay for safe,
                anonymous trends in USDC — keep{" "}
                <strong style={{ color: "#fde09b" }}>96.5% of every payout</strong> with zero
                personal info shared and zero custom tokens.
              </p>

              <div className="v2-hero-actions">
                <button type="button" className="v2-btn v2-btn-gold v2-btn-lg" onClick={onOpenOnboard}>
                  Connect Your Website →
                </button>
                {onOpenDataUnions && (
                  <button type="button" className="v2-btn v2-btn-glass v2-btn-lg" onClick={onOpenDataUnions}>
                    Browse Live Data Unions
                  </button>
                )}
                <button type="button" className="v2-btn v2-btn-glass v2-btn-lg" onClick={onOpenDevelopers}>
                  Read Developer Docs
                </button>
              </div>

              <div className="v2-hero-trust-row">
                <span className="v2-hero-trust-item">✓ Credit-Card-Grade Privacy</span>
                <span className="v2-hero-trust-item">✓ Real US Dollars (USDC)</span>
                <span className="v2-hero-trust-item">✓ Native x402 &amp; MCP Server</span>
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
                      <strong style={{ fontFamily: "var(--ftd-font-body)", fontSize: "0.95rem", fontWeight: 700, color: "#ffffff" }}>
                        FTDP Mainnet Stack
                      </strong>
                      <span className="v2-pill dark-live">
                        {nodeOnline ? "Node Online" : "Mainnet"}
                      </span>
                    </div>
                    <div style={{ fontSize: "0.75rem", color: "#a8cadc", marginTop: 3 }}>
                      Encrypted Private Vault {defradbConnected ? "Synced" : "Ready"} · Direct USDC Payouts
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
              <div className="v2-metric-label">Website Revenue Share</div>
              <div className="v2-metric-value">96.5% / 3.5%</div>
              <div className="v2-metric-sub">96.5% Sites · 3.5% Foundation</div>
            </div>
            <div className="v2-metric-tile">
              <div className="v2-metric-label">Paid In Digital Dollars</div>
              <div className="v2-metric-value">100% USDC</div>
              <div className="v2-metric-sub">Solana &amp; Ethereum Rails</div>
            </div>
            <div className="v2-metric-tile">
              <div className="v2-metric-label">Instant Payout Cost</div>
              <div className="v2-metric-value">&lt; $0.001</div>
              <div className="v2-metric-sub">Fast Direct Settlement</div>
            </div>
            <div className="v2-metric-tile">
              <div className="v2-metric-label">Personal Info Shared</div>
              <div className="v2-metric-value">0 Bytes</div>
              <div className="v2-metric-sub">Credit-Card-Grade Vault</div>
            </div>
            <div className="v2-metric-tile">
              <div className="v2-metric-label">Live Data Unions</div>
              <div className="v2-metric-value">
                {liveProofLinks?.unionCount ? `${liveProofLinks.unionCount} Active` : "4 Core"}
              </div>
              <div className="v2-metric-sub">Audited On-Chain Pools</div>
            </div>
          </div>
        </div>
      </section>

      {/* ==================== 1B. WHAT DOES A DATA UNION LOOK LIKE? ==================== */}
      <section className="v2-band v2-band-sand" style={{ paddingTop: 38, paddingBottom: 38 }}>
        <div className="v2-container">
          <div style={{ textAlign: "center", marginBottom: 16 }}>
            <span className="v2-eyebrow">Visual Overview · B2B Data Union</span>
          </div>
          <figure
            style={{
              margin: "0 auto",
              maxWidth: 936,
              background: "#faf7f0",
              borderRadius: 18,
              border: "1px solid rgba(18, 78, 115, 0.16)",
              boxShadow: "0 20px 44px -26px rgba(18, 41, 56, 0.28)",
              overflow: "hidden",
            }}
          >
            <img
              src="/images/what-does-a-data-union-look-like.jpg"
              alt="What Does a Data Union Look Like? B2B websites (News Site, Online Store, Web App) send privacy-filtered trends through a Privacy Shield into the central Data Union to Paid Advertisers, while 96.5% of real USDC revenue flows back to participating websites and 3.5% funds the Fair Trade Data Foundation."
              loading="lazy"
              style={{ width: "100%", height: "auto", display: "block" }}
            />
          </figure>
        </div>
      </section>

      {/* ==================== 2. WHY FAIR TRADE DATA? (NEW MISSION SECTION) ==================== */}
      <section className="v2-band v2-band-cream">
        <div className="v2-container">
          <span className="v2-eyebrow">The Mission · Credit-Card-Grade Data Care</span>
          <h2 className="v2-section-h2">Why Fair Trade Data?</h2>
          <p className="v2-section-lead" style={{ maxWidth: 780 }}>
            You would never hand your customers&apos; credit card numbers to a random third-party
            tracker — so why does the web hand over their browsing habits every day?{" "}
            <strong>
              Fair Trade Data treats all web behavioral data as carefully and securely as sensitive
              credit card data
            </strong>
            , locking personal identity in an encrypted vault while letting websites earn fair US
            dollar payouts from safe, anonymous trends.
          </p>

          <div className="v2-grid-4" style={{ marginBottom: 22 }}>
            {WHY_BENEFITS.map((item) => (
              <div key={item.title} className="v2-card" style={{ padding: 18 }}>
                <span className={item.badgeClass} style={{ marginBottom: 10 }}>
                  {item.badge}
                </span>
                <h3
                  style={{
                    fontFamily: "var(--ftd-font-body)",
                    fontSize: "1.02rem",
                    fontWeight: 700,
                    letterSpacing: "-0.015em",
                    color: "var(--v2-navy)",
                    margin: "0 0 7px",
                  }}
                >
                  {item.title}
                </h3>
                <p style={{ fontSize: "0.88rem", color: "var(--v2-slate)", marginBottom: 0, lineHeight: 1.55 }}>
                  {item.desc}
                </p>
              </div>
            ))}
          </div>

          {/* Everyday Credit Card Analogy Comparison Box */}
          <div className="v2-grid-2">
            <div
              className="v2-card"
              style={{
                background: "#fffaf0",
                borderColor: "rgba(228, 156, 48, 0.38)",
                padding: 18,
              }}
            >
              <span className="v2-pill gold" style={{ marginBottom: 8 }}>
                How Credit Cards Work Today
              </span>
              <h3
                style={{
                  fontFamily: "var(--ftd-font-body)",
                  fontSize: "1.02rem",
                  fontWeight: 700,
                  color: "#8a5205",
                  margin: "0 0 6px",
                }}
              >
                Sensitive Numbers Never Leave the Vault
              </h3>
              <p style={{ fontSize: "0.88rem", color: "var(--v2-slate)", marginBottom: 0, lineHeight: 1.55 }}>
                When someone buys from your store, a secure payment vault locks away the raw card
                number and only sends a safe, non-personal approval signal across the network. Nobody
                can steal or resell the customer&apos;s card details.
              </p>
            </div>

            <div className="v2-card v2-card-primary" style={{ padding: 18 }}>
              <span className="v2-pill live" style={{ marginBottom: 8 }}>
                How Fair Trade Data Works
              </span>
              <h3
                style={{
                  fontFamily: "var(--ftd-font-body)",
                  fontSize: "1.02rem",
                  fontWeight: 700,
                  color: "#15803d",
                  margin: "0 0 6px",
                }}
              >
                The Exact Same Standard for Browsing Behavior
              </h3>
              <p style={{ fontSize: "0.88rem", color: "var(--v2-slate)", marginBottom: 0, lineHeight: 1.55 }}>
                Names, emails, passwords, and payment details stay locked away or shredded right in
                the browser. Only safe, anonymous trends (like <em>&ldquo;visitor browsed running
                shoes&rdquo;</em>) move to ethical advertisers — and{" "}
                <strong>96.5% of the revenue</strong> comes straight back to participating websites in
                real USDC.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* ==================== 7B. LIVING HISTORY APP & LIGHT NODE ==================== */}
      <section id="fair-trade-data-passport" className="v2-band v2-band-dark">
        <div className="v2-container">
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 340px), 1fr))",
              gap: 32,
              alignItems: "center",
            }}
          >
            {/* Left: Plain-English Copy + Install Steps + CTA */}
            <div>
              <span className="v2-eyebrow gold" style={{ marginBottom: 10 }}>
                Living History App · Free Browser Extension · Zero Wallet Setup
              </span>
              <h2 className="v2-section-h2" style={{ color: "#ffffff", marginBottom: 10 }}>
                Save Your Living History, Chat With Past Research &amp; Support Verified Publishers
              </h2>
              <p
                style={{
                  color: "rgba(235, 245, 250, 0.86)",
                  fontSize: "0.96rem",
                  lineHeight: 1.62,
                  marginBottom: 18,
                }}
              >
                Install the open-source <strong style={{ color: "#ffffff" }}>Living History App</strong> with{" "}
                <strong style={{ color: "#68c7bd" }}>zero account or wallet setup</strong>. Your non-sensitive
                browsing is organized privately right on your device so you can{" "}
                <strong style={{ color: "#68c7bd" }}>search or chat with sessions from months ago</strong> — while
                your built-in Light Node quietly verifies that Data Unions remain zero-PII and untampered.
              </p>

              <div style={{ display: "grid", gap: 10, marginBottom: 20 }}>
                <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
                  <span style={{ color: "#34d399", fontWeight: 800, fontSize: "1rem", lineHeight: 1.35 }}>✓</span>
                  <div style={{ fontSize: "0.88rem", color: "#dcebf3", lineHeight: 1.5 }}>
                    <strong style={{ color: "#ffffff" }}>Built-In AI Memory Chat &amp; Looking Back:</strong>{" "}
                    Ask plain-English questions like <em>&quot;What was I researching 6 months ago?&quot;</em>, reopen
                    an entire session&apos;s tabs in one click, or copy clean Markdown into Claude, ChatGPT, or Cursor.
                  </div>
                </div>
                <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
                  <span style={{ color: "#34d399", fontWeight: 800, fontSize: "1rem", lineHeight: 1.35 }}>✓</span>
                  <div style={{ fontSize: "0.88rem", color: "#dcebf3", lineHeight: 1.5 }}>
                    <strong style={{ color: "#ffffff" }}>Checks Privacy Math Right in Your Browser (Zero Trust in Servers):</strong>{" "}
                    Every 10 minutes, your browser mathematically verifies the zero-PII proof on your own device and
                    cross-checks public Solana &amp; permanent Arweave receipts — with clickable links right inside Settings.
                  </div>
                </div>
                <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
                  <span style={{ color: "#34d399", fontWeight: 800, fontSize: "1rem", lineHeight: 1.35 }}>✓</span>
                  <div style={{ fontSize: "0.88rem", color: "#dcebf3", lineHeight: 1.5 }}>
                    <strong style={{ color: "#ffffff" }}>You Pick Your Data Unions, Custom Server &amp; 1-Click Opt-Out:</strong>{" "}
                    Check which zero-PII Data Unions receive anonymous topic counts (or uncheck all to stop sharing trends), point verification at any independent community node, or use the Escape Hatch to pause sharing and prepare an unsigned Solana opt-out note.
                  </div>
                </div>
              </div>

              <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                {onOpenLivingHistory && (
                  <button
                    type="button"
                    className="v2-btn v2-btn-primary v2-btn-sm"
                    onClick={onOpenLivingHistory}
                  >
                    Explore the Light Node Program &amp; Screenshots →
                  </button>
                )}
                <a
                  href={`${GITHUB_URL}/tree/main/apps/passport-extension`}
                  target="_blank"
                  rel="noreferrer"
                  className="v2-btn v2-btn-glass v2-btn-sm"
                  style={{ textDecoration: "none" }}
                >
                  Inspect Open-Source Code on GitHub ↗
                </a>
              </div>
            </div>

            {/* Right: Real v3.7.0 Extension Screenshot Showcase */}
            <div
              style={{
                maxWidth: 400,
                width: "100%",
                margin: "0 auto",
                display: "flex",
                flexDirection: "column",
                gap: 10,
              }}
            >
              <div
                style={{
                  borderRadius: 18,
                  overflow: "hidden",
                  border: "1.5px solid rgba(104, 199, 189, 0.38)",
                  boxShadow: "0 22px 48px rgba(0, 0, 0, 0.45)",
                  background: "#071824",
                }}
              >
                <img
                  src="/images/living-history-v3-history.png"
                  alt="Living History App browser extension showing Looking Back memory card, reading depth and shopping intent badges, and saved sessions"
                  loading="lazy"
                  style={{ width: "100%", height: "auto", display: "block" }}
                />
              </div>
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  justifyContent: "center",
                  gap: 6,
                  fontSize: "0.72rem",
                  fontWeight: 700,
                }}
              >
                <span style={{ background: "rgba(52,211,153,0.14)", color: "#6ee7b7", border: "1px solid rgba(52,211,153,0.35)", padding: "3px 9px", borderRadius: 999 }}>
                  ✓ Zero Keystrokes · 0 Bytes PII
                </span>
                <span style={{ background: "rgba(104,199,189,0.14)", color: "#99e6de", border: "1px solid rgba(104,199,189,0.35)", padding: "3px 9px", borderRadius: 999 }}>
                  ✓ In-Browser Proof Check · Solana + Arweave
                </span>
              </div>
            </div>
          </div>

          {/* Full-Width High-Contrast Download CTA */}
          <div style={{ marginTop: 28 }}>
            <BrowserDownloadButtons title="Install Living History App — Official Extension Stores" />
          </div>
        </div>
      </section>

      {/* ==================== 4. LIVE DATA UNIONS EXPLORER ==================== */}
      <section className="v2-band v2-band-cream">
        <div className="v2-container">
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", justifyContent: "space-between", gap: 16, marginBottom: 20 }}>
            <div>
              <span className="v2-eyebrow">Shared Revenue Pools</span>
              <h2 className="v2-section-h2" style={{ marginBottom: 6 }}>
                Join a Data Union Like a Co-Op — Not a Data Broker
              </h2>
              <p className="v2-section-lead" style={{ marginBottom: 0 }}>
                Think of a Data Union like a farmers&apos; co-op for safe, anonymous web trends.
                Most websites join Pool #1 for automatic US Dollar payouts with zero tokens to manage.
              </p>
            </div>
            <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={() => onOpenLearn("data-unions")}>
              Compare All 5 Pools →
            </button>
          </div>

          <div className="v2-grid-2">
            {/* Union #1: Flagship Recommended */}
            <div className="v2-card v2-card-primary">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
                <span className="v2-pill live">● Live Now · Best for 99% of Sites</span>
                <span className="v2-pill gold">100% US Dollars (USDC)</span>
              </div>
              <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1.16rem", fontWeight: 700, letterSpacing: "-0.015em", color: "var(--v2-navy)", margin: "0 0 8px" }}>
                1. Panorama Behavioral Ad Data Union
              </h3>
              <p style={{ fontSize: "0.9rem", color: "var(--v2-slate)", marginBottom: 12 }}>
                Our flagship pool for everyday websites. Share privacy-safe shopping and reading
                trends with ethical advertisers on Panorama Protocol and earn automatic US Dollar
                payouts based on your verified traffic.
              </p>
              <div style={{ fontSize: "0.84rem", marginBottom: 14, padding: "10px 12px", borderRadius: 9, background: "rgba(22, 163, 74, 0.06)", border: "1px solid rgba(22, 163, 74, 0.2)" }}>
                <strong>Best fit:</strong> Online stores (Shopify, WooCommerce), news &amp; media sites
                (like Top News), blogs, review sites, and SaaS communities.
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
                    Verify On-Chain ↗
                  </a>
                  <button type="button" className="v2-btn v2-btn-primary v2-btn-sm" onClick={onOpenOnboard}>
                    Join This Pool
                  </button>
                </div>
              </div>
            </div>

            {/* Union #2: Token-2022 Transfer-Hook */}
            <div className="v2-card">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
                <span className="v2-pill aqua">● Live Now · Fixed-Share Alliances</span>
                <span className="v2-pill">Transferable Shares</span>
              </div>
              <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1.16rem", fontWeight: 700, letterSpacing: "-0.015em", color: "var(--v2-navy)", margin: "0 0 8px" }}>
                2. Fixed-Share Syndicate Data Union
              </h3>
              <p style={{ fontSize: "0.9rem", color: "var(--v2-slate)", marginBottom: 12 }}>
                Built like dividend-paying co-op shares for partner organizations with contractual
                ownership splits. If a partner sells or transfers shares, future US Dollar payouts
                automatically follow the new owner while past earnings stay with the seller.
              </p>
              <div style={{ fontSize: "0.84rem", marginBottom: 14, padding: "10px 12px", borderRadius: 9, background: "var(--v2-sand)", border: "1px solid var(--v2-border)" }}>
                <strong>Best fit:</strong> Multi-company media alliances (e.g. 40% / 35% / 25% fixed
                splits), research consortia, and licensed AI data collectives.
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
                    Verify On-Chain ↗
                  </a>
                  <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={onOpenDevelopers}>
                    Technical Details
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Collapsible Reference Cascading EVM Unions */}
          <div style={{ marginTop: 16 }}>
            <button
              type="button"
              className="v2-btn v2-btn-outline v2-btn-sm"
              onClick={() => setShowStagingUnions((s) => !s)}
            >
              {showStagingUnions
                ? "Hide Developer Demo Pools (#3–#5) ▴"
                : "View Developer Demo Pools (#3–#5) ▾"}
            </button>

            {showStagingUnions && (
              <div className="v2-grid-3" style={{ marginTop: 14 }}>
                <div className="v2-card" style={{ padding: 16 }}>
                  <span className="v2-pill demo" style={{ marginBottom: 8 }}>Syndication Co-op · News Data Union</span>
                  <h4 style={{ margin: "0 0 6px", color: "var(--v2-navy)" }}>News Data Union — Local Journalism Co-op</h4>
                  <p style={{ fontSize: "0.84rem", marginBottom: 0 }}>
                    Pools local newsrooms, niche blogs &amp; Top News-style aggregators into one
                    1-click buyable network for national advertisers — synced via federated DefraDB,
                    proven daily at 3:00 AM ET with RISC Zero, and settled dynamically via Solana
                    MultiSplitter USDC with zero 40–60% ad-tech cut.
                  </p>
                </div>
                <div className="v2-card" style={{ padding: 16 }}>
                  <span className="v2-pill demo" style={{ marginBottom: 8 }}>Staging Demo · Child Pool</span>
                  <h4 style={{ margin: "0 0 6px", color: "var(--v2-navy)" }}>Panorama Contributor Pool</h4>
                  <p style={{ fontSize: "0.84rem", marginBottom: 0 }}>
                    Demo example showing how a partner ad cohort automatically pulls its share from
                    an umbrella pool in one click.
                  </p>
                </div>
                <div className="v2-card" style={{ padding: 16 }}>
                  <span className="v2-pill demo" style={{ marginBottom: 8 }}>Staging Demo · Child Pool</span>
                  <h4 style={{ margin: "0 0 6px", color: "var(--v2-navy)" }}>Top News Contributor Pool</h4>
                  <p style={{ fontSize: "0.84rem", marginBottom: 0 }}>
                    Demo example showing how a flagship publisher splits umbrella revenue among its
                    own writers and domains. <em>(Live sites join Pool #1 above.)</em>
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* ==================== 4B. ENTERPRISE MARKETPLACE: PRIVATE UNIONS & DATA CLEAN ROOMS ==================== */}
      <section id="enterprise-marketplace" className="v2-band v2-band-sand">
        <div className="v2-container">
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", justifyContent: "space-between", gap: 16, marginBottom: 22 }}>
            <div>
              <span className="v2-eyebrow gold">Enterprise Data Marketplace · Built in the USA</span>
              <h2 className="v2-section-h2" style={{ marginBottom: 6 }}>
                Private Data Unions &amp; Enterprise Data Clean Rooms
              </h2>
              <p className="v2-section-lead" style={{ marginBottom: 0, maxWidth: 780 }}>
                Everything enterprise teams wanted from Ocean Protocol and Snowflake Clean Rooms — without volatile tokens,
                complex CLI tooling, or handing over raw customer lists. Settled directly in US Dollars (USDC).
              </p>
            </div>
          </div>

          <div className="v2-grid-2" style={{ marginBottom: 18 }}>
            <div className="v2-card v2-card-primary" style={{ padding: 24 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
                <span className="v2-pill aqua">Invite-Only · Permissioned</span>
                <span className="v2-pill gold">PrivateDataUnionRegistry.sol</span>
              </div>
              <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1.22rem", fontWeight: 700, color: "var(--v2-navy)", margin: "0 0 8px" }}>
                Private Data Unions
              </h3>
              <p style={{ fontSize: "0.91rem", color: "var(--v2-slate)", lineHeight: 1.56, marginBottom: 14 }}>
                Spin up closed, non-permissionless data co-ops for vetted media alliances, retail networks, or internal
                enterprise partners. Control every member and buyer on-chain via allowlists, single-use invite codes, and
                a 1-click pause switch — with automatic USDC payouts.
              </p>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 16, fontSize: "0.78rem", fontWeight: 600 }}>
                <span className="v2-pill live">US-CCPA &amp; SOC 2 Profiles</span>
                <span className="v2-pill">Custom Revenue Splits</span>
                <span className="v2-pill">0 Bytes Raw PII</span>
              </div>
              {onOpenPrivateUnions && (
                <button type="button" className="v2-btn v2-btn-primary" onClick={onOpenPrivateUnions}>
                  Launch Private Union Studio →
                </button>
              )}
            </div>

            <div className="v2-card" style={{ padding: 24, borderColor: "rgba(228, 156, 48, 0.42)", background: "#fffdf8" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
                <span className="v2-pill gold">Zero-Row Compute · k-Anon + ε-DP</span>
                <span className="v2-pill">DataCleanRoomEscrow.sol</span>
              </div>
              <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1.22rem", fontWeight: 700, color: "var(--v2-navy)", margin: "0 0 8px" }}>
                Enterprise Data Clean Rooms
              </h3>
              <p style={{ fontSize: "0.91rem", color: "var(--v2-slate)", lineHeight: 1.56, marginBottom: 14 }}>
                Match customer overlap, measure closed-loop ad attribution &amp; ROAS, or score AI/RAG readiness across
                companies without ever sharing raw customer lists. Browser-side SHA-256 hashing, k-anonymity cohort
                suppression, Discrete Gaussian (zCDP), and per-key privacy odometers enforced end-to-end.
              </p>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 16, fontSize: "0.78rem", fontWeight: 600 }}>
                <span className="v2-pill aqua">Live No-Login Simulator</span>
                <span className="v2-pill">Approved Algo Allowlist</span>
                <span className="v2-pill">Immutable Audit Log</span>
              </div>
              {onOpenCleanRooms && (
                <button type="button" className="v2-btn v2-btn-gold" onClick={onOpenCleanRooms}>
                  Open Data Clean Room Studio →
                </button>
              )}
            </div>
          </div>

          <div
            className="v2-card"
            style={{
              padding: 24,
              marginBottom: 18,
              borderColor: "rgba(38, 128, 108, 0.38)",
              background: "linear-gradient(145deg, #f3fbf8, #ffffff)",
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 18,
            }}
          >
            <div style={{ flex: "1 1 520px", minWidth: 260 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
                <span className="v2-pill live">GDPR · CCPA / CPRA · EU AI Act</span>
                <span className="v2-pill aqua">ftdp-snippet.js v1.5.0</span>
                <span className="v2-pill">196B Groth16 Exclusion Proofs</span>
              </div>
              <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1.22rem", fontWeight: 700, color: "var(--v2-navy)", margin: "0 0 8px" }}>
                Compliance Proof-as-a-Service &amp; Auto-Compliant Smart Contact Lists
              </h3>
              <p style={{ fontSize: "0.91rem", color: "var(--v2-slate)", lineHeight: 1.56, margin: 0 }}>
                Even if you never sell data, prove every opt-in and opt-out with court-verifiable math instead of static PDF
                policies. Drop 3 lines of HTML to record timestamped opt-in hashes, honor zero-email opt-outs &amp; GDPR Art. 17
                erasure automatically, export scrubbed <strong>HubSpot, Klaviyo, Mailchimp &amp; CSV</strong> Smart Contact Lists,
                and hand regulators a public zero-PII exclusion proof anytime.
              </p>
            </div>
            {onOpenComplianceProofs && (
              <div style={{ flex: "0 0 auto" }}>
                <button type="button" className="v2-btn v2-btn-primary" onClick={onOpenComplianceProofs}>
                  Launch Compliance Proof Studio →
                </button>
              </div>
            )}
          </div>

          <div className="v2-grid-4">
            {[
              { title: "100% US Dollars (USDC)", sub: "No volatile marketplace tokens or liquidity pool fees to manage." },
              { title: "2-Minute No-Code Setup", sub: "Point-and-click enterprise studio instead of complex CLI scripts." },
              { title: "On-Chain Guardrails", sub: "Allowlists, pause switches & k-anonymity floors enforced in Solidity." },
              { title: "AI-Agent Ready", sub: "Built-in x402 billing, MCP tools & FTDP_CONSENT_V1 audit receipts." },
            ].map((item) => (
              <div key={item.title} className="v2-card" style={{ padding: 14, background: "#ffffff" }}>
                <div style={{ fontWeight: 700, fontSize: "0.88rem", color: "var(--v2-navy)", marginBottom: 4 }}>✓ {item.title}</div>
                <div style={{ fontSize: "0.8rem", color: "var(--v2-slate)", lineHeight: 1.45 }}>{item.sub}</div>
              </div>
            ))}
          </div>
          {onOpenAntiReconstruction && (
            <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", gap: 10, marginTop: 18 }}>
              <button
                type="button"
                className="v2-btn v2-btn-outline v2-btn-sm"
                onClick={onOpenAntiReconstruction}
              >
                🛡️ Data Attacks: See how FTDP prevents reconstruction &amp; re-identification →
              </button>
            </div>
          )}
        </div>
      </section>

      {/* ==================== 2C. TALK TO YOUR DATA UNIONS (DEDICATED HOMEPAGE SECTION) ==================== */}
      <section id="talk-to-your-data-unions" className="v2-band v2-band-dark">
        <div className="v2-container">
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "flex-end",
              justifyContent: "space-between",
              gap: 16,
              marginBottom: 20,
            }}
          >
            <div>
              <span className="v2-eyebrow gold">Interactive · Live Zero-PII Intelligence</span>
              <h2 className="v2-section-h2" style={{ color: "#ffffff", marginBottom: 6 }}>
                Talk to Your Data Unions
              </h2>
              <p
                style={{
                  color: "rgba(235, 245, 250, 0.84)",
                  maxWidth: 740,
                  marginBottom: 0,
                  fontSize: "0.96rem",
                  lineHeight: 1.58,
                }}
              >
                Chat directly with any live Fair Trade Data Union to see what anonymous trends are
                inside and what you can build with them — then copy the union&apos;s knowledge
                straight into <strong style={{ color: "#ffffff" }}>Claude, ChatGPT, Gemini, or Cursor</strong>{" "}
                in one click.
              </p>
            </div>
            <button
              type="button"
              className="v2-btn v2-btn-gold v2-btn-sm"
              onClick={isSignedIn ? onOpenDashboard : onSignIn}
            >
              {isSignedIn ? "Open Private Site Chat →" : "Sign In to Talk to Your Own Site →"}
            </button>
          </div>

          <TalkToUnionsAnimatedVisual
            onJumpToLive={() => {
              const el = document.getElementById("union-chat-studio");
              el?.scrollIntoView({ behavior: "smooth", block: "start" });
            }}
          />

          <DataUnionChatHub nodeUrl={nodeUrl} copyText={copyText} />

          {/* 3-Card Strip: Public Union Chat vs Copy to Your Agent vs Private Owner Dashboard */}
          <div className="v2-grid-3" style={{ marginTop: 18 }}>
            <div className="v2-card-dark" style={{ padding: "13px 15px" }}>
              <div style={{ fontSize: "0.72rem", fontFamily: "var(--v2-mono)", color: "#8ee0d6", textTransform: "uppercase", marginBottom: 4 }}>
                1. Public Union Explorer
              </div>
              <div style={{ fontSize: "0.84rem", color: "#dcebf3", lineHeight: 1.5 }}>
                Anyone can inspect live zero-PII topics, signal counts, schemas, and{" "}
                <code>x402</code> USDC pricing before licensing.
              </div>
            </div>
            <div className="v2-card-dark" style={{ padding: "13px 15px" }}>
              <div style={{ fontSize: "0.72rem", fontFamily: "var(--v2-mono)", color: "#fde68a", textTransform: "uppercase", marginBottom: 4 }}>
                2. Paste Into Your Own Agent
              </div>
              <div style={{ fontSize: "0.84rem", color: "#dcebf3", lineHeight: 1.5 }}>
                Copy a token-counted Markdown brief, Compact JSON snapshot, or live Remote MCP
                config directly into your agent&apos;s context window.
              </div>
            </div>
            <div className="v2-card-dark" style={{ padding: "13px 15px" }}>
              <div style={{ fontSize: "0.72rem", fontFamily: "var(--v2-mono)", color: "#86efac", textTransform: "uppercase", marginBottom: 4 }}>
                3. Private Owner Mode (Dashboard)
              </div>
              <div style={{ fontSize: "0.84rem", color: "#dcebf3", lineHeight: 1.5 }}>
                Signed-in website owners unlock private <strong>Talk to Your Data</strong> with
                per-topic reading depth, outbound clicks, searches &amp; USDC share insights.
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ==================== 3. INTERACTIVE 4-LAYER PROTOCOL STACK ==================== */}
      <section className="v2-band">
        <div className="v2-container">
          <span className="v2-eyebrow">How It Works Under the Hood</span>
          <h2 className="v2-section-h2">Four Simple Safeguards. Zero Black Boxes.</h2>
          <p className="v2-section-lead">
            Click each step below to see how your visitors&apos; privacy stays locked down from the
            moment a page loads to the moment US Dollars land in your wallet.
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
                        fontFamily: "var(--ftd-font-body)",
                        fontSize: "0.98rem",
                        fontWeight: 700,
                        letterSpacing: "-0.015em",
                        margin: "3px 0 4px",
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
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, marginBottom: 10 }}>
                <span className="v2-eyebrow gold" style={{ marginBottom: 0 }}>
                  Step {currentLayer.num} · {currentLayer.tag}
                </span>
                <button
                  type="button"
                  className="v2-copy-btn"
                  onClick={onOpenDevelopers}
                >
                  Developer Docs →
                </button>
              </div>
              <h3 style={{ color: "#ffffff", fontFamily: "var(--ftd-font-body)", fontSize: "1.18rem", fontWeight: 700, letterSpacing: "-0.015em", margin: "0 0 8px" }}>
                {currentLayer.title}
              </h3>
              <ul style={{ margin: "0 0 12px", paddingLeft: 18, color: "rgba(230, 242, 249, 0.86)", fontSize: "0.9rem", lineHeight: 1.5 }}>
                {currentLayer.guarantees.map((g) => (
                  <li key={g} style={{ marginBottom: 4 }}>{g}</li>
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

      {/* ==================== 3B. AGENTIC DATA ECONOMY (x402, MCP, RECEIPTS, STEWARDS) ==================== */}
      <section className="v2-band v2-band-dark">
        <div className="v2-container">
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", justifyContent: "space-between", gap: 16, marginBottom: 22 }}>
            <div>
              <span className="v2-eyebrow gold">New · Agentic Data Economy</span>
              <h2 className="v2-section-h2" style={{ color: "#ffffff", marginBottom: 6 }}>
                Let AI Agents Pay Your Website — Instead of Scraping It
              </h2>
              <p style={{ color: "rgba(235, 245, 250, 0.82)", maxWidth: 740, marginBottom: 0 }}>
                Autonomous AI agents and sister protocol Panorama can discover, verify, and pay for
                zero-PII Data Union feeds programmatically in USDC — with cryptographic consent
                receipts and full operator safety controls built in.
              </p>
            </div>
            <button type="button" className="v2-btn v2-btn-gold v2-btn-sm" onClick={onOpenDevelopers}>
              Explore x402 &amp; MCP Docs →
            </button>
          </div>

          <div className="v2-grid-4" style={{ marginBottom: 18 }}>
            <div className="v2-card-dark" style={{ padding: 18 }}>
              <span className="v2-pill dark-live" style={{ marginBottom: 10 }}>HTTP 402 · x402</span>
              <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1rem", fontWeight: 700, color: "#ffffff", margin: "0 0 7px" }}>
                Pay-Per-Query USDC Licensing
              </h3>
              <p style={{ fontSize: "0.85rem", color: "rgba(225, 240, 248, 0.8)", marginBottom: 0, lineHeight: 1.55 }}>
                Unpaid agent requests receive an HTTP 402 USDC invoice with a single-use nonce and
                15-minute expiry. Verified payments unlock zero-PII trends and auto-credit the 96.5% /
                3.5% split.
              </p>
            </div>

            <div className="v2-card-dark" style={{ padding: 18 }}>
              <span className="v2-pill" style={{ background: "rgba(104, 199, 189, 0.16)", color: "#9ae8df", borderColor: "rgba(104, 199, 189, 0.35)", marginBottom: 10 }}>
                Remote MCP + SDK
              </span>
              <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1rem", fontWeight: 700, color: "#ffffff", margin: "0 0 7px" }}>
                Hosted /mcp Server &amp; @ftdp/agent-sdk
              </h3>
              <p style={{ fontSize: "0.85rem", color: "rgba(225, 240, 248, 0.8)", marginBottom: 0, lineHeight: 1.55 }}>
                Connect Vercel AI SDK, OpenAI Agents, or LangGraph directly to 8 scoped MCP tools
                using revocable, SHA-256 hashed <code>ftdp_agt_...</code> API keys.
              </p>
            </div>

            <div className="v2-card-dark" style={{ padding: 18 }}>
              <span className="v2-pill" style={{ background: "rgba(228, 156, 48, 0.16)", color: "#fde68a", borderColor: "rgba(228, 156, 48, 0.35)", marginBottom: 10 }}>
                FTDP_CONSENT_V1
              </span>
              <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1rem", fontWeight: 700, color: "#ffffff", margin: "0 0 7px" }}>
                Signed Provenance &amp; Zero-PII Receipts
              </h3>
              <p style={{ fontSize: "0.85rem", color: "rgba(225, 240, 248, 0.8)", marginBottom: 0, lineHeight: 1.55 }}>
                Every licensed query returns a tamper-evident <code>FTDP_CONSENT_V1</code> receipt
                proving <code>piiFields: 0</code> and verifiable consent — auditable publicly at{" "}
                <code>/v1/receipts/:id</code>.
              </p>
            </div>

            <div className="v2-card-dark" style={{ padding: 18 }}>
              <span className="v2-pill" style={{ background: "rgba(239, 68, 68, 0.18)", color: "#fca5a5", borderColor: "rgba(239, 68, 68, 0.38)", marginBottom: 10 }}>
                Stewards · KYA · Kill Switch
              </span>
              <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1rem", fontWeight: 700, color: "#ffffff", margin: "0 0 7px" }}>
                Autonomous Stewards &amp; 1-Click Kill Switch
              </h3>
              <p style={{ fontSize: "0.85rem", color: "rgba(225, 240, 248, 0.8)", marginBottom: 0, lineHeight: 1.55 }}>
                Configure Steward Agents for dynamic USDC pricing, A2A Request-for-Data (RFD) deal
                rooms, KYA (0–100) buyer trust scores, daily caps, and an instant 1-click Emergency
                Kill Switch.
              </p>
            </div>
          </div>

          <div
            className="v2-card-dark"
            style={{
              padding: "12px 16px",
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              borderColor: "rgba(104, 199, 189, 0.32)",
            }}
          >
            <span style={{ fontSize: "0.84rem", color: "#cde4f0" }}>
              <strong style={{ color: "#ffffff" }}>Live Machine-Readable Discovery:</strong> AI
              agents can auto-discover FTDP Data Unions, pricing, and MCP tools directly:
            </span>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              <a
                className="v2-copy-btn"
                href="/.well-known/agent.json"
                target="_blank"
                rel="noreferrer"
                style={{ textDecoration: "none" }}
              >
                /.well-known/agent.json ↗
              </a>
              <a
                className="v2-copy-btn"
                href="/llms.txt"
                target="_blank"
                rel="noreferrer"
                style={{ textDecoration: "none" }}
              >
                /llms.txt ↗
              </a>
              <a
                className="v2-copy-btn"
                href={`${DEFAULT_NODE_URL}/openapi.json`}
                target="_blank"
                rel="noreferrer"
                style={{ textDecoration: "none" }}
              >
                /openapi.json ↗
              </a>
              <a
                className="v2-copy-btn"
                href={`${DEFAULT_NODE_URL}/mcp`}
                target="_blank"
                rel="noreferrer"
                style={{ textDecoration: "none" }}
              >
                /mcp ↗
              </a>
            </div>
          </div>
        </div>
      </section>

      {/* ==================== 5. REAL-WORLD USE CASES BENTO ==================== */}
      <section className="v2-band v2-band-sand">
        <div className="v2-container">
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", justifyContent: "space-between", gap: 16, marginBottom: 22 }}>
            <div>
              <span className="v2-eyebrow">Built for Everyday Websites</span>
              <h2 className="v2-section-h2" style={{ marginBottom: 6 }}>
                Who Uses Fair Trade Data?
              </h2>
              <p className="v2-section-lead" style={{ marginBottom: 0 }}>
                Any site that wants to protect visitors like a bank while earning fair, transparent
                US dollar revenue from its audience trends.
              </p>
            </div>
            <button type="button" className="v2-btn v2-btn-primary" onClick={onOpenUseCases}>
              Explore Use Cases &amp; Earnings Calculator →
            </button>
          </div>

          <div className="v2-grid-4">
            <div className="v2-card" style={{ padding: 18 }}>
              <span className="v2-pill gold" style={{ marginBottom: 10 }}>Online Stores</span>
              <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1.02rem", fontWeight: 700, letterSpacing: "-0.015em", color: "var(--v2-navy)", margin: "0 0 8px" }}>
                E-Commerce &amp; Marketplaces
              </h3>
              <p style={{ fontSize: "0.86rem", color: "var(--v2-slate)", marginBottom: 12 }}>
                Earn USDC from anonymous shopping-category trends on Shopify or WooCommerce while
                keeping customer emails and checkouts 100% locked down.
              </p>
              <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={onOpenUseCases}>
                See Store Example →
              </button>
            </div>

            <div className="v2-card" style={{ padding: 18 }}>
              <span className="v2-pill live" style={{ marginBottom: 10 }}>News &amp; Media</span>
              <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1.02rem", fontWeight: 700, letterSpacing: "-0.015em", color: "var(--v2-navy)", margin: "0 0 8px" }}>
                Publishers, Blogs &amp; Newsrooms
              </h3>
              <p style={{ fontSize: "0.86rem", color: "var(--v2-slate)", marginBottom: 12 }}>
                Hundreds of local newsrooms, niche blogs, and Top News-style aggregators pool
                zero-PII reading intent into one unified co-op for 1-click national ad buys —
                powered by federated DefraDB, daily 3 AM ET RISC Zero proofs, and dynamic Solana
                MultiSplitter USDC payouts with zero 40–60% middleman cut or tracking pixels.
              </p>
              <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={onOpenUseCases}>
                See Publisher Example →
              </button>
            </div>

            <div className="v2-card" style={{ padding: 18 }}>
              <span className="v2-pill aqua" style={{ marginBottom: 10 }}>Alliances</span>
              <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1.02rem", fontWeight: 700, letterSpacing: "-0.015em", color: "var(--v2-navy)", margin: "0 0 8px" }}>
                Data Collectives &amp; AI Research
              </h3>
              <p style={{ fontSize: "0.86rem", color: "var(--v2-slate)", marginBottom: 12 }}>
                Pool consented, non-personal datasets across partner companies and split licensing
                revenue automatically on-chain with zero manual accounting.
              </p>
              <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={onOpenUseCases}>
                See Alliance Example →
              </button>
            </div>

            <div className="v2-card" style={{ padding: 18 }}>
              <span className="v2-pill" style={{ marginBottom: 10 }}>Advertisers</span>
              <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1.02rem", fontWeight: 700, letterSpacing: "-0.015em", color: "var(--v2-navy)", margin: "0 0 8px" }}>
                Ethical Brand Campaigns
              </h3>
              <p style={{ fontSize: "0.86rem", color: "var(--v2-slate)", marginBottom: 12 }}>
                Reach real, high-intent audiences on Panorama Protocol with mathematical proof of
                visitor consent — zero personal tracking and no 50% broker fees.
              </p>
              <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={onOpenUseCases}>
                See Advertiser Flow →
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* ==================== 6. INTERACTIVE CLIENT-SIDE PRIVACY FIREWALL ==================== */}
      <section className="v2-band v2-band-dark">
        <div className="v2-container">
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", justifyContent: "space-between", gap: 16, marginBottom: 18 }}>
            <div>
              <span className="v2-eyebrow dark">Interactive Demo · Try It Live</span>
              <h2 className="v2-section-h2" style={{ marginBottom: 6 }}>
                See Credit-Card-Grade Privacy in Action
              </h2>
              <p className="v2-section-lead" style={{ marginBottom: 0 }}>
                Type into any field below to see how Fair Trade Data separates safe browsing trends
                from personal details and shreds secrets right inside the browser.
              </p>
            </div>
            <label
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 10,
                padding: "9px 13px",
                borderRadius: 10,
                background: "rgba(255, 255, 255, 0.08)",
                border: "1px solid rgba(104, 199, 189, 0.32)",
                cursor: "pointer",
                fontSize: "0.86rem",
                fontWeight: 600,
              }}
            >
              <span>Visitor Consent = {userConsented ? "ON" : "OFF"}</span>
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
              marginBottom: 16,
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))",
              gap: 12,
            }}
          >
            <label style={{ fontSize: "0.76rem", color: "#a8cadc" }}>
              Customer Email (Private)
              <input className="ftd-input" style={{ width: "100%", marginTop: 5 }} value={sampleEmail} onChange={(e) => setSampleEmail(e.target.value)} />
            </label>
            <label style={{ fontSize: "0.76rem", color: "#a8cadc" }}>
              Shopping / Reading Topic (Safe)
              <input className="ftd-input" style={{ width: "100%", marginTop: 5 }} value={sampleTopic} onChange={(e) => setSampleTopic(e.target.value)} />
            </label>
            <label style={{ fontSize: "0.76rem", color: "#a8cadc" }}>
              Browsing Signal (Safe)
              <input className="ftd-input" style={{ width: "100%", marginTop: 5 }} value={sampleIntent} onChange={(e) => setSampleIntent(e.target.value)} />
            </label>
            <label style={{ fontSize: "0.76rem", color: "#fca5a5" }}>
              Account Password (Blocked)
              <input className="ftd-input" type="password" style={{ width: "100%", marginTop: 5 }} value={samplePassword} onChange={(e) => setSamplePassword(e.target.value)} />
            </label>
            <label style={{ fontSize: "0.76rem", color: "#fca5a5" }}>
              Card CVV (Blocked)
              <input className="ftd-input" style={{ width: "100%", marginTop: 5 }} value={sampleCvv} onChange={(e) => setSampleCvv(e.target.value)} />
            </label>
          </div>

          <div className="v2-grid-3">
            <div className="v2-card-dark" style={{ borderColor: "rgba(34, 197, 94, 0.35)" }}>
              <span className="v2-pill dark-live" style={{ marginBottom: 8 }}>1. Safe Trend (Earns You USDC)</span>
              <p style={{ fontSize: "0.82rem", color: "#b6d4e4", marginBottom: 10 }}>
                Shared with ethical advertisers only when consent is ON. Zero personal info.
              </p>
              <pre className="v2-console-code">
                {userConsented
                  ? JSON.stringify(
                      {
                        event: "behavioral_signal",
                        consent: "OPTED_IN",
                        anon: { topic: sampleTopic, intent: sampleIntent },
                      },
                      null,
                      2
                    )
                  : "// Visitor switched consent OFF — 0 bytes shared."}
              </pre>
            </div>

            <div className="v2-card-dark" style={{ borderColor: "rgba(104, 199, 189, 0.35)" }}>
              <span className="v2-pill" style={{ background: "rgba(104, 199, 189, 0.16)", color: "#9ae8df", borderColor: "rgba(104, 199, 189, 0.35)", marginBottom: 8 }}>
                2. Locked Private Vault
              </span>
              <p style={{ fontSize: "0.82rem", color: "#b6d4e4", marginBottom: 10 }}>
                Personal info is bank-encrypted locally (AES-256). Advertisers can never see it.
              </p>
              <pre className="v2-console-code">
                {userConsented
                  ? JSON.stringify(
                      {
                        vault: "Local Encrypted Safe",
                        sharedWithBuyers: false,
                        lockedFields: ["email"],
                        cipher: "v1:aes256gcm:9c4e...a10b",
                      },
                      null,
                      2
                    )
                  : "// Visitor switched consent OFF — vault untouched."}
              </pre>
            </div>

            <div className="v2-card-dark" style={{ borderColor: "rgba(239, 68, 68, 0.4)" }}>
              <span className="v2-pill" style={{ background: "rgba(239, 68, 68, 0.18)", color: "#fca5a5", borderColor: "rgba(239, 68, 68, 0.38)", marginBottom: 8 }}>
                3. Shredded in Browser
              </span>
              <p style={{ fontSize: "0.82rem", color: "#b6d4e4", marginBottom: 10 }}>
                Passwords, card numbers, CVVs &amp; login cookies never leave the visitor&apos;s device.
              </p>
              <pre className="v2-console-code">
                {JSON.stringify(
                  {
                    shreddedInputs: [
                      samplePassword ? "password (BLOCKED)" : null,
                      sampleCvv ? "cvv (BLOCKED)" : null,
                    ].filter(Boolean),
                    shreddedCookies: ["session_id", "jwt", "csrf"],
                    bytesSent: 0,
                  },
                  null,
                  2
                )}
              </pre>
            </div>
          </div>
        </div>
      </section>

      {/* ==================== 7. SECURITY, AUDITS & OPEN-SOURCE PROOF ==================== */}
      <section className="v2-band v2-band-cream">
        <div className="v2-container">
          <span className="v2-eyebrow">Transparent &amp; Independently Reviewed</span>
          <h2 className="v2-section-h2">Audited, Open-Source &amp; Built for Trust</h2>
          <p className="v2-section-lead">
            Don&apos;t take our word for it — every privacy safeguard and automated payout contract is
            open-source, security-audited, and publicly verifiable on GitHub.
          </p>

          <div className="v2-grid-3">
            <div className="v2-card">
              <span className="v2-pill live" style={{ marginBottom: 10 }}>Security Audited</span>
              <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1.06rem", fontWeight: 700, letterSpacing: "-0.015em", color: "var(--v2-navy)", margin: "0 0 8px" }}>
                Exact Payout Math — Zero Trapped Funds
              </h3>
              <p style={{ fontSize: "0.88rem", color: "var(--v2-slate)", marginBottom: 0 }}>
                Our automated US Dollar splitters passed independent smart contract security review
                and live test suites so every website receives its exact earned share with zero
                rounding leaks.
              </p>
            </div>

            <div className="v2-card">
              <span className="v2-pill aqua" style={{ marginBottom: 10 }}>100% Open Source</span>
              <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1.06rem", fontWeight: 700, letterSpacing: "-0.015em", color: "var(--v2-navy)", margin: "0 0 8px" }}>
                Inspect Every Line of Code
              </h3>
              <p style={{ fontSize: "0.88rem", color: "var(--v2-slate)", marginBottom: 12 }}>
                The browser privacy shield, server node, and payout contracts are all public MIT /
                Apache-2.0 open source — your security team can verify every line.
              </p>
              <a className="v2-btn v2-btn-outline v2-btn-sm" href={GITHUB_URL} target="_blank" rel="noreferrer">
                View Code on GitHub ↗
              </a>
            </div>

            <div className="v2-card">
              <span className="v2-pill gold" style={{ marginBottom: 10 }}>You Own Your Data</span>
              <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1.06rem", fontWeight: 700, letterSpacing: "-0.015em", color: "var(--v2-navy)", margin: "0 0 8px" }}>
                Direct Wallets &amp; 1-Click CSV Export
              </h3>
              <p style={{ fontSize: "0.88rem", color: "var(--v2-slate)", marginBottom: 0 }}>
                Only you can claim your website&apos;s USDC payouts, and you can export a clean
                Hashed-PII CSV of your site&apos;s behavioral analytics anytime — zero vendor lock-in.
              </p>
            </div>
          </div>

          <div
            className="v2-card"
            style={{
              marginTop: 18,
              padding: "18px 20px",
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 14,
              background: "#f4fbf9",
              borderColor: "rgba(15, 118, 110, 0.28)",
            }}
          >
            <div style={{ maxWidth: 660 }}>
              <span className="v2-pill live" style={{ marginBottom: 6 }}>
                Live Public Privacy Receipt · Solana + Arweave
                {liveProofLinks.unionCount !== null ? ` · ${liveProofLinks.unionCount} Pools Verified` : ""}
              </span>
              <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1.02rem", fontWeight: 700, color: "var(--v2-navy)", margin: "0 0 4px" }}>
                Verify Our Zero-PII Math Receipt Yourself — Anytime
              </h3>
              <p style={{ fontSize: "0.86rem", color: "var(--v2-slate)", marginBottom: 0, lineHeight: 1.55 }}>
                Raw browsing data and personal info <strong>never</strong> touch a public blockchain.
                Only the tiny public math proof showing <strong>0 bytes of personal info shared</strong>{" "}
                is timestamped on Solana and archived permanently on Arweave.
              </p>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              <a
                className="v2-btn v2-btn-primary v2-btn-sm"
                href={liveProofLinks.arweaveUrl}
                target="_blank"
                rel="noreferrer"
              >
                Permanent Receipt on Arweave ↗
              </a>
              <a
                className="v2-btn v2-btn-outline v2-btn-sm"
                href={liveProofLinks.solanaUrl}
                target="_blank"
                rel="noreferrer"
              >
                Solana Timestamp on Solscan ↗
              </a>
            </div>
          </div>
        </div>
      </section>

      {/* ==================== 8. FAQ & FINAL CTA ==================== */}
      <section className="v2-band v2-band-sand">
        <div className="v2-container">
          <div style={{ maxWidth: 820, margin: "0 auto" }}>
            <div style={{ textAlign: "center", marginBottom: 24 }}>
              <span className="v2-eyebrow">Plain-English Answers</span>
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
          <div className="v2-band-dark v2-cta-banner">
            <div style={{ maxWidth: 620 }}>
              <span className="v2-eyebrow gold" style={{ marginBottom: 10 }}>
                For Verified Websites &amp; Publishers · 96.5% USDC Split
              </span>
              <h2 className="v2-section-h2" style={{ color: "#ffffff", marginBottom: 8 }}>
                Protect Visitor Data Like Credit Cards — Keep 96.5% of USDC Revenue
              </h2>
              <p style={{ color: "rgba(235, 245, 250, 0.82)", marginBottom: 0 }}>
                Connect your website in under 5 minutes: verify one DNS record, paste one lightweight
                privacy-shield script tag, and receive 96.5% of Data Union USDC payouts on Solana or
                Ethereum (3.5% Foundation, zero volatile tokens).
              </p>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
              <button type="button" className="v2-btn v2-btn-gold v2-btn-lg" onClick={onOpenOnboard}>
                Connect Website Now →
              </button>
              <a
                href={CHROME_STORE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="v2-btn v2-btn-glass v2-btn-lg"
                style={{ textDecoration: "none" }}
              >
                Install for Chrome / Brave ↗
              </a>
              <a
                href={FIREFOX_STORE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="v2-btn v2-btn-glass v2-btn-lg"
                style={{ textDecoration: "none" }}
              >
                Install for Firefox ↗
              </a>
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
