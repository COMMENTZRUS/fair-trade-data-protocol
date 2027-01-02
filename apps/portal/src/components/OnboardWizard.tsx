import React, { useEffect, useRef, useState } from "react";
import { DataUnion, DomainRecord, UsdcPayoutRail } from "../lib/types";
import {
  isValidPayoutWallet,
  normalizeDomainInput,
  truncateAddress,
} from "../lib/format";
import { buildSnippetCode } from "../lib/snippet";
import { UsdcRailSelector } from "./UsdcRailSelector";
import { SnippetBlock } from "./SnippetBlock";
import { SiteOwnerGuideBar } from "./SiteOwnerGuideBar";

interface OnboardWizardProps {
  nodeUrl: string;
  solanaWallet: string;
  evmWallet: string;
  userEmail?: string;
  authenticated?: boolean;
  connectedSiteCount?: number;
  onSignIn: () => void;
  onConnectWallet: () => Promise<void>;
  onConnectEvmWallet: () => Promise<void>;
  unions: DataUnion[];
  onQuickOnboard: (params: {
    existingDeploymentId?: string;
    siteName: string;
    domain: string;
    payoutRail: UsdcPayoutRail;
    payoutWallet: string;
    unionId: string;
  }) => Promise<{
    deploymentId: string;
    domainRecord: DomainRecord;
    privateUnion?: { id: string; name: string };
  } | null>;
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

export function OnboardWizard(props: OnboardWizardProps) {
  const isSignedIn = Boolean(props.authenticated || props.solanaWallet || props.evmWallet);
  const prevSignedInRef = useRef(isSignedIn);

  const [step, setStep] = useState<1 | 2 | 3 | 4>(isSignedIn ? 2 : 1);
  const [siteName, setSiteName] = useState("");
  const [domain, setDomain] = useState("");
  const [formError, setFormError] = useState("");
  const [payoutRail, setPayoutRail] = useState<UsdcPayoutRail>("solana-usdc");
  const [payoutWallet, setPayoutWallet] = useState(props.solanaWallet || "");
  const [unionId, setUnionId] = useState(
    props.unions[0]?.id || "ftdp-panorama-behavioral-ad-union"
  );

  const [busy, setBusy] = useState(false);
  const [deploymentId, setDeploymentId] = useState("");
  const [domainRecord, setDomainRecord] = useState<DomainRecord | null>(null);
  const [createdPrivateUnion, setCreatedPrivateUnion] = useState<{ id: string; name: string } | null>(null);
  const [testSent, setTestSent] = useState(false);
  const [streamCount, setStreamCount] = useState(0);

  // Auto-advance Step 1 -> Step 2 when Privy / wallet sign-in completes
  useEffect(() => {
    if (!prevSignedInRef.current && isSignedIn && step === 1) {
      setStep(2);
    }
    prevSignedInRef.current = isSignedIn;
  }, [isSignedIn, step]);

  // Keep unionId valid when live unions finish loading
  useEffect(() => {
    if (props.unions.length > 0 && !props.unions.some((u) => u.id === unionId)) {
      setUnionId(props.unions[0].id);
    }
  }, [props.unions, unionId]);

  // Auto-fill matching payout wallet when user signs in or switches rail
  useEffect(() => {
    if (payoutRail === "solana-usdc" && props.solanaWallet) {
      setPayoutWallet((prev) => (!prev || prev.startsWith("0x") ? props.solanaWallet : prev));
    } else if (payoutRail === "ethereum-usdc" && props.evmWallet) {
      setPayoutWallet((prev) => (!prev || !prev.startsWith("0x") ? props.evmWallet : prev));
    }
  }, [payoutRail, props.solanaWallet, props.evmWallet]);

  const effectiveWallet =
    payoutWallet.trim() || (payoutRail === "solana-usdc" ? props.solanaWallet : props.evmWallet);

  const snippetCode = buildSnippetCode({
    nodeUrl: props.nodeUrl,
    deploymentId: deploymentId || "YOUR_DEPLOYMENT_ID",
    namespace: domainRecord?.domain || domain.trim() || "your-store.com",
    consentFlags: "11",
    payoutRail,
    payoutWallet: effectiveWallet,
    siteName: siteName.trim() || undefined,
  });

  const selectedUnion = props.unions.find((u) => u.id === unionId) || props.unions[0];

  async function handleGenerateDns(e: React.FormEvent) {
    e.preventDefault();
    if (!siteName.trim()) {
      setFormError("Please enter a website or store name.");
      return;
    }
    const cleanedDomain = normalizeDomainInput(domain, true);
    if (!cleanedDomain) {
      setFormError("Please enter a valid domain name (e.g. peakrunningsupply.com).");
      return;
    }
    if (!isValidPayoutWallet(payoutRail, effectiveWallet)) {
      setFormError(
        payoutRail === "ethereum-usdc"
          ? "Please enter a valid Ethereum 0x wallet address (or leave blank to add later)."
          : "Please enter a valid Solana Base58 wallet address (or leave blank to add later)."
      );
      return;
    }
    setFormError("");
    setBusy(true);
    try {
      const result = await props.onQuickOnboard({
        existingDeploymentId: deploymentId || undefined,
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
        if (result.privateUnion) setCreatedPrivateUnion(result.privateUnion);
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
    setFormError("");
    setDeploymentId("");
    setDomainRecord(null);
    setCreatedPrivateUnion(null);
    setTestSent(false);
    setStreamCount(0);
    setStep(2);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  const stepsMeta = [
    { n: 1 as const, title: "Sign Up", sub: "Email, Google, or wallet", done: isSignedIn },
    { n: 2 as const, title: "Add DNS Record", sub: "Verify your website domain", done: Boolean(domainRecord?.verified) },
    { n: 3 as const, title: "Get Code Snippet", sub: "1 copy-paste <script> tag", done: step > 3 },
    { n: 4 as const, title: "Stream to Union", sub: "Live data & USDC dashboard", done: testSent },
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
                <span className="ftd-dash-pill-dark gold">Free Compliance Suite Included (10k Records/Yr)</span>
                {Boolean(props.connectedSiteCount && props.connectedSiteCount > 0) && (
                  <span className="ftd-dash-pill-dark">
                    {props.connectedSiteCount} Website{props.connectedSiteCount === 1 ? "" : "s"} on Account
                  </span>
                )}
              </div>
              <h1 className="ftd-dash-hero-title" style={{ marginTop: "0.35em" }}>
                Sign Up, Verify DNS &amp; Activate Free Compliance Suite
              </h1>
              <p className="ftd-dash-hero-sub">
                Verifying your DNS TXT record and pasting this 1 snippet automatically enrolls your site
                in the <strong>Free Compliance Suite</strong> (first 20,000 opt-ins/month free, then $0.01/record,
                <code> /.well-known/ftdp-consent.json</code> manifest &amp; Open-Loop Suppression — zero card
                required) plus optional USDC Data Union streaming.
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
            const canJump = s.n === 1 || s.n === 2 || (s.n >= 3 && Boolean(deploymentId));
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
                    {s.title}
                  </div>
                  <div style={{ fontSize: "0.74rem", color: "var(--ftd-text-light-muted)", marginTop: "0.18em" }}>
                    {s.sub}
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        {/* ==================== STEP 1: SIGN UP ==================== */}
        {step === 1 && (
          <div className="ftd-viz-card">
            <span className="ftd-badge solana" style={{ marginBottom: "0.6em" }}>
              STEP 1 OF 4 · ACCOUNT &amp; USDC PAYOUT RAIL
            </span>
            <h2 style={{ fontSize: "1.5em", color: "var(--ftd-heading-light)", marginBottom: "0.35em" }}>
              Sign Up with Email, Google, or Wallet
            </h2>
            <p style={{ fontSize: "0.96rem", color: "var(--ftd-text-light-muted)", maxWidth: 720, marginBottom: "1.2em" }}>
              Signing up automatically creates your <strong>Solana USDC</strong> and{" "}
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
                  Continue with Email, Google, or Wallet →
                </button>
                <div style={{ fontSize: "0.82rem", color: "var(--ftd-text-light-muted)", marginTop: "0.8em" }}>
                  Takes 10 seconds · Free to start · Unlock your live analytics dashboard immediately
                </div>
                <div style={{ marginTop: "1em", display: "flex", justifyContent: "center", gap: "0.6em", flexWrap: "wrap" }}>
                  <button type="button" className="ftd-btn ftd-btn-outline ftd-btn-sm" onClick={props.onConnectWallet}>
                    Or Connect Phantom (Solana)
                  </button>
                  <button type="button" className="ftd-btn ftd-btn-outline ftd-btn-sm" onClick={props.onConnectEvmWallet}>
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
                  {props.solanaWallet && <div className="mono">Solana USDC Wallet: {props.solanaWallet}</div>}
                  {props.evmWallet && (
                    <div className="mono" style={{ marginTop: "0.2em" }}>
                      Ethereum USDC Wallet: {props.evmWallet}
                    </div>
                  )}
                </div>
              </div>
            )}

            <div style={{ marginBottom: "1.35em" }}>
              <label style={{ display: "block", fontWeight: 600, fontSize: "0.9rem", marginBottom: "0.5em" }}>
                Where Would You Like Your USDC Revenue Delivered?
              </label>
              <UsdcRailSelector
                value={payoutRail}
                currentWallet={payoutWallet}
                solanaWallet={props.solanaWallet}
                evmWallet={props.evmWallet}
                onChange={(nextRail, suggestedWallet) => {
                  setPayoutRail(nextRail);
                  setPayoutWallet(suggestedWallet ?? "");
                }}
              />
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
              <button type="button" className="ftd-btn ftd-btn-outline ftd-btn-sm" onClick={() => setStep(1)}>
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
                    onChange={(e) => {
                      setSiteName(e.target.value);
                      if (formError) setFormError("");
                    }}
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
                    onChange={(e) => {
                      setDomain(e.target.value);
                      if (formError) setFormError("");
                    }}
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
                    onChange={(e) => {
                      setPayoutWallet(e.target.value);
                      if (formError) setFormError("");
                    }}
                    placeholder={
                      payoutRail === "solana-usdc"
                        ? props.solanaWallet || "Auto-filled from your account or paste Solana address"
                        : props.evmWallet || "Auto-filled from your account or paste 0x address"
                    }
                    style={{ width: "100%" }}
                  />
                </div>
              </div>

              {formError && (
                <div className="ftd-alert-error" style={{ marginBottom: "1em" }}>
                  {formError}
                </div>
              )}

              <button type="submit" disabled={busy} className="ftd-btn ftd-btn-primary">
                {busy
                  ? "Saving & Generating DNS Record..."
                  : domainRecord
                  ? "Update Website & DNS Record"
                  : "Generate My DNS Verification Record →"}
              </button>
            </form>

            {domainRecord && (
              <div style={{ borderTop: "1px solid var(--ftd-border-light)", paddingTop: "1.25em" }}>
                <div className="ftd-row ftd-between" style={{ marginBottom: "0.6em" }}>
                  <strong style={{ color: "var(--ftd-heading-light)", fontSize: "1.02rem" }}>
                    Paste this 1 TXT record into GoDaddy, Cloudflare, Namecheap, or Shopify Domains (also activates Free Compliance Suite):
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

                <div className="ftd-sub-box" style={{ background: "#FAF7F0", marginBottom: "1.1em" }}>
                  <div style={{ fontSize: "0.84rem", fontWeight: 700, color: "var(--ftd-heading-light)", marginBottom: "0.4em" }}>
                    Alternative (60-second setup for WordPress / Shopify / Webflow): HTML Meta Tag
                  </div>
                  <div className="mono" style={{ fontSize: "0.78rem", wordBreak: "break-all", marginBottom: "0.5em" }}>
                    {`<meta name="ftdp-verify" content="${domainRecord.txtValue}">`}
                  </div>
                  <button
                    type="button"
                    className="ftd-btn ftd-btn-outline ftd-btn-sm"
                    onClick={() =>
                      props.copyText(
                        "HTML Meta Tag",
                        `<meta name="ftdp-verify" content="${domainRecord.txtValue}">`
                      )
                    }
                  >
                    Copy Meta Tag
                  </button>
                </div>

                {createdPrivateUnion && (
                  <div
                    className="ftd-sub-box"
                    style={{ background: "#ECFDF5", borderColor: "rgba(5, 150, 105, 0.3)", marginBottom: "1.1em" }}
                  >
                    <strong style={{ color: "#065F46", fontSize: "0.9rem" }}>
                      Private Data Union Ready (Included Free)
                    </strong>
                    <div style={{ fontSize: "0.84rem", color: "#064E3B", marginTop: 4 }}>
                      We automatically created <strong>{createdPrivateUnion.name}</strong> (<code>{createdPrivateUnion.id}</code>)
                      for this website — available on every plan, including the Free Community Tier.{" "}
                      <a href="/private-unions" style={{ color: "#047857", fontWeight: 600 }}>
                        Open Private Data Unions →
                      </a>
                    </div>
                  </div>
                )}

                <div className="ftd-btn-group">
                  <button
                    type="button"
                    disabled={busy}
                    className="ftd-btn ftd-btn-primary"
                    onClick={handleVerifyClick}
                  >
                    {busy
                      ? "Checking DNS / Meta Tag..."
                      : domainRecord.verified
                      ? "✓ Verified! Continue to Step 3: Code Snippet →"
                      : "I Added It — Verify Now (DNS or Meta)"}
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
              <button type="button" className="ftd-btn ftd-btn-outline ftd-btn-sm" onClick={() => setStep(2)}>
                ← Back to DNS Record
              </button>
            </div>

            <h2 style={{ fontSize: "1.45em", color: "var(--ftd-heading-light)", marginBottom: "0.35em" }}>
              Paste One Privacy-Safe Tag Into <code>{domainRecord?.domain || "Your Website"}</code>
            </h2>
            <p style={{ fontSize: "0.94rem", color: "var(--ftd-text-light-muted)" }}>
              Your snippet is pre-configured with your deployment ID,{" "}
              <strong>Pay-As-You-Go Compliance</strong> (first 20,000 opt-ins/month free, then $0.01/record,{" "}
              <code>jurisdiction: "AUTO"</code>), and{" "}
              <strong>{payoutRail === "solana-usdc" ? "Solana USDC" : "Ethereum USDC"}</strong>{" "}
              payout address. Passwords, credit cards, and auth cookies are hard-blocked inside the
              browser.
            </p>

            <SnippetBlock
              code={snippetCode}
              copyLabel="FTDP Website Snippet"
              title="Your Ready-to-Paste Snippet"
              showPlatformGuides
              detailedGuides
              onCopy={props.copyText}
            />

            <div className="ftd-btn-group" style={{ marginTop: "1.25em" }}>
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
              <button type="button" className="ftd-btn ftd-btn-outline ftd-btn-sm" onClick={() => setStep(3)}>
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
                <div
                  style={{
                    fontSize: "0.76rem",
                    color: domainRecord?.verified ? "#166534" : "var(--ftd-text-light-muted)",
                    marginTop: "0.2em",
                  }}
                >
                  {domainRecord?.verified ? "DNS Verified ✓" : "DNS Pending (verify anytime)"}
                </div>
              </div>
              <div className="ftd-sub-box" style={{ background: "#FFFFFF" }}>
                <div style={{ fontSize: "0.78rem", color: "var(--ftd-text-light-muted)" }}>USDC Payout Rail</div>
                <strong style={{ color: "var(--ftd-heading-light)", fontSize: "0.96rem" }}>
                  {payoutRail === "solana-usdc" ? "USDC on Solana" : "USDC on Ethereum"}
                </strong>
                <div className="mono" style={{ fontSize: "0.72rem", color: "var(--ftd-text-light-muted)", marginTop: "0.2em" }}>
                  {effectiveWallet ? truncateAddress(effectiveWallet, 8, 6) : "Add anytime"}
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
              <button type="button" className="ftd-btn ftd-btn-outline" onClick={handleResetForAnotherSite}>
                + Add Another Website
              </button>
              <button type="button" className="ftd-btn ftd-btn-outline" onClick={props.onOpenDevelopers}>
                Advanced API &amp; Developer Console
              </button>
            </div>
          </div>
        )}

        <div style={{ marginTop: "1.6rem" }}>
          <SiteOwnerGuideBar variant="inline" />
        </div>
      </div>
    </main>
  );
}
