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
            <span className="ftd-badge live">EFFECTIVE DATE · DECEMBER 2026</span>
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
                and hard-blocked from peer-to-peer replication (including federated replicas) and
                advertiser queries. Callers may also supply an optional client-wrapped vault key (
                <code>x-ftdp-user-vault-key</code> / <code>v1-client:</code>) so not even the node
                operator can decrypt the stored vault entry.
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

            <h3>4. Consent Controls, Escape Hatch, GDPR &amp; CCPA / CPRA Rights</h3>
            <p>
              End visitors and data subjects retain full control over their consent bitmask.
              Revoking a consent flag immediately updates the Opt-In Consent Merkle Root so future
              queries exclude those records. In addition, anyone can use the permissionless{" "}
              <strong>Solana L1 Force-Revoke Escape Hatch</strong> to publish a signed opt-out note
              directly on Solana even if a server ignores a request — participating nodes watch
              Solana automatically and exclude revoked consent hashes from future epoch proofs.
              Depending on your jurisdiction (including EEA/UK GDPR and California CCPA/CPRA), you
              may request access, correction, export, or deletion of personal data held by a
              participating website directly through that website operator or by opening a privacy
              request via our open-source repository.
            </p>

            <h3>5. Living History App Browser Extension (Chrome, Brave &amp; Firefox)</h3>
            <p>
              The optional open-source <strong>Living History App</strong> browser extension (v3.3.0)
              uses a local-first, zero-PII design with zero wallet or account setup required, and
              includes an in-browser BLS12-381 Groth16 zero-PII proof verifier (using a hardcoded
              verifying key &amp; RISC Zero imageId) plus read-only Solana Mainnet-Beta multi-RPC
              cross-checks (<code>api.mainnet-beta.solana.com</code> and{" "}
              <code>solana-mainnet.g.alchemy.com</code>; zero user browsing data is ever sent to
              Solana RPCs):
            </p>
            <ul style={{ paddingLeft: "1.25em" }}>
              <li>
                <strong>Local-First Storage &amp; Default Settings:</strong> Clean browsing sessions
                (page titles, query-stripped URLs, dwell time, and coarse engagement milestones such
                as scroll depth or video watch progress) are stored locally on your device via{" "}
                <code>storage.local</code>. Upon installation, the extension initializes a random,
                pseudonymous browser identifier (<code>node_&lt;hex&gt;</code>, not linked to your
                name, email, or wallet) with Light Node verification and default Data Union
                checkboxes enabled; you can uncheck all Data Unions anytime in Settings for 100%
                local-only mode, toggle the Master Switch OFF, or export/delete all local sessions.
              </li>
              <li>
                <strong>Automatic Privacy Shield &amp; Zero Keystrokes:</strong> Banking, medical,
                email, login/SSO/auth pages, checkout/payment pages, password managers, crypto
                wallets, government domains, intranet/private IP hosts, Private/Incognito windows,
                and user-ignored domains are blocked locally (including SPA route transitions). The
                extension never binds keyboard/input listeners and never reads values typed into
                forms, passwords, search inputs, or textareas.
              </li>
              <li>
                <strong>Optional Anonymous Topic Rollups (<code>piiFields: 0</code>):</strong> Only
                while one or more Data Unions are checked in Settings does the extension send
                15-minute rolled-up anonymous topic counts (and Light Node integrity attestations)
                with zero raw URLs and zero personal identifiers. All Data Union USDC licensing
                revenue goes strictly to verified B2B websites &amp; publishers (96.5% Websites /
                3.5% Foundation) — there are no individual consumer payouts.
              </li>
              <li>
                <strong>Ephemeral Ask AI Chat &amp; Optional Encrypted Cloud Sync:</strong> When you
                explicitly submit a question in the built-in Ask AI tab, the extension sends only
                your locally matched session context ephemerally — specifically{" "}
                <code>titleClean</code>, <code>cleanUrl</code> (query/hash stripped),{" "}
                <code>dwellSeconds</code>, optional user <code>note</code>, and up to 6 recent chat{" "}
                <code>history</code> turns — to our hosted LLM endpoint to generate a reply, which
                is never stored on FTDP servers. Cross-device cloud backup is disabled by default
                and enabled only if you explicitly paste a personal Sync Key (AES-256-GCM encrypted).
              </li>
              <li>
                <strong>Public Proof Links, Custom Federated Node &amp; Escape Hatch:</strong>{" "}
                Settings displays clickable links to public zero-PII epoch proofs on{" "}
                <code>arweave.net</code> and <code>solscan.io</code>, lets you optionally connect to
                any independent community <code>ftdp-node</code> URL (requesting permission only
                when you enter a custom host via <code>optional_host_permissions</code>), and
                includes a 1-click Solana Force-Revoke Escape Hatch. Raw browsing history and
                personal identifiers are <strong>never</strong> uploaded to Arweave or Solana.
              </li>
            </ul>

            <h3>6. Infrastructure &amp; Third-Party Sub-Processors</h3>
            <p>
              Operating <strong>fairtradedata.org</strong> and the hosted reference node relies on a
              minimal set of technical infrastructure providers:
            </p>
            <ul style={{ paddingLeft: "1.25em" }}>
              <li>
                <strong>Privy (<code>privy.io</code>):</strong> Optional B2B publisher login (email,
                Google, or embedded Solana/Ethereum wallets) when you choose to sign into the
                Dashboard.
              </li>
              <li>
                <strong>Google Fonts:</strong> Serves typography stylesheets for{" "}
                <code>fairtradedata.org</code>.
              </li>
              <li>
                <strong>Hosted LLM Provider (Google Gemini / Vertex AI):</strong> Ephemerally
                processes chat prompts for Data Union Chat, Talk to Your Data, and Living History Ask
                AI without storing user browsing history on FTDP servers.
              </li>
              <li>
                <strong>Vercel, Railway &amp; Solana RPC:</strong> Web hosting, reference API node
                compute, and public on-chain USDC balance / settlement queries.
              </li>
              <li>
                <strong>Arweave / ArDrive Turbo:</strong> Permanently archives strictly public,
                zero-PII epoch proof receipts and hashed consent revocation roots (
                <code>piiFields: 0</code>). Raw browsing events, URLs, and personal data are never
                uploaded to Arweave.
              </li>
            </ul>

            <h3>7. Contact &amp; Governance</h3>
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

            <h3>2. How <code>ftdp-snippet.js v1.4.0</code> Handles Cookies &amp; Cookie Bridge on Partner Websites</h3>
            <ul style={{ paddingLeft: "1.25em" }}>
              <li>
                <strong>Hard-Blocked Sensitive Cookies:</strong> Any cookie matching authentication,
                session, token, JWT, CSRF, API key, or checkout patterns is automatically ignored and
                never transmitted.
              </li>
              <li>
                <strong>Optional First-Party Cookie Bridge (One-Way Hashed):</strong> When a partner
                website enables the v1.4.0 Cookie Bridge, existing first-party analytics cookies
                (such as <code>_ga</code>, <code>_gid</code>, or Mixpanel anonymous IDs) and prior
                UTM campaign tags are one-way SHA-256 hashed inside the visitor&apos;s browser to
                preserve anonymous returning-reader continuity and channel attribution with{" "}
                <code>piiFields: 0</code>. Raw cookie values are never sent over the network.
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

            <h3>2. Audited Hardening, ZK-Validium Proofs &amp; Public Audit Brief</h3>
            <p>
              Both Solana USDC programs use checked <code>u128</code> fixed-point RPS precision (
              <code>1e18</code>), strict program-owner verification, multi-ATA transfer-hook
              protection, explicit PDA derivation checks, and rent-exempt reserve guards. Epoch
              proofs are dual-anchored as permanent zero-PII Arweave receipts stamped inside Solana
              Mainnet-Beta SPL Memo v2 transactions (with optional zero-knowledge-to-operator{" "}
              <code>v1-client:</code> PII vault encryption via <code>x-ftdp-user-vault-key</code>).
              Full invariants, audit remediation history, and Devnet E2E proofs are published openly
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
