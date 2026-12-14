import React, { useEffect, useRef, useState } from "react";
import { ethers } from "ethers";
import {
  DataUnion,
  DEMO_DEPLOYMENTS,
  DEMO_UNIONS,
  Deployment,
  SOLANA_MAINNET_PROGRAMS,
  UsdcPayoutRail,
} from "./demoData";
import { FeatureIcon, ProtocolFlowDiagram } from "./components/Graphics";
import { LearnPages, LearnTopic } from "./components/LearnPages";
import { DeveloperHub, DomainRecord } from "./components/DeveloperHub";
import { OnboardWizard } from "./components/OnboardWizard";
import { PublisherDashboard } from "./components/PublisherDashboard";
import { LegalPages, LegalTopic } from "./components/LegalPages";
import { useFtdpAuth } from "./components/PrivyAuthProvider";

type ViewMode = "home" | "onboard" | "dashboard" | "learn" | "developers" | "legal";

const DEFAULT_NODE_URL =
  (import.meta.env.VITE_FTDP_NODE_URL as string) || "https://ftdp-node-production.up.railway.app";
const GITHUB_URL =
  (import.meta.env.VITE_FTDP_GITHUB_URL as string) ||
  "https://github.com/COMMENTZRUS/fair-trade-data-protocol";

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

/** Exact Gamma scroll-reveal physics: opacity 0->1, translateY(20px)->0 over 1s cubic-bezier(0.22, 1, 0.36, 1) */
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

/** Interactive Plain-English Privacy Firewall Sandbox ("Show, Don't Tell") */
function LivePrivacyFirewallWidget({ onOpenDevelopers }: { onOpenDevelopers: () => void }) {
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
            <button type="button" className="ftd-btn ftd-btn-primary ftd-btn-sm" onClick={onOpenDevelopers}>
              Generate This Snippet for Your Website →
            </button>
          </div>
        </Reveal>
      </div>
    </section>
  );
}

/** Interactive Plain-English Economics Calculator (modeled after panoramaprotocol.com in FTDP's warm style) */
function DataEconomicsCalculator({ onOpenDataUnions }: { onOpenDataUnions: () => void }) {
  const [role, setRole] = useState<"publisher" | "buyer">("publisher");
  const [monthlyValue, setMonthlyValue] = useState(25000);

  const web2BrokerCut = Math.round(monthlyValue * 0.45);
  const web2UserShare = 0;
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
                  ? `Ad-tech brokers & intermediaries extract ~$${web2BrokerCut.toLocaleString()}/mo from your site's behavioral audience stream (netting you ~$${web2PublisherKeep.toLocaleString()}/mo with $${web2UserShare} in verifiable consent proofs).`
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

export default function App() {
  const [view, setView] = useState<ViewMode>("home");
  const [learnTopic, setLearnTopic] = useState<LearnTopic>("how-it-works");
  const [legalTopic, setLegalTopic] = useState<LegalTopic>("privacy");
  const [learnMenuOpen, setLearnMenuOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [openFaqs, setOpenFaqs] = useState<Record<number, boolean>>({});
  const [statusMsg, setStatusMsg] = useState<{ text: string; isError?: boolean } | null>(null);

  // Live node, Privy & dual-USDC wallet state
  const privyAuth = useFtdpAuth();
  const [nodeUrl, setNodeUrl] = useState(DEFAULT_NODE_URL);
  const [nodeOnline, setNodeOnline] = useState(false);
  const [defradbConnected, setDefradbConnected] = useState(false);
  const [solanaWallet, setSolanaWallet] = useState("");
  const [evmWallet, setEvmWallet] = useState("");
  const [solanaJwt, setSolanaJwt] = useState("");
  const [deployments, setDeployments] = useState<Deployment[]>(DEMO_DEPLOYMENTS);
  const [mySiteIds, setMySiteIds] = useState<string[]>([]);
  const [wizardSessionKey, setWizardSessionKey] = useState(0);
  const [unions, setUnions] = useState<DataUnion[]>(DEMO_UNIONS);

  // Developer Hub & Website Onboarding state
  const [selectedDepId, setSelectedDepId] = useState<string>(DEMO_DEPLOYMENTS[0].id);
  const [flagBits, setFlagBits] = useState<number[]>([0, 1, 2]);
  const [merkleRoot, setMerkleRoot] = useState<string>("Connect ftdp-node for live committed root");
  const [eventTopic, setEventTopic] = useState<string>("fair-trade-data");
  const [domainInput, setDomainInput] = useState<string>("your-site.com");
  const [domains, setDomains] = useState<DomainRecord[]>([]);
  const [activeDomain, setActiveDomain] = useState<DomainRecord | null>(null);
  const [autoCapture, setAutoCapture] = useState({
    pageViews: true,
    forms: true,
    clicks: true,
    cookies: true,
    scrollDepth: true,
  });
  const [meterResult, setMeterResult] = useState<Record<string, unknown> | null>(null);

  function notify(text: string, isError = false) {
    setStatusMsg({ text, isError });
  }

  function openLearn(topic: LearnTopic) {
    setLearnTopic(topic);
    setView("learn");
    setLearnMenuOpen(false);
    setMobileMenuOpen(false);
    if (typeof window !== "undefined") {
      window.history.replaceState(null, "", topic === "roadmap" ? "#roadmap" : `#${topic}`);
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openOnboard() {
    setWizardSessionKey((k) => k + 1);
    setView("onboard");
    setLearnMenuOpen(false);
    setMobileMenuOpen(false);
    if (typeof window !== "undefined") {
      window.history.replaceState(null, "", "#onboard");
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openDashboard(targetDepId?: string) {
    if (targetDepId) setSelectedDepId(targetDepId);
    setView("dashboard");
    setLearnMenuOpen(false);
    setMobileMenuOpen(false);
    if (typeof window !== "undefined") {
      window.history.replaceState(null, "", "#dashboard");
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openLegal(topic: LegalTopic) {
    setLegalTopic(topic);
    setView("legal");
    setLearnMenuOpen(false);
    setMobileMenuOpen(false);
    if (typeof window !== "undefined") {
      window.history.replaceState(null, "", `#${topic}`);
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openDevelopers() {
    setView("developers");
    setLearnMenuOpen(false);
    setMobileMenuOpen(false);
    if (typeof window !== "undefined") {
      window.history.replaceState(null, "", "#developers");
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  useEffect(() => {
    const syncHash = () => {
      const h = (window.location.hash || "").replace(/^#/, "").toLowerCase();
      if (h === "onboard" || h === "get-started") {
        setView("onboard");
      } else if (h === "dashboard") {
        setView("dashboard");
      } else if (h === "privacy" || h === "terms" || h === "cookies" || h === "security") {
        setLegalTopic(h as LegalTopic);
        setView("legal");
      } else if (h === "roadmap") {
        setLearnTopic("roadmap");
        setView("learn");
      } else if (h === "developers" || h === "api") {
        setView("developers");
      } else if (
        h === "how-it-works" ||
        h === "user-journey" ||
        h === "data-unions" ||
        h === "privacy-defradb" ||
        h === "ecosystem"
      ) {
        setLearnTopic(h as LearnTopic);
        setView("learn");
      }
    };
    syncHash();
    window.addEventListener("hashchange", syncHash);
    return () => window.removeEventListener("hashchange", syncHash);
  }, []);

  async function refreshFromNode() {
    const clean = nodeUrl.replace(/\/+$/, "");
    try {
      const healthRes = await fetch(`${clean}/health`);
      if (!healthRes.ok) throw new Error("offline");
      const health = (await healthRes.json()) as { defradbConnected?: boolean };
      setNodeOnline(true);
      setDefradbConnected(Boolean(health.defradbConnected));

      const [depRes, unionRes] = await Promise.all([
        fetch(`${clean}/api/v1/deployments`).then((r) => r.json()),
        fetch(`${clean}/api/v1/unions`).then((r) => r.json()),
      ]);
      if (Array.isArray(depRes.data) && depRes.data.length > 0) {
        setDeployments(depRes.data);
        setSelectedDepId(depRes.data[0].id);
      }
      if (Array.isArray(unionRes.data) && unionRes.data.length > 0) {
        setUnions([...DEMO_UNIONS, ...unionRes.data.filter((u: DataUnion) => !DEMO_UNIONS.some((d) => d.id === u.id))]);
      }
    } catch {
      setNodeOnline(false);
      setDefradbConnected(false);
    }
  }

  useEffect(() => {
    refreshFromNode();
  }, [nodeUrl]);

  // Restore all websites tied to the logged-in Privy email / Solana wallet / Ethereum wallet
  useEffect(() => {
    if (!nodeOnline) return;
    const ownerKeys = [privyAuth.email, solanaWallet, evmWallet]
      .map((s) => (s || "").trim())
      .filter(Boolean);
    if (ownerKeys.length === 0) return;

    const clean = nodeUrl.replace(/\/+$/, "");
    fetch(`${clean}/api/v1/deployments?owners=${encodeURIComponent(ownerKeys.join(","))}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((payload) => {
        if (payload && Array.isArray(payload.data) && payload.data.length > 0) {
          const owned = payload.data as Deployment[];
          setDeployments((prev) => {
            const byId = new Map<string, Deployment>();
            for (const d of owned) byId.set(d.id, d);
            for (const d of prev) if (!byId.has(d.id)) byId.set(d.id, d);
            return Array.from(byId.values());
          });
          setMySiteIds((prev) => Array.from(new Set([...owned.map((d) => d.id), ...prev])));
        }
      })
      .catch(() => {});
  }, [nodeOnline, nodeUrl, privyAuth.email, solanaWallet, evmWallet]);

  // Sync Privy embedded Solana & Ethereum USDC wallets + verify Privy JWT against ftdp-node
  useEffect(() => {
    if (!privyAuth.authenticated) return;
    if (privyAuth.solanaWallet) setSolanaWallet(privyAuth.solanaWallet);
    if (privyAuth.evmWallet) setEvmWallet(privyAuth.evmWallet);

    if (!nodeOnline) return;
    let cancelled = false;
    (async () => {
      const accessToken = await privyAuth.getAccessToken();
      if (!accessToken || cancelled) return;
      try {
        const clean = nodeUrl.replace(/\/+$/, "");
        const res = await fetch(`${clean}/api/v1/auth/privy/verify`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            accessToken,
            walletAddress: privyAuth.solanaWallet || undefined,
            evmWalletAddress: privyAuth.evmWallet || undefined,
            email: privyAuth.email || undefined,
          }),
        });
        if (res.ok && !cancelled) {
          const auth = (await res.json()) as { token?: string };
          if (auth.token) setSolanaJwt(auth.token);
        }
      } catch {
        // Keep Privy session active client-side even if node verification is temporarily unreachable
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    privyAuth.authenticated,
    privyAuth.solanaWallet,
    privyAuth.evmWallet,
    privyAuth.email,
    nodeOnline,
    nodeUrl,
  ]);

  function handlePrimarySignIn() {
    if (privyAuth.privyEnabled) {
      privyAuth.login();
    } else {
      void connectSolanaWallet();
    }
  }

  async function handleSignOut() {
    if (privyAuth.authenticated) {
      await privyAuth.logout();
    }
    setSolanaWallet("");
    setEvmWallet("");
    setSolanaJwt("");
    setMySiteIds([]);
    notify("Signed out.");
  }

  async function connectEvmWallet() {
    const eth = (
      window as unknown as {
        ethereum?: { request: (args: { method: string }) => Promise<string[]> };
      }
    ).ethereum;
    if (!eth) {
      notify("No Ethereum wallet detected. Install MetaMask or sign in with Privy Email/Google for an embedded 0x wallet.", true);
      return;
    }
    try {
      const accounts = await eth.request({ method: "eth_requestAccounts" });
      if (accounts?.[0]) {
        const addr = ethers.getAddress(accounts[0]);
        setEvmWallet(addr);
        notify(`Connected Ethereum USDC wallet ${addr.slice(0, 6)}...${addr.slice(-4)}`);
      }
    } catch (err) {
      notify(`Ethereum wallet connection cancelled: ${String(err)}`, true);
    }
  }

  useEffect(() => {
    if (!nodeOnline || !selectedDepId) return;
    const clean = nodeUrl.replace(/\/+$/, "");
    fetch(`${clean}/api/v1/deployments/${encodeURIComponent(selectedDepId)}/merkle/root`)
      .then((r) => r.json())
      .then((d) => {
        if (d.merkleRoot) setMerkleRoot(`${d.merkleRoot} (${d.leafCount} leaves)`);
      })
      .catch(() => {});

    fetch(`${clean}/api/v1/deployments/${encodeURIComponent(selectedDepId)}/domains`)
      .then((r) => r.json())
      .then((d) => {
        if (Array.isArray(d.data)) {
          setDomains(d.data);
          setActiveDomain(d.data[0] || null);
        }
      })
      .catch(() => {});
  }, [nodeOnline, selectedDepId, nodeUrl]);

  async function connectSolanaWallet() {
    const sol = (
      window as unknown as {
        solana?: {
          connect: () => Promise<{ publicKey: { toString: () => string } }>;
          signMessage?: (msg: Uint8Array, encoding?: string) => Promise<{ signature: Uint8Array }>;
        };
      }
    ).solana;
    if (!sol) {
      notify("No Solana wallet detected. Install Phantom or Solflare to connect on Solana Mainnet-Beta.", true);
      return;
    }
    try {
      const res = await sol.connect();
      const pubkey = res.publicKey.toString();
      setSolanaWallet(pubkey);

      // Perform cryptographic Ed25519 sign-in against live ftdp-node if available
      if (nodeOnline && sol.signMessage) {
        try {
          const clean = nodeUrl.replace(/\/+$/, "");
          const nonceRes = await fetch(`${clean}/api/v1/auth/solana/nonce`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ publicKey: pubkey }),
          });
          if (nonceRes.ok) {
            const { nonce } = (await nonceRes.json()) as { nonce: string };
            const signed = await sol.signMessage(new TextEncoder().encode(nonce), "utf8");
            let bin = "";
            for (const b of signed.signature) bin += String.fromCharCode(b);
            const sigB64 = btoa(bin);
            const verifyRes = await fetch(`${clean}/api/v1/auth/solana/verify`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ publicKey: pubkey, signature: sigB64 }),
            });
            if (verifyRes.ok) {
              const auth = (await verifyRes.json()) as { token: string };
              setSolanaJwt(auth.token);
              notify(`Verified Solana Ed25519 sign-in for ${pubkey.slice(0, 6)}...${pubkey.slice(-4)}!`);
              return;
            }
          }
        } catch {
          // User declined optional signMessage — keep wallet connected
        }
      }
      notify(`Connected Solana wallet ${pubkey.slice(0, 6)}...${pubkey.slice(-4)}`);
    } catch (err) {
      notify(`Solana wallet connection cancelled: ${String(err)}`, true);
    }
  }

  async function copyText(label: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      notify(`Copied ${label} to clipboard.`);
    } catch {
      notify(`Select and copy ${label} manually.`, true);
    }
  }

  async function quickOnboardWebsite(params: {
    siteName: string;
    domain: string;
    payoutRail: UsdcPayoutRail;
    payoutWallet: string;
    unionId: string;
  }): Promise<{ deploymentId: string; domainRecord: DomainRecord } | null> {
    const slug =
      params.domain
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "store";
    const depId = ethers.keccak256(ethers.toUtf8Bytes(`ftdp:${slug}:${Date.now()}`));
    const organizationId = `org-${slug}`;
    const fallbackWallet =
      params.payoutRail === "ethereum-usdc"
        ? evmWallet || solanaWallet || SOLANA_MAINNET_PROGRAMS.upgradeAuthority
        : solanaWallet || SOLANA_MAINNET_PROGRAMS.upgradeAuthority;
    const adminAddress = params.payoutWallet || fallbackWallet;
    const clean = nodeUrl.replace(/\/+$/, "");

    try {
      const depRes = await fetch(`${clean}/api/v1/deployments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: depId,
          organizationId,
          name: params.siteName,
          adminAddress,
          ownerEmail: privyAuth.email || undefined,
          payoutRail: params.payoutRail,
          payoutWallet: params.payoutWallet || undefined,
          unionId: params.unionId,
          flags: [
            { bit: 0, name: "Analytics", description: "De-identified behavioral telemetry" },
            { bit: 1, name: "News Data Union", description: "Consented engagement & curation" },
            { bit: 2, name: "AI Training", description: "License anonymized signals to AI labs" },
            { bit: 3, name: "Ad Personalization", description: "Panorama Protocol privacy-safe behavioral cohorts" },
            { bit: 4, name: "Karma / Reputation", description: "Portable Web3 karma union" },
          ],
        }),
      });
      const depPayload = await depRes.json();
      if (!depRes.ok) throw new Error(depPayload.error || "Could not register website");
      const created = depPayload.data as Deployment;

      const domRes = await fetch(`${clean}/api/v1/deployments/${encodeURIComponent(created.id)}/domains`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ domain: params.domain }),
      });
      const domPayload = await domRes.json();
      if (!domRes.ok) throw new Error(domPayload.error || "Could not generate DNS verification record");
      const rec = domPayload.data as DomainRecord;

      setDeployments((prev) => [created, ...prev.filter((d) => d.id !== created.id)]);
      setMySiteIds((prev) => [created.id, ...prev.filter((id) => id !== created.id)]);
      setSelectedDepId(created.id);
      setDomains([rec]);
      setActiveDomain(rec);
      setDomainInput(rec.domain);
      notify(`Account created for ${params.siteName}! Now add the DNS TXT record in Step 2.`);
      return { deploymentId: created.id, domainRecord: rec };
    } catch (err) {
      notify(String(err), true);
      return null;
    }
  }

  async function addDomainForWebsite(depId: string, domain: string): Promise<DomainRecord | null> {
    const cleaned = domain
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .split("/")[0]
      .split(":")[0]
      .replace(/\.$/, "");
    if (!cleaned || !cleaned.includes(".")) {
      notify("Enter a valid domain name (e.g. yourstore.com).", true);
      return null;
    }
    const clean = nodeUrl.replace(/\/+$/, "");
    try {
      const res = await fetch(`${clean}/api/v1/deployments/${encodeURIComponent(depId)}/domains`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ domain: cleaned }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || "Could not create DNS verification record");
      const rec = payload.data as DomainRecord;
      if (depId === selectedDepId) {
        setDomains((prev) => [rec, ...prev.filter((d) => d.domain !== rec.domain)]);
        setActiveDomain(rec);
      }
      notify(`DNS TXT record ready for ${rec.domain}. Add it at your domain host and click Verify.`);
      return rec;
    } catch (err) {
      notify(String(err), true);
      return null;
    }
  }

  async function updateWebsiteFlags(
    depId: string,
    flags: Array<{ bit: number; name: string; description: string }>
  ): Promise<boolean> {
    const clean = nodeUrl.replace(/\/+$/, "");
    try {
      const res = await fetch(`${clean}/api/v1/deployments/${encodeURIComponent(depId)}/flags`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ flags }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || "Failed to update consent flags");
      const updated = payload.data as Deployment;
      setDeployments((prev) => prev.map((d) => (d.id === updated.id ? updated : d)));
      notify(`Saved ${updated.flags.length} consent flag(s) to live ftdp-node.`);
      return true;
    } catch (err) {
      notify(String(err), true);
      return false;
    }
  }

  async function updateWebsiteSettings(
    depId: string,
    updates: { name: string; payoutRail: UsdcPayoutRail; payoutWallet: string }
  ): Promise<boolean> {
    const clean = nodeUrl.replace(/\/+$/, "");
    try {
      const res = await fetch(`${clean}/api/v1/deployments/${encodeURIComponent(depId)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updates),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || "Failed to update website settings");
      const updated = payload.data as Deployment;
      setDeployments((prev) => prev.map((d) => (d.id === updated.id ? updated : d)));
      notify(`Updated USDC payout settings for "${updated.name}".`);
      return true;
    } catch (err) {
      notify(String(err), true);
      return false;
    }
  }

  async function deleteWebsite(depId: string): Promise<boolean> {
    const clean = nodeUrl.replace(/\/+$/, "");
    try {
      const res = await fetch(`${clean}/api/v1/deployments/${encodeURIComponent(depId)}`, {
        method: "DELETE",
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || "Failed to remove website");
      setDeployments((prev) => prev.filter((d) => d.id !== depId));
      setMySiteIds((prev) => prev.filter((id) => id !== depId));
      setUnions((prev) =>
        prev.map((u) => ({
          ...u,
          deploymentIds: u.deploymentIds.filter((id) => id !== depId),
        }))
      );
      if (selectedDepId === depId) {
        setSelectedDepId("");
        setDomains([]);
        setActiveDomain(null);
      }
      notify("Website removed from your account and unenrolled from data unions.");
      return true;
    } catch (err) {
      notify(String(err), true);
      return false;
    }
  }

  async function verifyDomainForDeployment(depId: string, targetDomain: string): Promise<DomainRecord | null> {
    const clean = nodeUrl.replace(/\/+$/, "");
    try {
      const res = await fetch(
        `${clean}/api/v1/deployments/${encodeURIComponent(depId)}/domains/verify`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ domain: targetDomain }),
        }
      );
      const payload = await res.json();
      if (!res.ok) {
        notify(
          "We didn't see the TXT record on DNS yet — wait 1–2 minutes after saving at your domain host and click Verify again.",
          true
        );
        return null;
      }
      const rec = payload.data as DomainRecord;
      setDomains((prev) => prev.map((d) => (d.domain === rec.domain ? rec : d)));
      setActiveDomain(rec);
      notify(`Verified ${rec.domain}! Your store is authorized to stream behavioral data.`);
      return rec;
    } catch (err) {
      notify(String(err), true);
      return null;
    }
  }

  async function sendTestEventForDeployment(
    depId: string,
    payoutWallet: string,
    payoutRail: UsdcPayoutRail,
    eventType = "product_category_view",
    topic = "ecommerce-onboarding-test"
  ): Promise<boolean> {
    const clean = nodeUrl.replace(/\/+$/, "");
    try {
      const uidHash = ethers.keccak256(ethers.toUtf8Bytes(`store-test:${depId}:${Date.now()}`));
      const anonWalletFields =
        payoutRail === "ethereum-usdc"
          ? {
              payoutRail: "ethereum-usdc",
              contributorWallet: payoutWallet || evmWallet || undefined,
              contributorSolanaWallet: solanaWallet || SOLANA_MAINNET_PROGRAMS.upgradeAuthority,
            }
          : {
              payoutRail: "solana-usdc",
              contributorSolanaWallet:
                payoutWallet || solanaWallet || SOLANA_MAINNET_PROGRAMS.upgradeAuthority,
            };
      const res = await fetch(`${clean}/v1/records`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          meta: {
            recordId: `ftdp-test-${Date.now()}`,
            deploymentId: depId,
            uidHash,
            schemaVersion: "1.0.0",
            timestamp: Math.floor(Date.now() / 1000),
            source: "webSdk",
          },
          flags: "11",
          anon: {
            event: eventType,
            topic,
            ...anonWalletFields,
          },
          pii: { hint: "encrypted-local-only" },
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Test event failed");
      notify("Connection live! Test behavioral event committed safely with zero PII shared.");
      return true;
    } catch (err) {
      notify(String(err), true);
      return false;
    }
  }

  async function createSelfServiceDeployment(siteName: string, orgName: string, unionId: string) {
    const trimmedName = siteName.trim();
    if (!trimmedName) {
      notify("Enter a name for your website or app.", true);
      return;
    }
    const slug = (orgName.trim() || trimmedName)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "publisher-site";
    const depId = ethers.keccak256(ethers.toUtf8Bytes(`ftdp:${slug}:${Date.now()}`));
    const organizationId = `org-${slug}`;
    const adminAddress = solanaWallet || SOLANA_MAINNET_PROGRAMS.upgradeAuthority;
    const clean = nodeUrl.replace(/\/+$/, "");
    try {
      const res = await fetch(`${clean}/api/v1/deployments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: depId,
          organizationId,
          name: trimmedName,
          adminAddress,
          unionId,
          flags: [
            { bit: 0, name: "Analytics", description: "De-identified behavioral telemetry" },
            { bit: 1, name: "News Data Union", description: "Consented engagement & curation" },
            { bit: 2, name: "AI Training", description: "License anonymized signals to AI labs" },
            { bit: 3, name: "Ad Personalization", description: "Panorama Protocol privacy-safe behavioral cohorts" },
            { bit: 4, name: "Karma / Reputation", description: "Portable Web3 karma union" },
          ],
        }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || "Failed to create deployment");
      const created = payload.data as Deployment;
      const enrolled = Array.isArray(payload.enrolledUnionIds) ? (payload.enrolledUnionIds as string[]) : [];
      setDeployments((prev) => [created, ...prev.filter((d) => d.id !== created.id)]);
      if (enrolled.length > 0) {
        setUnions((prev) =>
          prev.map((u) =>
            enrolled.includes(u.id) && !u.deploymentIds.includes(created.id)
              ? { ...u, deploymentIds: [...u.deploymentIds, created.id] }
              : u
          )
        );
      }
      setSelectedDepId(created.id);
      setDomains([]);
      setActiveDomain(null);
      notify(
        enrolled.length > 0
          ? `Created "${created.name}" & enrolled in ${enrolled[0]}! Next: verify your domain DNS TXT.`
          : `Created your isolated FTDP deployment "${created.name}" (${created.id.slice(0, 10)}...)!`
      );
    } catch (err) {
      notify(String(err), true);
    }
  }

  async function registerDomainChallenge(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = domainInput
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .split("/")[0]
      .split(":")[0]
      .replace(/\.$/, "");
    if (!cleaned || !cleaned.includes(".")) {
      notify("Enter a valid domain name (e.g. app.example.com).", true);
      return;
    }
    const clean = nodeUrl.replace(/\/+$/, "");
    try {
      const res = await fetch(`${clean}/api/v1/deployments/${encodeURIComponent(selectedDepId)}/domains`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ domain: cleaned }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || "Failed to create DNS TXT challenge");
      const rec = payload.data as DomainRecord;
      setDomains((prev) => [rec, ...prev.filter((d) => d.domain !== rec.domain)]);
      setActiveDomain(rec);
      notify(`DNS TXT record ready: add ${rec.txtValue} at ${rec.txtHost}`);
    } catch (err) {
      notify(String(err), true);
    }
  }

  async function verifyDomainChallenge(targetDomain: string) {
    const clean = nodeUrl.replace(/\/+$/, "");
    try {
      const res = await fetch(
        `${clean}/api/v1/deployments/${encodeURIComponent(selectedDepId)}/domains/verify`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ domain: targetDomain }),
        }
      );
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || "DNS TXT record not found yet");
      const rec = payload.data as DomainRecord;
      setDomains((prev) => prev.map((d) => (d.domain === rec.domain ? rec : d)));
      setActiveDomain(rec);
      notify(`Verified ${rec.domain} via ${payload.matchedHost || rec.txtHost}!`);
    } catch (err) {
      notify(String(err), true);
    }
  }

  async function emitSampleRecord() {
    const clean = nodeUrl.replace(/\/+$/, "");
    const activeMask = flagBits.reduce((acc, b) => acc | (1n << BigInt(b)), 0n);
    try {
      const uidHash = ethers.keccak256(ethers.toUtf8Bytes(`portal:${solanaWallet || "demo-user"}`));
      const res = await fetch(`${clean}/v1/records`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          meta: {
            recordId: `ftdp-${Date.now()}`,
            deploymentId: selectedDepId,
            uidHash,
            schemaVersion: "1.0.0",
            timestamp: Math.floor(Date.now() / 1000),
            source: "webSdk",
          },
          flags: activeMask.toString(),
          anon: {
            event: "producer_signal",
            topic: eventTopic,
            contributorSolanaWallet: solanaWallet || SOLANA_MAINNET_PROGRAMS.upgradeAuthority,
          },
          pii: { hint: "aes-256-gcm-encrypted-in-defradb-pii-vault" },
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Ingest failed");
      setMerkleRoot(`${data.merkleRoot} (${data.leafCount} leaves)`);
      notify(
        data.defraDocId
          ? `Committed live to Source Network defradb.rs (${data.defraDocId})!`
          : `Ingested record ${data.recordId} and updated Merkle root!`
      );
    } catch (err) {
      notify(String(err), true);
    }
  }

  async function runUnionMetering(unionId: string) {
    const clean = nodeUrl.replace(/\/+$/, "");
    try {
      const res = await fetch(`${clean}/api/v1/unions/${encodeURIComponent(unionId)}/meter`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requiredFlags: "2" }),
      });
      const data = await res.json();
      if (!res.ok) {
        setMeterResult({
          unionId,
          chainMode: "solana",
          cluster: "mainnet-beta",
          programId: SOLANA_MAINNET_PROGRAMS.adminUnion.programId,
          solanaUpdates: [
            { shareholder: solanaWallet || SOLANA_MAINNET_PROGRAMS.upgradeAuthority, shares: "1000" },
          ],
        });
        notify(`Previewed Solana Mainnet-Beta metering for ${unionId}.`);
        return;
      }
      setMeterResult(data);
      notify(`Metered ${data.totalConsentedRecords} consented records for ${unionId}.`);
    } catch (err) {
      notify(String(err), true);
    }
  }

  function jumpToSection(sectionId: string) {
    setLearnMenuOpen(false);
    if (view !== "home") {
      setView("home");
      setTimeout(() => {
        document.getElementById(sectionId)?.scrollIntoView({ behavior: "smooth" });
      }, 60);
    } else {
      document.getElementById(sectionId)?.scrollIntoView({ behavior: "smooth" });
    }
  }

  const ownerLookup = new Set(
    [privyAuth.email, solanaWallet, evmWallet]
      .map((s) => (s || "").trim().toLowerCase())
      .filter(Boolean)
  );
  const myDeployments = deployments.filter((d) => {
    if (mySiteIds.includes(d.id)) return true;
    if (ownerLookup.size === 0) return false;
    return (
      ownerLookup.has((d.ownerEmail || "").toLowerCase()) ||
      ownerLookup.has((d.adminAddress || "").toLowerCase()) ||
      ownerLookup.has((d.payoutWallet || "").toLowerCase())
    );
  });

  return (
    <>
      {/* ==================== TOP NAVBAR (Exact 75px Gamma Bar + Clean Learn Dropdown) ==================== */}
      <header className="ftd-navbar">
        <div className="ftd-navbar-inner">
          <button
            type="button"
            className="ftd-logo-btn"
            aria-label="Fair Trade Data Foundation Home"
            onClick={() => {
              setView("home");
              setLearnMenuOpen(false);
              window.scrollTo({ top: 0, behavior: "smooth" });
            }}
          >
            <img src="/images/hero-logo.png" alt="Fair Trade Data Foundation" className="ftd-logo-img" />
          </button>

          <nav className="ftd-nav-actions" aria-label="Primary navigation">
            <button
              type="button"
              className={`ftd-nav-link ${view === "home" ? "active" : ""}`}
              onClick={() => {
                setView("home");
                setLearnMenuOpen(false);
              }}
            >
              Home
            </button>

            <div className="ftd-dropdown">
              <button
                type="button"
                className={`ftd-nav-link ${
                  view === "learn" && learnTopic !== "roadmap" && learnTopic !== "user-journey" ? "active" : ""
                }`}
                onClick={() => setLearnMenuOpen((o) => !o)}
              >
                Learn ▾
              </button>
              {learnMenuOpen && (
                <div className="ftd-dropdown-menu">
                  <button type="button" className="ftd-dropdown-item" onClick={() => openLearn("how-it-works")}>
                    <strong>How It Works (Plain English)</strong>
                    <span>Everyday analogy, 4-stage flow &amp; what changes</span>
                  </button>
                  <button type="button" className="ftd-dropdown-item" onClick={() => openLearn("user-journey")}>
                    <strong>B2B User Journey</strong>
                    <span>Website signup &amp; snippet → Panorama Protocol privacy-safe ads</span>
                  </button>
                  <button type="button" className="ftd-dropdown-item" onClick={() => openLearn("data-unions")}>
                    <strong>Data Unions &amp; O(1) Payouts</strong>
                    <span>Solana Mainnet-Beta programs + interactive split simulator</span>
                  </button>
                  <button type="button" className="ftd-dropdown-item" onClick={() => openLearn("privacy-defradb")}>
                    <strong>Privacy &amp; Source defradb.rs</strong>
                    <span>What&apos;s pooled vs. hard-blocked &amp; encrypted</span>
                  </button>
                  <button type="button" className="ftd-dropdown-item" onClick={() => openLearn("ecosystem")}>
                    <strong>Ecosystem &amp; Comment Protocol</strong>
                    <span>Panorama Protocol Ads, Streamy &amp; Top News</span>
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              className={`ftd-nav-link ${view === "onboard" ? "active" : ""}`}
              onClick={openOnboard}
            >
              Get Started
            </button>

            <button
              type="button"
              className={`ftd-nav-link ${view === "dashboard" ? "active" : ""}`}
              onClick={() => openDashboard()}
            >
              Dashboard
            </button>

            <button
              type="button"
              className={`ftd-nav-link ${view === "developers" ? "active" : ""}`}
              onClick={openDevelopers}
            >
              Developers
            </button>

            <button
              type="button"
              className={`ftd-nav-link ${view === "learn" && learnTopic === "roadmap" ? "active" : ""}`}
              onClick={() => openLearn("roadmap")}
            >
              Roadmap
            </button>

            {privyAuth.authenticated || solanaWallet || evmWallet ? (
              <div style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                <button
                  type="button"
                  className="ftd-btn ftd-btn-primary ftd-btn-sm"
                  onClick={() => openDashboard()}
                  title="Open your Live Data Union Dashboard"
                >
                  {privyAuth.email
                    ? `${privyAuth.email.split("@")[0].slice(0, 12)}${solanaJwt ? " ✓" : ""}`
                    : solanaWallet
                    ? `SOL ${solanaWallet.slice(0, 4)}...${solanaWallet.slice(-4)}${solanaJwt ? " ✓" : ""}`
                    : `ETH ${evmWallet.slice(0, 5)}...${evmWallet.slice(-3)}`}
                </button>
                <button
                  type="button"
                  className="ftd-nav-link"
                  style={{ fontSize: "0.78rem", padding: "0.2em 0.45em" }}
                  onClick={handleSignOut}
                >
                  Sign Out
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="ftd-btn ftd-btn-primary ftd-btn-sm"
                onClick={handlePrimarySignIn}
                data-testid="navbar-privy-login"
              >
                {privyAuth.privyEnabled ? "Log In" : "Connect Wallet"}
              </button>
            )}
          </nav>

          {/* Always-Visible Mobile Log In + Hamburger Button (shown <= 820px) */}
          <div className="ftd-mobile-header-actions">
            {privyAuth.authenticated || solanaWallet || evmWallet ? (
              <button
                type="button"
                className="ftd-btn ftd-btn-primary ftd-btn-sm"
                onClick={() => openDashboard()}
              >
                Dashboard
              </button>
            ) : (
              <button
                type="button"
                className="ftd-btn ftd-btn-primary ftd-btn-sm"
                onClick={handlePrimarySignIn}
                data-testid="mobile-privy-login"
              >
                {privyAuth.privyEnabled ? "Log In" : "Connect"}
              </button>
            )}

            <button
              type="button"
              className="ftd-hamburger-btn"
              aria-label={mobileMenuOpen ? "Close menu" : "Open menu"}
              aria-expanded={mobileMenuOpen}
              onClick={() => setMobileMenuOpen((o) => !o)}
            >
              {mobileMenuOpen ? (
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              ) : (
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                  <line x1="3" y1="6" x2="21" y2="6" />
                  <line x1="3" y1="12" x2="21" y2="12" />
                  <line x1="3" y1="18" x2="21" y2="18" />
                </svg>
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Mobile Slide-Down Navigation Drawer */}
      <nav
        className={`ftd-mobile-drawer ${mobileMenuOpen ? "is-open" : ""}`}
        aria-label="Mobile navigation"
      >
        <div className="ftd-mobile-drawer-list">
          <button
            type="button"
            className={`ftd-mobile-link ${view === "home" ? "active" : ""}`}
            onClick={() => {
              setView("home");
              setMobileMenuOpen(false);
              window.scrollTo({ top: 0, behavior: "smooth" });
            }}
          >
            Home
          </button>

          <div className="ftd-mobile-section-label">Learn (Plain English)</div>
          <button
            type="button"
            className={`ftd-mobile-link sub ${view === "learn" && learnTopic === "how-it-works" ? "active" : ""}`}
            onClick={() => openLearn("how-it-works")}
          >
            How It Works
          </button>
          <button
            type="button"
            className={`ftd-mobile-link sub ${view === "learn" && learnTopic === "user-journey" ? "active" : ""}`}
            onClick={() => openLearn("user-journey")}
          >
            B2B User Journey
          </button>
          <button
            type="button"
            className={`ftd-mobile-link sub ${view === "learn" && learnTopic === "data-unions" ? "active" : ""}`}
            onClick={() => openLearn("data-unions")}
          >
            Data Unions &amp; O(1) Payouts
          </button>
          <button
            type="button"
            className={`ftd-mobile-link sub ${view === "learn" && learnTopic === "privacy-defradb" ? "active" : ""}`}
            onClick={() => openLearn("privacy-defradb")}
          >
            Privacy &amp; Source defradb.rs
          </button>
          <button
            type="button"
            className={`ftd-mobile-link sub ${view === "learn" && learnTopic === "ecosystem" ? "active" : ""}`}
            onClick={() => openLearn("ecosystem")}
          >
            Ecosystem &amp; Comment Protocol
          </button>

          <div className="ftd-mobile-section-label">Build &amp; Track</div>
          <button
            type="button"
            className={`ftd-mobile-link ${view === "dashboard" ? "active" : ""}`}
            onClick={() => openDashboard()}
          >
            Live Data Dashboard
          </button>
          <button
            type="button"
            className={`ftd-mobile-link ${view === "developers" ? "active" : ""}`}
            onClick={openDevelopers}
          >
            Developers &amp; API Docs
          </button>
          <button
            type="button"
            className={`ftd-mobile-link ${view === "learn" && learnTopic === "roadmap" ? "active" : ""}`}
            onClick={() => openLearn("roadmap")}
          >
            Roadmap &amp; Upgrades
          </button>

          <div style={{ marginTop: "10px", display: "flex", gap: "8px", flexWrap: "wrap" }}>
            <button
              type="button"
              className="ftd-btn ftd-btn-primary ftd-btn-sm"
              style={{ flex: 1 }}
              onClick={openOnboard}
            >
              Onboard Website
            </button>
            {privyAuth.authenticated || solanaWallet || evmWallet ? (
              <button
                type="button"
                className="ftd-btn ftd-btn-outline ftd-btn-sm"
                style={{ flex: 1 }}
                onClick={() => {
                  setMobileMenuOpen(false);
                  void handleSignOut();
                }}
              >
                Sign Out ({privyAuth.email ? privyAuth.email.split("@")[0].slice(0, 10) : "Connected"})
              </button>
            ) : (
              <button
                type="button"
                className="ftd-btn ftd-btn-outline ftd-btn-sm"
                style={{ flex: 1 }}
                onClick={() => {
                  setMobileMenuOpen(false);
                  handlePrimarySignIn();
                }}
              >
                {privyAuth.privyEnabled ? "Sign In (Email / Wallet)" : "Connect Wallet"}
              </button>
            )}
          </div>
        </div>
      </nav>

      {/* ==================== HOME VIEW (Exact 7-Section Clone + Plain-English Interactive Guides) ==================== */}
      {view === "home" && (
        <main onClick={() => learnMenuOpen && setLearnMenuOpen(false)}>
          {/* SECTION 1: HERO (Exact fairtradedata.org Light #FFFCF5) */}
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
                    The Fair Trade Data Foundation aims to develop a protocol that enables the
                    ethical and equitable exchange of data, creating a transparent mechanism for
                    tracking data production, consumption, and monetization across humans, bots,
                    advertisers, and enterprises
                  </p>
                  <p>
                    100% USDC-native settlement. Funds are stored in canonical Solana USDC vaults,
                    and websites sign in with email or Google via Privy to earn transparent dollar
                    revenue in either USDC on Solana or USDC on Ethereum while keeping visitor PII
                    mathematically isolated.
                  </p>
                  <div className="ftd-btn-group">
                    {privyAuth.authenticated || solanaWallet || evmWallet ? (
                      <>
                        <button
                          type="button"
                          className="ftd-btn ftd-btn-primary"
                          onClick={() => openDashboard()}
                        >
                          Open My Dashboard →
                        </button>
                        <button
                          type="button"
                          className="ftd-btn ftd-btn-outline"
                          onClick={openOnboard}
                        >
                          + Connect a Website
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="ftd-btn ftd-btn-primary"
                          onClick={handlePrimarySignIn}
                          data-testid="hero-privy-login"
                        >
                          {privyAuth.privyEnabled ? "Log In with Privy" : "Connect Wallet"}
                        </button>
                        <button
                          type="button"
                          className="ftd-btn ftd-btn-outline"
                          onClick={openOnboard}
                        >
                          Onboard Your Website
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className="ftd-btn ftd-btn-outline"
                      onClick={() => openLearn("how-it-works")}
                    >
                      How It Works
                    </button>
                  </div>
                </Reveal>

                <Reveal staggerIndex={1}>
                  <div className="ftd-hero-visual">
                    <img
                      src="/images/hero-logo.png"
                      alt=""
                      aria-hidden="true"
                      className="ftd-hero-blur-bg"
                    />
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

          {/* SECTION 2: TRANSPARENCY & SECURITY FEATURES (Exact fairtradedata.org Light #FFFCF5) */}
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
                    <h1 className="ftd-section-title">
                      Transparency and Security for Consumer Data
                    </h1>
                  </Reveal>

                  <div className="ftd-features-cards">
                    <Reveal staggerIndex={0} className="ftd-feature-item">
                      <FeatureIcon kind="shield" />
                      <h4>Futureproof Data Protections</h4>
                      <p>Cutting edge cryptography keeps your customer information secure</p>
                    </Reveal>

                    <Reveal staggerIndex={1} className="ftd-feature-item">
                      <FeatureIcon kind="nft" />
                      <h4>Traditional Web + Distributed Ledger Technology</h4>
                      <p>Immutable data records , trustless data unions</p>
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
          <LivePrivacyFirewallWidget onOpenDevelopers={openOnboard} />

          {/* SECTION 3: B2B WEBSITE ONBOARDING + PANORAMA PROTOCOL CTA BANNER */}
          <section id="onboard" className="ftd-section ftd-section-light">
            <div className="ftd-container ftd-cta-section">
              <Reveal>
                <span className="ftd-badge live" style={{ marginBottom: "0.75em" }}>
                  5-MINUTE B2B PUBLISHER ONBOARDING
                </span>
                <h1 className="ftd-cta-title">
                  Stream Your Website&apos;s Behavioral Data to Privacy-Safe Panorama Protocol Ad Unions
                </h1>
                <p style={{ maxWidth: 720, margin: "0 auto 1.4em", color: "var(--ftd-text-light-muted)", fontSize: "1.05rem" }}>
                  Create your deployment, verify one DNS TXT record, and paste one{" "}
                  <code>&lt;head&gt;</code> tag. Passwords and personal PII stay locked out while
                  your site earns transparent USDC revenue (paid on Solana or Ethereum) from
                  privacy-preserving behavioral targeting.
                </p>
                <div className="ftd-btn-group centered">
                  <button
                    type="button"
                    className="ftd-btn ftd-btn-primary"
                    onClick={openOnboard}
                  >
                    Onboard Your Website (DNS + Snippet)
                  </button>
                  <button
                    type="button"
                    className="ftd-btn ftd-btn-outline"
                    onClick={() => openLearn("user-journey")}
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

          {/* SECTION 4: WHY FAIR TRADE DATA + ANIMATED FAQ (Exact fairtradedata.org Dark #2B4150) */}
          <section id="why" className="ftd-section ftd-section-dark">
            <div className="ftd-container">
              <Reveal className="ftd-why-copy">
                <h1 className="ftd-section-title">Why Fair Trade Data ?</h1>
                <p>
                  Data lakes currently generate billions for a small number of tech companies
                  without direct producer benefit. Personal information is bought and sold without
                  clear consent or understanding, and the practices of most data marketplaces are
                  opaque. Fair Trade Data Protocol creates a model where data transactions have
                  provenance , and data producers are incentivized to pool their digital
                  interactions for shared intelligence.
                </p>
                <p>
                  The key paradigm shift in today&apos;s data markets is that big data is evolving
                  from a private corporate asset to a community-owned resource, potentially
                  redistributing significant digital economic power. Our work at FTDF establishes
                  standards that prioritize data producer rights over unchecked data brokers ,
                  centralized intermediaries , and other grey market actors in the big data
                  ecosystem.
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
                          onClick={() =>
                            setOpenFaqs((prev) => ({ ...prev, [idx]: !prev[idx] }))
                          }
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
          <DataEconomicsCalculator onOpenDataUnions={() => openLearn("data-unions")} />

          {/* SECTION 5: FTD USER ROADMAP (Exact fairtradedata.org Watermark + Chevrons) */}
          <section id="roadmap" className="ftd-section ftd-section-light ftd-roadmap-section">
            <img
              src="/images/roadmap-bg.png"
              alt=""
              aria-hidden="true"
              className="ftd-roadmap-bg-img"
            />
            <div className="ftd-roadmap-veil" aria-hidden="true" />
            <div className="ftd-container">
              <Reveal>
                <h1 className="ftd-section-title">FTD User Roadmap</h1>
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

          {/* SECTION 5B: VISUAL PROTOCOL ARCHITECTURE DIAGRAM (Dark #2B4150) */}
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
                    <button type="button" className="ftd-btn ftd-btn-dark-outline ftd-btn-sm" onClick={() => openLearn("privacy-defradb")}>
                      Privacy &amp; DefraDB Deep Dive
                    </button>
                    <button type="button" className="ftd-btn ftd-btn-primary ftd-btn-sm" onClick={openDevelopers}>
                      Open Developer Docs
                    </button>
                  </div>
                </div>
                <ProtocolFlowDiagram dark />
              </Reveal>
            </div>
          </section>

          {/* SECTION 6: COMMUNITY DRIVEN MARKETPLACES (Exact fairtradedata.org Light #FFFCF5) */}
          <section id="marketplaces" className="ftd-section ftd-section-light">
            <div className="ftd-container">
              <Reveal>
                <h1 className="ftd-section-title">
                  Community Driven Fair Trade Data Marketplaces
                </h1>
              </Reveal>

              <div className="ftd-market-grid">
                {MARKETPLACE_CARDS.map((card, idx) => (
                  <Reveal key={card.title} staggerIndex={idx}>
                    <button
                      type="button"
                      className="ftd-market-card"
                      onClick={() => openLearn("ecosystem")}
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
      )}

      {/* ==================== SIMPLE 4-STEP PRIVY -> DNS -> SNIPPET -> STREAM WIZARD ==================== */}
      {view === "onboard" && (
        <div onClick={() => learnMenuOpen && setLearnMenuOpen(false)}>
          <OnboardWizard
            key={wizardSessionKey}
            nodeUrl={nodeUrl}
            solanaWallet={solanaWallet}
            evmWallet={evmWallet}
            userEmail={privyAuth.email}
            authenticated={privyAuth.authenticated}
            privyEnabled={privyAuth.privyEnabled}
            connectedSiteCount={myDeployments.length}
            onSignIn={handlePrimarySignIn}
            onConnectWallet={connectSolanaWallet}
            onConnectEvmWallet={connectEvmWallet}
            unions={unions}
            onQuickOnboard={quickOnboardWebsite}
            onVerifyDomain={verifyDomainForDeployment}
            onSendTestEvent={sendTestEventForDeployment}
            copyText={copyText}
            onOpenDashboard={openDashboard}
            onOpenDevelopers={openDevelopers}
          />
        </div>
      )}

      {/* ==================== LOGGED-IN PUBLISHER LIVE DATA VISUALIZATION DASHBOARD ==================== */}
      {view === "dashboard" && (
        <div onClick={() => learnMenuOpen && setLearnMenuOpen(false)}>
          <PublisherDashboard
            nodeUrl={nodeUrl}
            nodeOnline={nodeOnline}
            defradbConnected={defradbConnected}
            authenticated={privyAuth.authenticated}
            privyEnabled={privyAuth.privyEnabled}
            userEmail={privyAuth.email}
            solanaWallet={solanaWallet}
            evmWallet={evmWallet}
            myDeployments={myDeployments}
            selectedDepId={selectedDepId}
            setSelectedDepId={setSelectedDepId}
            unions={unions}
            onSignIn={handlePrimarySignIn}
            onStartOnboard={openOnboard}
            onAddDomain={addDomainForWebsite}
            onVerifyDomain={verifyDomainForDeployment}
            onUpdateFlags={updateWebsiteFlags}
            onUpdateSettings={updateWebsiteSettings}
            onDeleteWebsite={deleteWebsite}
            onSendLiveSampleEvent={sendTestEventForDeployment}
            onRunMetering={runUnionMetering}
            meterResult={meterResult}
            copyText={copyText}
          />
        </div>
      )}

      {/* ==================== LEARN & ROADMAP PAGES ==================== */}
      {view === "learn" && (
        <div onClick={() => learnMenuOpen && setLearnMenuOpen(false)}>
          <LearnPages
            topic={learnTopic}
            onSelectTopic={(t) => {
              setLearnTopic(t);
              window.scrollTo({ top: 0, behavior: "smooth" });
            }}
            onOpenDevelopers={openOnboard}
          />
        </div>
      )}

      {/* ==================== DEVELOPER HUB & API DOCS ==================== */}
      {view === "developers" && (
        <div onClick={() => learnMenuOpen && setLearnMenuOpen(false)}>
          <DeveloperHub
            nodeUrl={nodeUrl}
            setNodeUrl={setNodeUrl}
            nodeOnline={nodeOnline}
            defradbConnected={defradbConnected}
            refreshFromNode={refreshFromNode}
            deployments={deployments}
            selectedDepId={selectedDepId}
            setSelectedDepId={setSelectedDepId}
            onCreateDeployment={createSelfServiceDeployment}
            domains={domains}
            activeDomain={activeDomain}
            setActiveDomain={setActiveDomain}
            domainInput={domainInput}
            setDomainInput={setDomainInput}
            registerDomainChallenge={registerDomainChallenge}
            verifyDomainChallenge={verifyDomainChallenge}
            flagBits={flagBits}
            setFlagBits={setFlagBits}
            merkleRoot={merkleRoot}
            eventTopic={eventTopic}
            setEventTopic={setEventTopic}
            emitSampleRecord={emitSampleRecord}
            autoCapture={autoCapture}
            setAutoCapture={setAutoCapture}
            unions={unions}
            runUnionMetering={runUnionMetering}
            meterResult={meterResult}
            copyText={copyText}
            githubUrl={GITHUB_URL}
          />
        </div>
      )}

      {/* ==================== LEGAL & COMPLIANCE PAGES ==================== */}
      {view === "legal" && (
        <div onClick={() => learnMenuOpen && setLearnMenuOpen(false)}>
          <LegalPages
            topic={legalTopic}
            onSelectTopic={(t) => openLegal(t)}
            githubUrl={GITHUB_URL}
          />
        </div>
      )}

      {/* ==================== SECTION 7: FOOTER (Exact 3-Column Dark #2B4150 + Bottom Legal Bar) ==================== */}
      <footer id="contact" className="ftd-section ftd-section-dark">
        <div className="ftd-container">
          <div className="ftd-footer-grid">
            <Reveal className="ftd-footer-nav">
              <div className="ftd-footer-brand">Fair Trade Data Foundation</div>
              <button type="button" className="ftd-footer-link" onClick={() => jumpToSection("home")}>
                I home
              </button>
              <button type="button" className="ftd-footer-link" onClick={openOnboard}>
                I onboard your website
              </button>
              <button type="button" className="ftd-footer-link" onClick={() => openLearn("how-it-works")}>
                I how it works
              </button>
              <button type="button" className="ftd-footer-link" onClick={() => openLearn("user-journey")}>
                I b2b user journey
              </button>
              <button type="button" className="ftd-footer-link" onClick={() => openLearn("data-unions")}>
                I data unions
              </button>
              <button type="button" className="ftd-footer-link" onClick={() => openLearn("roadmap")}>
                I roadmap
              </button>
              <button type="button" className="ftd-footer-link" onClick={openDevelopers}>
                I developer docs &amp; api
              </button>
              <a
                className="ftd-footer-link"
                href={GITHUB_URL}
                target="_blank"
                rel="noreferrer"
                style={{ textDecoration: "none" }}
              >
                I github (mit open source)
              </a>
            </Reveal>

            <Reveal staggerIndex={1}>
              <p className="ftd-footer-mission">
                The Fair Trade Data Foundation aims to develop a protocol that enables the ethical
                and equitable exchange of data, creating a transparent mechanism for tracking data
                production, consumption, and monetization across humans, bots, advertisers, and
                enterprises
              </p>
              <p style={{ fontSize: "0.78rem", color: "var(--ftd-text-dark-muted)", marginTop: "1.1em", marginBottom: 0 }}>
                Fair Trade Data Protocol · Standalone Solana Mainnet-Beta Data Unions · Open HTTP API · Source Network defradb.rs (Apache-2.0 / MIT) · Zero PII Shared
              </p>
            </Reveal>

            <Reveal staggerIndex={2} className="ftd-footer-emblem-wrap">
              <img
                src="/images/footer-emblem.webp"
                alt="Fair Trade Data Foundation Balance Scale Emblem"
                className="ftd-footer-emblem"
              />
            </Reveal>
          </div>

          {/* Bottom Legal & Policy Menu Bar */}
          <div className="ftd-footer-legal-bar">
            <div className="ftd-footer-legal-copy">
              © {new Date().getFullYear()} Fair Trade Data Foundation · Open Source (MIT / Apache-2.0)
            </div>
            <nav className="ftd-footer-legal-links" aria-label="Legal and policy links">
              <button type="button" className="ftd-footer-legal-link" onClick={() => openLegal("privacy")}>
                Privacy Policy
              </button>
              <button type="button" className="ftd-footer-legal-link" onClick={() => openLegal("terms")}>
                Terms of Service
              </button>
              <button type="button" className="ftd-footer-legal-link" onClick={() => openLegal("cookies")}>
                Cookie &amp; Data Notice
              </button>
              <button type="button" className="ftd-footer-legal-link" onClick={() => openLegal("security")}>
                Security &amp; Disclosure
              </button>
              <a
                className="ftd-footer-legal-link"
                href="https://panoramaprotocol.com"
                target="_blank"
                rel="noreferrer"
              >
                Panorama Protocol
              </a>
            </nav>
          </div>
        </div>
      </footer>

      {/* ==================== TOAST NOTIFICATION ==================== */}
      {statusMsg && (
        <div className={`ftd-status-toast ${statusMsg.isError ? "error" : ""}`}>
          <span>{statusMsg.text}</span>
          <button
            type="button"
            className="ftd-btn ftd-btn-dark-outline ftd-btn-sm"
            onClick={() => setStatusMsg(null)}
          >
            Dismiss
          </button>
        </div>
      )}
    </>
  );
}
