import React, { useEffect, useState } from "react";
import { LearnTopic } from "./LearnPages";
import { DataUnionChatHub } from "./DataUnionChatHub";
import { TalkToUnionsAnimatedVisual } from "./TalkToUnionsAnimatedVisual";
import { BrowserDownloadButtons, CHROME_STORE_URL, FIREFOX_STORE_URL } from "./BrowserDownloadButtons";
import { CompliancePricingSection } from "./CompliancePricingSection";
import { SiteOwnerGuideBar } from "./SiteOwnerGuideBar";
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

type SuiteTab = "unions" | "enterprise" | "compliance" | "ai";
type DemoTab = "chat" | "firewall";

const WHY_BENEFITS = [
  {
    badge: "Bank-Level Privacy",
    badgeClass: "v2-pill aqua",
    title: "Credit-Card Protection for Browsing",
    desc: "Just like stores never share raw card numbers with advertisers, Fair Trade Data removes passwords, emails, and private details inside your visitor's browser before anything leaves their device.",
  },
  {
    badge: "Earn Customer Trust",
    badgeClass: "v2-pill live",
    title: "Loyalty Without Creepy Tracking",
    desc: "People stick with brands that respect them. Replace hidden third-party trackers with simple on/off consent switches your visitors actually control.",
  },
  {
    badge: "Lower Legal Risk",
    badgeClass: "v2-pill",
    title: "Fewer Compliance Headaches",
    desc: "When personal info is never sold or passed around, GDPR, CCPA, and breach risks shrink dramatically — and every opt-in or opt-out is backed by tamper-proof math.",
  },
  {
    badge: "Keep 96.5% of Revenue",
    badgeClass: "v2-pill gold",
    title: "Stop Giving Away the Value",
    desc: "Instead of handing audience insights to ad middlemen for pennies, pool safe anonymous trends with other websites and receive 96.5% of every payout in digital US Dollars (USDC).",
  },
];

const PROTOCOL_LAYERS = [
  {
    num: "01",
    tag: "Inside the Browser",
    title: "Browser Privacy Shield",
    subtitle: "Blocks passwords, card numbers, and private cookies right on your visitor's device.",
    guarantees: [
      "Removes passwords, credit card numbers, CVVs, SSNs, file uploads, login cookies, and inline emails or phone numbers before sending anything",
      "Captures only safe, anonymous trends like reading topics, scroll depth, active reading time, and timestamped consent choices",
      "Swaps visitor IDs for a one-way scrambled code so trends can never be traced back to an individual person",
      "Follows each visitor's exact consent switches and works only on your verified website domain",
    ],
    codeTitle: "ftdp-snippet.js v1.8.0 · Safe Browser Output",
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
    tag: "Consent & Receipts",
    title: "Verified Sites & Public Proof Receipts",
    subtitle: "Proves you own your site and publishes tiny zero-personal-info receipts every day.",
    guarantees: [
      "One quick DNS check proves you own your website and blocks spoofed traffic automatically",
      "Every day at 3:00 AM ET, revenue shares are recalculated fairly based on each site's safe contribution",
      "Every 10 minutes, a tiny public math receipt confirming zero personal info was shared is saved permanently on Arweave and timestamped on Solana — never raw user data",
      "Anyone who changes their mind can revoke consent directly on Solana, even if a website server goes offline",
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
    tag: "Two-Box Storage",
    title: "Anonymous Trends Box vs. Locked Private Vault",
    subtitle: "Safe trends pool together; personal details stay encrypted and completely separate.",
    guarantees: [
      "Box 1 (Safe Trends): Anonymous counts like 'visitor read a tech story' sync across verified community nodes",
      "Box 2 (Locked Private Vault): Any optional personal details stay bank-encrypted (AES-256) locally — never visible to advertisers, AI buyers, or other nodes",
      "Optional 'only-you-hold-the-key' mode lets people lock their own vault so not even a server operator can open it",
      "Built on open-source peer-to-peer storage so independent organizations can run their own verifying copy in one command",
    ],
    codeTitle: "Two-Box Storage Isolation (Conceptual Summary)",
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
    subtitle: "Revenue splits automatically — 96.5% straight to websites with no special tokens.",
    guarantees: [
      "96.5% of every ad campaign or data query goes to participating websites; 3.5% supports the open-source foundation",
      "Automated on-chain math guarantees every website gets its exact fair share with zero missing pennies",
      "Low network fees (under $0.001) make instant payouts practical for small blogs and huge media networks alike",
      "Withdraw digital US Dollars (USDC) to your Solana or Ethereum wallet whenever you want",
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
    label: "1. Website Tag",
    code: `<!-- Drop 1 lightweight tag into your website <head> (v1.8.0) -->
<script src="https://fairtradedata.org/sdk/ftdp-snippet.js"></script>
<script>
  FTDP.init({
    endpoint: "${DEFAULT_NODE_URL}",
    deploymentId: "your-verified-site-id",
    consentFlags: "11",
    payoutRail: "solana-usdc",
    autoCapture: {
      pageViews: true, clicks: true, scrollDepth: true,
      forms: true, cookies: true, ecommerce: true,
    },
    compliance: { policyVersion: "2026-04", defaultListSlug: "newsletter" }
  });
</script>`,
  },
  {
    id: "sdk",
    label: "2. AI & API Access",
    code: `import { FtdpAgentClient, createVercelAiTools } from "@ftdp/agent-sdk";

// AI tools pay per query in US Dollars (USDC) & get verified zero-PII receipts
const agent = new FtdpAgentClient({
  baseUrl: "${DEFAULT_NODE_URL}",
  agentKey: "ftdp_agt_...",
  x402Pay: panoramaUsdcPayHandler, // Pay invoice -> Solana USDC -> unlock cohort
});

const { data, receipt } = await agent.queryUnion("du_topnews_crypto_pulse");
// receipt.format === "FTDP_CONSENT_V1" && receipt.piiFields === 0`,
  },
  {
    id: "payout",
    label: "3. US Dollar Split",
    code: `// Automatic US Dollar (USDC) Revenue Split (Ads + AI Agent Queries)
{
  "buyer": "Panorama Campaign #412 / AI Agent Query",
  "grossSettlement": "10,000.00 USDC",
  "websitesKeep (96.5%)": "9,650.00 USDC",
  "foundationGoods (3.5%)": "350.00 USDC",
  "payoutRails": ["Solana USDC (<$0.001)", "Ethereum USDC"],
  "receipt": "FTDP_CONSENT_V1 (piiFields: 0)"
}`,
  },
];

const FAQ_ITEMS = [
  {
    q: "Why treat website browsing data like credit card data?",
    a: "What someone reads, searches, and compares says a lot about their private life. Stores already lock credit card numbers inside secure vaults so trackers can't copy them. Fair Trade Data applies that exact same standard to browsing habits — locking away personal details while letting websites earn fair US Dollar payouts from safe, anonymous trends.",
  },
  {
    q: "Do I need to understand crypto or buy any special token?",
    a: "No. You can sign in with Email or Google (which sets up your payout wallet automatically), verify your website in one step, and paste one short line of code. There is no volatile token to buy or manage — everything settles in regular digital US Dollars (USDC).",
  },
  {
    q: "How do I know passwords, credit cards, and customer emails are never shared?",
    a: "Our browser shield permanently blocks passwords, card numbers, CVVs, SSNs, file uploads, and login cookies inside the visitor's own browser before anything is ever sent. Any optional personal details stay encrypted in a locked private vault that advertisers and AI buyers can never see.",
  },
  {
    q: "How do websites actually earn money — from advertisers and AI tools?",
    a: "Websites pool anonymous topic trends (like 'high interest in trail running shoes') into a Data Union. Ethical advertisers on Panorama Protocol and AI apps pay in digital US Dollars (USDC) to reach or query those anonymous groups — either per query, via 1-click passes, or through data bounties — and 96.5% splits automatically to participating websites. Owners also get spend bounds and a 1-click pause switch.",
  },
  {
    q: "Can websites and brands measure sentiment without exposing raw comments or customer PII?",
    a: "Yes. FTDP includes ephemeral zero-PII sentiment analysis (POST /v1/sentiment/analyze) and the curated DP Sentiment & Aspect Pulse WASM kernel (alg_ftdp_sentiment_pulse_v1). It returns only noisy polarity shares (positive / neutral / negative), Net Sentiment Score (-100 to +100), coarse aspect tags (price, quality, ux, trust, support, content, speed, security), and emotions over k>=20 cohorts — raw comments, emails, and quotes are never stored or returned.",
  },
  {
    q: "Does personal data ever go on a public blockchain, and can people opt out anytime?",
    a: "Never. Raw browsing logs and personal details stay strictly off-chain in private, deletable storage. Only tiny public math receipts proving zero personal info was shared are saved on Arweave and timestamped on Solana. Anyone can pause sharing, export their history, or publish an opt-out directly on Solana at any time.",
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
  const [suiteTab, setSuiteTab] = useState<SuiteTab>("unions");
  const [demoTab, setDemoTab] = useState<DemoTab>("chat");
  const [activeLayer, setActiveLayer] = useState<number>(0);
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
  const [stripeEnabled, setStripeEnabled] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const base = (nodeUrl || DEFAULT_NODE_URL).replace(/\/+$/, "");
    fetchWithTimeout(`${base}/v1/compliance/tiers`)
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { stripeEnabled?: boolean; stripeWebhookConfigured?: boolean } | null) => {
        if (!cancelled && json) {
          setStripeEnabled(Boolean(json.stripeEnabled && json.stripeWebhookConfigured));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [nodeUrl]);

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

  function handleRouteClick(callback: () => void) {
    return (e: React.MouseEvent<HTMLAnchorElement>) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      callback();
    };
  }

  function scrollToSection(id: string) {
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  return (
    <main>
      {/* ==================== BAND 1: HERO + 3 CLEAR BUYER DOORS ==================== */}
      <section className="v2-hero" style={{ padding: "34px 0 28px" }}>
        <div className="v2-container" style={{ position: "relative", zIndex: 2 }}>
          <div style={{ maxWidth: 920, margin: "0 auto 26px", textAlign: "center" }}>
            <h1
              className="v2-hero-title"
              style={{
                fontSize: "clamp(2.05rem, 3.4vw, 2.95rem)",
                lineHeight: 1.1,
                marginBottom: 12,
              }}
            >
              A Privacy-First{" "}
              <span className="v2-gradient-text">Behavioral Data Layer</span>{" "}
              for the Open Web.
            </h1>

            <p
              className="v2-hero-sub"
              style={{
                maxWidth: 760,
                margin: "0 auto",
                fontSize: "clamp(0.98rem, 1.35vw, 1.08rem)",
                lineHeight: 1.56,
                color: "rgba(235, 245, 250, 0.9)",
              }}
            >
              Replace hidden trackers with browser-verified consent, private browsing memory,
              and cooperative Data Unions that pool anonymous intent feeds and pay websites{" "}
              <strong style={{ color: "#fde09b" }}>96.5% of every dollar</strong>.
            </p>
          </div>

          {/* 3 Clear Doors — Dark Frosted-Glass Hero Cards */}
          <style>{`
            .ftd-door-card {
              position: relative;
              overflow: hidden;
              border-radius: 18px;
              padding: 22px 22px 19px;
              display: flex;
              flex-direction: column;
              gap: 11px;
              backdrop-filter: blur(14px);
              -webkit-backdrop-filter: blur(14px);
              box-shadow: 0 24px 48px -22px rgba(0, 0, 0, 0.65), inset 0 1px 0 rgba(255, 255, 255, 0.14);
              transition: transform 0.2s ease, border-color 0.2s ease, box-shadow 0.2s ease;
            }
            .ftd-door-card:hover {
              transform: translateY(-4px);
            }
            .ftd-door-gold {
              background:
                radial-gradient(240px 140px at 14% 0%, rgba(228, 156, 48, 0.22), transparent 72%),
                linear-gradient(168deg, rgba(16, 45, 64, 0.84) 0%, rgba(6, 21, 33, 0.92) 100%);
              border: 1px solid rgba(244, 193, 98, 0.34);
            }
            .ftd-door-gold:hover {
              border-color: rgba(244, 193, 98, 0.72);
              box-shadow: 0 28px 54px -22px rgba(228, 156, 48, 0.35), inset 0 1px 0 rgba(255, 232, 180, 0.28);
            }
            .ftd-door-teal {
              background:
                radial-gradient(240px 140px at 14% 0%, rgba(20, 184, 166, 0.24), transparent 72%),
                linear-gradient(168deg, rgba(13, 47, 62, 0.84) 0%, rgba(6, 21, 33, 0.92) 100%);
              border: 1px solid rgba(94, 234, 212, 0.32);
            }
            .ftd-door-teal:hover {
              border-color: rgba(94, 234, 212, 0.72);
              box-shadow: 0 28px 54px -22px rgba(20, 184, 166, 0.34), inset 0 1px 0 rgba(153, 246, 228, 0.28);
            }
            .ftd-door-blue {
              background:
                radial-gradient(240px 140px at 14% 0%, rgba(56, 189, 248, 0.22), transparent 72%),
                linear-gradient(168deg, rgba(15, 44, 68, 0.84) 0%, rgba(6, 21, 33, 0.92) 100%);
              border: 1px solid rgba(125, 211, 252, 0.32);
            }
            .ftd-door-blue:hover {
              border-color: rgba(125, 211, 252, 0.72);
              box-shadow: 0 28px 54px -22px rgba(56, 189, 248, 0.34), inset 0 1px 0 rgba(186, 230, 253, 0.28);
            }
            .ftd-door-cta-teal {
              background: linear-gradient(135deg, #14b8a6 0%, #0f766e 100%);
              color: #ffffff;
              border: 1px solid rgba(153, 246, 228, 0.36);
              box-shadow: 0 10px 22px -12px rgba(20, 184, 166, 0.7);
            }
            .ftd-door-cta-teal:hover {
              filter: brightness(1.07);
              color: #ffffff;
            }
            .ftd-door-cta-blue {
              background: linear-gradient(135deg, #0284c7 0%, #124e73 100%);
              color: #ffffff;
              border: 1px solid rgba(186, 230, 253, 0.34);
              box-shadow: 0 10px 22px -12px rgba(14, 165, 233, 0.65);
            }
            .ftd-door-cta-blue:hover {
              filter: brightness(1.08);
              color: #ffffff;
            }
          `}</style>

          <div
            className="v2-grid-3"
            aria-label="Choose your starting point"
            style={{ alignItems: "stretch", gap: 18 }}
          >
            {/* Door 1: Site Owners */}
            <article className="ftd-door-card ftd-door-gold">
              <div style={{ height: 3, position: "absolute", top: 0, left: 0, right: 0, background: "linear-gradient(90deg, #e49c30, #fde09b, rgba(228,156,48,0.18))" }} aria-hidden="true" />
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <span
                    aria-hidden="true"
                    style={{
                      width: 38,
                      height: 38,
                      borderRadius: 10,
                      background: "rgba(228, 156, 48, 0.16)",
                      border: "1px solid rgba(253, 224, 155, 0.38)",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      flexShrink: 0,
                    }}
                  >
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#fde09b" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                      <path d="m9 12 2 2 4-4" />
                    </svg>
                  </span>
                  <span style={{ fontFamily: "var(--v2-mono)", fontSize: "0.7rem", fontWeight: 700, letterSpacing: "0.09em", textTransform: "uppercase", color: "#fde09b" }}>
                    01 · Site Owners
                  </span>
                </div>
                <span style={{ fontFamily: "var(--v2-mono)", fontSize: "0.66rem", fontWeight: 700, color: "#fde09b", background: "rgba(228,156,48,0.16)", border: "1px solid rgba(253,224,155,0.28)", borderRadius: 999, padding: "3px 8px", whiteSpace: "nowrap" }}>
                  96.5% Split
                </span>
              </div>

              <h2 style={{ fontFamily: "var(--ftd-font-display)", fontSize: "1.3rem", fontWeight: 700, letterSpacing: "-0.015em", color: "#ffffff", margin: "2px 0 0", lineHeight: 1.2 }}>
                For Site Owners
              </h2>
              <p style={{ fontSize: "0.9rem", lineHeight: 1.52, color: "rgba(218, 234, 244, 0.9)", margin: 0 }}>
                Free GDPR, CCPA &amp; TCPA compliance tag that stops tracker leaks — plus{" "}
                <strong style={{ color: "#fde09b" }}>96.5%</strong> of ad and data revenue.
              </p>
              <ul style={{ listStyle: "none", padding: 0, margin: "4px 0 8px", display: "grid", gap: 7, fontSize: "0.84rem", color: "#e6f2f8" }}>
                <li style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                  <span style={{ color: "#fde09b", fontWeight: 800 }} aria-hidden="true">✓</span>
                  <span>Free up to 10,000 consent records/year</span>
                </li>
                <li style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                  <span style={{ color: "#fde09b", fontWeight: 800 }} aria-hidden="true">✓</span>
                  <span>Works on WordPress, Shopify &amp; custom sites</span>
                </li>
                <li style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                  <span style={{ color: "#fde09b", fontWeight: 800 }} aria-hidden="true">✓</span>
                  <span>Keep 96.5% of every ad &amp; data payout</span>
                </li>
              </ul>
              <div style={{ marginTop: "auto", paddingTop: 4, display: "flex", flexDirection: "column", gap: 9 }}>
                <a
                  href="#onboard"
                  className="v2-btn v2-btn-gold"
                  style={{ width: "100%", minHeight: 43, fontWeight: 800 }}
                  onClick={handleRouteClick(onOpenOnboard)}
                >
                  Install in 5 Min →
                </a>
                <a
                  href="#compliance"
                  style={{ textAlign: "center", fontSize: "0.8rem", fontWeight: 600, color: "#fde09b", textDecoration: "underline", textUnderlineOffset: 3 }}
                  onClick={handleRouteClick(onOpenComplianceProofs || onOpenOnboard)}
                >
                  See Compliance Plans
                </a>
              </div>
            </article>

            {/* Door 2: Consumers */}
            <article className="ftd-door-card ftd-door-teal">
              <div style={{ height: 3, position: "absolute", top: 0, left: 0, right: 0, background: "linear-gradient(90deg, #14b8a6, #5eead4, rgba(20,184,166,0.18))" }} aria-hidden="true" />
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <span
                    aria-hidden="true"
                    style={{
                      width: 38,
                      height: 38,
                      borderRadius: 10,
                      background: "rgba(20, 184, 166, 0.16)",
                      border: "1px solid rgba(94, 234, 212, 0.36)",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      flexShrink: 0,
                    }}
                  >
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#5eead4" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="3" y="4" width="18" height="16" rx="3" />
                      <line x1="3" y1="9" x2="21" y2="9" />
                      <circle cx="8" cy="14" r="1.5" />
                      <line x1="12" y1="14" x2="17" y2="14" />
                    </svg>
                  </span>
                  <span style={{ fontFamily: "var(--v2-mono)", fontSize: "0.7rem", fontWeight: 700, letterSpacing: "0.09em", textTransform: "uppercase", color: "#5eead4" }}>
                    02 · Consumers
                  </span>
                </div>
                <span style={{ fontFamily: "var(--v2-mono)", fontSize: "0.66rem", fontWeight: 700, color: "#99f6e4", background: "rgba(20,184,166,0.16)", border: "1px solid rgba(94,234,212,0.28)", borderRadius: 999, padding: "3px 8px", whiteSpace: "nowrap" }}>
                  Free · Local
                </span>
              </div>

              <h2 style={{ fontFamily: "var(--ftd-font-display)", fontSize: "1.3rem", fontWeight: 700, letterSpacing: "-0.015em", color: "#ffffff", margin: "2px 0 0", lineHeight: 1.2 }}>
                For Consumers
              </h2>
              <p style={{ fontSize: "0.9rem", lineHeight: 1.52, color: "rgba(218, 234, 244, 0.9)", margin: 0 }}>
                Living History private browser memory that stays on your device — paired with quiet
                OfferBox perks.
              </p>
              <ul style={{ listStyle: "none", padding: 0, margin: "4px 0 8px", display: "grid", gap: 7, fontSize: "0.84rem", color: "#e6f2f8" }}>
                <li style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                  <span style={{ color: "#5eead4", fontWeight: 800 }} aria-hidden="true">✓</span>
                  <span>Search &amp; chat with past research locally</span>
                </li>
                <li style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                  <span style={{ color: "#5eead4", fontWeight: 800 }} aria-hidden="true">✓</span>
                  <span>Quiet OfferBox perks — zero pop-ups or spam</span>
                </li>
                <li style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                  <span style={{ color: "#5eead4", fontWeight: 800 }} aria-hidden="true">✓</span>
                  <span>Free sidebar with no account required</span>
                </li>
              </ul>
              <div style={{ marginTop: "auto", paddingTop: 4, display: "flex", flexDirection: "column", gap: 9 }}>
                <a
                  href="#living-history"
                  className="v2-btn ftd-door-cta-teal"
                  style={{ width: "100%", minHeight: 43, fontWeight: 800 }}
                  onClick={handleRouteClick(
                    onOpenLivingHistory || (() => scrollToSection("fair-trade-data-passport"))
                  )}
                >
                  Add Free Extension →
                </a>
                <a
                  href="#fair-trade-data-passport"
                  style={{ textAlign: "center", fontSize: "0.8rem", fontWeight: 600, color: "#99f6e4", textDecoration: "underline", textUnderlineOffset: 3 }}
                  onClick={handleRouteClick(() => scrollToSection("fair-trade-data-passport"))}
                >
                  Preview Living History ↓
                </a>
              </div>
            </article>

            {/* Door 3: Data & AI Buyers */}
            <article className="ftd-door-card ftd-door-blue">
              <div style={{ height: 3, position: "absolute", top: 0, left: 0, right: 0, background: "linear-gradient(90deg, #0284c7, #7dd3fc, rgba(56,189,248,0.18))" }} aria-hidden="true" />
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <span
                    aria-hidden="true"
                    style={{
                      width: 38,
                      height: 38,
                      borderRadius: 10,
                      background: "rgba(56, 189, 248, 0.16)",
                      border: "1px solid rgba(125, 211, 252, 0.36)",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      flexShrink: 0,
                    }}
                  >
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#7dd3fc" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <ellipse cx="12" cy="5" rx="8" ry="3" />
                      <path d="M4 5v6c0 1.66 3.58 3 8 3s8-1.34 8-3V5" />
                      <path d="M4 11v6c0 1.66 3.58 3 8 3s8-1.34 8-3v-6" />
                    </svg>
                  </span>
                  <span style={{ fontFamily: "var(--v2-mono)", fontSize: "0.7rem", fontWeight: 700, letterSpacing: "0.09em", textTransform: "uppercase", color: "#93c5fd" }}>
                    03 · Data &amp; AI Buyers
                  </span>
                </div>
                <span style={{ fontFamily: "var(--v2-mono)", fontSize: "0.66rem", fontWeight: 700, color: "#bae6fd", background: "rgba(56,189,248,0.16)", border: "1px solid rgba(125,211,252,0.28)", borderRadius: 999, padding: "3px 8px", whiteSpace: "nowrap" }}>
                  API · MCP
                </span>
              </div>

              <h2 style={{ fontFamily: "var(--ftd-font-display)", fontSize: "1.3rem", fontWeight: 700, letterSpacing: "-0.015em", color: "#ffffff", margin: "2px 0 0", lineHeight: 1.2 }}>
                For Data &amp; AI Buyers
              </h2>
              <p style={{ fontSize: "0.9rem", lineHeight: 1.52, color: "rgba(218, 234, 244, 0.9)", margin: 0 }}>
                Live zero-PII intent feeds for ads, Snowflake &amp; BigQuery pipelines, and AI
                agents via API or MCP.
              </p>
              <ul style={{ listStyle: "none", padding: 0, margin: "4px 0 8px", display: "grid", gap: 7, fontSize: "0.84rem", color: "#e6f2f8" }}>
                <li style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                  <span style={{ color: "#7dd3fc", fontWeight: 800 }} aria-hidden="true">✓</span>
                  <span>Verified consent with zero personal info</span>
                </li>
                <li style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                  <span style={{ color: "#7dd3fc", fontWeight: 800 }} aria-hidden="true">✓</span>
                  <span>Built for ads, Snowflake &amp; BigQuery</span>
                </li>
                <li style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                  <span style={{ color: "#7dd3fc", fontWeight: 800 }} aria-hidden="true">✓</span>
                  <span>Direct access via REST API or remote MCP</span>
                </li>
              </ul>
              <div style={{ marginTop: "auto", paddingTop: 4, display: "flex", flexDirection: "column", gap: 9 }}>
                <a
                  href="#data-unions"
                  className="v2-btn ftd-door-cta-blue"
                  style={{ width: "100%", minHeight: 43, fontWeight: 800 }}
                  onClick={handleRouteClick(
                    onOpenDataUnions || (() => scrollToSection("talk-to-your-data-unions"))
                  )}
                >
                  View Feeds &amp; Pricing →
                </a>
                <a
                  href="#developers"
                  style={{ textAlign: "center", fontSize: "0.8rem", fontWeight: 600, color: "#bae6fd", textDecoration: "underline", textUnderlineOffset: 3 }}
                  onClick={handleRouteClick(onOpenDevelopers)}
                >
                  API &amp; MCP Docs
                </a>
              </div>
            </article>
          </div>

          <div
            className="v2-hero-trust-row"
            style={{
              justifyContent: "center",
              marginTop: 22,
              padding: "10px 18px",
              borderRadius: 999,
              background: "rgba(6, 22, 34, 0.56)",
              border: "1px solid rgba(148, 200, 220, 0.2)",
              color: "rgba(235, 245, 250, 0.9)",
            }}
          >
            <span className="v2-hero-trust-item">✓ 96.5% to Websites · 3.5% Foundation</span>
            <span className="v2-hero-trust-item">✓ 0 Bytes of Personal Info Shared</span>
            <span className="v2-hero-trust-item">✓ Chrome, Brave &amp; Firefox</span>
            <span className="v2-hero-trust-item">
              ✓ {liveProofLinks.unionCount ? `${liveProofLinks.unionCount} Live Data Feeds` : "Live Data Feeds"} · Open Source
            </span>
          </div>
        </div>
      </section>

      <SiteOwnerGuideBar />

      {/* ==================== BAND 2: WHY FAIR TRADE DATA? ==================== */}
      <section className="v2-band v2-band-cream">
        <div className="v2-container">
          <h2 className="v2-section-h2">Why Fair Trade Data?</h2>
          <p className="v2-section-lead" style={{ maxWidth: 780 }}>
            You would never hand a shopper&apos;s credit card number to a random tracking pixel — so why
            hand over everything they read and search?{" "}
            <strong>Fair Trade Data keeps personal identity locked in a private vault</strong> while
            letting websites earn fair US Dollar payouts from safe, anonymous trends.
          </p>

          <figure
            style={{
              margin: "0 auto 28px",
              maxWidth: 880,
              background: "#faf7f0",
              borderRadius: 18,
              border: "1px solid rgba(18, 78, 115, 0.16)",
              boxShadow: "0 20px 44px -26px rgba(18, 41, 56, 0.28)",
              overflow: "hidden",
            }}
          >
            <img
              src="/images/what-does-a-data-union-look-like.jpg"
              alt="Diagram showing how websites send privacy-filtered trends through a Privacy Shield into a Data Union for advertisers while 96.5% of USDC revenue flows back to websites and 3.5% supports the Fair Trade Data Foundation."
              loading="lazy"
              style={{ width: "100%", height: "auto", display: "block" }}
            />
          </figure>

          <div className="v2-grid-4">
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

          {/* Without FTDP vs With FTDP Comparison Cards */}
          <div className="v2-compare-grid" style={{ marginTop: 22 }}>
            <div className="v2-compare-card">
              <h3 className="v2-compare-title without">Without FTDP</h3>
              <ul className="v2-compare-list without">
                <li>Spreadsheets of emails with no timestamped proof of consent</li>
                <li>Hard to honor GDPR, CCPA, or SMS opt-out requests quickly</li>
                <li>Big tech ad trackers harvest your audience for free</li>
                <li>Unwanted ad pixels fire before visitors say yes</li>
              </ul>
            </div>

            <div className="v2-compare-card with">
              <h3 className="v2-compare-title with">With FTDP</h3>
              <ul className="v2-compare-list with">
                <li>Tamper-proof &ldquo;yes / no&rdquo; receipt for every form &amp; signup</li>
                <li>One-click opt-out updates your connected email &amp; SMS tools</li>
                <li>
                  You earn <strong>96.5%</strong> of Data Union sales in US dollars (USDC)
                </li>
                <li>Optional marketing pixels wait politely for visitor permission</li>
              </ul>
            </div>
          </div>
        </div>
      </section>

      {/* ==================== BAND 3: LIVING HISTORY APP (RIGHT BELOW WHY) ==================== */}
      <section id="fair-trade-data-passport" className="v2-band v2-band-dark">
        <div className="v2-container">
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 340px), 1fr))",
              gap: 40,
              alignItems: "start",
            }}
          >
            <div style={{ maxWidth: 490, width: "100%", paddingTop: 4 }}>
              <h2
                className="v2-section-h2"
                style={{
                  color: "#ffffff",
                  fontSize: "clamp(2rem, 3.2vw, 2.7rem)",
                  lineHeight: 1.12,
                  marginBottom: 18,
                }}
              >
                Your Private Browsing Memory — Right in Your Browser
              </h2>
              <p
                style={{
                  color: "rgba(235, 245, 250, 0.88)",
                  fontSize: "1.12rem",
                  lineHeight: 1.65,
                  marginBottom: 24,
                }}
              >
                Press <strong style={{ color: "#fde09b" }}>Alt+X</strong> in Chrome, Brave, or Firefox to open your
                private Living History sidebar — with{" "}
                <strong style={{ color: "#68c7bd" }}>no account or crypto wallet needed</strong>. It neatly groups
                your research, articles, and shopping into searchable sessions right on your computer so you can chat
                with past browsing (using our built-in AI or your own AI account) while quietly double-checking
                privacy proofs in the background.
              </p>

              <div style={{ display: "grid", gap: 16, marginBottom: 28 }}>
                <div style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
                  <span style={{ color: "#34d399", fontWeight: 800, fontSize: "1.18rem", lineHeight: 1.35 }}>✓</span>
                  <div style={{ fontSize: "1.02rem", color: "#dcebf3", lineHeight: 1.55 }}>
                    <strong style={{ color: "#ffffff" }}>Chat With Your Own Browsing History:</strong>{" "}
                    Ask everyday questions like <em>&ldquo;What was I comparing last month?&rdquo;</em>, reopen a whole
                    session&apos;s tabs in one click, or bring your own AI model.
                  </div>
                </div>
                <div style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
                  <span style={{ color: "#34d399", fontWeight: 800, fontSize: "1.18rem", lineHeight: 1.35 }}>✓</span>
                  <div style={{ fontSize: "1.02rem", color: "#dcebf3", lineHeight: 1.55 }}>
                    <strong style={{ color: "#ffffff" }}>Automatic Privacy Check on Your Device:</strong>{" "}
                    Quietly verifies mathematical privacy receipts right inside your browser so you never have to just
                    &ldquo;take a server&apos;s word for it.&rdquo;
                  </div>
                </div>
                <div style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
                  <span style={{ color: "#34d399", fontWeight: 800, fontSize: "1.18rem", lineHeight: 1.35 }}>✓</span>
                  <div style={{ fontSize: "1.02rem", color: "#dcebf3", lineHeight: 1.55 }}>
                    <strong style={{ color: "#ffffff" }}>You Stay in Complete Control:</strong>{" "}
                    Choose which anonymous Data Unions to support (or pause sharing completely in one click), or export
                    and revoke anytime.
                  </div>
                </div>
              </div>

              <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
                {onOpenLivingHistory && (
                  <button
                    type="button"
                    className="v2-btn v2-btn-primary"
                    onClick={onOpenLivingHistory}
                  >
                    Explore Living History &amp; Screenshots →
                  </button>
                )}
                <a
                  href={`${GITHUB_URL}/tree/main/apps/passport-extension`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="v2-btn v2-btn-glass"
                  style={{ textDecoration: "none" }}
                >
                  View Open-Source Code ↗
                </a>
              </div>
            </div>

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
                  alt="Living History App browser sidebar showing organized browsing sessions, reading depth badges, and private AI memory chat"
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
                  ✓ Stored Privately on Your Device · 0 Personal Info Shared
                </span>
                <span style={{ background: "rgba(104,199,189,0.14)", color: "#99e6de", border: "1px solid rgba(104,199,189,0.35)", padding: "3px 9px", borderRadius: 999 }}>
                  ✓ Free Chrome, Brave &amp; Firefox Sidebar
                </span>
              </div>
            </div>
          </div>

          <div style={{ marginTop: 28 }}>
            <BrowserDownloadButtons title="Install Living History App — Official Extension Stores" />
          </div>
        </div>
      </section>

      {/* ==================== BAND 4: ONE SIMPLE PLATFORM (TABBED SUITE) ==================== */}
      <section id="enterprise-marketplace" className="v2-band v2-band-sand">
        <div className="v2-container">
          <div style={{ marginBottom: 20 }}>
            <h2 className="v2-section-h2" style={{ marginBottom: 6 }}>
              Everything You Need — Organized Simply
            </h2>
            <p className="v2-section-lead" style={{ maxWidth: 780, marginBottom: 0 }}>
              Fair Trade Data combines open Data Unions, enterprise clean rooms, automatic compliance proofs, and
              AI-ready licensing — all settled in regular digital US Dollars (USDC) with zero special tokens.
            </p>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 22 }} role="tablist" aria-label="Fair Trade Data platform features">
            {(
              [
                { id: "unions", label: "Data Unions" },
                { id: "enterprise", label: "Private Unions & Clean Rooms" },
                { id: "compliance", label: "Compliance & Smart Contacts" },
                { id: "ai", label: "AI Agents & Real-World Uses" },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={suiteTab === t.id}
                className={`v2-btn v2-btn-sm ${suiteTab === t.id ? "v2-btn-primary" : "v2-btn-outline"}`}
                onClick={() => setSuiteTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>

          {suiteTab === "unions" && (
            <div className="v2-grid-2">
              <div className="v2-card v2-card-primary" style={{ padding: 24, display: "flex", flexDirection: "column", gap: 12 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <span className="v2-pill live">● Live Now · Best for Most Sites</span>
                  <span className="v2-pill gold">100% US Dollars (USDC)</span>
                </div>
                <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1.2rem", fontWeight: 700, color: "var(--v2-navy)", margin: 0 }}>
                  Live Open Data Unions
                </h3>
                <p style={{ fontSize: "0.91rem", color: "var(--v2-slate)", lineHeight: 1.56, margin: 0 }}>
                  Think of a Data Union like a farmers&apos; co-op for anonymous web trends. Everyday stores, blogs, and
                  newsrooms pool safe topic signals, shares recalculate automatically every day at{" "}
                  <strong>3:00 AM ET</strong>, and buyers can preview free samples, grab 1-click USDC passes, run
                  analytics algorithms, or post data bounties.
                </p>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: "auto", paddingTop: 6 }}>
                  {onOpenDataUnions && (
                    <button type="button" className="v2-btn v2-btn-primary v2-btn-sm" onClick={onOpenDataUnions}>
                      Explore Live Data Unions →
                    </button>
                  )}
                  <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={onOpenOnboard}>
                    Connect Your Website
                  </button>
                </div>
              </div>

              <div className="v2-card" style={{ padding: 24, display: "flex", flexDirection: "column", gap: 12 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <span className="v2-pill aqua">Media Co-Ops &amp; Alliances</span>
                  <span className="v2-pill">Fair Splits</span>
                </div>
                <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1.2rem", fontWeight: 700, color: "var(--v2-navy)", margin: 0 }}>
                  Local Journalism &amp; Fixed-Share Alliances
                </h3>
                <p style={{ fontSize: "0.91rem", color: "var(--v2-slate)", lineHeight: 1.56, margin: 0 }}>
                  Independent newsrooms, niche blogs, and media groups can pool audience intent into one unified
                  network for national advertisers — without losing 40–60% to ad-tech middlemen. Partner alliances can
                  also set fixed ownership shares where future US Dollar payouts follow the share automatically.
                </p>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: "auto", paddingTop: 6 }}>
                  <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={() => onOpenLearn("data-unions")}>
                    Compare Pool Types →
                  </button>
                  <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={onOpenUseCases}>
                    See Use Cases
                  </button>
                </div>
              </div>
            </div>
          )}

          {suiteTab === "enterprise" && (
            <div className="v2-grid-2">
              <div className="v2-card v2-card-primary" style={{ padding: 24, display: "flex", flexDirection: "column", gap: 12 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <span className="v2-pill aqua">Invite-Only Co-Ops</span>
                  <span className="v2-pill gold">You Approve Members</span>
                </div>
                <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1.2rem", fontWeight: 700, color: "var(--v2-navy)", margin: 0 }}>
                  Private Data Unions
                </h3>
                <p style={{ fontSize: "0.91rem", color: "var(--v2-slate)", lineHeight: 1.56, margin: 0 }}>
                  Launch a closed, invite-only data co-op for vetted media alliances, retail networks, or internal
                  business partners. You approve every member and buyer, pick custom revenue splits, pause access in one
                  click, and settle straight in digital US Dollars (USDC).
                </p>
                {onOpenPrivateUnions && (
                  <button type="button" className="v2-btn v2-btn-primary v2-btn-sm" style={{ marginTop: "auto", alignSelf: "flex-start" }} onClick={onOpenPrivateUnions}>
                    Launch Private Union Studio →
                  </button>
                )}
              </div>

              <div className="v2-card" style={{ padding: 24, borderColor: "rgba(228, 156, 48, 0.42)", background: "#fffdf8", display: "flex", flexDirection: "column", gap: 12 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <span className="v2-pill gold">No Raw Lists Shared</span>
                  <span className="v2-pill">Group Privacy Floors</span>
                </div>
                <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1.2rem", fontWeight: 700, color: "var(--v2-navy)", margin: 0 }}>
                  Enterprise Data Clean Rooms
                </h3>
                <p style={{ fontSize: "0.91rem", color: "var(--v2-slate)", lineHeight: 1.56, margin: 0 }}>
                  Compare customer overlap or measure ad return across two companies without either side ever seeing the
                  other&apos;s raw customer email list. Browser-side scrambling and strict minimum group sizes ensure no
                  individual can ever be singled out.
                </p>
                {onOpenCleanRooms && (
                  <button type="button" className="v2-btn v2-btn-gold v2-btn-sm" style={{ marginTop: "auto", alignSelf: "flex-start" }} onClick={onOpenCleanRooms}>
                    Open Data Clean Room Studio →
                  </button>
                )}
              </div>
            </div>
          )}

          {suiteTab === "compliance" && (
            <div
              className="v2-card"
              style={{
                padding: 26,
                borderColor: "rgba(38, 128, 108, 0.38)",
                background: "linear-gradient(145deg, #f3fbf8, #ffffff)",
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 20,
              }}
            >
              <div style={{ flex: "1 1 520px", minWidth: 260 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
                  <span className="v2-pill live">GDPR · CCPA / CPRA · EU AI Act</span>
                  <span className="v2-pill aqua">ftdp-snippet.js v1.8.0</span>
                </div>
                <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1.24rem", fontWeight: 700, color: "var(--v2-navy)", margin: "0 0 8px" }}>
                  Compliance Suite SaaS &amp; Auto-Compliant Smart Contact Lists
                </h3>
                <p style={{ fontSize: "0.92rem", color: "var(--v2-slate)", lineHeight: 1.6, margin: 0 }}>
                  Even if you never sell data, turn privacy promises into verifiable math. Edit your{" "}
                  <code>/.well-known/ftdp-consent.json</code> manifest, connect signed{" "}
                  <strong>HubSpot, Klaviyo, Mailchimp &amp; Zapier</strong> webhooks, inspect live{" "}
                  <strong>Chain-of-Custody Deletion Certificates</strong>, and run Blind Email / OfferBox campaigns —
                  <strong>free up to 10,000 records/year</strong> ($99/mo Growth · $599/mo Enterprise · 15% off annual · Card or USDC).
                </p>
              </div>
              {onOpenComplianceProofs && (
                <div style={{ flex: "0 0 auto" }}>
                  <button type="button" className="v2-btn v2-btn-primary" onClick={onOpenComplianceProofs}>
                    Start Compliance Suite Free →
                  </button>
                </div>
              )}
            </div>
          )}

          {suiteTab === "ai" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              <div className="v2-card" style={{ padding: 24 }}>
                <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 14, marginBottom: 12 }}>
                  <div>
                    <span className="v2-pill aqua" style={{ marginBottom: 8 }}>Pay-Per-Query AI Licensing</span>
                    <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1.2rem", fontWeight: 700, color: "var(--v2-navy)", margin: 0 }}>
                      Let AI Tools Pay Your Website — Instead of Scraping It
                    </h3>
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                    <button type="button" className="v2-btn v2-btn-primary v2-btn-sm" onClick={onOpenUseCases}>
                      Explore Use Cases &amp; Calculator →
                    </button>
                    <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={onOpenDevelopers}>
                      Read Developer Docs
                    </button>
                  </div>
                </div>
                <p style={{ fontSize: "0.91rem", color: "var(--v2-slate)", lineHeight: 1.56, margin: "0 0 14px", maxWidth: 820 }}>
                  AI assistants and apps can automatically find your Data Union, pay per query in digital US Dollars
                  (using HTTP 402 / <code>x402</code>), and connect through 13 ready-made MCP tools — while site owners
                  set pricing limits, daily spend caps, and a 1-click Emergency Pause Switch.
                </p>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", fontSize: "0.8rem" }}>
                  <strong style={{ color: "var(--v2-navy)" }}>Machine-readable guides:</strong>
                  <a className="v2-pill" style={{ textDecoration: "none" }} href="/.well-known/agent.json" target="_blank" rel="noopener noreferrer">
                    /.well-known/agent.json ↗
                  </a>
                  <a className="v2-pill" style={{ textDecoration: "none" }} href="/llms.txt" target="_blank" rel="noopener noreferrer">
                    /llms.txt ↗
                  </a>
                  <a className="v2-pill" style={{ textDecoration: "none" }} href={`${DEFAULT_NODE_URL}/openapi.json`} target="_blank" rel="noopener noreferrer">
                    /openapi.json ↗
                  </a>
                  <a className="v2-pill" style={{ textDecoration: "none" }} href={`${DEFAULT_NODE_URL}/mcp`} target="_blank" rel="noopener noreferrer">
                    /mcp ↗
                  </a>
                </div>
              </div>

              <div className="v2-grid-4">
                {[
                  { badge: "Online Stores", badgeClass: "v2-pill gold", title: "Online Stores", desc: "Earn from anonymous shopping trends while keeping emails and checkouts locked down." },
                  { badge: "Local News", badgeClass: "v2-pill live", title: "Local Newsrooms", desc: "Pool reader intent into one buyable co-op with zero 40–60% ad-tech middleman cut." },
                  { badge: "Brands", badgeClass: "v2-pill", title: "Brand Campaigns", desc: "Reach real, consented audiences on Panorama with proof of zero personal tracking." },
                  { badge: "AI & Research", badgeClass: "v2-pill aqua", title: "Research & AI Teams", desc: "Query free open datasets or licensed trends with verifiable training receipts." },
                ].map((card) => (
                  <div key={card.title} className="v2-card" style={{ padding: 16 }}>
                    <span className={card.badgeClass} style={{ marginBottom: 8 }}>{card.badge}</span>
                    <div style={{ fontWeight: 700, fontSize: "0.94rem", color: "var(--v2-navy)", marginBottom: 4 }}>{card.title}</div>
                    <p style={{ fontSize: "0.82rem", color: "var(--v2-slate)", lineHeight: 1.48, margin: 0 }}>{card.desc}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* ==================== BAND 5: TRY IT LIVE (TABBED PLAYGROUND) ==================== */}
      <section id="talk-to-your-data-unions" className="v2-band v2-band-dark">
        <div className="v2-container">
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", justifyContent: "space-between", gap: 16, marginBottom: 18 }}>
            <div>
              <h2 className="v2-section-h2" style={{ color: "#ffffff", marginBottom: 6 }}>
                Try Fair Trade Data Live
              </h2>
              <p style={{ color: "rgba(235, 245, 250, 0.84)", maxWidth: 740, marginBottom: 0, fontSize: "0.96rem", lineHeight: 1.58 }}>
                Ask real questions of our live anonymous Data Unions, or test how our browser shield strips out
                passwords and personal details in real time.
              </p>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }} role="tablist" aria-label="Interactive live demos">
              <button
                type="button"
                role="tab"
                aria-selected={demoTab === "chat"}
                className={`v2-btn v2-btn-sm ${demoTab === "chat" ? "v2-btn-gold" : "v2-btn-glass"}`}
                onClick={() => setDemoTab("chat")}
              >
                Chat With Live Data Unions
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={demoTab === "firewall"}
                className={`v2-btn v2-btn-sm ${demoTab === "firewall" ? "v2-btn-gold" : "v2-btn-glass"}`}
                onClick={() => setDemoTab("firewall")}
              >
                Test the Browser Privacy Shield
              </button>
            </div>
          </div>

          {demoTab === "chat" ? (
            <>
              <TalkToUnionsAnimatedVisual
                onJumpToLive={() => {
                  const el = document.getElementById("union-chat-studio");
                  el?.scrollIntoView({ behavior: "smooth", block: "start" });
                }}
              />

              <DataUnionChatHub nodeUrl={nodeUrl} copyText={copyText} />

              <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 12, marginTop: 16 }}>
                <span style={{ fontSize: "0.84rem", color: "#cde4f0" }}>
                  Own a website? Sign in to chat privately with your own site&apos;s safe trends and US Dollar share.
                </span>
                <button
                  type="button"
                  className="v2-btn v2-btn-gold v2-btn-sm"
                  onClick={isSignedIn ? onOpenDashboard : onSignIn}
                >
                  {isSignedIn ? "Open Private Site Chat →" : "Sign In for Private Site Chat →"}
                </button>
              </div>
            </>
          ) : (
            <div>
              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 14 }}>
                <p style={{ margin: 0, fontSize: "0.9rem", color: "#cde4f0" }}>
                  Type into any box below to watch safe browsing trends separate from locked private info and shredded secrets.
                </p>
                <label
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 10,
                    padding: "8px 13px",
                    borderRadius: 10,
                    background: "rgba(255, 255, 255, 0.08)",
                    border: "1px solid rgba(104, 199, 189, 0.32)",
                    cursor: "pointer",
                    fontSize: "0.86rem",
                    fontWeight: 600,
                    color: "#ffffff",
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
                  <span className="v2-pill dark-live" style={{ marginBottom: 8 }}>1. Safe Trend</span>
                  <p style={{ fontSize: "0.82rem", color: "#b6d4e4", marginBottom: 10 }}>
                    Shared with ethical buyers only when consent is ON. Zero personal info.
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
                    Personal info stays bank-encrypted locally. Buyers can never see it.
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
                    Passwords, card numbers, CVVs &amp; login cookies never leave the device.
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
          )}
        </div>
      </section>

      {/* ==================== BAND 6: COMPLIANCE SUITE PRICING ==================== */}
      <section id="compliance-pricing" className="v2-band v2-band-sand">
        <div className="v2-container">
          <CompliancePricingSection
            mode="preview"
            gridId="home-pricing"
            stripeEnabled={stripeEnabled}
            onSelectFree={() => {
              onOpenOnboard();
            }}
            onSelectPaid={() => {
              if (onOpenComplianceProofs) onOpenComplianceProofs();
              else onOpenOnboard();
            }}
          />
        </div>
      </section>

      {/* ==================== BAND 7: FOUR SIMPLE SAFEGUARDS & OPEN PROOF ==================== */}
      <section className="v2-band v2-band-cream">
        <div className="v2-container">
          <h2 className="v2-section-h2">Four Simple Safeguards. Zero Black Boxes.</h2>
          <p className="v2-section-lead">
            Click any step below to see how personal details are stopped inside the browser and how every US Dollar
            payout is verified openly.
          </p>

          <div className="v2-stack-layout" style={{ marginBottom: 28 }}>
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
                        fontWeight: 700,
                        textTransform: "uppercase",
                        letterSpacing: "0.06em",
                        opacity: 1,
                        color: activeLayer === idx ? "#8ee0d6" : "#0b544d",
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
                        color: activeLayer === idx ? "#ffffff" : "#0f293b",
                      }}
                    >
                      {layer.title}
                    </div>
                    <div
                      style={{
                        fontSize: "0.84rem",
                        opacity: 1,
                        lineHeight: 1.42,
                        color: activeLayer === idx ? "rgba(230,242,249,0.9)" : "#334e62",
                      }}
                    >
                      {layer.subtitle}
                    </div>
                  </div>
                </button>
              ))}
            </div>

            <div className="v2-stack-detail">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 10, marginBottom: 10 }}>
                <button type="button" className="v2-copy-btn" onClick={onOpenDevelopers}>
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

          <div className="v2-grid-3">
            <div className="v2-card">
              <span className="v2-pill live" style={{ marginBottom: 10 }}>Internal Audit &amp; Test Suite</span>
              <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1.06rem", fontWeight: 700, color: "var(--v2-navy)", margin: "0 0 8px" }}>
                Exact Payout Math
              </h3>
              <p style={{ fontSize: "0.88rem", color: "var(--v2-slate)", marginBottom: 0 }}>
                Our automated US Dollar splitters are rigorously tested with an open internal audit brief
                (independent external audit planned in M5–M6) so every website gets its exact earned share with zero trapped funds.
              </p>
            </div>

            <div className="v2-card">
              <span className="v2-pill aqua" style={{ marginBottom: 10 }}>100% Open Source</span>
              <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1.06rem", fontWeight: 700, color: "var(--v2-navy)", margin: "0 0 8px" }}>
                Inspect Every Line
              </h3>
              <p style={{ fontSize: "0.88rem", color: "var(--v2-slate)", marginBottom: 12 }}>
                The browser shield, server node, and payout contracts are public open source — so any security team can
                read and verify every rule.
              </p>
              <a className="v2-btn v2-btn-outline v2-btn-sm" href={GITHUB_URL} target="_blank" rel="noopener noreferrer">
                View Code on GitHub ↗
              </a>
            </div>

            <div className="v2-card">
              <span className="v2-pill gold" style={{ marginBottom: 10 }}>No Lock-In</span>
              <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1.06rem", fontWeight: 700, color: "var(--v2-navy)", margin: "0 0 8px" }}>
                You Own Your Data &amp; Payouts
              </h3>
              <p style={{ fontSize: "0.88rem", color: "var(--v2-slate)", marginBottom: 0 }}>
                Withdraw USDC directly to your own wallet and export clean, privacy-safe CSV reports anytime — never
                trapped inside a black-box platform.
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
            <div style={{ maxWidth: 620 }}>
              <span className="v2-pill live" style={{ marginBottom: 6 }}>
                Live Public Privacy Receipt
                {liveProofLinks.unionCount !== null ? ` · ${liveProofLinks.unionCount} Pools Verified` : ""}
              </span>
              <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1.02rem", fontWeight: 700, color: "var(--v2-navy)", margin: "0 0 4px" }}>
                Check Our Zero-Personal-Info Receipt Anytime
              </h3>
              <p style={{ fontSize: "0.86rem", color: "var(--v2-slate)", marginBottom: 0, lineHeight: 1.55 }}>
                Real browsing data <strong>never</strong> touches a public blockchain. Only a tiny receipt proving{" "}
                <strong>0 bytes of personal info shared</strong> is saved permanently on Arweave and timestamped on Solana.
              </p>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              <a
                className="v2-btn v2-btn-primary v2-btn-sm"
                href={liveProofLinks.arweaveUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                Permanent Receipt on Arweave ↗
              </a>
              <a
                className="v2-btn v2-btn-outline v2-btn-sm"
                href={liveProofLinks.solanaUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                Solana Timestamp on Solscan ↗
              </a>
              {onOpenAntiReconstruction && (
                <button
                  type="button"
                  className="v2-btn v2-btn-outline v2-btn-sm"
                  onClick={onOpenAntiReconstruction}
                >
                  🛡️ How We Stop Data Attacks →
                </button>
              )}
            </div>
          </div>

          {/* Subtle Collapsed Technical & Cryptographic Architecture Strip */}
          <details
            style={{
              marginTop: 18,
              borderRadius: 12,
              border: "1px solid rgba(18, 78, 115, 0.2)",
              background: "#f8fafc",
              overflow: "hidden",
            }}
          >
            <summary
              style={{
                cursor: "pointer",
                padding: "14px 18px",
                color: "#0f293b",
                fontWeight: 700,
                fontSize: "0.9rem",
              }}
            >
              <span>How It Works &amp; Cryptographic Architecture</span>{" "}
              <span
                style={{
                  fontSize: "0.78rem",
                  fontWeight: 500,
                  color: "#334e62",
                  marginLeft: 6,
                }}
              >
                — Technical specs (BLS12-381, Groth16, R1CS, zCDP, DefraDB, Boundless) &amp; quickstart code
              </span>
            </summary>

            <div
              style={{
                padding: "16px 18px 18px",
                borderTop: "1px solid rgba(18, 78, 115, 0.14)",
                display: "flex",
                flexDirection: "column",
                gap: 16,
              }}
            >
              <div className="v2-grid-3" style={{ gap: 12 }}>
                <div className="v2-card" style={{ padding: 14 }}>
                  <div
                    style={{
                      fontFamily: "var(--v2-mono)",
                      fontSize: "0.68rem",
                      fontWeight: 700,
                      textTransform: "uppercase",
                      letterSpacing: "0.06em",
                      color: "#124e73",
                      marginBottom: 4,
                    }}
                  >
                    Zero-Knowledge Proofs
                  </div>
                  <div style={{ fontWeight: 700, fontSize: "0.92rem", color: "#0c1d2a", marginBottom: 4 }}>
                    BLS12-381 · Groth16 · R1CS · Boundless
                  </div>
                  <p style={{ fontSize: "0.82rem", color: "#334e62", lineHeight: 1.5, margin: 0 }}>
                    Compact 196-byte BLS12-381 Groth16 and R1CS proofs verify consent and exclusion
                    claims without exposing raw user data. Decentralized proving via Boundless is
                    planned in Roadmap Phase 2.
                  </p>
                </div>

                <div className="v2-card" style={{ padding: 14 }}>
                  <div
                    style={{
                      fontFamily: "var(--v2-mono)",
                      fontSize: "0.68rem",
                      fontWeight: 700,
                      textTransform: "uppercase",
                      letterSpacing: "0.06em",
                      color: "#0b544d",
                      marginBottom: 4,
                    }}
                  >
                    Federated P2P Storage
                  </div>
                  <div style={{ fontWeight: 700, fontSize: "0.92rem", color: "#0c1d2a", marginBottom: 4 }}>
                    Source Network DefraDB (defradb.rs)
                  </div>
                  <p style={{ fontSize: "0.82rem", color: "#334e62", lineHeight: 1.5, margin: 0 }}>
                    Separates replicated anonymous trend records from encrypted local PII vaults so
                    independent operators can run verifying read-only replicas with zero raw PII
                    sync.
                  </p>
                </div>

                <div className="v2-card" style={{ padding: 14 }}>
                  <div
                    style={{
                      fontFamily: "var(--v2-mono)",
                      fontSize: "0.68rem",
                      fontWeight: 700,
                      textTransform: "uppercase",
                      letterSpacing: "0.06em",
                      color: "#7c4700",
                      marginBottom: 4,
                    }}
                  >
                    Differential Privacy
                  </div>
                  <div style={{ fontWeight: 700, fontSize: "0.92rem", color: "#0c1d2a", marginBottom: 4 }}>
                    zCDP Discrete Gaussian (k&gt;=20)
                  </div>
                  <p style={{ fontSize: "0.82rem", color: "#334e62", lineHeight: 1.5, margin: 0 }}>
                    Exact integer CKS20 sampling enforces bounded hourly zCDP privacy budgets over
                    k&gt;=20 cohorts, protecting aggregated insights against reconstruction attacks.
                  </p>
                </div>
              </div>

              {/* Developer Quickstart Console (tucked cleanly out of the hero) */}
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
                          FTDP Protocol Stack
                        </strong>
                        <span className="v2-pill dark-live">
                          {nodeOnline ? "Online" : "Live"}
                        </span>
                      </div>
                      <div style={{ fontSize: "0.75rem", color: "#a8cadc", marginTop: 3 }}>
                        DefraDB Vault {defradbConnected ? "Synced" : "Ready"} · Solana Mainnet USDC Settlement
                      </div>
                    </div>
                  </div>

                  <pre className="v2-console-code">{currentHeroTab.code}</pre>

                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 12, gap: 10 }}>
                    <span style={{ fontFamily: "var(--v2-mono)", fontSize: "0.7rem", color: "#8ee0d6" }}>
                      {truncateAddress(SOLANA_MAINNET_PROGRAMS.adminUnion.programId, 10, 6)} · Solana Mainnet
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

              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                <a
                  href="#how-it-works"
                  className="v2-btn v2-btn-outline v2-btn-sm"
                  onClick={handleRouteClick(() => onOpenLearn("how-it-works"))}
                >
                  How It Works Guide →
                </a>
                <a
                  href="#developers"
                  className="v2-btn v2-btn-outline v2-btn-sm"
                  onClick={handleRouteClick(onOpenDevelopers)}
                >
                  Developer Docs &amp; API →
                </a>
                <a
                  href="#roadmap"
                  className="v2-btn v2-btn-outline v2-btn-sm"
                  onClick={handleRouteClick(() => onOpenLearn("roadmap"))}
                >
                  Protocol Roadmap →
                </a>
                {onOpenAntiReconstruction && (
                  <a
                    href="#data-attacks"
                    className="v2-btn v2-btn-outline v2-btn-sm"
                    onClick={handleRouteClick(onOpenAntiReconstruction)}
                  >
                    Anti-Reconstruction Specs →
                  </a>
                )}
              </div>
            </div>
          </details>
        </div>
      </section>

      {/* ==================== BAND 8: TOP 5 FAQs & FINAL CTA ==================== */}
      <section className="v2-band v2-band-sand">
        <div className="v2-container">
          <div style={{ maxWidth: 820, margin: "0 auto" }}>
            <div style={{ textAlign: "center", marginBottom: 24 }}>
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

          <div className="v2-band-dark v2-cta-banner">
            <div style={{ maxWidth: 620 }}>
              <h2 className="v2-section-h2" style={{ color: "#ffffff", marginBottom: 8 }}>
                Protect Visitor Privacy — Keep 96.5% of Every Payout
              </h2>
              <p style={{ color: "rgba(235, 245, 250, 0.82)", marginBottom: 0 }}>
                Connect your website in minutes, browse live Data Unions for clean insights, or install the free Living
                History sidebar in Chrome, Brave, or Firefox.
              </p>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
              <button type="button" className="v2-btn v2-btn-gold v2-btn-lg" onClick={onOpenOnboard}>
                Connect Website Now →
              </button>
              <button
                type="button"
                className="v2-btn v2-btn-glass v2-btn-lg"
                onClick={onOpenOnboard}
              >
                Free Compliance Suite →
              </button>
              {onOpenDataUnions && (
                <button type="button" className="v2-btn v2-btn-glass v2-btn-lg" onClick={onOpenDataUnions}>
                  Explore Data Unions
                </button>
              )}
              <a
                href={CHROME_STORE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="v2-btn v2-btn-glass v2-btn-lg"
                style={{ textDecoration: "none" }}
              >
                Chrome / Brave ↗
              </a>
              <a
                href={FIREFOX_STORE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="v2-btn v2-btn-glass v2-btn-lg"
                style={{ textDecoration: "none" }}
              >
                Firefox ↗
              </a>
            </div>
          </div>
        </div>
      </section>
    </main>
  );
}
