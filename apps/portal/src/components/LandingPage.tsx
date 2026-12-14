import React, { useEffect, useRef, useState } from "react";
import { FeatureIcon, ProtocolFlowDiagram } from "./Graphics";
import { LearnTopic } from "./LearnPages";

const FAQ_ITEMS = [
  {
    q: "How do I start earning USDC revenue as a Fair Trade Data Publisher?",
    a: "Sign in with email or Google via Privy (which automatically creates your Solana and Ethereum USDC payout wallets), choose USDC on Solana or USDC on Ethereum, verify your website with one DNS TXT record, and paste a single lightweight <script> tag into your <head>. Your anonymized behavioral stream automatically enrolls in the Data Union for Panorama Protocol advertisers.",
  },
  {
    q: "Who can use the Fair Trade Data Protocol?",
    a: "E-commerce stores, media publishers, apps, advertisers on Panorama Protocol, and enterprises seeking privacy-safe behavioral data.",
  },
  {
    q: "How are payouts settled in USDC?",
    a: "All campaign revenue is funded and settled in USDC. Funds are stored in canonical Solana USDC vaults, and participating websites receive 95% of campaign revenue as USDC on Solana (instant, <$0.001 fee) or USDC on Ethereum, with 5% funding open-source Fair Trade Data Foundation public goods.",
  },
  {
    q: "Does Fair Trade Data ever capture or sell passwords, credit cards, or private emails?",
    a: "Never. Passwords, CVV/card numbers, SSNs, file inputs, and auth/session/JWT cookies are hard-blocked inside the browser before any request is sent. Personal fields like email or name are automatically encrypted per website with AES-256-GCM inside a local-only Source Network defradb.rs vault that buyers cannot read or replicate.",
  },
  {
    q: "How does a Data Union pay thousands of contributors without huge blockchain fees?",
    a: "FTDP uses Constant-Time MultiSplitter programs on Solana (live on Solana Mainnet-Beta using checked u128 fixed-point precision). Each contributor claims their exact share in one O(1) transaction regardless of how many thousands of members are in the union, with zero retroactive dilution for early contributors.",
  },
  {
    q: "Do I need to be a crypto developer to connect my website?",
    a: "No. Verify your domain with a single DNS TXT record and paste one <script> tag into your website's <head>. Everything else—consent segregation, privacy filtering, Source Network storage, and Data Union metering—runs automatically.",
  },
];

const ROADMAP_STEPS = [
  {
    num: 1,
    title: "Stream Data",
    desc: "Secure your data via the Fair Trade Data Protocol for verified consent records and granular cryptographic access controls",
  },
  {
    num: 2,
    title: "Earn USDC",
    desc: "Receive automated USDC payouts (on Solana or Ethereum) each time your anonymized behavioral streams power privacy-safe ad campaigns",
  },
  {
    num: 3,
    title: "Optimize",
    desc: "Automate day to day processes of data production and consumption with FTDP",
  },
  {
    num: 4,
    title: "Grow",
    desc: "Build your fair trade data footprint and grow your piece of the network",
  },
];

const MARKETPLACE_CARDS = [
  {
    image: "/images/features-servers.png",
    alt: "Panorama Protocol Privacy-Safe Behavioral Ad Union",
    title: "Panorama Protocol Privacy-Safe Behavioral Ad Union",
    blurb: "E-commerce stores and publishers stream PII-isolated behavioral cohorts for privacy-preserving ads and earn transparent USDC payouts.",
  },
  {
    image: "/images/market-streamy.webp",
    alt: "Fair Trade Data Ad Network + Video Streaming via Decentralized Storage",
    title: "Fair Trade Data Ad Network + Video Streaming via Decentralized Storage",
    blurb: "Consented video view receipts and ethical ad choices backed by Source Network defradb.rs.",
  },
  {
    image: "/images/market-ttn.png",
    alt: "Web 3 Native Discussion Boards for zk Voting + User Karma Data Unions via TTN",
    title: "Web 3 Native Discussion Boards for zk Voting + User Karma Data Unions via TTN",
    blurb: "Open discussion threads, star ratings, and portable user karma shared across apps.",
  },
];

function Reveal({
  children,
  className = "",
  staggerIndex,
}: {
  children: React.ReactNode;
  className?: string;
  staggerIndex?: number;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setVisible(true);
            observer.disconnect();
            break;
          }
        }
      },
      { threshold: 0.08, rootMargin: "0px 0px -24px 0px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const style =
    staggerIndex !== undefined
      ? ({ ["--stagger-index" as string]: staggerIndex } as React.CSSProperties)
      : undefined;

  return (
    <div
      ref={ref}
      style={style}
      className={`ftd-reveal ${staggerIndex !== undefined ? "ftd-stagger" : ""} ${
        visible ? "is-visible" : ""
      } ${className}`}
    >
      {children}
    </div>
  );
}

function LivePrivacyFirewallWidget({ onOpenOnboard }: { onOpenOnboard: () => void }) {
  const [sampleEmail, setSampleEmail] = useState("alice@example.com");
  const [sampleTopic, setSampleTopic] = useState("ecommerce-running-gear");
  const [samplePlan, setSamplePlan] = useState("community-member");
  const [samplePassword, setSamplePassword] = useState("MySecretPassword!");
  const [sampleCvv, setSampleCvv] = useState("842");
  const [userConsented, setUserConsented] = useState(true);

  return (
    <section className="ftd-section ftd-sand-band">
      <div className="ftd-container">
        <Reveal>
          <div className="ftd-row ftd-between" style={{ marginBottom: "0.75em" }}>
            <div>
              <span className="ftd-badge live">Try It Live — Plain-English Privacy Firewall</span>
              <h2 style={{ fontSize: "2.05em", margin: "0.35em 0 0.25em", color: "var(--ftd-heading-light)" }}>
                See Exactly How FTDP Sorts &amp; Protects Form Data
              </h2>
              <p style={{ maxWidth: 740, marginBottom: 0 }}>
                Edit any field below to see what FTDP&apos;s <code>&lt;head&gt;</code> snippet does{" "}
                <em>before</em> a single byte leaves your visitor&apos;s browser.
              </p>
            </div>
            <label className="ftd-flag-row" style={{ marginBottom: 0 }}>
              <span style={{ fontSize: "0.86rem", fontWeight: 600 }}>Visitor Opted In (Consent = ON)</span>
              <input
                type="checkbox"
                checked={userConsented}
                onChange={(e) => setUserConsented(e.target.checked)}
              />
            </label>
          </div>

          <div className="ftd-card-box" style={{ marginBottom: "1em" }}>
            <div className="ftd-row" style={{ gap: "0.8em" }}>
              <label style={{ flex: 1, minWidth: 160, fontSize: "0.8rem" }}>
                Email (Personal Info)
                <input className="ftd-input" style={{ width: "100%", marginTop: 4 }} value={sampleEmail} onChange={(e) => setSampleEmail(e.target.value)} />
              </label>
              <label style={{ flex: 1, minWidth: 150, fontSize: "0.8rem" }}>
                Interest Topic (Non-PII)
                <input className="ftd-input" style={{ width: "100%", marginTop: 4 }} value={sampleTopic} onChange={(e) => setSampleTopic(e.target.value)} />
              </label>
              <label style={{ flex: 1, minWidth: 140, fontSize: "0.8rem" }}>
                Plan Tier (Non-PII)
                <input className="ftd-input" style={{ width: "100%", marginTop: 4 }} value={samplePlan} onChange={(e) => setSamplePlan(e.target.value)} />
              </label>
              <label style={{ flex: 1, minWidth: 140, fontSize: "0.8rem" }}>
                Password (Secret)
                <input className="ftd-input" type="password" style={{ width: "100%", marginTop: 4 }} value={samplePassword} onChange={(e) => setSamplePassword(e.target.value)} />
              </label>
              <label style={{ width: 100, fontSize: "0.8rem" }}>
                Card CVV
                <input className="ftd-input" style={{ width: "100%", marginTop: 4 }} value={sampleCvv} onChange={(e) => setSampleCvv(e.target.value)} />
              </label>
            </div>
          </div>

          <div className="ftd-firewall-grid">
            <div className="ftd-card-box">
              <span className="ftd-badge live">1. Anonymized Signal (Earns Rewards)</span>
              <p style={{ fontSize: "0.84rem", color: "var(--ftd-text-light-muted)", margin: "0.5em 0" }}>
                Pooled into the Data Union only when consent is ON. Zero personal identifiers.
              </p>
              <pre className="ftd-code">
                {userConsented
                  ? JSON.stringify(
                      {
                        event: "form_submit",
                        consentFlags: "7",
                        anon: { topic: sampleTopic, plan: samplePlan },
                      },
                      null,
                      2
                    )
                  : "// Consent is OFF — nothing is streamed."}
              </pre>
            </div>

            <div className="ftd-card-box">
              <span className="ftd-badge solana">2. Locked Personal Vault (AES-256-GCM)</span>
              <p style={{ fontSize: "0.84rem", color: "var(--ftd-text-light-muted)", margin: "0.5em 0" }}>
                Encrypted per website inside local <code>FtdpPiiVault</code>. Hard-blocked from buyers &amp; P2P sync.
              </p>
              <pre className="ftd-code">
                {userConsented
                  ? JSON.stringify(
                      {
                        collection: "FtdpPiiVault (Local Only)",
                        fields: ["email"],
                        ciphertext: "v1:aes256gcm:8f9c...e21a",
                      },
                      null,
                      2
                    )
                  : "// Consent is OFF — vault untouched."}
              </pre>
            </div>

            <div className="ftd-card-box">
              <span className="ftd-badge" style={{ background: "rgba(185, 28, 28, 0.1)", color: "#991b1b" }}>
                3. Hard-Blocked in Browser (Never Sent)
              </span>
              <p style={{ fontSize: "0.84rem", color: "var(--ftd-text-light-muted)", margin: "0.5em 0" }}>
                Passwords, payment cards, CVV, SSNs, and auth/session/JWT cookies are shredded locally.
              </p>
              <pre className="ftd-code">
                {JSON.stringify(
                  {
                    droppedFields: [
                      samplePassword ? "password (BLOCKED)" : null,
                      sampleCvv ? "cvv (BLOCKED)" : null,
                    ].filter(Boolean),
                    droppedCookies: ["session_id", "jwt", "csrf_token"],
                    bytesTransmitted: 0,
                  },
                  null,
                  2
                )}
              </pre>
            </div>
          </div>

          <div className="ftd-btn-group" style={{ marginTop: "1.2em" }}>
            <button type="button" className="ftd-btn ftd-btn-primary ftd-btn-sm" onClick={onOpenOnboard}>
              Generate This Snippet for Your Website →
            </button>
          </div>
        </Reveal>
      </div>
    </section>
  );
}

function DataEconomicsCalculator({ onOpenDataUnions }: { onOpenDataUnions: () => void }) {
  const [role, setRole] = useState<"publisher" | "buyer">("publisher");
  const [monthlyValue, setMonthlyValue] = useState(25000);

  const web2BrokerCut = Math.round(monthlyValue * 0.45);
  const web2PublisherKeep = Math.round(monthlyValue * 0.55);

  const ftdCommunityShare = Math.round(monthlyValue * 0.95);
  const ftdTreasuryCut = Math.round(monthlyValue * 0.05);
  const recoveredValue = ftdCommunityShare - web2PublisherKeep;

  return (
    <section className="ftd-section ftd-section-light">
      <div className="ftd-container">
        <Reveal>
          <span className="ftd-badge">TRANSPARENT B2B AD-DATA ECONOMICS</span>
          <h2 className="ftd-section-title" style={{ marginTop: "0.35em", marginBottom: "0.35em" }}>
            Where Does Behavioral Ad-Data Spend Actually Go?
          </h2>
          <p style={{ maxWidth: 780 }}>
            Legacy ad-tech data brokers quietly extract 35%–50% in middleman markups while exposing
            raw user PII. Slide the monthly campaign budget below to compare legacy brokers against
            an open Fair Trade Data Union powering privacy-safe targeting on{" "}
            <a
              href="https://panoramaprotocol.com"
              target="_blank"
              rel="noreferrer"
              style={{ color: "var(--ftd-accent)", fontWeight: 600 }}
            >
              Panorama Protocol
            </a>
            .
          </p>

          <div className="ftd-row ftd-between" style={{ margin: "1.2em 0" }}>
            <div className="ftd-row">
              <button
                type="button"
                className={`ftd-btn ftd-btn-sm ${role === "publisher" ? "ftd-btn-primary" : "ftd-btn-outline"}`}
                onClick={() => setRole("publisher")}
              >
                I&apos;m a Website / Publisher
              </button>
              <button
                type="button"
                className={`ftd-btn ftd-btn-sm ${role === "buyer" ? "ftd-btn-primary" : "ftd-btn-outline"}`}
                onClick={() => setRole("buyer")}
              >
                I&apos;m an Advertiser (Panorama)
              </button>
            </div>
            <div className="ftd-row" style={{ flex: 1, maxWidth: 420 }}>
              <span style={{ fontSize: "0.88rem", whiteSpace: "nowrap" }}>
                Monthly Campaign Spend: <strong className="mono">${monthlyValue.toLocaleString()}/mo</strong>
              </span>
              <input
                type="range"
                min={1000}
                max={100000}
                step={1000}
                value={monthlyValue}
                onChange={(e) => setMonthlyValue(Number(e.target.value))}
                style={{ flex: 1 }}
              />
            </div>
          </div>

          <div className="ftd-grid-2">
            <div className="ftd-card-box">
              <span className="ftd-badge" style={{ background: "rgba(185, 28, 28, 0.1)", color: "#991b1b" }}>
                Legacy Ad-Tech Data Brokers
              </span>
              <div className="ftd-econ-metric" style={{ color: "#7f1d1d" }}>
                ~55% <span style={{ fontSize: "0.48em", fontFamily: "var(--ftd-font-body)" }}>reaches publisher sites</span>
              </div>
              <p style={{ fontSize: "0.9rem", color: "var(--ftd-text-light-muted)" }}>
                {role === "publisher"
                  ? `Ad-tech brokers & intermediaries extract ~$${web2BrokerCut.toLocaleString()}/mo from your site's behavioral audience stream (netting you ~$${web2PublisherKeep.toLocaleString()}/mo with zero verifiable consent proofs).`
                  : `You lose ~$${web2BrokerCut.toLocaleString()}/mo to opaque broker markups and decaying third-party cookies with zero cryptographic proof of consent.`}
              </p>
              <div className="ftd-sub-box" style={{ fontSize: "0.84rem" }}>
                • Payout timing: Net-60 to Net-90 invoices + disputes<br />
                • Consent provenance: Unverifiable &ldquo;trust me&rdquo; PDFs<br />
                • PII liability: Raw emails &amp; identities frequently commingled
              </div>
            </div>

            <div className="ftd-card-box" style={{ borderColor: "var(--ftd-accent)", borderWidth: 2 }}>
              <span className="ftd-badge live">Fair Trade Data Union (Solana O(1) Split)</span>
              <div className="ftd-econ-metric" style={{ color: "var(--ftd-heading-light)" }}>
                95% <span style={{ fontSize: "0.48em", fontFamily: "var(--ftd-font-body)" }}>direct to streaming websites</span>
              </div>
              <p style={{ fontSize: "0.9rem", color: "var(--ftd-text-light-muted)" }}>
                {role === "publisher"
                  ? `$${ftdCommunityShare.toLocaleString()}/mo flows directly to participating websites (+$${recoveredValue.toLocaleString()}/mo recovered vs. brokers), with $${ftdTreasuryCut.toLocaleString()}/mo (5%) funding open-source FTDF public goods.`
                  : `$${ftdCommunityShare.toLocaleString()}/mo pays verified publisher Data Unions directly on Solana while Panorama Protocol targets behavioral cohorts with zero PII exposure.`}
              </p>
              <div className="ftd-sub-box" style={{ fontSize: "0.84rem" }}>
                • Payout timing: Real-time on-chain O(1) claim anytime<br />
                • Consent provenance: Verifiable Merkle proof + Zanzibar ACP<br />
                • PII liability: Zero PII in advertiser streams (strictly segregated)
              </div>
            </div>
          </div>

          <div className="ftd-btn-group" style={{ marginTop: "1.2em" }}>
            <button type="button" className="ftd-btn ftd-btn-outline ftd-btn-sm" onClick={onOpenDataUnions}>
              Try the Interactive O(1) Data Union Payout Simulator →
            </button>
          </div>
        </Reveal>
      </div>
    </section>
  );
}

interface LandingPageProps {
  isSignedIn: boolean;
  privyEnabled: boolean;
  onSignIn: () => void;
  onOpenDashboard: () => void;
  onOpenOnboard: () => void;
  onOpenLearn: (topic: LearnTopic) => void;
  onOpenDevelopers: () => void;
}

export function LandingPage({
  isSignedIn,
  privyEnabled,
  onSignIn,
  onOpenDashboard,
  onOpenOnboard,
  onOpenLearn,
  onOpenDevelopers,
}: LandingPageProps) {
  const [openFaqs, setOpenFaqs] = useState<Record<number, boolean>>({});

  return (
    <main>
      {/* SECTION 1: HERO */}
      <section id="home" className="ftd-section ftd-section-light">
        <div className="ftd-container">
          <div className="ftd-hero-grid">
            <Reveal className="ftd-hero-copy">
              <div className="ftd-hero-status-pill">
                <span className="ftd-live-dot" />
                <span>Live on Solana Mainnet-Beta · Powered by Source Network defradb.rs</span>
              </div>
              <h1 className="ftd-hero-title">
                Fair Trade Data
                <br />
                Foundation
              </h1>
              <p>
                The Fair Trade Data Foundation aims to develop a protocol that enables the ethical
                and equitable exchange of data, creating a transparent mechanism for tracking data
                production, consumption, and monetization across humans, bots, advertisers, and
                enterprises.
              </p>
              <p>
                100% USDC-native settlement. Funds are stored in canonical Solana USDC vaults, and
                websites sign in with email or Google via Privy to earn transparent dollar revenue
                in either USDC on Solana or USDC on Ethereum while keeping visitor PII
                mathematically isolated.
              </p>
              <div className="ftd-btn-group">
                {isSignedIn ? (
                  <>
                    <button type="button" className="ftd-btn ftd-btn-primary" onClick={onOpenDashboard}>
                      Open My Dashboard →
                    </button>
                    <button type="button" className="ftd-btn ftd-btn-outline" onClick={onOpenOnboard}>
                      + Connect a Website
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className="ftd-btn ftd-btn-primary"
                      onClick={onSignIn}
                      data-testid="hero-privy-login"
                    >
                      {privyEnabled ? "Log In with Privy" : "Connect Wallet"}
                    </button>
                    <button type="button" className="ftd-btn ftd-btn-outline" onClick={onOpenOnboard}>
                      Onboard Your Website
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="ftd-btn ftd-btn-outline"
                  onClick={() => onOpenLearn("how-it-works")}
                >
                  How It Works
                </button>
              </div>
            </Reveal>

            <Reveal staggerIndex={1}>
              <div className="ftd-hero-visual">
                <img src="/images/hero-logo.png" alt="" aria-hidden="true" className="ftd-hero-blur-bg" />
                <img
                  src="/images/hero-logo.png"
                  alt="Fair Trade Data Foundation Emblem"
                  className="ftd-hero-logo-fg"
                />
              </div>
            </Reveal>
          </div>
        </div>
      </section>

      {/* SECTION 2: TRANSPARENCY & SECURITY FEATURES */}
      <section id="features" className="ftd-section ftd-section-light">
        <div className="ftd-container">
          <div className="ftd-features-grid">
            <Reveal>
              <img
                src="/images/features-servers.png"
                alt="Secure Distributed Data Infrastructure"
                className="ftd-features-photo"
              />
            </Reveal>

            <div>
              <Reveal>
                <h2 className="ftd-section-title">Transparency and Security for Consumer Data</h2>
              </Reveal>

              <div className="ftd-features-cards">
                <Reveal staggerIndex={0} className="ftd-feature-item">
                  <FeatureIcon kind="shield" />
                  <h4>Futureproof Data Protections</h4>
                  <p>Cutting edge cryptography keeps your customer information secure</p>
                </Reveal>

                <Reveal staggerIndex={1} className="ftd-feature-item">
                  <FeatureIcon kind="dlt" />
                  <h4>Traditional Web + Distributed Ledger Technology</h4>
                  <p>Immutable data records, trustless data unions</p>
                </Reveal>

                <Reveal staggerIndex={2} className="ftd-feature-item">
                  <FeatureIcon kind="key" />
                  <h4>Granular Access Controls</h4>
                  <p>Manage your data sharing preferences with precision</p>
                </Reveal>

                <Reveal staggerIndex={3} className="ftd-feature-item">
                  <FeatureIcon kind="bars" />
                  <h4>Real-time Data Unions</h4>
                  <p>Track your data&apos;s impact and value in real time</p>
                </Reveal>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* SECTION 2B: INTERACTIVE PLAIN-ENGLISH PRIVACY FIREWALL SANDBOX */}
      <LivePrivacyFirewallWidget onOpenOnboard={onOpenOnboard} />

      {/* SECTION 3: B2B WEBSITE ONBOARDING + PANORAMA PROTOCOL CTA BANNER */}
      <section id="onboard" className="ftd-section ftd-section-light">
        <div className="ftd-container ftd-cta-section">
          <Reveal>
            <span className="ftd-badge live" style={{ marginBottom: "0.75em" }}>
              5-MINUTE B2B PUBLISHER ONBOARDING
            </span>
            <h2 className="ftd-cta-title">
              Stream Your Website&apos;s Behavioral Data to Privacy-Safe Panorama Protocol Ad Unions
            </h2>
            <p style={{ maxWidth: 720, margin: "0 auto 1.4em", color: "var(--ftd-text-light-muted)", fontSize: "1.05rem" }}>
              Create your deployment, verify one DNS TXT record, and paste one{" "}
              <code>&lt;head&gt;</code> tag. Passwords and personal PII stay locked out while your
              site earns transparent USDC revenue (paid on Solana or Ethereum) from
              privacy-preserving behavioral targeting.
            </p>
            <div className="ftd-btn-group centered">
              <button type="button" className="ftd-btn ftd-btn-primary" onClick={onOpenOnboard}>
                Onboard Your Website (DNS + Snippet)
              </button>
              <button
                type="button"
                className="ftd-btn ftd-btn-outline"
                onClick={() => onOpenLearn("user-journey")}
              >
                See the B2B User Journey
              </button>
              <a
                className="ftd-btn ftd-btn-outline"
                href="https://panoramaprotocol.com"
                target="_blank"
                rel="noreferrer"
              >
                Panorama Protocol Ads →
              </a>
            </div>
          </Reveal>
        </div>
      </section>

      {/* SECTION 4: WHY FAIR TRADE DATA + ANIMATED FAQ */}
      <section id="why" className="ftd-section ftd-section-dark">
        <div className="ftd-container">
          <Reveal className="ftd-why-copy">
            <h2 className="ftd-section-title">Why Fair Trade Data?</h2>
            <p>
              Data lakes currently generate billions for a small number of tech companies without
              direct producer benefit. Personal information is bought and sold without clear consent
              or understanding, and the practices of most data marketplaces are opaque. Fair Trade
              Data Protocol creates a model where data transactions have provenance, and data
              producers are incentivized to pool their digital interactions for shared intelligence.
            </p>
            <p>
              The key paradigm shift in today&apos;s data markets is that big data is evolving from
              a private corporate asset to a community-owned resource, potentially redistributing
              significant digital economic power. Our work at FTDF establishes standards that
              prioritize data producer rights over unchecked data brokers, centralized
              intermediaries, and other grey market actors in the big data ecosystem.
            </p>

            <div className="ftd-faq-list">
              {FAQ_ITEMS.map((item, idx) => {
                const isOpen = Boolean(openFaqs[idx]);
                return (
                  <div key={item.q} className="ftd-faq-item" data-open={isOpen ? "true" : "false"}>
                    <button
                      type="button"
                      className="ftd-faq-trigger"
                      aria-expanded={isOpen}
                      onClick={() => setOpenFaqs((prev) => ({ ...prev, [idx]: !prev[idx] }))}
                    >
                      <svg className="ftd-faq-triangle" viewBox="0 0 12 12" aria-hidden="true">
                        <path d="M3 1.5L10 6L3 10.5Z" />
                      </svg>
                      <span>{item.q}</span>
                    </button>
                    <div className="ftd-faq-panel">
                      <div className="ftd-faq-panel-inner">
                        <div className="ftd-faq-answer">{item.a}</div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </Reveal>
        </div>
      </section>

      {/* SECTION 4B: INTERACTIVE ECONOMICS COMPARISON CALCULATOR */}
      <DataEconomicsCalculator onOpenDataUnions={() => onOpenLearn("data-unions")} />

      {/* SECTION 5: FTD USER ROADMAP */}
      <section id="roadmap" className="ftd-section ftd-section-light ftd-roadmap-section">
        <img src="/images/roadmap-bg.png" alt="" aria-hidden="true" className="ftd-roadmap-bg-img" />
        <div className="ftd-roadmap-veil" aria-hidden="true" />
        <div className="ftd-container">
          <Reveal>
            <h2 className="ftd-section-title">FTD User Roadmap</h2>
          </Reveal>

          <div className="ftd-roadmap-steps">
            {ROADMAP_STEPS.map((step, idx) => (
              <Reveal key={step.num} staggerIndex={idx} className="ftd-roadmap-cell">
                <div className="ftd-chevron-wrap">
                  <svg
                    className="ftd-chevron-svg"
                    viewBox="0 0 258.75 72"
                    preserveAspectRatio="none"
                    aria-hidden="true"
                  >
                    <path
                      d="M 240.75 0 L 258.75 36 L 240.75 72 L 0 72 L 18 36 L 0 0 Z"
                      fill="#F3EEE3"
                    />
                  </svg>
                  <span className="ftd-chevron-num">{step.num}</span>
                </div>
                <h4>{step.title}</h4>
                <p>{step.desc}</p>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      {/* SECTION 5B: VISUAL PROTOCOL ARCHITECTURE DIAGRAM */}
      <section className="ftd-section ftd-section-dark">
        <div className="ftd-container">
          <Reveal>
            <div className="ftd-row ftd-between" style={{ marginBottom: "1em" }}>
              <div>
                <span className="ftd-badge" style={{ background: "rgba(146,186,211,0.18)", color: "#92BAD3" }}>
                  HOW THE PROTOCOL WORKS UNDER THE HOOD
                </span>
                <h2 className="ftd-section-title" style={{ marginTop: "0.35em", marginBottom: "0.2em" }}>
                  Four Steps From Consent to Solana Payout
                </h2>
              </div>
              <div className="ftd-row">
                <button
                  type="button"
                  className="ftd-btn ftd-btn-dark-outline ftd-btn-sm"
                  onClick={() => onOpenLearn("privacy-defradb")}
                >
                  Privacy &amp; DefraDB Deep Dive
                </button>
                <button type="button" className="ftd-btn ftd-btn-primary ftd-btn-sm" onClick={onOpenDevelopers}>
                  Open Developer Docs
                </button>
              </div>
            </div>
            <ProtocolFlowDiagram dark />
          </Reveal>
        </div>
      </section>

      {/* SECTION 6: COMMUNITY DRIVEN MARKETPLACES */}
      <section id="marketplaces" className="ftd-section ftd-section-light">
        <div className="ftd-container">
          <Reveal>
            <h2 className="ftd-section-title">Community Driven Fair Trade Data Marketplaces</h2>
          </Reveal>

          <div className="ftd-market-grid">
            {MARKETPLACE_CARDS.map((card, idx) => (
              <Reveal key={card.title} staggerIndex={idx}>
                <button
                  type="button"
                  className="ftd-market-card"
                  onClick={() => onOpenLearn("ecosystem")}
                >
                  <div className="ftd-market-img-wrap">
                    <img src={card.image} alt={card.alt} className="ftd-market-img" />
                  </div>
                  <h4>{card.title}</h4>
                  <p style={{ fontSize: "0.88rem", color: "var(--ftd-text-light-muted)", marginTop: "0.45em", marginBottom: 0 }}>
                    {card.blurb}
                  </p>
                </button>
              </Reveal>
            ))}
          </div>
        </div>
      </section>
    </main>
  );
}
