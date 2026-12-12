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
  onOpenDevelopers: () => void;
}

type PlatformGuide = "shopify" | "wordpress" | "custom";

export function OnboardWizard(props: OnboardWizardProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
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

  // Auto-sync wallet field when user switches USDC payout rail or finishes Privy/wallet login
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

  async function handleStep1Submit(e: React.FormEvent) {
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
        setStep(2);
        window.scrollTo({ top: 0, behavior: "smooth" });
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

  async function handleTestConnection() {
    if (!deploymentId) return;
    setBusy(true);
    try {
      const ok = await props.onSendTestEvent(deploymentId, effectiveWallet, payoutRail);
      if (ok) setTestSent(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="ftd-section ftd-section-light ftd-portal-panel">
      <div className="ftd-container" style={{ maxWidth: 880 }}>
        {/* Header */}
        <div style={{ marginBottom: "1.6em" }}>
          <span className="ftd-badge live">5-MINUTE STORE &amp; WEBSITE SETUP · FREE TO START</span>
          <h1 className="ftd-section-title" style={{ marginTop: "0.35em", marginBottom: "0.3em" }}>
            Connect Your Website to Fair Trade Data
          </h1>
          <p style={{ fontSize: "1.06rem", color: "var(--ftd-text-light-muted)", maxWidth: 740, marginBottom: 0 }}>
            Just like adding Google Analytics — tell us your domain, confirm you own it with one
            copy-paste record, and add one tag to your site. Customer passwords, cards, and emails
            are <strong>never</strong> shared with advertisers.
          </p>
        </div>

        {/* 3-Step Visual Stepper */}
        <div className="ftd-grid-3" style={{ marginBottom: "1.6em" }}>
          {[
            { n: 1 as const, title: "1. Your Website", sub: "Name, domain & payout wallet" },
            { n: 2 as const, title: "2. Confirm Ownership", sub: "Copy-paste 1 DNS record" },
            { n: 3 as const, title: "3. Add One Tag", sub: "Paste into Shopify / WP / HTML" },
          ].map((s) => {
            const isCurrent = step === s.n;
            const isDone = step > s.n || (s.n === 2 && Boolean(domainRecord?.verified));
            const canJump = s.n === 1 || Boolean(deploymentId);
            return (
              <button
                key={s.n}
                type="button"
                disabled={!canJump}
                onClick={() => canJump && setStep(s.n)}
                style={{
                  textAlign: "left",
                  padding: "0.95em 1.1em",
                  borderRadius: 6,
                  border: isCurrent
                    ? "2px solid var(--ftd-accent)"
                    : "1px solid var(--ftd-border-light)",
                  background: isCurrent ? "#FFFFFF" : isDone ? "#F3EEE3" : "rgba(255,255,255,0.55)",
                  cursor: canJump ? "pointer" : "not-allowed",
                  opacity: canJump ? 1 : 0.65,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <strong style={{ color: "var(--ftd-heading-light)", fontSize: "0.96rem" }}>
                    {s.title}
                  </strong>
                  {isDone && (
                    <span style={{ color: "#166534", fontWeight: 700, fontSize: "0.88rem" }}>✓</span>
                  )}
                </div>
                <div style={{ fontSize: "0.8rem", color: "var(--ftd-text-light-muted)", marginTop: "0.2em" }}>
                  {s.sub}
                </div>
              </button>
            );
          })}
        </div>

        {/* ==================== STEP 1: STORE DETAILS ==================== */}
        {step === 1 && (
          <div className="ftd-card-box">
            <h2 style={{ fontSize: "1.45em", color: "var(--ftd-heading-light)", marginBottom: "0.35em" }}>
              Step 1: Enter Your Website or Store Details
            </h2>
            <p style={{ fontSize: "0.94rem", color: "var(--ftd-text-light-muted)", marginBottom: "1.2em" }}>
              We&apos;ll automatically create your private account, enroll your site in the
              Panorama Protocol behavioral ad network, and generate your ownership verification
              record in one step.
            </p>

            <form onSubmit={handleStep1Submit}>
              <div style={{ marginBottom: "1em" }}>
                <label style={{ display: "block", fontWeight: 600, fontSize: "0.9rem", marginBottom: "0.35em" }}>
                  Store or Website Name *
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

              <div style={{ marginBottom: "1em" }}>
                <label style={{ display: "block", fontWeight: 600, fontSize: "0.9rem", marginBottom: "0.35em" }}>
                  Your Website Domain *
                </label>
                <input
                  className="ftd-input"
                  required
                  value={domain}
                  onChange={(e) => setDomain(e.target.value)}
                  placeholder="e.g. peakrunningsupply.com"
                  style={{ width: "100%" }}
                />
                <div style={{ fontSize: "0.8rem", color: "var(--ftd-text-light-muted)", marginTop: "0.3em" }}>
                  Don&apos;t include <code>https://</code> — just your domain name.
                </div>
              </div>

              {/* Privy One-Click Account Banner */}
              <div
                className="ftd-sub-box"
                style={{
                  background: "#F3EEE3",
                  marginBottom: "1.2em",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: "0.75em",
                }}
              >
                <div style={{ flex: 1, minWidth: 220 }}>
                  <strong style={{ color: "var(--ftd-heading-light)", fontSize: "0.94rem" }}>
                    {props.authenticated
                      ? `Signed in${props.userEmail ? ` as ${props.userEmail}` : ""} via Privy ✓`
                      : "New to crypto wallets? Sign in with Email or Google"}
                  </strong>
                  <div style={{ fontSize: "0.82rem", color: "var(--ftd-text-light-muted)", marginTop: "0.2em" }}>
                    {props.authenticated
                      ? "Your embedded Solana & Ethereum USDC payout wallets are ready below."
                      : "Privy automatically creates your Solana & Ethereum USDC payout wallets in 1 click — zero seed phrases required."}
                  </div>
                </div>
                {!props.authenticated && props.privyEnabled && (
                  <button
                    type="button"
                    className="ftd-btn ftd-btn-primary ftd-btn-sm"
                    onClick={props.onSignIn}
                  >
                    Sign In with Email / Google
                  </button>
                )}
              </div>

              <div style={{ marginBottom: "1.1em" }}>
                <label style={{ display: "block", fontWeight: 600, fontSize: "0.9rem", marginBottom: "0.45em" }}>
                  Choose Your USDC Payout Network (Stored in Solana USDC Vault)
                </label>
                <div className="ftd-grid-2" style={{ gap: "0.75em", marginBottom: "0.75em" }}>
                  <button
                    type="button"
                    onClick={() => {
                      setPayoutRail("solana-usdc");
                      if (props.solanaWallet) setPayoutWallet(props.solanaWallet);
                      else if (payoutWallet.startsWith("0x")) setPayoutWallet("");
                    }}
                    style={{
                      textAlign: "left",
                      padding: "0.85em 1em",
                      borderRadius: 6,
                      border:
                        payoutRail === "solana-usdc"
                          ? "2px solid var(--ftd-accent)"
                          : "1px solid var(--ftd-border-light)",
                      background: payoutRail === "solana-usdc" ? "#FFFDF7" : "#FFFFFF",
                      cursor: "pointer",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <strong style={{ color: "var(--ftd-heading-light)", fontSize: "0.94rem" }}>
                        USDC on Solana
                      </strong>
                      <span className="ftd-badge live" style={{ fontSize: "0.7rem" }}>
                        Recommended
                      </span>
                    </div>
                    <div style={{ fontSize: "0.78rem", color: "var(--ftd-text-light-muted)", marginTop: "0.25em" }}>
                      Direct O(1) claim from Solana USDC vault · sub-second · &lt;$0.001 fee
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setPayoutRail("ethereum-usdc");
                      if (props.evmWallet) setPayoutWallet(props.evmWallet);
                      else if (payoutWallet && !payoutWallet.startsWith("0x")) setPayoutWallet("");
                    }}
                    style={{
                      textAlign: "left",
                      padding: "0.85em 1em",
                      borderRadius: 6,
                      border:
                        payoutRail === "ethereum-usdc"
                          ? "2px solid var(--ftd-accent)"
                          : "1px solid var(--ftd-border-light)",
                      background: payoutRail === "ethereum-usdc" ? "#FFFDF7" : "#FFFFFF",
                      cursor: "pointer",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <strong style={{ color: "var(--ftd-heading-light)", fontSize: "0.94rem" }}>
                        USDC on Ethereum (ERC-20)
                      </strong>
                      <span className="ftd-badge" style={{ fontSize: "0.7rem" }}>
                        0x Wallet
                      </span>
                    </div>
                    <div style={{ fontSize: "0.78rem", color: "var(--ftd-text-light-muted)", marginTop: "0.25em" }}>
                      Stored in canonical Solana USDC pool · routed to your Ethereum 0x wallet
                    </div>
                  </button>
                </div>

                <label style={{ display: "block", fontWeight: 600, fontSize: "0.86rem", marginBottom: "0.35em" }}>
                  {payoutRail === "solana-usdc"
                    ? "Solana USDC Payout Address (Optional — Auto-Filled When Signed In)"
                    : "Ethereum USDC (0x) Payout Address (Optional — Auto-Filled When Signed In)"}
                </label>
                <div className="ftd-row">
                  <input
                    className="ftd-input"
                    value={payoutWallet}
                    onChange={(e) => setPayoutWallet(e.target.value)}
                    placeholder={
                      payoutRail === "solana-usdc"
                        ? props.solanaWallet || "Paste Solana wallet address (e.g. Phantom) or sign in above"
                        : props.evmWallet || "Paste Ethereum 0x address (e.g. MetaMask) or sign in above"
                    }
                    style={{ flex: 1, minWidth: 220 }}
                  />
                  {payoutRail === "solana-usdc" ? (
                    <button
                      type="button"
                      className="ftd-btn ftd-btn-outline ftd-btn-sm"
                      onClick={async () => {
                        await props.onConnectWallet();
                      }}
                    >
                      {props.solanaWallet ? "SOL Wallet Ready ✓" : "Connect Phantom"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="ftd-btn ftd-btn-outline ftd-btn-sm"
                      onClick={async () => {
                        await props.onConnectEvmWallet();
                      }}
                    >
                      {props.evmWallet ? "ETH Wallet Ready ✓" : "Connect MetaMask"}
                    </button>
                  )}
                </div>
              </div>

              <div style={{ marginBottom: "1.35em" }}>
                <label style={{ display: "block", fontWeight: 600, fontSize: "0.9rem", marginBottom: "0.35em" }}>
                  Ad Network Pool (Data Union)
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
                <div style={{ fontSize: "0.8rem", color: "var(--ftd-text-light-muted)", marginTop: "0.3em" }}>
                  Advertisers on{" "}
                  <a href="https://panoramaprotocol.com" target="_blank" rel="noreferrer" style={{ color: "var(--ftd-accent)" }}>
                    Panorama Protocol
                  </a>{" "}
                  bid on anonymous behavioral cohorts from this pool and pay 95% straight to enrolled websites.
                </div>
              </div>

              <button type="submit" disabled={busy} className="ftd-btn ftd-btn-primary">
                {busy ? "Setting Up Your Website..." : "Continue — Get My Verification Record →"}
              </button>
            </form>
          </div>
        )}

        {/* ==================== STEP 2: VERIFY DOMAIN OWNERSHIP ==================== */}
        {step === 2 && domainRecord && (
          <div className="ftd-card-box">
            <div className="ftd-row ftd-between" style={{ marginBottom: "0.4em" }}>
              <span className="ftd-badge live">Website Enrolled ✓</span>
              <button
                type="button"
                className="ftd-btn ftd-btn-outline ftd-btn-sm"
                onClick={() => setStep(1)}
              >
                ← Edit Website Details
              </button>
            </div>
            <h2 style={{ fontSize: "1.45em", color: "var(--ftd-heading-light)", marginBottom: "0.35em" }}>
              Step 2: Confirm You Own <code>{domainRecord.domain}</code>
            </h2>
            <p style={{ fontSize: "0.94rem", color: "var(--ftd-text-light-muted)" }}>
              This quick one-time check proves nobody else can send fake traffic under your store&apos;s
              name. Log in to your domain provider (<strong>GoDaddy</strong>,{" "}
              <strong>Cloudflare</strong>, <strong>Namecheap</strong>, or{" "}
              <strong>Shopify Domains</strong>), open <strong>DNS Settings</strong>, and add this
              one record:
            </p>

            <div className="ftd-sub-box" style={{ background: "#FFFFFF", margin: "1.1em 0" }}>
              <div style={{ overflowX: "auto" }}>
                <table className="ftd-table" style={{ marginBottom: 0 }}>
                  <thead>
                    <tr>
                      <th>Record Type</th>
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
              <p style={{ fontSize: "0.8rem", color: "var(--ftd-text-light-muted)", margin: "0.85em 0 0" }}>
                Tip: If your DNS provider requires the full host name, use{" "}
                <code>{domainRecord.txtHost}</code> (or paste the TXT value on your root domain{" "}
                <code>@</code> — both work automatically). DNS usually updates in 1–3 minutes.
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
                  ? "Checking DNS..."
                  : domainRecord.verified
                  ? "✓ Verified! Continue to Step 3 →"
                  : "I Added It — Verify My Website"}
              </button>
              <button
                type="button"
                className="ftd-btn ftd-btn-outline"
                onClick={() => {
                  setStep(3);
                  window.scrollTo({ top: 0, behavior: "smooth" });
                }}
              >
                Preview My Code Snippet First →
              </button>
            </div>
          </div>
        )}

        {/* ==================== STEP 3: PASTE ONE TAG INTO YOUR STORE ==================== */}
        {step === 3 && (
          <div className="ftd-card-box">
            <div className="ftd-row ftd-between" style={{ marginBottom: "0.4em" }}>
              <span className={`ftd-badge ${domainRecord?.verified ? "live" : ""}`}>
                {domainRecord?.verified
                  ? `✓ ${domainRecord.domain} Verified & Authorized`
                  : `Final Step · Remember to Finish DNS Verification in Step 2`}
              </span>
              <button
                type="button"
                className="ftd-btn ftd-btn-outline ftd-btn-sm"
                onClick={() => setStep(2)}
              >
                ← Back to DNS Check
              </button>
            </div>

            <h2 style={{ fontSize: "1.45em", color: "var(--ftd-heading-light)", marginBottom: "0.35em" }}>
              Step 3: Paste One Tag Into Your Store
            </h2>
            <p style={{ fontSize: "0.94rem", color: "var(--ftd-text-light-muted)" }}>
              Pick your store platform below for exact copy-paste instructions — takes under 2
              minutes and requires zero coding.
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
                <ol style={{ margin: 0, paddingLeft: "1.25em", fontSize: "0.92rem" }}>
                  <li style={{ marginBottom: "0.35em" }}>
                    In your Shopify Admin, go to <strong>Online Store → Themes</strong>.
                  </li>
                  <li style={{ marginBottom: "0.35em" }}>
                    Click the <strong>⋯</strong> menu next to your live theme and choose{" "}
                    <strong>Edit code</strong>.
                  </li>
                  <li style={{ marginBottom: "0.35em" }}>
                    Open <code>layout/theme.liquid</code>, paste the snippet below right before{" "}
                    <code>&lt;/head&gt;</code>, and click <strong>Save</strong>.
                  </li>
                </ol>
              )}
              {platform === "wordpress" && (
                <ol style={{ margin: 0, paddingLeft: "1.25em", fontSize: "0.92rem" }}>
                  <li style={{ marginBottom: "0.35em" }}>
                    In WordPress Admin, open <strong>WPCode</strong> (or any free Header Scripts
                    plugin).
                  </li>
                  <li style={{ marginBottom: "0.35em" }}>
                    Go to <strong>Code Snippets → Header &amp; Footer</strong>.
                  </li>
                  <li style={{ marginBottom: "0.35em" }}>
                    Paste the snippet below into the <strong>Header</strong> box and click{" "}
                    <strong>Save Changes</strong>.
                  </li>
                </ol>
              )}
              {platform === "custom" && (
                <ol style={{ margin: 0, paddingLeft: "1.25em", fontSize: "0.92rem" }}>
                  <li style={{ marginBottom: "0.35em" }}>
                    Open your site&apos;s global <strong>Header / Custom Code</strong> settings (or
                    your HTML template).
                  </li>
                  <li style={{ marginBottom: "0.35em" }}>
                    Paste the snippet below anywhere inside your <code>&lt;head&gt;</code> section
                    and publish your site.
                  </li>
                </ol>
              )}
            </div>

            {/* Code Snippet Box */}
            <div style={{ marginBottom: "1.1em" }}>
              <div className="ftd-row ftd-between" style={{ marginBottom: "0.4em" }}>
                <strong style={{ fontSize: "0.9rem" }}>Your Ready-to-Paste Website Tag</strong>
                <button
                  type="button"
                  className="ftd-btn ftd-btn-primary ftd-btn-sm"
                  onClick={() => props.copyText("website code snippet", snippetCode)}
                >
                  Copy Code Snippet
                </button>
              </div>
              <pre className="ftd-code" style={{ marginTop: 0 }}>{snippetCode}</pre>
            </div>

            {/* Plain-English Privacy Promise */}
            <div
              style={{
                background: "#2B4150",
                color: "#FFFFFF",
                borderRadius: 6,
                padding: "1em 1.2em",
                marginBottom: "1.2em",
                fontSize: "0.9rem",
              }}
            >
              <strong style={{ color: "#92BAD3", display: "block", marginBottom: "0.4em" }}>
                Built-In Customer Privacy Guarantee
              </strong>
              <div>✓ Passwords, credit cards, CVVs &amp; checkout details are shredded inside the browser — never transmitted.</div>
              <div>✓ Customer emails &amp; names stay encrypted inside your store&apos;s private vault — invisible to advertisers.</div>
              <div>✓ Only anonymous shopping &amp; browsing behavior streams to Panorama Protocol advertisers.</div>
            </div>

            {/* 1-Click Live Connection Test */}
            <div className="ftd-btn-group">
              <button
                type="button"
                disabled={busy}
                className="ftd-btn ftd-btn-primary"
                onClick={handleTestConnection}
              >
                {busy
                  ? "Testing Live Stream..."
                  : testSent
                  ? "✓ Connection Live! Send Another Test"
                  : "Send 1-Click Test Event"}
              </button>
              <a
                className="ftd-btn ftd-btn-outline"
                href="https://panoramaprotocol.com"
                target="_blank"
                rel="noreferrer"
              >
                Explore Panorama Protocol Ads →
              </a>
            </div>
            {testSent && (
              <div
                style={{
                  marginTop: "0.85em",
                  padding: "0.75em 1em",
                  borderRadius: 6,
                  background: "rgba(22, 163, 74, 0.12)",
                  color: "#166534",
                  fontWeight: 600,
                  fontSize: "0.9rem",
                }}
              >
                ✓ Test behavioral event received and saved live! Once you paste the tag into your
                store, your traffic will stream automatically.
              </div>
            )}
          </div>
        )}

        {/* Footer link for engineers */}
        <div
          style={{
            marginTop: "1.4em",
            textAlign: "center",
            fontSize: "0.88rem",
            color: "var(--ftd-text-light-muted)",
          }}
        >
          Integrating programmatically or self-hosting?{" "}
          <button
            type="button"
            onClick={props.onOpenDevelopers}
            style={{
              background: "none",
              border: 0,
              color: "var(--ftd-accent)",
              fontWeight: 600,
              cursor: "pointer",
              textDecoration: "underline",
              padding: 0,
              fontFamily: "inherit",
              fontSize: "inherit",
            }}
          >
            Open the Developer Hub, HTTP API &amp; Technical Sandbox →
          </button>
        </div>
      </div>
    </main>
  );
}
