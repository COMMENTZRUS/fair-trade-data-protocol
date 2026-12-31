import React, { useState } from "react";
import { SOLANA_MAINNET_PROGRAMS } from "../lib/constants";
import { PanoramaMark } from "./UnionFeedIcon";

interface UseCasesPageProps {
  onOpenOnboard: () => void;
  onOpenDevelopers: () => void;
  onOpenDashboard: () => void;
  onOpenComplianceProofs?: () => void;
}

interface UseCaseProfile {
  id: string;
  tag: string;
  shortTitle: string;
  headline: string;
  recommendedUnion: string;
  unionBadge: string;
  challenge: string;
  solution: string;
  metrics: Array<{ label: string; value: string }>;
  signalsStreamed: string[];
  neverShared: string[];
  samplePayload: Record<string, unknown>;
}

const USE_CASES: UseCaseProfile[] = [
  {
    id: "ecommerce",
    tag: "E-Commerce",
    shortTitle: "Online Stores",
    headline: "Turn Anonymized Shopping Intent into Passive USDC Revenue",
    recommendedUnion: "Panorama Behavioral Ad Data Union (Solana Mainnet-Beta — USDC MultiSplitter)",
    unionBadge: "Live Mainnet · Pool #1",
    challenge:
      "Independent Shopify, WooCommerce, and custom e-commerce stores generate valuable category-browsing and comparison signals every day — yet third-party ad pixels siphon that data off-site while exposing customer PII and slowing down checkout pages.",
    solution:
      "Install one lightweight FTDP <script> tag and verify one DNS TXT record. FTDP's browser firewall strips checkout secrets, emails, and credit cards before transmission, streaming only privacy-safe product category and intent cohorts into the Panorama Behavioral Ad Data Union. You earn 96.5% of your share in real USDC (Solana or Ethereum) with zero volatile tokens.",
    metrics: [
      { label: "Integration Time", value: "< 5 Minutes" },
      { label: "Publisher Split", value: "96.5% USDC" },
      { label: "Checkout PII Exposed", value: "0 Bytes" },
    ],
    signalsStreamed: [
      "Product category views & filter selections (e.g. 'trail-running-shoes')",
      "Comparison dwell time, scroll depth & non-personal session cohorts",
      "One-way cryptographic session hash (SHA-256 / Keccak256)",
    ],
    neverShared: [
      "Customer emails, shipping addresses, phone numbers, or names",
      "Credit card numbers, CVVs, billing info, or checkout session cookies",
      "Order totals tied to identifiable customer accounts",
    ],
    samplePayload: {
      event: "product_category_view",
      flags: "11",
      anon: {
        category: "outdoor-footwear",
        intentCohort: "high-intent-running-gear",
        scrollDepthPct: 82,
        payoutRail: "solana-usdc",
      },
      pii: "AES-256-GCM local vault only (never replicated)",
    },
  },
  {
    id: "publishers",
    tag: "News & Media",
    shortTitle: "News Data Union",
    headline: "Local Journalism & Independent Publisher Syndication Co-op",
    recommendedUnion: "News, Media & Crypto Pulse Data Union (Solana Mainnet-Beta — Dynamic USDC MultiSplitter)",
    unionBadge: "Live Mainnet · Pool #1",
    challenge:
      "Hundreds of small local newsrooms, niche blogs, and Top News-style aggregators individually lack the scale to attract national advertisers — who default to Meta and Google — while losing 40–60% of programmatic ad value to opaque ad-tech middlemen and invasive tracking pixels.",
    solution:
      "Pool audience intent across independent media into one unified, buyable network so national advertisers can buy across hundreds of local newsrooms, niche blogs, and aggregators in one click instead of defaulting to Meta or Google. Independent publishers run federated defradb.rs replicas syncing strictly zero-PII topic streams; every day at 3:00 AM ET, RISC Zero proves each site's exact proportional contribution (piiFields: 0); and Solana MultiSplitter dynamically adjusts shares and settles USDC directly — with zero 40–60% ad-tech middleman cut.",
    metrics: [
      { label: "Ad-Tech Middleman Cut", value: "0% (vs. 40–60% Legacy)" },
      { label: "Proportional ZK Proof", value: "Daily 3:00 AM ET (RISC Zero)" },
      { label: "National Ad Buying", value: "1-Click Unified Co-op" },
    ],
    signalsStreamed: [
      "Zero-PII topic streams replicated across federated defradb.rs publisher nodes (OpenGraph, JSON-LD & URL categories)",
      "Active reading time (pauses in background tabs), article_read_complete (>=75% scroll & >=15s), and SPA route views",
      "Curated outbound story clicks (destination host & path), sanitized on-site searches, and proportional daily 3:00 AM ET MultiSplitter share weights",
    ],
    neverShared: [
      "Subscriber login tokens, paywall cookies, or account passwords",
      "Reader email addresses, phone numbers, SSNs, or card numbers (auto-scrubbed even inside search boxes)",
      "Raw IP addresses, invasive third-party tracking pixels, device fingerprints, or outbound URL query strings",
    ],
    samplePayload: {
      event: "article_read_complete",
      flags: "11",
      anon: {
        union: "du_topnews_crypto_pulse",
        topic: "local-energy-policy",
        topics: ["local-energy-policy", "civic-news", "clean-tech"],
        maxScrollPct: 91,
        activeReadSeconds: 64,
        isReturningReader: true,
        trafficChannel: "direct",
        deviceClass: "desktop",
        replication: "defradb-federated-zero-pii",
        settlement: "solana-multisplitter-3am-et-risc0",
        snippetVersion: "1.7.0",
      },
    },
  },
  {
    id: "communities",
    tag: "Reviews & Web3",
    shortTitle: "Reviews & Karma",
    headline: "Portable Cross-App Reputation, Star Ratings & Community Signals",
    recommendedUnion: "Panorama Behavioral Ad Data Union + Comment Protocol v1 Schema",
    unionBadge: "Live Mainnet · Pool #1",
    challenge:
      "Review sites, directories, and Web3 discussion apps struggle to reward active reviewers and prevent spam while keeping community data portable across partner apps.",
    solution:
      "Using FTDP's built-in Comment v1 & Karma schema backed by Source Network defradb.rs, platforms stream consented review engagement, aggregate ratings, and portable cross-app user karma (`GET /api/v1/comments/karma/:uidHash`). Participating communities earn transparent USDC payouts from ethical audience campaigns.",
    metrics: [
      { label: "Native Endpoints", value: "/comments/thread & /karma" },
      { label: "Replication Layer", value: "defradb.rs Merkle-CRDT" },
      { label: "Claim Complexity", value: "O(1) Constant Time" },
    ],
    signalsStreamed: [
      "Category interest signals from product/video reviews and local guides",
      "Threaded discussion engagement & aggregate rating distributions",
      "Portable pseudonymous reputation scores keyed by uidHash",
    ],
    neverShared: [
      "Private moderator notes or user DMs",
      "Reviewer email addresses, IP logs, or authentication JWTs",
      "Unconsented user profile metadata",
    ],
    samplePayload: {
      event: "review_rating_submitted",
      flags: "19",
      anon: {
        targetCategory: "developer-tools",
        rating: 5,
        karmaDelta: "+12",
        uidHash: "0x3c91...fa04",
      },
    },
  },
  {
    id: "syndicates",
    tag: "Institutional",
    shortTitle: "Syndicates & AI",
    headline: "Fixed-Share Data Cooperatives & Licensed AI Training Collectives",
    recommendedUnion: "FTDP Token-2022 Transfer-Hook Data Union (Solana Mainnet-Beta — SPL MultiSplitter)",
    unionBadge: "Live Mainnet · Pool #2",
    challenge:
      "Multi-company data alliances, research consortia, and AI dataset collectives need enforceable, dilution-proof ownership splits where partners can transfer or restructure revenue rights without breaking dividend accounting.",
    solution:
      "Launch on FTDP's internally audited Solana Token-2022 Transfer-Hook MultiSplitter (`7SnCic1...RmyFsw`). Share supply is locked at launch (mint authority revoked). Whenever a partner transfers or burns shares, the on-chain Transfer Hook automatically checkpoints accrued USDC rewards for the seller while routing future USDC payouts seamlessly to the new holder.",
    metrics: [
      { label: "Supply Integrity", value: "Immutable / Locked" },
      { label: "Transfer Accounting", value: "Automatic Hook" },
      { label: "Burn Reconciliation", value: "Built-In Safety" },
    ],
    signalsStreamed: [
      "Licensed non-PII domain corpora & structured behavioral benchmarks",
      "Consent Bit #2 ('AI Training') Merkle-verified dataset contributions",
      "Compute-to-Data aggregate statistics without raw row leakage",
    ],
    neverShared: [
      "Unconsented scraped personal data or copyrighted private vaults",
      "Individual user identities or raw operator PII vaults",
      "Unverified third-party broker records",
    ],
    samplePayload: {
      programId: SOLANA_MAINNET_PROGRAMS.splUnion.programId,
      standard: "Solana Token-2022 + Transfer Hook",
      mintAuthority: "REVOKED (Immutable Fixed Supply)",
      settlementAsset: "Canonical Solana USDC",
      payoutBehavior: "Accrued USDC stays with seller; future yield follows share transfer",
    },
  },
  {
    id: "advertisers",
    tag: "Demand Side",
    shortTitle: "Advertisers",
    headline: "High-Intent Behavioral Targeting with Cryptographic Consent Proofs",
    recommendedUnion: "Panorama Protocol Demand Integration & Compute-to-Data API",
    unionBadge: "Verified Merkle Consent",
    challenge:
      "Modern advertisers face crumbling third-party cookies, mounting GDPR/CCPA liability, and 50%+ middleman ad-tech fees with zero proof that audience segments were legally consented.",
    solution:
      "Advertisers on Panorama Protocol purchase privacy-safe behavioral cohorts or run aggregate Compute-to-Data jobs (`POST /v1/compute/jobs`) directly against FTDP Data Unions. Every cohort is backed by an auditable Consent Merkle Root, 96.5% of spend rewards real publishers directly in USDC, and zero raw PII ever touches the buyer's stack.",
    metrics: [
      { label: "Consent Verification", value: "Merkle Inclusion Proof" },
      { label: "Broker Fee Overhead", value: "3.5% Protocol Cap" },
      { label: "Privacy Liability", value: "Zero Raw PII" },
    ],
    signalsStreamed: [
      "Real-time high-intent vertical cohorts across verified publisher domains",
      "Cryptographic Merkle consent roots proving Bit #3 (Ad Personalization) opt-in",
      "Aggregate campaign reach & conversion telemetry via Compute-to-Data",
    ],
    neverShared: [
      "Raw user emails, phone numbers, or device fingerprints",
      "Sensitive medical, financial, or credential inputs",
      "Data from visitors who toggled Consent OFF",
    ],
    samplePayload: {
      endpoint: "POST /v1/compute/jobs",
      requiredConsentMask: "8",
      cohortFilter: "high-intent-running-gear",
      resultType: "aggregate_cohort_counts_only",
      merkleProofVerified: true,
    },
  },
  {
    id: "ai-agents",
    tag: "Agentic AI",
    shortTitle: "AI Agents & RAG",
    headline: "Autonomous AI Agents Discover, Verify & Pay Per Query in USDC (x402 & MCP)",
    recommendedUnion: "FTDP Agentic Data Economy · x402 Pay-Per-Query + Remote MCP (/mcp)",
    unionBadge: "Live · x402 & MCP",
    challenge:
      "AI agents, enterprise RAG pipelines, and research bots either scrape websites without permission (creating legal and IP liability) or get stuck behind manual enterprise sales contracts with zero machine-verifiable consent receipts.",
    solution:
      "Autonomous agents discover FTDP Data Unions via /.well-known/agent.json, /llms.txt, or our hosted Remote MCP server (/mcp) using scoped ftdp_agt_... keys and @ftdp/agent-sdk (Vercel AI SDK, OpenAI Agents, LangGraph). Unpaid calls return HTTP 402 (x402) USDC payment requirements; verified payments deliver zero-PII cohorts plus a cryptographically signed FTDP_CONSENT_V1 provenance receipt — while KYA trust scores reward reputable agents with bulk discounts and A2A Request-for-Data (RFD) deal rooms let agents bid on custom cohorts.",
    metrics: [
      { label: "Agent Protocol", value: "HTTP 402 + MCP" },
      { label: "Provenance Proof", value: "FTDP_CONSENT_V1" },
      { label: "Operator Safety", value: "1-Click Kill Switch" },
    ],
    signalsStreamed: [
      "Zero-PII real-time behavioral cohorts priced per query in canonical USDC (96.5% to participating websites)",
      "Signed FTDP_CONSENT_V1 provenance receipts verifiable publicly via GET /v1/receipts/:id",
      "Dynamic Steward Agent quotes & atomic SLS v2 licenses cleared in the A2A RFD Deal Room",
    ],
    neverShared: [
      "Raw personal identifiers — fail-closed ingestion rejects any payload with emails, IPs, cookies, or query strings (400 pii_forbidden)",
      "Plaintext API keys (agent keys SHA-256 hashed; Steward BYO LLM keys AES-256-GCM encrypted & auto-cleared on URL change)",
      "Unbounded autonomous spend (enforced per-tenant daily ceilings + instant 1-click Emergency Kill Switch)",
    ],
    samplePayload: {
      protocol: "x402",
      endpoint: "GET /v1/x402/unions/du_ai_training_verified/query",
      paymentRequirements: {
        scheme: "exact-solana-spl",
        network: "solana:mainnet-beta",
        amountUsdc: 0.50,
        memo: "ftdp:x402:du_ai_8f2a...",
        revenueSplit: { publishersPct: 96.5, protocolPct: 3.5 },
      },
      receipt: {
        format: "FTDP_CONSENT_V1",
        piiFields: 0,
        verifyAt: "GET /v1/receipts/:id",
      },
    },
  },
  {
    id: "compliance",
    tag: "GDPR · CCPA · AI Act",
    shortTitle: "Compliance & CRM",
    headline: "Compliance Proof-as-a-Service & Auto-Compliant Smart Contact Lists",
    recommendedUnion: "FTDP Compliance PaaS · ftdp-snippet.js v1.8.0 + Post-SSL Manifest & Groth16 Proofs",
    unionBadge: "Live · GDPR / CCPA / TCPA / EU AI Act",
    challenge:
      "Even SaaS apps, newsletters, and AI teams that never sell data face severe GDPR, CCPA/CPRA, TCPA, and EU AI Act fines if they cannot prove when a user opted in, what legal wording they saw, and that erased contacts were excluded from campaigns and model training.",
    solution:
      "Drop 3 lines of HTML, our WordPress/WooCommerce plugin, or our Shopify App Proxy via ftdp-snippet.js v1.8.0. Visitor region (GDPR, CCPA, TCPA, EU AI Act, Global) is auto-detected from CDN/locale headers, embedding versioned 2026-04-v1 opt-in and opt-out wording plus SHA-256 hashes. Opt-outs erase encrypted contact envelopes permanently (GDPR Art. 17), emit cascading sub-processor deletion certificates, and anchor isolated compliance epochs to Arweave Turbo + Solana Memo v2.",
    metrics: [
      { label: "Snippet & Plugins", value: "v1.8.0 · WP & Shopify" },
      { label: "Legal Wording", value: "2026-04-v1 Auto-Region" },
      { label: "Audit Proof", value: "196B Groth16 · 0 PII" },
    ],
    signalsStreamed: [
      "Timestamped SHA-256 subjectHash, policyHash, consentProofHash & 2026-04-v1 regional legal wording snapshots",
      "Auto-compliant Smart Contact Lists (json, csv, hubspot, klaviyo, mailchimp, zapier, suppression) + Send-Gate checks",
      "Public /.well-known/ftdp-consent.json padlock manifest, X-FTDP-Consent-Proof headers & isolated Arweave/Solana audit epochs",
    ],
    neverShared: [
      "Plaintext emails or phone numbers in public proofs, Merkle trees, revocation calls, or Arweave receipts",
      "Deleted contact envelopes after GDPR Art. 17 erasure (permanently purged, leaving only a zero-PII tombstone)",
      "Users who revoked off-chain or via the permissionless Solana L1 Force-Revoke Escape Hatch",
    ],
    samplePayload: {
      endpoint: "GET /v1/compliance/deployments/:id/smart-contacts?format=hubspot",
      snippetVersion: "1.8.0",
      consentProof: {
        policyVersion: "2026-04",
        consentTextVersion: "2026-04-v1",
        jurisdiction: "GDPR",
        subjectHash: "0x9e3f...a41b",
        piiFields: 0,
      },
      auditEpoch: {
        groth16Verified: true,
        revokedExcludedCount: 14,
        verifyTool: "ftdp_verify_compliance_epoch",
      },
    },
  },
  {
    id: "sentiment",
    tag: "Reviews · Brand Pulse",
    shortTitle: "Sentiment Analysis",
    headline: "Zero-PII Audience Sentiment, Aspect Tags & Brand Pulse",
    recommendedUnion: "DP Sentiment & Aspect Pulse · alg_ftdp_sentiment_pulse_v1 (WASM · OpenDP)",
    unionBadge: "Live · k>=20 · Zero Raw Text",
    challenge:
      "Newsrooms, e-commerce stores, and AI teams want to know how audiences feel about products, prices, checkout UX, and stories — without uploading raw customer comments, support emails, or identifiable reviews to third-party sentiment SaaS vendors.",
    solution:
      "FTDP scores feedback ephemerally with zero raw text stored or echoed back. Run POST /v1/sentiment/analyze for instant batch scoring (polarity, negation, intensifiers, emojis, 8 aspects & 6 emotions) or execute the curated alg_ftdp_sentiment_pulse_v1 V8-WASM kernel on any live Data Union for user-level differentially private Net Sentiment Scores (-100 to +100) across k>=20 cohorts.",
    metrics: [
      { label: "Raw Text Returned", value: "0 Bytes" },
      { label: "Aspect & Emotion Tags", value: "8 Aspects · 6 Emotions" },
      { label: "Privacy Floor", value: "k>=20 · 1 Clamped User" },
    ],
    signalsStreamed: [
      "User-level DP Net Sentiment Score (-100 to +100) and positive / neutral / negative shares",
      "Coarse aspect tags (price, quality, ux, trust, support, content, speed, security) & emotion histograms",
      "Signed FTDP_CONSENT_V1 execution receipts verifying zero raw text or PII leaked",
    ],
    neverShared: [
      "Raw comment bodies, quotes, product review text, usernames, or customer support transcripts",
      "Email addresses, phone numbers, or SSN hints embedded inside text (auto-detected & discarded)",
      "Single-user spam or Sybil floods (clamped to 1 averaged sentiment contribution per unique user)",
    ],
    samplePayload: {
      endpoint: "POST /v1/compute/algorithms/alg_ftdp_sentiment_pulse_v1/run",
      algorithmFamily: "opendp-user-level-sentiment-pulse",
      kThreshold: 20,
      meanSentiment: 0.64,
      netSentimentScore: 58.2,
      polaritySharesPct: { positive: 71.4, neutral: 15.4, negative: 13.2 },
      aspectCounts: { speed: 28, price: 24, security: 22 },
      piiFields: 0,
      rawTextIncluded: false,
    },
  },
];

interface SwitchItem {
  id: string;
  emoji: string;
  label: string;
  sampleSignal: string;
}

const CONSENT_SWITCHES: SwitchItem[] = [
  { id: "stats", emoji: "📊", label: "Stats", sampleSignal: "Visited tech section" },
  { id: "news", emoji: "📰", label: "News", sampleSignal: "Someone liked tech news" },
  { id: "ai", emoji: "🤖", label: "AI", sampleSignal: "Opted-in AI corpus trend" },
  { id: "ads", emoji: "🎯", label: "Fair Ads", sampleSignal: "Interested in running gear" },
];

export function UseCasesPage({
  onOpenOnboard,
  onOpenDevelopers,
  onOpenDashboard,
  onOpenComplianceProofs,
}: UseCasesPageProps) {
  const [activeId, setActiveId] = useState<string>("ecommerce");
  const [monthlyEventsK, setMonthlyEventsK] = useState<number>(500); // 500k consented events / mo
  const [effectiveCpm, setEffectiveCpm] = useState<number>(2.4); // $2.40 per 1,000 events
  const [switches, setSwitches] = useState<Record<string, boolean>>({
    stats: true,
    news: true,
    ai: false,
    ads: true,
  });

  function toggleSwitch(id: string) {
    setSwitches((prev) => ({ ...prev, [id]: !prev[id] }));
  }

  const activeSignals = CONSENT_SWITCHES.filter((s) => switches[s.id]);
  const liveAnonSample =
    activeSignals.length > 0
      ? `"${activeSignals[activeSignals.length > 1 ? 1 : 0].sampleSignal}"`
      : '"All switches OFF — 0 signals shared!"';

  const active = USE_CASES.find((u) => u.id === activeId) || USE_CASES[0];

  const grossMonthly = monthlyEventsK * effectiveCpm;
  const publisherMonthly = grossMonthly * 0.965;
  const foundationMonthly = grossMonthly * 0.035;
  const publisherAnnual = publisherMonthly * 12;

  return (
    <main>
      {/* Top Hero */}
      <section className="v2-docs-banner">
        <div className="v2-container">
          <h1 className="v2-hero-title" style={{ fontSize: "clamp(1.9rem, 3.4vw, 2.75rem)", marginBottom: 12 }}>
            Built for Websites, Publishers, AI Agents &amp; Privacy-First Advertisers
          </h1>
          <p className="v2-hero-sub" style={{ maxWidth: 740, marginBottom: 0 }}>
            See how everyday businesses protect visitor behavior with{" "}
            <strong style={{ color: "#ffffff" }}>credit-card-grade security</strong> while turning
            safe, anonymous trends into direct{" "}
            <strong style={{ color: "#fde09b" }}>US Dollar (USDC) revenue</strong> — zero personal
            info exposed and zero custom tokens to manage.
          </p>
        </div>
      </section>

      {/* Interactive 5-Vertical Selector */}
      <section className="v2-band v2-band-cream">
        <div className="v2-container">
          <div className="v2-usecase-selector" role="tablist" aria-label="Use case verticals">
            {USE_CASES.map((uc) => {
              const isActive = uc.id === activeId;
              return (
                <button
                  key={uc.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  className={`v2-usecase-tab ${isActive ? "active" : ""}`}
                  onClick={() => setActiveId(uc.id)}
                >
                  <span
                    style={{
                      fontFamily: "var(--v2-mono)",
                      fontSize: "0.66rem",
                      textTransform: "uppercase",
                      letterSpacing: "0.06em",
                      color: isActive ? "#8ee0d6" : "var(--v2-navy)",
                      opacity: 0.9,
                    }}
                  >
                    {uc.tag}
                  </span>
                  <strong style={{ fontFamily: "var(--ftd-font-body)", fontSize: "0.94rem", fontWeight: 700, letterSpacing: "-0.01em" }}>
                    {uc.shortTitle}
                  </strong>
                </button>
              );
            })}
          </div>

          {/* Active Use Case Deep Dive Card */}
          <div className="v2-card v2-usecase-detail-card">
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 14 }}>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                <span className="v2-pill live">{active.unionBadge}</span>
                <span className="v2-pill gold">{active.tag} Vertical</span>
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <button type="button" className="v2-btn v2-btn-primary v2-btn-sm" onClick={onOpenOnboard}>
                  Onboard This Use Case →
                </button>
                <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={onOpenDevelopers}>
                  Read Technical Docs
                </button>
              </div>
            </div>

            <h2 style={{ fontFamily: "var(--ftd-font-display)", fontSize: "1.65rem", color: "var(--v2-navy)", margin: "0 0 8px" }}>
              {active.headline}
            </h2>
            <p style={{ fontSize: "0.88rem", color: "var(--v2-navy)", fontWeight: 600, marginBottom: 18 }}>
              Recommended Pool: {active.recommendedUnion}
            </p>

            {/* 3 Highlight Metrics */}
            <div className="v2-grid-3" style={{ marginBottom: 22 }}>
              {active.metrics.map((m) => (
                <div
                  key={m.label}
                  style={{
                    padding: "14px 16px",
                    borderRadius: 10,
                    background: "var(--v2-sand)",
                    border: "1px solid var(--v2-border)",
                  }}
                >
                  <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.68rem", textTransform: "uppercase", color: "var(--v2-slate)", opacity: 0.72 }}>
                    {m.label}
                  </div>
                  <div style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1.15rem", fontWeight: 700, letterSpacing: "-0.015em", color: "var(--v2-navy)", marginTop: 2 }}>
                    {m.value}
                  </div>
                </div>
              ))}
            </div>

            <div className="v2-grid-2" style={{ marginBottom: 20 }}>
              <div style={{ padding: 18, borderRadius: 12, background: "#fffaf0", border: "1px solid rgba(228, 156, 48, 0.35)" }}>
                <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "0.98rem", fontWeight: 700, color: "#9a5d08", margin: "0 0 8px" }}>
                  The Legacy Problem
                </h3>
                <p style={{ fontSize: "0.9rem", marginBottom: 0 }}>{active.challenge}</p>
              </div>
              <div style={{ padding: 18, borderRadius: 12, background: "#f2fbf5", border: "1px solid rgba(22, 163, 74, 0.3)" }}>
                <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "0.98rem", fontWeight: 700, color: "#15803d", margin: "0 0 8px" }}>
                  The Fair Trade Data Solution
                </h3>
                <p style={{ fontSize: "0.9rem", marginBottom: 0 }}>{active.solution}</p>
              </div>
            </div>

            <div className="v2-grid-2">
              <div>
                <h4 style={{ color: "#15803d", margin: "0 0 8px", fontSize: "0.92rem" }}>✓ Privacy-Safe Signals Streamed</h4>
                <ul style={{ margin: "0 0 16px", paddingLeft: 18, fontSize: "0.87rem", lineHeight: 1.6 }}>
                  {active.signalsStreamed.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ul>

                <h4 style={{ color: "#991b1b", margin: "0 0 8px", fontSize: "0.92rem" }}>✕ Strictly Blocked / Isolated (Never Shared)</h4>
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: "0.87rem", lineHeight: 1.6 }}>
                  {active.neverShared.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ul>
              </div>

              <div className="v2-code-card" style={{ margin: 0 }}>
                <div className="v2-code-header">
                  <span>Sample Verified Payload · {active.tag}</span>
                  <span>0 Bytes Raw PII</span>
                </div>
                <pre className="v2-code-pre">{JSON.stringify(active.samplePayload, null, 2)}</pre>
              </div>
            </div>

            {active.id === "compliance" && onOpenComplianceProofs && (
              <div
                style={{
                  marginTop: 22,
                  padding: "18px 20px",
                  borderRadius: 12,
                  background: "linear-gradient(145deg, #f3fbf8, #ffffff)",
                  border: "1px solid rgba(38, 128, 108, 0.35)",
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 14,
                }}
              >
                <div style={{ flex: "1 1 380px" }}>
                  <strong style={{ color: "var(--v2-navy)", display: "block", marginBottom: 4 }}>
                    Start Free With the Compliance Suite (10,000 Records / Year)
                  </strong>
                  <span style={{ fontSize: "0.86rem", color: "var(--v2-slate)" }}>
                    Copy the 3-line <code>v1.8.0</code> form snippet, grab WordPress/Shopify plugins, edit your <code>/.well-known/ftdp-consent.json</code> manifest, connect Zapier/HubSpot webhooks, and inspect live Deletion Certificates. Growth $99/mo · Enterprise $599/mo (15% off annual).
                  </span>
                </div>
                <button type="button" className="v2-btn v2-btn-primary" onClick={onOpenComplianceProofs}>
                  Launch Compliance Suite (Free) →
                </button>
              </div>
            )}

            {active.id === "publishers" && (
              <div
                style={{
                  marginTop: 22,
                  padding: "20px 22px",
                  borderRadius: 14,
                  background: "linear-gradient(155deg, #061b29 0%, #0d3247 100%)",
                  color: "#ffffff",
                  border: "1px solid rgba(104, 199, 189, 0.34)",
                }}
              >
                <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 10, marginBottom: 14 }}>
                  <div>
                    <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.7rem", textTransform: "uppercase", letterSpacing: "0.06em", color: "#68c7bd", marginBottom: 4 }}>
                      News Data Union · Syndication Co-op Blueprint
                    </div>
                    <h3 style={{ margin: 0, color: "#ffffff", fontSize: "1.18rem", fontWeight: 800 }}>
                      One Unified, Buyable Network for Independent Journalism
                    </h3>
                  </div>
                  <span className="v2-pill gold">1-Click National Ad Buys</span>
                </div>

                <div className="v2-grid-3" style={{ gap: 12, marginBottom: 14 }}>
                  <div style={{ background: "rgba(255,255,255,0.06)", border: "1px solid rgba(104,199,189,0.22)", borderRadius: 10, padding: 14 }}>
                    <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.68rem", color: "#8ee0d6", textTransform: "uppercase", marginBottom: 4 }}>
                      Step 1 · Federated DefraDB
                    </div>
                    <div style={{ fontWeight: 700, fontSize: "0.92rem", color: "#ffffff", marginBottom: 4 }}>
                      Sync Zero-PII Topic Streams
                    </div>
                    <p style={{ fontSize: "0.82rem", color: "#c2dbe8", lineHeight: 1.5, margin: 0 }}>
                      Local newsrooms, niche blogs, and Top News-style aggregators run federated{" "}
                      <code>defradb.rs</code> replicas syncing strictly anonymous topic streams
                      peer-to-peer — never sharing reader identities or private vaults.
                    </p>
                  </div>

                  <div style={{ background: "rgba(255,255,255,0.06)", border: "1px solid rgba(104,199,189,0.22)", borderRadius: 10, padding: 14 }}>
                    <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.68rem", color: "#fde68a", textTransform: "uppercase", marginBottom: 4 }}>
                      Step 2 · Daily 3:00 AM ET
                    </div>
                    <div style={{ fontWeight: 700, fontSize: "0.92rem", color: "#ffffff", marginBottom: 4 }}>
                      RISC Zero Proportional Proofs
                    </div>
                    <p style={{ fontSize: "0.82rem", color: "#c2dbe8", lineHeight: 1.5, margin: 0 }}>
                      Every morning at 3:00 AM Eastern Time, RISC Zero mathematically proves each
                      participating publisher&apos;s exact proportional contribution to the pool
                      with <code>piiFields == 0</code>.
                    </p>
                  </div>

                  <div style={{ background: "rgba(255,255,255,0.06)", border: "1px solid rgba(104,199,189,0.22)", borderRadius: 10, padding: 14 }}>
                    <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.68rem", color: "#86efac", textTransform: "uppercase", marginBottom: 4 }}>
                      Step 3 · Solana MultiSplitter
                    </div>
                    <div style={{ fontWeight: 700, fontSize: "0.92rem", color: "#ffffff", marginBottom: 4 }}>
                      Dynamic USDC Settlement
                    </div>
                    <p style={{ fontSize: "0.82rem", color: "#c2dbe8", lineHeight: 1.5, margin: 0 }}>
                      Shares rebalance automatically as sites join or grow, settling USDC directly
                      to every newsroom with zero 40–60% ad-tech middleman cut.
                    </p>
                  </div>
                </div>

                <div
                  style={{
                    padding: "11px 14px",
                    borderRadius: 10,
                    background: "rgba(22, 163, 74, 0.14)",
                    border: "1px solid rgba(134, 239, 172, 0.35)",
                    fontSize: "0.84rem",
                    color: "#e6f9ed",
                    lineHeight: 1.52,
                  }}
                >
                  <strong>Fair Trade Journalism Promise:</strong> National brands get one-click
                  reach across hundreds of trusted independent outlets instead of defaulting to Meta
                  or Google — keeping local reporting financially viable without invasive third-party
                  tracking pixels.
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Interactive 4-Step Privacy & Payout Visual Walkthrough */}
      <section className="v2-band v2-band-sand">
        <div className="v2-container">
          <div style={{ marginBottom: 22 }}>
            <h2 className="v2-section-h2" style={{ marginBottom: 8, display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <span>How Fair Trade Data &amp;</span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
                <PanoramaMark size={26} alt="Panorama Protocol logo" />
                <span>Panorama</span>
              </span>
              <span>Work Together Privately</span>
            </h2>
            <p className="v2-section-lead" style={{ marginBottom: 0 }}>
              Click any switch in Step 1 to see how visitor consent controls what enters the
              Anonymous Box while personal identity stays permanently sealed.
            </p>
          </div>

          <div className="v2-comic-sheet">
            <div className="v2-comic-banner">
              <div className="v2-comic-banner-title">
                <span aria-hidden="true">🔒</span>
                <span>HOW THEY WORK TOGETHER PRIVATELY (IN 4 EASY STEPS)</span>
              </div>
              <span className="v2-comic-banner-pill">ZERO TRACKING · ZERO PEEPING</span>
            </div>

            <div className="v2-comic-grid">
              {/* STEP 1 */}
              <article className="v2-comic-panel panel-blue">
                <div className="v2-comic-panel-head">
                  <span>STEP 1 · YOU PICK YOUR SWITCHES</span>
                  <span aria-hidden="true">🎛️</span>
                </div>
                <div className="v2-comic-panel-body">
                  <div className="v2-comic-emoji-row" aria-hidden="true">
                    <span className="v2-comic-emoji-lg">🙋‍♀️</span>
                    <span className="v2-comic-arrow">→</span>
                    <span className="v2-comic-emoji-lg">✅</span>
                    <span className="v2-comic-emoji-lg">❌</span>
                  </div>

                  <div className="v2-comic-switches" role="group" aria-label="Interactive consent switches">
                    {CONSENT_SWITCHES.map((sw) => {
                      const isOn = switches[sw.id];
                      return (
                        <button
                          key={sw.id}
                          type="button"
                          aria-pressed={isOn}
                          className={`v2-comic-switch ${isOn ? "is-on" : "is-off"}`}
                          onClick={() => toggleSwitch(sw.id)}
                        >
                          <span aria-hidden="true">{sw.emoji}</span>
                          <span>
                            {sw.label}: <strong>{isOn ? "ON" : "OFF"}</strong>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className="v2-comic-panel-foot">
                  You stay in control — if a switch is OFF, the protocol mathematically blocks
                  anyone from using it.
                </div>
              </article>

              {/* STEP 2 */}
              <article className="v2-comic-panel panel-mint">
                <div className="v2-comic-panel-head">
                  <span>STEP 2 · FTDP SPLITS DATA INTO TWO BOXES</span>
                  <span aria-hidden="true">📦</span>
                </div>
                <div className="v2-comic-panel-body">
                  <div className="v2-comic-boxes">
                    <div className="v2-comic-subbox box-anon">
                      <div className="v2-comic-emoji-md" aria-hidden="true">🌿 📊</div>
                      <div className="v2-comic-subbox-title text-green">ANONYMOUS BOX</div>
                      <div className="v2-comic-subbox-desc">{liveAnonSample}</div>
                      <span className="v2-comic-subpill pill-green" style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                        {activeSignals.length > 0 ? (
                          <>
                            <span>→ Safe for</span>
                            <PanoramaMark size={14} alt="" />
                            <span>Panorama!</span>
                          </>
                        ) : (
                          "⏸ Paused by You"
                        )}
                      </span>
                    </div>

                    <div className="v2-comic-subbox box-safe">
                      <div className="v2-comic-emoji-md" aria-hidden="true">🔒 🧱</div>
                      <div className="v2-comic-subbox-title text-red">LOCKED PRIVATE SAFE</div>
                      <div className="v2-comic-subbox-desc">Name, email, IP address</div>
                      <span className="v2-comic-subpill pill-red">⛔ NEVER Shared!</span>
                    </div>
                  </div>
                </div>
                <div className="v2-comic-panel-foot">
                  Private identity is encrypted &amp; walled off locally — Panorama only ever sees
                  anonymous signals.
                </div>
              </article>

              {/* STEP 3 */}
              <article className="v2-comic-panel panel-lavender">
                <div className="v2-comic-panel-head">
                  <span>STEP 3 · MATH PROVES VIEWS (NO PEEKING!)</span>
                  <span aria-hidden="true">🧮</span>
                </div>
                <div className="v2-comic-panel-body">
                  <div className="v2-comic-emoji-row" aria-hidden="true">
                    <span className="v2-comic-emoji-lg">👀</span>
                    <span className="v2-comic-arrow">→</span>
                    <span className="v2-comic-emoji-lg">🧮</span>
                    <span className="v2-comic-arrow">→</span>
                    <span className="v2-comic-emoji-lg">📜</span>
                    <span className="v2-comic-emoji-lg">⏰</span>
                    <span className="v2-comic-emoji-lg">✂️</span>
                  </div>

                  <div className="v2-comic-bubble">
                    <div className="v2-comic-bubble-main">
                      &ldquo;Was the ad really seen? <strong>YES! ✅</strong> &nbsp;Who watched it?{" "}
                      <strong>SECRET! 🙈</strong>&rdquo;
                    </div>
                    <div className="v2-comic-bubble-sub">
                      Plus: When a buyer&apos;s timer expires, FTDP auto-snips access! ✂️
                    </div>
                  </div>
                </div>
                <div className="v2-comic-panel-foot">
                  Panorama checks real screen visibility &amp; creates a Zero-Knowledge math receipt
                  stamped on Solana and saved permanently on Arweave — zero personal data ever uploaded.
                </div>
              </article>

              {/* STEP 4 */}
              <article className="v2-comic-panel panel-green">
                <div className="v2-comic-panel-head">
                  <span>STEP 4 · INSTANT FAIR B2B PAYOUTS!</span>
                  <span aria-hidden="true">💰</span>
                </div>
                <div className="v2-comic-panel-body">
                  <div className="v2-comic-payout-banner">
                    <span aria-hidden="true">🏢 💵</span>
                    <span>
                      Buyer Pays USDC → Only <strong>3.5% FTDF Fee</strong> →{" "}
                      <strong>96.5% Auto-Splits to Sites!</strong>
                    </span>
                  </div>

                  <div className="v2-comic-payout-cards">
                    <div className="v2-comic-mini-card">
                      <div className="v2-comic-emoji-sm" aria-hidden="true">📰</div>
                      <strong>News Publisher</strong>
                      <span className="text-green">Earns USDC!</span>
                    </div>
                    <div className="v2-comic-mini-card">
                      <div className="v2-comic-emoji-sm" aria-hidden="true">🛍️</div>
                      <strong>Online Store</strong>
                      <span className="text-green">Earns USDC!</span>
                    </div>
                    <div className="v2-comic-mini-card">
                      <div className="v2-comic-emoji-sm" aria-hidden="true">🎬</div>
                      <strong>Creator Site</strong>
                      <span className="text-green">Earns USDC!</span>
                    </div>
                  </div>
                </div>
                <div className="v2-comic-panel-foot">
                  Verified websites &amp; publishers claim their 96.5% pro-rata USDC share directly on
                  Solana or Ethereum in seconds — zero consumer PII sold and no ad-tech middlemen.
                </div>
              </article>
            </div>

            <div className="v2-comic-rulebar">
              <span>
                <strong>Simple rule:</strong> Your Identity Stays Locked 🔒 · Only Math Proofs &amp;
                Anonymous Trends Move ✨ · Rewards Split Automatically 💰
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Interactive USDC Revenue & 96.5/3.5 Split Estimator */}
      <section className="v2-band v2-band-dark">
        <div className="v2-container">
          <div className="v2-grid-2" style={{ alignItems: "center" }}>
            <div>
              <h2 className="v2-section-h2" style={{ color: "#ffffff" }}>
                Estimate Your Monthly USDC Data Union Yield
              </h2>
              <p style={{ color: "rgba(235, 245, 250, 0.82)", marginBottom: 24 }}>
                Adjust your site&apos;s monthly consented behavioral events and campaign CPM rate.
                Every dollar settles in canonical USDC with a transparent, immutable{" "}
                <strong style={{ color: "#fde09b" }}>96.5% Publisher / 3.5% Foundation</strong> split.
              </p>

              <div className="v2-card-dark" style={{ marginBottom: 14 }}>
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 8, fontSize: "0.88rem" }}>
                  <span>Monthly Consented Behavioral Events</span>
                  <strong style={{ color: "#fde09b", fontFamily: "var(--v2-mono)" }}>
                    {monthlyEventsK >= 1000
                      ? `${(monthlyEventsK / 1000).toFixed(2)}M events/mo`
                      : `${monthlyEventsK.toLocaleString()}K events/mo`}
                  </strong>
                </div>
                <input
                  type="range"
                  className="v2-range"
                  min={25}
                  max={5000}
                  step={25}
                  value={monthlyEventsK}
                  onChange={(e) => setMonthlyEventsK(Number(e.target.value))}
                />
              </div>

              <div className="v2-card-dark">
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 8, fontSize: "0.88rem" }}>
                  <span>Effective Cohort Data CPM (per 1,000 events)</span>
                  <strong style={{ color: "#8ee0d6", fontFamily: "var(--v2-mono)" }}>
                    ${effectiveCpm.toFixed(2)} USDC
                  </strong>
                </div>
                <input
                  type="range"
                  className="v2-range"
                  min={0.5}
                  max={8}
                  step={0.1}
                  value={effectiveCpm}
                  onChange={(e) => setEffectiveCpm(Number(e.target.value))}
                />
              </div>
            </div>

            <div className="v2-card-dark v2-estimator-card">
              <span className="v2-pill dark-live" style={{ marginBottom: 12 }}>
                Live Solana Mainnet-Beta MultiSplitter Math
              </span>
              <div style={{ fontSize: "0.82rem", color: "#a8cadc" }}>Estimated Publisher Payout (96.5%)</div>
              <div style={{ fontFamily: "var(--ftd-font-display)", fontSize: "clamp(1.75rem, 6vw, 2.4rem)", fontWeight: 700, color: "#fde09b", lineHeight: 1.1, margin: "4px 0 6px" }}>
                ${publisherMonthly.toLocaleString(undefined, { maximumFractionDigits: 0 })} USDC
                <span style={{ fontSize: "0.95rem", fontWeight: 400, color: "#b6d4e4" }}> / month</span>
              </div>
              <div style={{ fontSize: "0.88rem", color: "#8ee0d6", marginBottom: 20 }}>
                ≈ ${publisherAnnual.toLocaleString(undefined, { maximumFractionDigits: 0 })} USDC annualized across your connected websites
              </div>

              <div className="v2-estimator-subgrid">
                <div>
                  <div style={{ fontSize: "0.74rem", color: "#a8cadc" }}>Gross Campaign Pool</div>
                  <div style={{ fontFamily: "var(--v2-mono)", fontSize: "1rem", fontWeight: 600 }}>
                    ${grossMonthly.toLocaleString(undefined, { maximumFractionDigits: 0 })} USDC
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: "0.74rem", color: "#a8cadc" }}>Foundation Public Goods (3.5%)</div>
                  <div style={{ fontFamily: "var(--v2-mono)", fontSize: "1rem", fontWeight: 600 }}>
                    ${foundationMonthly.toLocaleString(undefined, { maximumFractionDigits: 0 })} USDC
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: "0.74rem", color: "#a8cadc" }}>Solana O(1) Claim Fee</div>
                  <div style={{ fontFamily: "var(--v2-mono)", fontSize: "1rem", fontWeight: 600, color: "#86efac" }}>
                    &lt; $0.001
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: "0.74rem", color: "#a8cadc" }}>Payout Rail Options</div>
                  <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.86rem", fontWeight: 600 }}>
                    Solana &amp; ETH USDC
                  </div>
                </div>
              </div>

              <div style={{ marginTop: 22, display: "flex", flexWrap: "wrap", gap: 10 }}>
                <button type="button" className="v2-btn v2-btn-gold" style={{ flex: 1 }} onClick={onOpenOnboard}>
                  Start Streaming Now →
                </button>
                <button type="button" className="v2-btn v2-btn-glass" onClick={onOpenDashboard}>
                  View Dashboard
                </button>
              </div>
              <p style={{ fontSize: "0.72rem", color: "rgba(215, 232, 242, 0.6)", marginTop: 12, marginBottom: 0 }}>
                * Illustrative estimate only. Actual payouts depend on active Panorama Protocol advertiser
                campaign demand and verified consented signal volume.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Legacy Ad-Tech vs FTDP Comparison Table */}
      <section className="v2-band v2-band-sand">
        <div className="v2-container">
          <h2 className="v2-section-h2">Legacy Data Brokers vs. Fair Trade Data Protocol</h2>
          <p className="v2-section-lead">
            Compare opaque Web2 surveillance brokers against open-source, cryptographic, USDC-native
            Data Unions.
          </p>

          <div className="v2-card" style={{ padding: 0, overflow: "hidden" }}>
            <div style={{ overflowX: "auto" }}>
              <table className="v2-table">
                <thead>
                  <tr>
                    <th style={{ width: "22%" }}>Dimension</th>
                    <th style={{ width: "39%" }}>Legacy Ad-Tech &amp; Data Brokers</th>
                    <th style={{ width: "39%" }}>Fair Trade Data Protocol (FTDP)</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td><strong>Publisher Revenue Share</strong></td>
                    <td>Opaque black-box take rates (35–60% lost to ad-tech middlemen)</td>
                    <td><strong style={{ color: "#15803d" }}>96.5% Publisher / 3.5% Foundation</strong> enforced by internally audited smart contracts</td>
                  </tr>
                  <tr>
                    <td><strong>Settlement Asset &amp; Speed</strong></td>
                    <td>Net-60 / Net-90 fiat invoices or volatile speculative promo tokens</td>
                    <td><strong style={{ color: "var(--v2-navy)" }}>100% Canonical USDC</strong> on Solana (&lt;$0.001) or Ethereum USDC</td>
                  </tr>
                  <tr>
                    <td><strong>Customer Privacy &amp; PII</strong></td>
                    <td>Third-party spyware pixels scrape emails, cookies &amp; cross-site profiles</td>
                    <td><strong style={{ color: "#15803d" }}>0 Bytes Raw PII Shared</strong> — browser firewall shreds secrets; local AES-256-GCM vault</td>
                  </tr>
                  <tr>
                    <td><strong>Consent Compliance</strong></td>
                    <td>Unverifiable PDF checkboxes with high GDPR / CCPA audit risk</td>
                    <td><strong>Compliance Proof-as-a-Service</strong>, <strong>Auto-Compliant Smart Contact Lists</strong> (HubSpot/Klaviyo/Mailchimp/CSV), Merkle proofs, permanent Arweave/Solana receipts &amp; 1-click <strong>Solana Force-Revoke Escape Hatch</strong></td>
                  </tr>
                  <tr>
                    <td><strong>AI Agent Licensing</strong></td>
                    <td>Unpaid web scraping or brittle manual enterprise contracts with zero consent proof</td>
                    <td>Native <strong>HTTP 402 (x402) USDC</strong>, Remote <code>/mcp</code>, <strong>KYA trust scores</strong> &amp; signed <code>FTDP_CONSENT_V1</code> receipts</td>
                  </tr>
                  <tr>
                    <td><strong>Data Ownership</strong></td>
                    <td>Locked inside proprietary vendor silos</td>
                    <td>Open-source Source Network <code>defradb.rs</code>, federated community nodes &amp; 1-click <strong>Hashed-PII CSV export</strong></td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          {/* 30-Day Enterprise Pilot CTA */}
          <div
            className="v2-card-dark"
            style={{
              marginTop: 28,
              padding: "26px 28px",
              borderRadius: 16,
              background: "linear-gradient(145deg, #071e2d 0%, #0f364d 100%)",
              border: "1px solid rgba(104, 199, 189, 0.34)",
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 18,
            }}
          >
            <div style={{ flex: "1 1 420px" }}>
              <h3 style={{ margin: "0 0 8px", color: "#ffffff", fontSize: "1.3rem", fontWeight: 800 }}>
                Ready to Benchmark Zero-PII Cohorts Against Your Baseline?
              </h3>
              <p style={{ margin: 0, color: "rgba(220, 238, 248, 0.86)", fontSize: "0.92rem", lineHeight: 1.55 }}>
                Start a <strong style={{ color: "#fde09b" }}>30-day pilot</strong> with{" "}
                <code>k ≥ 20</code> DP-noised cohorts, warehouse-ready NDJSON/CSV exports, and{" "}
                <code>FTDP_CONSENT_V1</code> receipts. Pay with Instant USDC or request an enterprise
                invoice — zero raw PII and zero lock-in.
              </p>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
              <a
                href="/checkout?tier=30d"
                className="v2-btn v2-btn-gold"
                aria-label="Request a 30-day FTDP Data Union pilot"
              >
                Request a 30-Day Pilot →
              </a>
              <a
                href="https://github.com/COMMENTZRUS/fair-trade-data-protocol/issues/new?title=FTDP%2030-Day%20Enterprise%20Pilot%20Request"
                target="_blank"
                rel="noopener noreferrer"
                className="v2-btn v2-btn-glass"
              >
                Enterprise Inquiry ↗
              </a>
              <button type="button" className="v2-btn v2-btn-glass" onClick={onOpenOnboard}>
                Connect Your Website
              </button>
            </div>
          </div>
        </div>
      </section>
    </main>
  );
}
