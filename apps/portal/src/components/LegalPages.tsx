import React from "react";
import { SOLANA_MAINNET_PROGRAMS } from "../lib/constants";

export type LegalTopic = "privacy" | "terms" | "cookies" | "security";

interface LegalPagesProps {
  topic: LegalTopic;
  onSelectTopic: (t: LegalTopic) => void;
  githubUrl: string;
}

const LEGAL_TABS: Array<{ id: LegalTopic; label: string }> = [
  { id: "privacy", label: "Privacy Policy" },
  { id: "terms", label: "Terms of Service" },
  { id: "cookies", label: "Cookie & Data Notice" },
  { id: "security", label: "Security & Disclosure" },
];

export function LegalPages({ topic, onSelectTopic, githubUrl }: LegalPagesProps) {
  return (
    <main className="ftd-section ftd-section-light ftd-portal-panel">
      <div className="ftd-container" style={{ maxWidth: 880 }}>
        {/* Legal Sub-Tabs */}
        <div
          className="ftd-row"
          style={{
            marginBottom: "1.6em",
            borderBottom: "1px solid var(--ftd-border-light)",
            paddingBottom: "0.9em",
          }}
        >
          {LEGAL_TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`ftd-btn ftd-btn-sm ${
                topic === t.id ? "ftd-btn-primary" : "ftd-btn-outline"
              }`}
              onClick={() => onSelectTopic(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* ==================== 1. PRIVACY POLICY ==================== */}
        {topic === "privacy" && (
          <article className="ftd-card-box">
            <span className="ftd-badge live">EFFECTIVE DATE · NOVEMBER 2026</span>
            <h1 className="ftd-section-title" style={{ marginTop: "0.35em" }}>
              Privacy Policy
            </h1>
            <p style={{ color: "var(--ftd-text-light-muted)" }}>
              Fair Trade Data Foundation (&ldquo;FTDF&rdquo;, &ldquo;we&rdquo;, &ldquo;our&rdquo;)
              operates <strong>fairtradedata.org</strong> and maintains the open-source{" "}
              <strong>Fair Trade Data Protocol (FTDP)</strong>. Protecting personal privacy is the
              foundational engineering goal of this protocol.
            </p>

            <h3>1. Information We Do NOT Collect or Share</h3>
            <ul style={{ paddingLeft: "1.25em" }}>
              <li>
                <strong>No Sensitive Credentials or Payment Data:</strong> The FTDP browser snippet (
                <code>ftdp-snippet.js</code>) hard-blocks passwords, payment card numbers, CVVs,
                SSNs, file inputs, and authentication/session/JWT cookies inside the visitor&apos;s
                browser before any network request is sent.
              </li>
              <li>
                <strong>No Sale of Raw PII:</strong> Personally identifiable information (PII) such
                as names, email addresses, phone numbers, or physical addresses is never sold,
                rented, or exposed to advertisers (including Panorama Protocol buyers) or external
                Data Union participants.
              </li>
              <li>
                <strong>No Third-Party Ad Trackers on fairtradedata.org:</strong> This website does
                not load third-party cross-site advertising pixels or sell visitor profiles.
              </li>
            </ul>

            <h3>2. How FTDP Segregates Data for Participating Websites</h3>
            <p>
              When a B2B website or store operator integrates FTDP, our reference node (
              <code>ftdp-node</code>) backed by self-hosted Apache-2.0/MIT Source Network{" "}
              <code>defradb.rs</code> enforces strict cryptographic separation:
            </p>
            <ul style={{ paddingLeft: "1.25em" }}>
              <li>
                <strong>Anonymized Behavioral Layer (<code>FtdpAnonRecord</code>):</strong>{" "}
                Pseudonymous, consented behavioral signals (such as topic affinity, page views,
                scroll depth, and product category interest) anchored to a salted hash (
                <code>uidHash</code>) and an Opt-In Consent Merkle Tree.
              </li>
              <li>
                <strong>Encrypted Local-Only PII Vault (<code>FtdpPiiVault</code>):</strong> Any
                optional contact field retained by a website operator is encrypted with per-website
                AES-256-GCM envelope encryption, isolated inside the operator&apos;s local vault,
                and hard-blocked from peer-to-peer replication and advertiser queries.
              </li>
            </ul>

            <h3>3. Information Provided During B2B Website Onboarding</h3>
            <p>
              When a business operator signs up at <code>fairtradedata.org/#onboard</code> using
              email, Google, an embedded Solana/Ethereum wallet, or an external wallet
              (Phantom / MetaMask), we store only the account and business metadata needed to
              operate the integration: your account user identifier, optional contact email,
              website/store name, domain name, DNS TXT verification status, selected Data Union ID,
              chosen USDC payout rail (<code>solana-usdc</code> or <code>ethereum-usdc</code>), and
              public payout wallet address. Public blockchain addresses and on-chain USDC settlement
              transactions are inherently public on Solana and Ethereum.
            </p>

            <h3>4. Consent Controls, GDPR &amp; CCPA / CPRA Rights</h3>
            <p>
              End visitors and data subjects retain full control over their consent bitmask.
              Revoking a consent flag immediately updates the Opt-In Consent Merkle Root so future
              queries exclude those records. Depending on your jurisdiction (including EEA/UK GDPR
              and California CCPA/CPRA), you may request access, correction, export, or deletion of
              personal data held by a participating website directly through that website operator
              or by opening a privacy request via our open-source repository.
            </p>

            <h3>5. Living History App Browser Extension (Chrome, Brave &amp; Firefox)</h3>
            <p>
              The optional open-source <strong>Living History App</strong> browser extension uses a
              local-first, zero-PII design:
            </p>
            <ul style={{ paddingLeft: "1.25em" }}>
              <li>
                <strong>Local-First Storage:</strong> Clean browsing sessions (page titles,
                query-stripped URLs, dwell time, and coarse engagement milestones such as scroll
                depth or video watch progress) are stored locally on your device via{" "}
                <code>storage.local</code>. You can export or permanently clear all local sessions
                anytime in Settings.
              </li>
              <li>
                <strong>Automatic Privacy Shield &amp; Zero Keystrokes:</strong> Banking, medical,
                email, login/SSO/auth pages, checkout/payment pages, password managers, crypto
                wallets, government domains, Private/Incognito windows, and user-ignored domains are
                blocked locally. The extension never binds keyboard/input listeners and never reads
                values typed into forms, passwords, search inputs, or textareas.
              </li>
              <li>
                <strong>Optional Anonymous Topic Rollups (<code>piiFields: 0</code>):</strong> Only
                if one or more Data Unions are checked in Settings does the extension send 15-minute
                rolled-up anonymous topic counts with zero raw URLs and zero personal identifiers.
                Unchecking all Data Unions switches to 100% local-only mode.
              </li>
              <li>
                <strong>Ephemeral AI Chat &amp; Optional Encrypted Sync:</strong> Questions asked in
                the built-in Ask AI tab send only locally matched session summaries ephemerally to
                generate a reply and are never stored on servers. Cross-device cloud backup is
                disabled by default and enabled only if you explicitly paste a personal Sync Key
                (AES-256-GCM encrypted).
              </li>
            </ul>

            <h3>6. Contact &amp; Governance</h3>
            <p style={{ marginBottom: 0 }}>
              Questions or privacy requests regarding <strong>fairtradedata.org</strong> can be
              submitted through the Fair Trade Data Protocol repository at{" "}
              <a href={githubUrl} target="_blank" rel="noreferrer" style={{ color: "var(--ftd-accent)" }}>
                {githubUrl}
              </a>
              .
            </p>
          </article>
        )}

        {/* ==================== 2. TERMS OF SERVICE ==================== */}
        {topic === "terms" && (
          <article className="ftd-card-box">
            <span className="ftd-badge">EFFECTIVE DATE · NOVEMBER 2026</span>
            <h1 className="ftd-section-title" style={{ marginTop: "0.35em" }}>
              Terms of Service
            </h1>
            <p style={{ color: "var(--ftd-text-light-muted)" }}>
              By accessing <strong>fairtradedata.org</strong>, using our hosted onboarding tools, or
              interacting with Fair Trade Data Protocol (&ldquo;FTDP&rdquo;) software and Solana
              smart contracts, you agree to these Terms of Service.
            </p>

            <h3>1. Open-Source Software &amp; Permissionless Protocol</h3>
            <p>
              FTDP smart contracts, SDKs, browser snippets, and reference nodes are published as
              free, open-source software under the <strong>MIT</strong> and{" "}
              <strong>Apache-2.0</strong> licenses. Anyone may independently self-host nodes or
              interact directly with the deployed Solana Mainnet-Beta programs without permission
              from Fair Trade Data Foundation.
            </p>

            <h3>2. B2B Website Operator Responsibilities</h3>
            <ul style={{ paddingLeft: "1.25em" }}>
              <li>
                <strong>Domain Ownership:</strong> You represent that you are authorized to control
                any domain you verify via DNS TXT (<code>_ftdp-verify</code>) and embed the FTDP
                snippet on.
              </li>
              <li>
                <strong>Lawful Consent &amp; Disclosures:</strong> Website operators are responsible
                for presenting accurate privacy disclosures and honoring visitor consent preferences
                required by applicable laws (such as GDPR, ePrivacy, and CCPA/CPRA) in their
                jurisdictions.
              </li>
              <li>
                <strong>No Malicious Traffic or Spam:</strong> You agree not to submit fraudulent,
                bot-generated, or spoofed behavioral traffic into Data Unions to manipulate share
                metering.
              </li>
            </ul>

            <h3>3. Non-Custodial Smart Contracts, Embedded Wallets &amp; No Financial Advice</h3>
            <p>
              FTDP Data Union MultiSplitter programs on Solana Mainnet-Beta are non-custodial.
              Whether you use an embedded wallet (Solana or Ethereum) or connect an external
              wallet such as Phantom or MetaMask, you are solely responsible for securing access to
              your account and private keys. Nothing on <strong>fairtradedata.org</strong>{" "}
              constitutes investment, legal, or tax advice, nor a guarantee of ad-campaign volume or
              USDC payout amounts.
            </p>

            <h3>4. Disclaimer of Warranties &amp; Limitation of Liability</h3>
            <p style={{ marginBottom: 0 }}>
              The website, hosted reference node, SDKs, and smart contracts are provided{" "}
              <strong>&ldquo;AS IS&rdquo;</strong> and <strong>&ldquo;AS AVAILABLE&rdquo;</strong>{" "}
              without warranties of any kind, express or implied. To the fullest extent permitted by
              law, Fair Trade Data Foundation and its contributors shall not be liable for any
              indirect, incidental, special, consequential, or smart-contract losses arising from
              your use of the protocol.
            </p>
          </article>
        )}

        {/* ==================== 3. COOKIE & DATA NOTICE ==================== */}
        {topic === "cookies" && (
          <article className="ftd-card-box">
            <span className="ftd-badge">TRANSPARENCY NOTICE</span>
            <h1 className="ftd-section-title" style={{ marginTop: "0.35em" }}>
              Cookie &amp; Behavioral Data Notice
            </h1>

            <h3>1. Cookies on fairtradedata.org</h3>
            <p>
              <strong>fairtradedata.org</strong> does not use third-party advertising cookies,
              cross-site retargeting pixels, or behavioral tracking scripts. Strictly functional
              browser state (such as your connected wallet session or active onboarding wizard step)
              remains local to your browser.
            </p>

            <h3>2. How <code>ftdp-snippet.js</code> Handles Cookies on Partner Websites</h3>
            <ul style={{ paddingLeft: "1.25em" }}>
              <li>
                <strong>Hard-Blocked Sensitive Cookies:</strong> Any cookie matching authentication,
                session, token, JWT, CSRF, or checkout patterns is automatically ignored and never
                transmitted.
              </li>
              <li>
                <strong>Explicit Allowlist Only:</strong> Partner websites may optionally allowlist
                non-sensitive preference cookies (such as <code>theme</code> or <code>locale</code>
                ). All other cookies are dropped by default.
              </li>
              <li>
                <strong>Consent-Gated Behavioral Signals:</strong> Behavioral signals (page views,
                scroll depth, topic clicks) are tagged with the visitor&apos;s consent bitmask and
                verified against the Opt-In Consent Merkle Tree before any Panorama Protocol
                advertiser query can reference anonymized cohorts.
              </li>
            </ul>
          </article>
        )}

        {/* ==================== 4. SECURITY & DISCLOSURE ==================== */}
        {topic === "security" && (
          <article className="ftd-card-box">
            <span className="ftd-badge solana">SECURITY &amp; RESPONSIBLE DISCLOSURE</span>
            <h1 className="ftd-section-title" style={{ marginTop: "0.35em" }}>
              Protocol Security &amp; Vulnerability Disclosure
            </h1>

            <h3>1. Verified Solana Mainnet-Beta Program IDs</h3>
            <div className="ftd-sub-box mono" style={{ fontSize: "0.82rem", marginBottom: "0.8em", wordBreak: "break-all" }}>
              <div>
                <strong>Admin USDC MultiSplitter Union (Anchor 0.30.1):</strong>{" "}
                <a href={SOLANA_MAINNET_PROGRAMS.adminUnion.solscanUrl} target="_blank" rel="noreferrer" style={{ color: "var(--ftd-accent)" }}>
                  {SOLANA_MAINNET_PROGRAMS.adminUnion.programId}
                </a>
              </div>
              <div style={{ marginTop: "0.4em" }}>
                <strong>Solana USDC Transfer-Hook Union (Anchor 0.32.1 + IDL):</strong>{" "}
                <a href={SOLANA_MAINNET_PROGRAMS.splUnion.solscanUrl} target="_blank" rel="noreferrer" style={{ color: "var(--ftd-accent)" }}>
                  {SOLANA_MAINNET_PROGRAMS.splUnion.programId}
                </a>
              </div>
            </div>

            <h3>2. Audited Hardening &amp; Public Audit Brief</h3>
            <p>
              Both Solana USDC programs use checked <code>u128</code> fixed-point RPS precision (
              <code>1e18</code>), strict program-owner verification, multi-ATA transfer-hook
              protection, explicit PDA derivation checks, and rent-exempt reserve guards. Full
              invariants, audit remediation history, and Devnet E2E proofs are published openly
              in <code>docs/SECURITY-AUDIT-BRIEF.md</code>.
            </p>

            <h3>3. Reporting a Security Vulnerability</h3>
            <p style={{ marginBottom: 0 }}>
              If you discover a vulnerability in FTDP smart contracts, the browser snippet, or{" "}
              <code>ftdp-node</code>, please report it privately via{" "}
              <a
                href={`${githubUrl}/security/advisories/new`}
                target="_blank"
                rel="noreferrer"
                style={{ color: "var(--ftd-accent)", fontWeight: 600 }}
              >
                GitHub Private Security Advisories
              </a>{" "}
              rather than opening a public issue so we can coordinate a timely fix.
            </p>
          </article>
        )}
      </div>
    </main>
  );
}
