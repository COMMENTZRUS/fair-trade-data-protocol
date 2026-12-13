import React, { useEffect, useState } from "react";
import { DataUnion, UsdcPayoutRail } from "../demoData";
import { DomainRecord } from "./DeveloperHub";

interface OnboardWizardProps {
  nodeUrl: string;
  solanaWallet: string;
  evmWallet: string;
  userEmail?: string;
  authenticated?: boolean;
  privyEnabled?: boolean;
  connectedSiteCount?: number;
  onSignIn: () => void;
  onConnectWallet: () => Promise<void>;
  onConnectEvmWallet: () => Promise<void>;
  unions: DataUnion[];
  onQuickOnboard: (params: {
    siteName: string;
    domain: string;
    payoutRail: UsdcPayoutRail;
    payoutWallet: string;
    unionId: string;
  }) => Promise<{ deploymentId: string; domainRecord: DomainRecord } | null>;
  onVerifyDomain: (deploymentId: string, domain: string) => Promise<DomainRecord | null>;
  onSendTestEvent: (
    deploymentId: string,
    payoutWallet: string,
    payoutRail: UsdcPayoutRail
  ) => Promise<boolean>;
  copyText: (label: string, text: string) => void;
  onOpenDashboard: (deploymentId?: string) => void;
  onOpenDevelopers: () => void;
}

type PlatformGuide = "shopify" | "wordpress" | "custom";

export function OnboardWizard(props: OnboardWizardProps) {
  const isSignedIn = Boolean(props.authenticated || props.solanaWallet || props.evmWallet);
  const [step, setStep] = useState<1 | 2 | 3 | 4>(isSignedIn ? 2 : 1);
  const [siteName, setSiteName] = useState("");
  const [domain, setDomain] = useState("");
  const [payoutRail, setPayoutRail] = useState<UsdcPayoutRail>("solana-usdc");
  const [payoutWallet, setPayoutWallet] = useState(props.solanaWallet || "");
  const [unionId, setUnionId] = useState(
    props.unions[0]?.id || "ftdp-panorama-behavioral-ad-union"
  );

  const [busy, setBusy] = useState(false);
  const [deploymentId, setDeploymentId] = useState("");
  const [domainRecord, setDomainRecord] = useState<DomainRecord | null>(null);
  const [platform, setPlatform] = useState<PlatformGuide>("shopify");
  const [testSent, setTestSent] = useState(false);
  const [streamCount, setStreamCount] = useState(0);

  // Auto-fill matching payout wallet when user signs in or switches Solana/Ethereum USDC rail
  useEffect(() => {
    if (payoutRail === "solana-usdc" && props.solanaWallet) {
      setPayoutWallet((prev) => (!prev || prev.startsWith("0x") ? props.solanaWallet : prev));
    } else if (payoutRail === "ethereum-usdc" && props.evmWallet) {
      setPayoutWallet((prev) => (!prev || !prev.startsWith("0x") ? props.evmWallet : prev));
    }
  }, [payoutRail, props.solanaWallet, props.evmWallet]);

  const effectiveWallet =
    payoutWallet.trim() || (payoutRail === "solana-usdc" ? props.solanaWallet : props.evmWallet);
  const cleanNodeUrl = props.nodeUrl.replace(/\/+$/, "");
  const snippetHost =
    typeof window !== "undefined" && window.location.origin.startsWith("http")
      ? window.location.origin
      : "https://fairtradedata.xyz";

  const walletSnippetLine =
    payoutRail === "ethereum-usdc"
      ? `    payoutRail: "ethereum-usdc",\n    contributorWallet: "${effectiveWallet || ""}",`
      : `    payoutRail: "solana-usdc",\n    contributorSolanaWallet: "${effectiveWallet || ""}",`;

  const snippetCode = `<!-- Fair Trade Data Protocol — Privacy-Safe Behavioral Stream (100% USDC) -->
<script src="${snippetHost}/sdk/ftdp-snippet.js"></script>
<script>
  FTDP.init({
    endpoint: "${cleanNodeUrl}",
    deploymentId: "${deploymentId || "YOUR_DEPLOYMENT_ID"}",
    namespace: "${domainRecord?.domain || domain.trim() || "your-store.com"}",
    consentFlags: "11", // Anonymous browsing & privacy-safe ad cohorts (zero PII)
${walletSnippetLine}
    autoCapture: {
      pageViews: true,
      clicks: true,
      scrollDepth: true,
      forms: true,
      cookies: true
    }
  });
</script>`;

  const selectedUnion = props.unions.find((u) => u.id === unionId) || props.unions[0];

  async function handleGenerateDns(e: React.FormEvent) {
    e.preventDefault();
    const cleanedDomain = domain
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/^www\./, "")
      .split("/")[0]
      .split(":")[0]
      .replace(/\.$/, "");

    if (!siteName.trim() || !cleanedDomain || !cleanedDomain.includes(".")) {
      return;
    }

    setBusy(true);
    try {
      const result = await props.onQuickOnboard({
        siteName: siteName.trim(),
        domain: cleanedDomain,
        payoutRail,
        payoutWallet: effectiveWallet,
        unionId,
      });
      if (result) {
        setDeploymentId(result.deploymentId);
        setDomainRecord(result.domainRecord);
        setDomain(result.domainRecord.domain);
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyClick() {
    if (!deploymentId || !domainRecord) return;
    setBusy(true);
    try {
      const updated = await props.onVerifyDomain(deploymentId, domainRecord.domain);
      if (updated) {
        setDomainRecord(updated);
        if (updated.verified) {
          setStep(3);
          window.scrollTo({ top: 0, behavior: "smooth" });
        }
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleStartStreamingTest() {
    if (!deploymentId) return;
    setBusy(true);
    try {
      const ok = await props.onSendTestEvent(deploymentId, effectiveWallet, payoutRail);
      if (ok) {
        setTestSent(true);
        setStreamCount((c) => c + 1);
      }
    } finally {
      setBusy(false);
    }
  }

  function handleResetForAnotherSite() {
    setSiteName("");
    setDomain("");
    setDeploymentId("");
    setDomainRecord(null);
    setTestSent(false);
    setStreamCount(0);
    setStep(2);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  const stepsMeta = [
    { n: 1 as const, title: "1. Sign Up", sub: "Privy email, Google or wallet", done: isSignedIn },
    { n: 2 as const, title: "2. Add DNS Record", sub: "Verify your website domain", done: Boolean(domainRecord?.verified) },
    { n: 3 as const, title: "3. Get Code Snippet", sub: "1 copy-paste <script> tag", done: step > 3 },
    { n: 4 as const, title: "4. Stream to Union", sub: "Live data & USDC dashboard", done: testSent },
  ];

  return (
    <main className="ftd-section ftd-section-light ftd-portal-panel">
      <div className="ftd-container" style={{ maxWidth: 960 }}>
        {/* Elevated Maritime Slate Header */}
        <section className="ftd-wizard-hero">
          <div className="ftd-row ftd-between" style={{ alignItems: "flex-end", gap: "1em" }}>
            <div>
              <div style={{ display: "flex", gap: "0.45em", flexWrap: "wrap" }}>
                <span className="ftd-dash-pill-dark live">
                  <span className="ftd-dash-live-dot" />
                  4 Simple Steps · 5-Minute Setup
                </span>
                <span className="ftd-dash-pill-dark gold">100% USDC Settlement</span>
                {Boolean(props.connectedSiteCount && props.connectedSiteCount > 0) && (
                  <span className="ftd-dash-pill-dark">
                    {props.connectedSiteCount} Website{props.connectedSiteCount === 1 ? "" : "s"} on Account
                  </span>
                )}
              </div>
              <h1 className="ftd-dash-hero-title" style={{ marginTop: "0.35em" }}>
                Start Streaming Data &amp; Earning USDC
              </h1>
              <p className="ftd-dash-hero-sub">
                Sign up with Privy, add one DNS record, paste one lightweight tag, and watch your
                privacy-safe behavioral stream live in your dashboard.
              </p>
            </div>
            {isSignedIn && (
              <button
                type="button"
                className="ftd-btn ftd-btn-primary ftd-btn-sm"
                onClick={() => props.onOpenDashboard(deploymentId || undefined)}
              >
                Open Live Dashboard →
              </button>
            )}
          </div>
        </section>

        {/* Elevated 4-Step Visual Stepper */}
        <div className="ftd-wizard-stepper">
          {stepsMeta.map((s) => {
            const isCurrent = step === s.n;
            const canJump =
              s.n === 1 ||
              s.n === 2 ||
              (s.n >= 3 && Boolean(deploymentId));
            return (
              <button
                key={s.n}
                type="button"
                disabled={!canJump}
                onClick={() => canJump && setStep(s.n)}
                className={`ftd-wizard-step-btn ${isCurrent ? "active" : s.done ? "done" : ""}`}
              >
                <span className="ftd-wizard-step-num">{s.done && !isCurrent ? "✓" : s.n}</span>
                <div>
                  <div style={{ color: "var(--ftd-heading-light)", fontWeight: 700, fontSize: "0.9rem", lineHeight: 1.2 }}>
                    {s.title.replace(/^\d+\.\s*/, "")}
                  </div>
                  <div style={{ fontSize: "0.74rem", color: "var(--ftd-text-light-muted)", marginTop: "0.18em" }}>
                    {s.sub}
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        {/* ==================== STEP 1: SIGN UP WITH PRIVY ==================== */}
        {step === 1 && (
          <div className="ftd-viz-card">
            <span className="ftd-badge solana" style={{ marginBottom: "0.6em" }}>
              STEP 1 OF 4 · PRIVY ACCOUNT &amp; USDC PAYOUT RAIL
            </span>
            <h2 style={{ fontSize: "1.5em", color: "var(--ftd-heading-light)", marginBottom: "0.35em" }}>
              Sign Up with Email, Google, or Wallet
            </h2>
            <p style={{ fontSize: "0.96rem", color: "var(--ftd-text-light-muted)", maxWidth: 720, marginBottom: "1.2em" }}>
              Privy automatically creates your <strong>Solana USDC</strong> and{" "}
              <strong>Ethereum USDC</strong> payout wallets in one click — no browser extensions or
              seed phrases required. Revenue is stored in canonical Solana USDC vaults and paid out
              on whichever network you pick below.
            </p>

            {!isSignedIn ? (
              <div
                className="ftd-sub-box"
                style={{
                  background: "#F3EEE3",
                  padding: "1.5em",
                  textAlign: "center",
                  marginBottom: "1.2em",
                }}
              >
                <button
                  type="button"
                  className="ftd-btn ftd-btn-primary"
                  style={{ fontSize: "1.02rem", padding: "0.85em 2em" }}
                  onClick={props.onSignIn}
                >
                  Continue with Privy (Email · Google · Wallet) →
                </button>
                <div style={{ fontSize: "0.82rem", color: "var(--ftd-text-light-muted)", marginTop: "0.8em" }}>
                  Takes 10 seconds · Free to start · Unlock your live analytics dashboard immediately
                </div>
                <div style={{ marginTop: "1em", display: "flex", justifyContent: "center", gap: "0.6em", flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="ftd-btn ftd-btn-outline ftd-btn-sm"
                    onClick={props.onConnectWallet}
                  >
                    Or Connect Phantom (Solana)
                  </button>
                  <button
                    type="button"
                    className="ftd-btn ftd-btn-outline ftd-btn-sm"
                    onClick={props.onConnectEvmWallet}
                  >
                    Or Connect MetaMask (Ethereum)
                  </button>
                </div>
              </div>
            ) : (
              <div
                className="ftd-sub-box"
                style={{
                  background: "#F0FDF4",
                  borderColor: "#86EFAC",
                  marginBottom: "1.25em",
                }}
              >
                <strong style={{ color: "#166534", fontSize: "0.98rem" }}>
                  ✓ Account Ready{props.userEmail ? ` (${props.userEmail})` : ""}
                </strong>
                <div style={{ fontSize: "0.84rem", color: "#166534", marginTop: "0.35em" }}>
                  {props.solanaWallet && (
                    <div className="mono">
                      Solana USDC Wallet: {props.solanaWallet}
                    </div>
                  )}
                  {props.evmWallet && (
                    <div className="mono" style={{ marginTop: "0.2em" }}>
                      Ethereum USDC Wallet: {props.evmWallet}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Simple Dual USDC Payout Rail Selector */}
            <div style={{ marginBottom: "1.35em" }}>
              <label style={{ display: "block", fontWeight: 600, fontSize: "0.9rem", marginBottom: "0.5em" }}>
                Where Would You Like Your USDC Revenue Delivered?
              </label>
              <div className="ftd-grid-2" style={{ gap: "0.85em" }}>
                <button
                  type="button"
                  className={`ftd-rail-card ${payoutRail === "solana-usdc" ? "selected" : ""}`}
                  onClick={() => {
                    setPayoutRail("solana-usdc");
                    if (props.solanaWallet) setPayoutWallet(props.solanaWallet);
                    else if (payoutWallet.startsWith("0x")) setPayoutWallet("");
                  }}
                >
                  <span
                    style={{
                      width: 38,
                      height: 38,
                      borderRadius: 10,
                      flexShrink: 0,
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      background: "linear-gradient(135deg, #1B3446, #325F7B)",
                      color: "#FDE68A",
                      fontWeight: 700,
                      fontSize: "0.82rem",
                    }}
                  >
                    SOL
                  </span>
                  <div style={{ flex: 1 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                      <strong style={{ color: "var(--ftd-heading-light)", fontSize: "0.96rem" }}>
                        USDC on Solana
                      </strong>
                      <span className="ftd-badge live" style={{ fontSize: "0.68rem" }}>
                        Recommended
                      </span>
                    </div>
                    <div style={{ fontSize: "0.8rem", color: "var(--ftd-text-light-muted)", marginTop: "0.25em" }}>
                      Instant O(1) payouts directly from the Solana USDC vault · &lt;$0.001 fee
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  className={`ftd-rail-card ${payoutRail === "ethereum-usdc" ? "selected" : ""}`}
                  onClick={() => {
                    setPayoutRail("ethereum-usdc");
                    if (props.evmWallet) setPayoutWallet(props.evmWallet);
                    else if (payoutWallet && !payoutWallet.startsWith("0x")) setPayoutWallet("");
                  }}
                >
                  <span
                    style={{
                      width: 38,
                      height: 38,
                      borderRadius: 10,
                      flexShrink: 0,
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      background: "linear-gradient(135deg, #334155, #475569)",
                      color: "#E2E8F0",
                      fontWeight: 700,
                      fontSize: "0.82rem",
                    }}
                  >
                    ETH
                  </span>
                  <div style={{ flex: 1 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                      <strong style={{ color: "var(--ftd-heading-light)", fontSize: "0.96rem" }}>
                        USDC on Ethereum
                      </strong>
                      <span className="ftd-badge" style={{ fontSize: "0.68rem" }}>
                        0x Wallet
                      </span>
                    </div>
                    <div style={{ fontSize: "0.8rem", color: "var(--ftd-text-light-muted)", marginTop: "0.25em" }}>
                      Stored in Solana USDC vault · routed to your Ethereum 0x wallet
                    </div>
                  </div>
                </button>
              </div>
            </div>

            <div className="ftd-btn-group">
              <button
                type="button"
                className="ftd-btn ftd-btn-primary"
                onClick={() => {
                  setStep(2);
                  window.scrollTo({ top: 0, behavior: "smooth" });
                }}
              >
                {isSignedIn
                  ? "Continue to Step 2: Add Your Website & DNS →"
                  : "Continue to Step 2 (Or Sign In Later) →"}
              </button>
            </div>
          </div>
        )}

        {/* ==================== STEP 2: ADD WEBSITE & DNS RECORD ==================== */}
        {step === 2 && (
          <div className="ftd-viz-card">
            <div className="ftd-row ftd-between" style={{ marginBottom: "0.4em" }}>
              <span className="ftd-badge solana">STEP 2 OF 4 · DOMAIN OWNERSHIP (DNS TXT)</span>
              <button
                type="button"
                className="ftd-btn ftd-btn-outline ftd-btn-sm"
                onClick={() => setStep(1)}
              >
                ← Back to Step 1
              </button>
            </div>

            <h2 style={{ fontSize: "1.45em", color: "var(--ftd-heading-light)", marginBottom: "0.35em" }}>
              Add Your Website &amp; Verify With 1 DNS Record
            </h2>
            <p style={{ fontSize: "0.94rem", color: "var(--ftd-text-light-muted)", marginBottom: "1.15em" }}>
              Enter your website below to generate your unique <code>TXT</code> record. This proves
              you own your domain so nobody else can spoof traffic under your store&apos;s name.
            </p>

            <form onSubmit={handleGenerateDns} style={{ marginBottom: domainRecord ? "1.4em" : 0 }}>
              <div className="ftd-grid-2" style={{ gap: "0.9em", marginBottom: "0.9em" }}>
                <div>
                  <label style={{ display: "block", fontWeight: 600, fontSize: "0.88rem", marginBottom: "0.3em" }}>
                    Website or Store Name *
                  </label>
                  <input
                    className="ftd-input"
                    required
                    value={siteName}
                    onChange={(e) => setSiteName(e.target.value)}
                    placeholder="e.g. Peak Running Supply"
                    style={{ width: "100%" }}
                  />
                </div>

                <div>
                  <label style={{ display: "block", fontWeight: 600, fontSize: "0.88rem", marginBottom: "0.3em" }}>
                    Domain Name *
                  </label>
                  <input
                    className="ftd-input"
                    required
                    value={domain}
                    onChange={(e) => setDomain(e.target.value)}
                    placeholder="e.g. peakrunningsupply.com"
                    style={{ width: "100%" }}
                  />
                </div>
              </div>

              <div className="ftd-grid-2" style={{ gap: "0.9em", marginBottom: "1.1em" }}>
                <div>
                  <label style={{ display: "block", fontWeight: 600, fontSize: "0.88rem", marginBottom: "0.3em" }}>
                    Target Data Union (USDC Pool)
                  </label>
                  <select
                    className="ftd-input"
                    value={unionId}
                    onChange={(e) => setUnionId(e.target.value)}
                    style={{ width: "100%" }}
                  >
                    {props.unions.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label style={{ display: "block", fontWeight: 600, fontSize: "0.88rem", marginBottom: "0.3em" }}>
                    {payoutRail === "solana-usdc"
                      ? "Solana USDC Payout Address"
                      : "Ethereum USDC (0x) Payout Address"}
                  </label>
                  <input
                    className="ftd-input"
                    value={payoutWallet}
                    onChange={(e) => setPayoutWallet(e.target.value)}
                    placeholder={
                      payoutRail === "solana-usdc"
                        ? props.solanaWallet || "Auto-filled from Privy or paste Solana address"
                        : props.evmWallet || "Auto-filled from Privy or paste 0x address"
                    }
                    style={{ width: "100%" }}
                  />
                </div>
              </div>

              <button type="submit" disabled={busy} className="ftd-btn ftd-btn-primary">
                {busy
                  ? "Generating DNS Record..."
                  : domainRecord
                  ? "Regenerate DNS Record"
                  : "Generate My DNS Verification Record →"}
              </button>
            </form>

            {domainRecord && (
              <div style={{ borderTop: "1px solid var(--ftd-border-light)", paddingTop: "1.25em" }}>
                <div className="ftd-row ftd-between" style={{ marginBottom: "0.6em" }}>
                  <strong style={{ color: "var(--ftd-heading-light)", fontSize: "1.02rem" }}>
                    Paste this 1 TXT record into GoDaddy, Cloudflare, Namecheap, or Shopify Domains:
                  </strong>
                  {domainRecord.verified && <span className="ftd-badge live">DNS Verified ✓</span>}
                </div>

                <div className="ftd-sub-box" style={{ background: "#FFFFFF", marginBottom: "1.1em" }}>
                  <div style={{ overflowX: "auto" }}>
                    <table className="ftd-table" style={{ marginBottom: 0 }}>
                      <thead>
                        <tr>
                          <th>Type</th>
                          <th>Host / Name</th>
                          <th>Value / Content</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr>
                          <td><strong>TXT</strong></td>
                          <td>
                            <div className="mono" style={{ fontSize: "0.86rem", color: "var(--ftd-heading-light)" }}>
                              _ftdp-verify
                            </div>
                            <button
                              type="button"
                              className="ftd-btn ftd-btn-outline ftd-btn-sm"
                              style={{ marginTop: "0.4em", padding: "0.25em 0.65em", fontSize: "0.78rem" }}
                              onClick={() => props.copyText("DNS Host", "_ftdp-verify")}
                            >
                              Copy Host
                            </button>
                          </td>
                          <td>
                            <div className="mono" style={{ fontSize: "0.82rem", wordBreak: "break-all" }}>
                              {domainRecord.txtValue}
                            </div>
                            <button
                              type="button"
                              className="ftd-btn ftd-btn-outline ftd-btn-sm"
                              style={{ marginTop: "0.4em", padding: "0.25em 0.65em", fontSize: "0.78rem" }}
                              onClick={() => props.copyText("DNS TXT Value", domainRecord.txtValue)}
                            >
                              Copy Value
                            </button>
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                  <p style={{ fontSize: "0.8rem", color: "var(--ftd-text-light-muted)", margin: "0.8em 0 0" }}>
                    Tip: If your host requires the full name, use <code>{domainRecord.txtHost}</code>{" "}
                    (or add the TXT value on root <code>@</code> — both work automatically).
                  </p>
                </div>

                <div className="ftd-btn-group">
                  <button
                    type="button"
                    disabled={busy}
                    className="ftd-btn ftd-btn-primary"
                    onClick={handleVerifyClick}
                  >
                    {busy
                      ? "Checking Live DNS..."
                      : domainRecord.verified
                      ? "✓ Verified! Continue to Step 3: Code Snippet →"
                      : "I Added It — Verify DNS Now"}
                  </button>
                  <button
                    type="button"
                    className="ftd-btn ftd-btn-outline"
                    onClick={() => {
                      setStep(3);
                      window.scrollTo({ top: 0, behavior: "smooth" });
                    }}
                  >
                    Continue to Step 3: Generate Snippet →
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ==================== STEP 3: GENERATE & PASTE CODE SNIPPET ==================== */}
        {step === 3 && (
          <div className="ftd-viz-card">
            <div className="ftd-row ftd-between" style={{ marginBottom: "0.4em" }}>
              <span className="ftd-badge solana">STEP 3 OF 4 · GENERATE WEBSITE CODE SNIPPET</span>
              <button
                type="button"
                className="ftd-btn ftd-btn-outline ftd-btn-sm"
                onClick={() => setStep(2)}
              >
                ← Back to DNS Record
              </button>
            </div>

            <h2 style={{ fontSize: "1.45em", color: "var(--ftd-heading-light)", marginBottom: "0.35em" }}>
              Paste One Privacy-Safe Tag Into <code>{domainRecord?.domain || "Your Website"}</code>
            </h2>
            <p style={{ fontSize: "0.94rem", color: "var(--ftd-text-light-muted)" }}>
              Your snippet is already pre-configured with your deployment ID and{" "}
              <strong>{payoutRail === "solana-usdc" ? "Solana USDC" : "Ethereum USDC"}</strong>{" "}
              payout address. Passwords, credit cards, and auth cookies are hard-blocked inside the
              browser.
            </p>

            {/* Platform Tabs */}
            <div className="ftd-pill-tabs" style={{ margin: "1em 0" }}>
              <button
                type="button"
                className={`ftd-pill-tab ${platform === "shopify" ? "active" : ""}`}
                onClick={() => setPlatform("shopify")}
              >
                Shopify
              </button>
              <button
                type="button"
                className={`ftd-pill-tab ${platform === "wordpress" ? "active" : ""}`}
                onClick={() => setPlatform("wordpress")}
              >
                WordPress / WooCommerce
              </button>
              <button
                type="button"
                className={`ftd-pill-tab ${platform === "custom" ? "active" : ""}`}
                onClick={() => setPlatform("custom")}
              >
                Webflow / Wix / Custom HTML
              </button>
            </div>

            <div className="ftd-sub-box" style={{ background: "#F3EEE3", marginBottom: "1em" }}>
              {platform === "shopify" && (
                <ol style={{ margin: 0, paddingLeft: "1.25em", fontSize: "0.9rem" }}>
                  <li style={{ marginBottom: "0.3em" }}>
                    In Shopify Admin, open <strong>Online Store → Themes → ⋯ → Edit code</strong>.
                  </li>
                  <li style={{ marginBottom: "0.3em" }}>
                    Open <code>layout/theme.liquid</code> and paste the snippet right before{" "}
                    <code>&lt;/head&gt;</code>.
                  </li>
                  <li>Click <strong>Save</strong> — your site begins streaming anonymized signals automatically.</li>
                </ol>
              )}
              {platform === "wordpress" && (
                <ol style={{ margin: 0, paddingLeft: "1.25em", fontSize: "0.9rem" }}>
                  <li style={{ marginBottom: "0.3em" }}>
                    In WP Admin, open <strong>WPCode → Header &amp; Footer</strong> (or your theme header settings).
                  </li>
                  <li style={{ marginBottom: "0.3em" }}>
                    Paste the snippet into the <strong>Header</strong> box.
                  </li>
                  <li>Click <strong>Save Changes</strong> — zero PHP editing required.</li>
                </ol>
              )}
              {platform === "custom" && (
                <ol style={{ margin: 0, paddingLeft: "1.25em", fontSize: "0.9rem" }}>
                  <li style={{ marginBottom: "0.3em" }}>
                    Open your site&apos;s <strong>Custom Code → Head Code</strong> settings (or <code>index.html</code>).
                  </li>
                  <li>Paste the snippet right before <code>&lt;/head&gt;</code> and publish.</li>
                </ol>
              )}
            </div>

            <div className="ftd-row ftd-between" style={{ marginBottom: "0.45em" }}>
              <strong style={{ fontSize: "0.9rem", color: "var(--ftd-heading-light)" }}>
                Your Ready-to-Paste Snippet
              </strong>
              <button
                type="button"
                className="ftd-btn ftd-btn-primary ftd-btn-sm"
                onClick={() => props.copyText("FTDP Website Snippet", snippetCode)}
              >
                Copy Snippet
              </button>
            </div>
            <pre className="ftd-code" style={{ marginBottom: "1.25em" }}>
              {snippetCode}
            </pre>

            <div className="ftd-btn-group">
              <button
                type="button"
                className="ftd-btn ftd-btn-primary"
                onClick={() => {
                  setStep(4);
                  window.scrollTo({ top: 0, behavior: "smooth" });
                }}
              >
                I Pasted It — Step 4: Start Streaming to Data Union →
              </button>
            </div>
          </div>
        )}

        {/* ==================== STEP 4: START STREAMING + OPEN DASHBOARD ==================== */}
        {step === 4 && (
          <div className="ftd-viz-card">
            <div className="ftd-row ftd-between" style={{ marginBottom: "0.4em" }}>
              <span className={`ftd-badge ${testSent ? "live" : "solana"}`}>
                {testSent
                  ? `● STREAMING LIVE (${streamCount} EVENT${streamCount > 1 ? "S" : ""} COMMITTED)`
                  : "STEP 4 OF 4 · START STREAMING TO DATA UNION"}
              </span>
              <button
                type="button"
                className="ftd-btn ftd-btn-outline ftd-btn-sm"
                onClick={() => setStep(3)}
              >
                ← Back to Snippet
              </button>
            </div>

            <h2 style={{ fontSize: "1.5em", color: "var(--ftd-heading-light)", marginBottom: "0.35em" }}>
              Stream Anonymized Behavioral Data &amp; View Your Live Dashboard
            </h2>
            <p style={{ fontSize: "0.95rem", color: "var(--ftd-text-light-muted)", marginBottom: "1.2em" }}>
              <strong>{siteName || domainRecord?.domain}</strong> is enrolled in{" "}
              <strong>{selectedUnion?.name}</strong>. Send a live test behavioral signal below to
              watch it flow through the privacy firewall into Source Network <code>defradb.rs</code>{" "}
              and light up your dashboard charts!
            </p>

            <div className="ftd-grid-3" style={{ marginBottom: "1.25em" }}>
              <div className="ftd-sub-box" style={{ background: "#FFFFFF" }}>
                <div style={{ fontSize: "0.78rem", color: "var(--ftd-text-light-muted)" }}>Website</div>
                <strong style={{ color: "var(--ftd-heading-light)", fontSize: "0.96rem" }}>
                  {domainRecord?.domain || siteName}
                </strong>
                <div style={{ fontSize: "0.76rem", color: domainRecord?.verified ? "#166534" : "var(--ftd-text-light-muted)", marginTop: "0.2em" }}>
                  {domainRecord?.verified ? "DNS Verified ✓" : "DNS Pending (verify anytime)"}
                </div>
              </div>
              <div className="ftd-sub-box" style={{ background: "#FFFFFF" }}>
                <div style={{ fontSize: "0.78rem", color: "var(--ftd-text-light-muted)" }}>USDC Payout Rail</div>
                <strong style={{ color: "var(--ftd-heading-light)", fontSize: "0.96rem" }}>
                  {payoutRail === "solana-usdc" ? "USDC on Solana" : "USDC on Ethereum"}
                </strong>
                <div className="mono" style={{ fontSize: "0.72rem", color: "var(--ftd-text-light-muted)", marginTop: "0.2em" }}>
                  {effectiveWallet ? `${effectiveWallet.slice(0, 8)}...${effectiveWallet.slice(-6)}` : "Add anytime"}
                </div>
              </div>
              <div className="ftd-sub-box" style={{ background: "#FFFFFF" }}>
                <div style={{ fontSize: "0.78rem", color: "var(--ftd-text-light-muted)" }}>Privacy Firewall</div>
                <strong style={{ color: "#166534", fontSize: "0.96rem" }}>0% Raw PII Shared</strong>
                <div style={{ fontSize: "0.76rem", color: "var(--ftd-text-light-muted)", marginTop: "0.2em" }}>
                  AES-256-GCM local vault active
                </div>
              </div>
            </div>

            <div
              className="ftd-sub-box"
              style={{
                background: testSent ? "#F0FDF4" : "#F3EEE3",
                borderColor: testSent ? "#86EFAC" : "var(--ftd-border-light)",
                marginBottom: "1.25em",
              }}
            >
              <div className="ftd-row ftd-between" style={{ gap: "0.8em" }}>
                <div>
                  <strong style={{ color: testSent ? "#166534" : "var(--ftd-heading-light)" }}>
                    {testSent
                      ? `✓ Live Stream Active! ${streamCount} anonymized behavioral event${streamCount > 1 ? "s" : ""} recorded.`
                      : "Test Your Live Data Union Stream Now"}
                  </strong>
                  <div style={{ fontSize: "0.84rem", color: "var(--ftd-text-light-muted)", marginTop: "0.2em" }}>
                    Sends a real privacy-safe behavioral event to <code>ftdp-node</code> + Source Network{" "}
                    <code>defradb.rs</code> and updates your Consent Merkle Root.
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  className="ftd-btn ftd-btn-outline ftd-btn-sm"
                  onClick={handleStartStreamingTest}
                >
                  {busy ? "Streaming..." : testSent ? "Send Another Event +" : "Start Streaming (Send Test Event)"}
                </button>
              </div>
            </div>

            <div className="ftd-btn-group">
              <button
                type="button"
                className="ftd-btn ftd-btn-primary"
                onClick={() => props.onOpenDashboard(deploymentId || undefined)}
              >
                Open My Live Data Visualization Dashboard →
              </button>
              <button
                type="button"
                className="ftd-btn ftd-btn-outline"
                onClick={handleResetForAnotherSite}
              >
                + Add Another Website
              </button>
              <button
                type="button"
                className="ftd-btn ftd-btn-outline"
                onClick={props.onOpenDevelopers}
              >
                Advanced API &amp; Developer Console
              </button>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
