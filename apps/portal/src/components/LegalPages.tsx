import React, { useState } from "react";
import { DEFAULT_NODE_URL, SOLANA_MAINNET_PROGRAMS } from "../lib/constants";

export type LegalTopic = "privacy" | "terms" | "cookies" | "security" | "dpa";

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
  { id: "dpa", label: "Enterprise DPA & Security Q&A" },
];

interface SecurityQaItem {
  id: string;
  domain: string;
  question: string;
  status: "Live" | "Pending" | "Planned" | "Template";
  answer: string;
}

const ENTERPRISE_SECURITY_QA: SecurityQaItem[] = [
  {
    id: "Q01",
    domain: "Encryption",
    question: "How is data encrypted in transit and at rest?",
    status: "Live",
    answer:
      "Hosted portal and API endpoints use HTTPS/TLS. Optional first-party PII stored in FtdpPiiVault or compliance-contact envelopes is encrypted at rest with per-(deploymentId, kmsKeyVersion) AES-256-GCM using deploymentId as AAD.",
  },
  {
    id: "Q02",
    domain: "PII Segregation",
    question: "Are behavioral analytics separated from personal data?",
    status: "Live",
    answer:
      "Yes. FtdpAnonRecord (consented pseudonymous behavioral signals) is physically separated from local-only FtdpPiiVault. FtdpPiiVault is hard-blocked from DefraDB P2P replication and all buyer queries; Data Union and warehouse outputs enforce piiFields: 0.",
  },
  {
    id: "Q03",
    domain: "Key Custody",
    question: "Can customers prevent the hosted node operator from decrypting vault entries?",
    status: "Live",
    answer:
      "Yes. Callers may supply client-wrapped vault keys (x-ftdp-user-vault-key / v1-client:) or use X25519 + HKDF-SHA256 + AES-256-GCM sealed envelopes (/v1/access/envelopes) for zero-operator custody.",
  },
  {
    id: "Q04",
    domain: "Zero-Knowledge Proofs",
    question: "What is the current trust setup for BLS12-381 Groth16 proofs?",
    status: "Pending",
    answer:
      "Live runtime currently defaults to deterministic-dev-default (soundness: \"dev-attestation-only\"). A 3+ party toxic-waste-free MPC ceremony runbook (docs/GROTH16-CEREMONY.md) and strict fail-closed flags (FTDP_ZK_STRICT_CEREMONY=true, FTDP_ZK_DISALLOW_DEV_DEFAULT=true) are built and pending live execution.",
  },
  {
    id: "Q05",
    domain: "Smart Contract Governance",
    question: "Who controls upgrade authority on Solana Mainnet-Beta programs?",
    status: "Pending",
    answer:
      `Both mainnet programs (${SOLANA_MAINNET_PROGRAMS.adminUnion.programId}, ${SOLANA_MAINNET_PROGRAMS.splUnion.programId}) currently use guarded-beta single-signer upgrade authority ${SOLANA_MAINNET_PROGRAMS.upgradeAuthority} (distinct from deployer ${SOLANA_MAINNET_PROGRAMS.deployer}). Squads v4 multisig handover is pending post-audit.`,
  },
  {
    id: "Q06",
    domain: "Security Audits",
    question: "Has FTDP undergone an independent third-party security audit?",
    status: "Pending",
    answer:
      "An internal line-by-line pre-audit review patched findings INT-01 through INT-05 (documented in docs/SECURITY-AUDIT-BRIEF.md). An independent external security firm audit (OtterSec, Neodyme, Zellic, Sec3, Halborn, or Cantina/Code4rena RFP) is pending.",
  },
  {
    id: "Q07",
    domain: "Certifications",
    question: "Do you hold SOC 2 Type II or ISO 27001 certification today?",
    status: "Planned",
    answer:
      "No. FTDP is in guarded beta and does not hold SOC 2 Type II or ISO 27001 certification today. SOC 2 Type II readiness is planned after external security audit completion and general availability.",
  },
  {
    id: "Q08",
    domain: "Storage & Backups",
    question: "Which database engines and backup controls does ftdp-node support?",
    status: "Live",
    answer:
      "node/src/storageBackend.ts supports sqlite (zero-RAM persistent mode), defradb (defradb.rs), postgres (PostgresStorageBackend), file, and memory. Specific encrypted backup RPO/RTO schedules depend on the hosting environment and must be confirmed per signed Order Form.",
  },
  {
    id: "Q09",
    domain: "Differential Privacy",
    question: "How do you prevent individual re-identification or differencing attacks?",
    status: "Live",
    answer:
      "Strict anti-reconstruction mode (auto-on in production) enforces k >= 20 with complementary suppression and residual-k region rollup, contribution clamping (<= 3 events/uidHash/epoch), frozen hourly UTC epochs, HMAC-seeded Discrete Gaussian (zCDP) noise, and a rolling 7-day budget capping queries at 6 distinct epochs (HTTP 429 thereafter).",
  },
  {
    id: "Q10",
    domain: "Revocation & Erasure",
    question: "How are GDPR Art. 17 erasure and consent revocations handled?",
    status: "Live",
    answer:
      "FTDP.recordRevocation() hashes identifiers locally in the browser (zero plaintext email transmitted), permanently deletes encrypted compliance-contact envelopes, and writes irreversible tombstones. Anyone can also broadcast a permissionless Solana L1 Force-Revoke SPL Memo v2 note (auto-ingested via optional Helius webhook).",
  },
  {
    id: "Q11",
    domain: "Deletion Certificates",
    question: "Can FTDP prove revocation propagated to downstream sub-processors?",
    status: "Live",
    answer:
      "Yes. GET /v1/compliance/revocations/:revocationProofHash/certificate returns a SHA-256-digested ftdp-deletion-certificate.v1 receipt with per-processor ack statuses, T+delta timestamps, groth16EpochId exclusion proof, and piiFields: 0.",
  },
  {
    id: "Q12",
    domain: "Sub-Processors",
    question: "Which third-party sub-processors operate the hosted service?",
    status: "Live",
    answer:
      "Railway (hosted node compute/storage), Vercel (portal hosting), Arweave / ArDrive Turbo (zero-PII public receipts), Solana RPCs (read-only verification & Memo anchoring), Privy (optional dashboard login), optional Stripe (card/invoice billing), optional Google Gemini / OpenAI-compatible LLM (ephemeral chat), and Google Fonts. Customer-declared CRM/ESP/SMS vendors (e.g., HubSpot, Klaviyo, Mailchimp, SendGrid, Twilio) are contracted directly by the Customer.",
  },
  {
    id: "Q13",
    domain: "Incident Response",
    question: "How are vulnerabilities reported and incidents contained?",
    status: "Template",
    answer:
      "Private vulnerability reports go through GitHub Private Security Advisories. Operators can engage the fail-closed kill switch (agentic_kill_switch_active, HTTP 503 on queries/exports). Contractual breach notice timelines (e.g., 72h GDPR Art. 33 target) are finalized in docs/ENTERPRISE-DPA.md [TO BE COMPLETED BY LEGAL COUNSEL].",
  },
  {
    id: "Q14",
    domain: "Authentication & Access",
    question: "How are APIs, dashboards, and agent queries authenticated?",
    status: "Live",
    answer:
      "Dashboard logins support Privy or Solana Ed25519 / EIP-191 wallet auth using single-use expiring nonces issuing 24h JWTs. Agent APIs enforce scoped keys (read:catalog, query:union, write:pricing, write:signals, manage:union, export:contacts), Ed25519 ftdp_cap_v1 delegation chains, and atomic x402 nonce/tx replay protection.",
  },
  {
    id: "Q15",
    domain: "Input & Browser Safety",
    question: "What client-side and server-side input guards are active?",
    status: "Live",
    answer:
      "ftdp-snippet.js hard-blocks passwords, payment cards, CVVs, SSNs, file inputs, and auth/session/JWT/CSRF cookies in-browser before transmission. Server routes enforce fail-closed zero-PII scrubbing (scanForRawPii), outbound SSRF guards, rate limits, and a 1 MiB payload cap.",
  },
  {
    id: "Q16",
    domain: "API Domain",
    question: "What is the canonical production API hostname?",
    status: "Pending",
    answer:
      `The hosted reference node is live today at ${DEFAULT_NODE_URL}. Transition to https://api.fairtradedata.org is pending Railway custom domain CNAME setup and VITE_FTDP_NODE_URL redeployment.`,
  },
  {
    id: "Q17",
    domain: "On-Chain Data",
    question: "Is any personal data or browsing history written to Solana or Arweave?",
    status: "Live",
    answer:
      "No. Raw browsing history, URLs, emails, and personal identifiers are never uploaded to Arweave or Solana. Only zero-PII epoch proof receipts (piiFields: 0) and hashed consent/revocation roots are anchored. Public payout wallet addresses and USDC transfers are inherently public.",
  },
  {
    id: "Q18",
    domain: "Data Broker Status",
    question: "How does FTDP differ from a third-party identity data broker?",
    status: "Template",
    answer:
      "FTDP provides consented first-party aggregate cohorts (FTDP_CONSENT_V1, k >= 20, Discrete Gaussian zCDP, piiFields: 0) with no raw emails/IPs/cookies/device IDs or row-level dossiers. See docs/WHY-FTDP-IS-NOT-A-DATA-BROKER.md. Not legal advice; verify state/regional registration thresholds with counsel.",
  },
  {
    id: "Q19",
    domain: "Billing & Custody",
    question: "Are FTDP smart contracts custodial or dependent on a utility token?",
    status: "Live",
    answer:
      "No. Solana MultiSplitter programs are non-custodial and settle 100% in USDC (96.5% Websites / 3.5% Foundation) with optional Stripe card/invoice billing. Zero utility tokens or staking are required (legacy EVM token contracts are opt-in reference only).",
  },
  {
    id: "Q20",
    domain: "Portability & Exit",
    question: "Can enterprises self-host or export data to exit cleanly?",
    status: "Live",
    answer:
      "Yes. All core contracts, SDKs, and ftdp-node are MIT / Apache-2.0 open source and self-hostable via Docker (SQLite, DefraDB, or Postgres). Zero-PII cohort feeds export natively via ftdp-warehouse-export.v1 (NDJSON/CSV/push) for Snowflake, BigQuery, and Databricks.",
  },
];

const STATUS_BADGE_STYLE: Record<SecurityQaItem["status"], React.CSSProperties> = {
  Live: {
    background: "#DCFCE7",
    color: "#166534",
    border: "1px solid #86EFAC",
  },
  Pending: {
    background: "#FEF3C7",
    color: "#92400E",
    border: "1px solid #FCD34D",
  },
  Planned: {
    background: "#E0F2FE",
    color: "#075985",
    border: "1px solid #7DD3FC",
  },
  Template: {
    background: "#F1F5F9",
    color: "#334155",
    border: "1px solid #CBD5E1",
  },
};

export function LegalPages({ topic, onSelectTopic, githubUrl }: LegalPagesProps) {
  const [copiedSummary, setCopiedSummary] = useState(false);

  const copySummaryText = () => {
    const summaryLines = [
      "FTDP Enterprise DPA & Security Q&A Summary (Guarded Beta)",
      `DPA Template: ${githubUrl}/blob/main/docs/ENTERPRISE-DPA.md`,
      `Not-a-Data-Broker Memo: ${githubUrl}/blob/main/docs/WHY-FTDP-IS-NOT-A-DATA-BROKER.md`,
      `30-Day Pilot Kit: ${githubUrl}/blob/main/docs/DESIGN-PARTNER-PILOT-KIT.md`,
      `Security Audit Brief: ${githubUrl}/blob/main/docs/SECURITY-AUDIT-BRIEF.md`,
      `Groth16 Ceremony Runbook: ${githubUrl}/blob/main/docs/GROTH16-CEREMONY.md`,
      "",
      ...ENTERPRISE_SECURITY_QA.map(
        (item) => `${item.id} [${item.status}] ${item.domain} — ${item.question}\n  ${item.answer}`
      ),
    ].join("\n");

    const markCopied = () => {
      setCopiedSummary(true);
      window.setTimeout(() => setCopiedSummary(false), 2500);
    };

    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      navigator.clipboard.writeText(summaryLines).then(markCopied).catch(() => {
        window.prompt("Copy the Enterprise Security Q&A summary:", summaryLines);
      });
    } else {
      window.prompt("Copy the Enterprise Security Q&A summary:", summaryLines);
    }
  };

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
                not load third-party cross-site advertising pixels, set tracking cookies, or sell
                visitor profiles. First-party page/click/scroll telemetry runs with{" "}
                <code>cookies: false</code> and Ad Personalization (bit <code>3</code>) off by
                default, and drops to <code>consentFlags: &quot;0&quot;</code> whenever Global
                Privacy Control (GPC) is enabled.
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
              <li>
                <strong>Compliance Proof-as-a-Service &amp; Smart Contact Lists (<code>v1.8.0</code>):</strong>{" "}
                Optional opt-in contacts captured via <code>FTDP.recordOptIn()</code> or{" "}
                <code>data-ftdp-compliance-list</code> forms embed versioned regional legal wording
                (<code>2026-04-v1</code>) and seal contact info in owner-only AES-256-GCM{" "}
                <code>compliance-contact</code> envelopes — never included in public Merkle trees,
                Groth16 proofs, Arweave receipts, or auditor endpoints.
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
              queries exclude those records. For Compliance Proof-as-a-Service lists,{" "}
              <code>FTDP.recordRevocation()</code> hashes your identifier locally in the browser
              (zero plaintext email is transmitted on opt-out), permanently deletes the encrypted{" "}
              <code>compliance-contact</code> envelope (GDPR Art. 17 erasure), and records an
              irreversible zero-PII tombstone so Smart Contact Lists and future audit epochs exclude
              you automatically. In addition, anyone can use the permissionless{" "}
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
              The optional open-source <strong>Living History App</strong> browser extension (v3.14.0, Desktop &amp; Firefox for Android 142+)
              uses a local-first, zero-PII design with zero wallet or account setup required, zero
              cross-site cookies or retargeting pixels (matching Ed25519-signed Quiet OfferBox items
              and coarse locale/timezone <code>regionCohorts</code> strictly on-device with no IP or
              GPS lookup), and includes an in-browser BLS12-381 Groth16 zero-PII proof verifier (using
              a hardcoded verifying key, RISC Zero imageId, and pinned Solana epoch-anchor signer)
              plus read-only Solana Mainnet-Beta multi-RPC cross-checks (<code>api.mainnet-beta.solana.com</code>{" "}
              and <code>api.tatum.io/v3/blockchain/node/solana-mainnet</code>; zero user browsing data is ever sent to
              Solana RPCs):
            </p>
            <ul style={{ paddingLeft: "1.25em" }}>
              <li>
                <strong>Local-First Storage &amp; Default Settings:</strong> Clean browsing sessions
                (page titles, query-stripped URLs, dwell time, and coarse engagement milestones such
                as scroll depth or video watch progress) are stored locally on your device via{" "}
                <code>storage.local</code>. Upon installation, the extension initializes a random,
                pseudonymous browser identifier (<code>node_&lt;hex&gt;</code>, not linked to your
                name, email, or wallet) with Light Node verification and all 4 default Data Union
                checkboxes enabled; unchecking all Data Unions stops anonymous trend sharing
                (local browsing history only), and toggling the separate ZK Light Node switch OFF
                also stops 10-minute public zero-PII proof checks. You can toggle the Master Switch
                OFF or export/delete all local sessions anytime.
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
                15-minute rolled-up anonymous topic counts (strictly to the official FTDP node) with
                zero raw URLs and zero personal identifiers. All Data Union USDC licensing revenue
                goes strictly to verified B2B websites &amp; publishers (96.5% Websites / 3.5%
                Foundation) — there are no individual consumer payouts.
              </li>
              <li>
                <strong>Ephemeral Ask AI Chat &amp; Optional Encrypted Cloud Sync:</strong> When you
                explicitly submit a question in the built-in Ask AI tab, the extension sends your
                question, focused scope label, anonymous <code>nodeId</code>, up to 6 recent chat{" "}
                <code>history</code> turns, and the top 3–8 locally matched session summaries (each
                containing <code>sessionId</code>, timestamps, clean hosts/paths/query-stripped{" "}
                <code>cleanUrl</code>, <code>titleClean</code>, <code>topics</code>,{" "}
                <code>intentChannel</code>/<code>intentStage</code>, <code>dwellSeconds</code>,{" "}
                <code>summary</code>, and optional user <code>note</code>) ephemerally to the
                official FTDP node&apos;s LLM endpoint. Ask AI replies are never stored on FTDP
                servers. Optionally, in Settings, you may connect your own OpenRouter account via
                client-side OAuth PKCE (requesting on-demand host permission only for{" "}
                <code>openrouter.ai</code>); your resulting OAuth token stays strictly on your
                device in <code>storage.local</code> and is never sent to FTDP servers. When you
                select an OpenRouter OAuth model, locally scrubbed browsing session context is sent
                directly from your browser to <code>openrouter.ai</code> instead of FTDP&apos;s
                default Google Gemini endpoint. Cross-device cloud backup is disabled by default and
                enabled only if you explicitly paste a personal Sync Key (AES-256-GCM encrypted,
                pinned strictly to the official FTDP node).
              </li>
              <li>
                <strong>Public Proof Links, Custom Verification Node &amp; Escape Hatch:</strong>{" "}
                Settings displays clickable links to public zero-PII epoch proofs on{" "}
                <code>arweave.net</code> and <code>solscan.io</code> (constructed strictly from
                validated transaction IDs). Setting a custom community <code>ftdp-node</code> URL
                (via <code>optional_host_permissions</code>) routes <em>only</em> read-only ZK
                verification to that host — Sync Keys, Ask AI sessions, and trend batches never leave
                the official FTDP node. The Escape Hatch immediately pauses all local Data Union
                sharing and prepares an <em>unsigned</em> Solana SPL Memo v2 revocation payload for
                your own Solana wallet to sign and broadcast on-chain. Raw browsing history and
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
                <strong>Hosted LLM Provider (Google Gemini default / OpenAI-compatible):</strong>{" "}
                Ephemerally processes chat prompts for Data Union Chat, Talk to Your Data, and
                Living History Ask AI without storing user browsing history on FTDP servers. On
                self-hosted nodes, operators may optionally configure OpenAI, Groq, OpenRouter, or a
                custom OpenAI-compatible <code>FTDP_CHAT_BASE_URL</code>.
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
              <a href={githubUrl} target="_blank" rel="noopener noreferrer" style={{ color: "var(--ftd-accent)" }}>
                {githubUrl}
              </a>
              .
            </p>
          </article>
        )}

        {/* ==================== 2. TERMS OF SERVICE ==================== */}
        {topic === "terms" && (
          <article className="ftd-card-box">
            <span className="ftd-badge">EFFECTIVE DATE · DECEMBER 2026</span>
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
            <p>
              The website, hosted reference node, SDKs, and smart contracts are provided{" "}
              <strong>&ldquo;AS IS&rdquo;</strong> and <strong>&ldquo;AS AVAILABLE&rdquo;</strong>{" "}
              without warranties of any kind, express or implied. To the fullest extent permitted by
              law, Fair Trade Data Foundation and its contributors shall not be liable for any
              indirect, incidental, special, consequential, or smart-contract losses arising from
              your use of the protocol.
            </p>

            <h3>5. Governing Law, Jurisdiction &amp; Dispute Resolution</h3>
            <p>
              Before initiating any formal legal proceeding, you agree to contact the Foundation
              in writing (via the repository notice channel at{" "}
              <a
                href="https://github.com/COMMENTZRUS/fair-trade-data-protocol/issues"
                target="_blank"
                rel="noopener noreferrer"
              >
                github.com/COMMENTZRUS/fair-trade-data-protocol
              </a>
              ) and provide at least <strong>30 days</strong> to attempt good-faith informal
              resolution of the dispute.
            </p>
            <p>
              Subject to mandatory consumer-protection and data-privacy laws in your home
              jurisdiction (including EEA/UK GDPR and California CCPA/CPRA, which these Terms do
              not waive), any unresolved dispute arising out of or relating to the hosted site or
              reference services shall be governed by the laws of the jurisdiction in which the
              Fair Trade Data Foundation entity is organized and resolved before a court of
              competent jurisdiction or mutually agreed neutral arbitrator seated there (excluding
              conflict-of-laws rules).
            </p>
            <p>
              <strong>Note on Entity Venue (Guarded Beta):</strong> While the protocol operates in
              guarded beta, the specific incorporation jurisdiction, registered agent address, and
              binding arbitration rules will be published in this section upon final FTDF legal
              entity handover.
            </p>

            <div
              className="ftd-sub-box"
              style={{
                marginTop: "1em",
                borderLeft: "4px solid var(--ftd-accent)",
                fontSize: "0.92rem",
              }}
            >
              <div style={{ fontWeight: 700, marginBottom: "0.5em", color: "var(--ftd-text-light)" }}>
                Editable Legal Entity &amp; Venue Schedule (Guarded Beta Placeholders)
              </div>
              <p style={{ marginTop: 0, marginBottom: "0.65em", color: "var(--ftd-text-light-muted)" }}>
                Replace every bracketed field below with executed counsel-approved text prior to
                general availability:
              </p>
              <dl
                style={{
                  display: "grid",
                  gridTemplateColumns: "minmax(170px, 220px) 1fr",
                  gap: "0.4em 1em",
                  margin: 0,
                }}
              >
                <dt style={{ fontWeight: 600 }}>Legal Entity Name</dt>
                <dd style={{ margin: 0 }}><code>[TO BE COMPLETED BY LEGAL COUNSEL]</code></dd>
                <dt style={{ fontWeight: 600 }}>Registered Address</dt>
                <dd style={{ margin: 0 }}><code>[TO BE COMPLETED BY LEGAL COUNSEL]</code></dd>
                <dt style={{ fontWeight: 600 }}>Governing Law</dt>
                <dd style={{ margin: 0 }}><code>[TO BE COMPLETED BY LEGAL COUNSEL]</code></dd>
                <dt style={{ fontWeight: 600 }}>Jurisdiction / Venue</dt>
                <dd style={{ margin: 0 }}><code>[TO BE COMPLETED BY LEGAL COUNSEL]</code></dd>
                <dt style={{ fontWeight: 600 }}>Dispute Resolution</dt>
                <dd style={{ margin: 0 }}><code>[TO BE COMPLETED BY LEGAL COUNSEL — court or binding arbitration rules &amp; seat]</code></dd>
                <dt style={{ fontWeight: 600 }}>Legal Notice Email</dt>
                <dd style={{ margin: 0 }}><code>[TO BE COMPLETED BY LEGAL COUNSEL]</code></dd>
                <dt style={{ fontWeight: 600 }}>Final Effective Date</dt>
                <dd style={{ margin: 0 }}><code>[TO BE COMPLETED BY LEGAL COUNSEL]</code></dd>
              </dl>
            </div>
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
              <strong>fairtradedata.org</strong> does not use third-party advertising cookies or
              cross-site retargeting pixels. Our first-party snippet runs strictly with{" "}
              <code>cookies: false</code> and <code>forms: false</code>, leaves Ad Personalization
              (bit <code>3</code>) off by default (<code>consentFlags: &quot;3&quot;</code> for
              first-party Analytics &amp; News Data Union signals only), and honors browser Global
              Privacy Control (GPC) by dropping immediately to <code>&quot;0&quot;</code>. Strictly
              functional browser state (such as your connected wallet session or active onboarding
              wizard step) remains local to your browser.
            </p>

            <h3>2. How <code>ftdp-snippet.js v1.8.0</code> Handles Cookies &amp; Cookie Bridge on Partner Websites</h3>
            <ul style={{ paddingLeft: "1.25em" }}>
              <li>
                <strong>Hard-Blocked Sensitive Cookies:</strong> Any cookie matching authentication,
                session, token, JWT, CSRF, API key, or checkout patterns is automatically ignored and
                never transmitted.
              </li>
              <li>
                <strong>First-Party Cookie Bridge (Enabled by Default When <code>cookies: true</code>):</strong>{" "}
                On partner websites running the v1.8.0 snippet with default{" "}
                <code>autoCapture.cookies: true</code>, the Cookie Bridge reads only sanitized
                first-party attribution/UTM parameters and safe non-PII preference keys (it does{" "}
                <strong>not</strong> read third-party cookies, <code>_gid</code>, auth/session
                cookies, or raw emails). Existing visitor continuity uses an irreversible one-way
                hash inside the browser so <code>piiFields: 0</code> holds.
              </li>
              <li>
                <strong>Timestamped Compliance Opt-In &amp; Zero-Email Revocation:</strong> When a
                partner site opts in to <code>compliance</code> mode or adds{" "}
                <code>data-ftdp-compliance-list</code> attributes to a form,{" "}
                <code>FTDP.recordOptIn()</code> records a timestamped SHA-256 consent proof (with
                optional contact encrypted owner-only via AES-256-GCM), while{" "}
                <code>FTDP.recordRevocation()</code> hashes identifiers locally without transmitting
                plaintext email and triggers permanent GDPR Art. 17 erasure.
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
                <a href={SOLANA_MAINNET_PROGRAMS.adminUnion.solscanUrl} target="_blank" rel="noopener noreferrer" style={{ color: "var(--ftd-accent)" }}>
                  {SOLANA_MAINNET_PROGRAMS.adminUnion.programId}
                </a>
              </div>
              <div style={{ marginTop: "0.4em" }}>
                <strong>Solana USDC Transfer-Hook Union (Anchor 0.32.1 + IDL):</strong>{" "}
                <a href={SOLANA_MAINNET_PROGRAMS.splUnion.solscanUrl} target="_blank" rel="noopener noreferrer" style={{ color: "var(--ftd-accent)" }}>
                  {SOLANA_MAINNET_PROGRAMS.splUnion.programId}
                </a>
              </div>
            </div>

            <h3>2. Internal Audit Hardening, ZK-Validium Proofs &amp; Public Audit Brief</h3>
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
                rel="noopener noreferrer"
                style={{ color: "var(--ftd-accent)", fontWeight: 600 }}
              >
                GitHub Private Security Advisories
              </a>{" "}
              rather than opening a public issue so we can coordinate a timely fix.
            </p>
          </article>
        )}

        {/* ==================== 5. ENTERPRISE DPA & SECURITY Q&A ==================== */}
        {topic === "dpa" && (
          <article className="ftd-card-box">
            <span className="ftd-badge">ENTERPRISE PROCUREMENT · GUARDED BETA</span>
            <h1 className="ftd-section-title" style={{ marginTop: "0.35em" }}>
              Enterprise DPA &amp; Security Q&amp;A
            </h1>
            <p style={{ color: "var(--ftd-text-light-muted)" }}>
              Procurement-ready reference covering FTDP&apos;s draft Enterprise Data Processing
              Agreement, non-data-broker architecture memo, and a CAIQ / SIG-lite style{" "}
              <strong>Top 20 Security &amp; Privacy Questionnaire</strong>. Planned and pending
              items are labeled explicitly — nothing is overstated as certified or complete.
            </p>

            {/* Printable / Copyable Toolbar */}
            <div className="ftd-row" style={{ marginBottom: "1.25em", gap: "0.6em", flexWrap: "wrap" }}>
              <button
                type="button"
                className="ftd-btn ftd-btn-sm ftd-btn-primary"
                onClick={copySummaryText}
              >
                {copiedSummary ? "Copied Summary to Clipboard" : "Copy Plain-Text Summary"}
              </button>
              <button
                type="button"
                className="ftd-btn ftd-btn-sm ftd-btn-outline"
                onClick={() => window.print()}
              >
                Print / Save PDF
              </button>
            </div>

            {/* Companion Legal & Pilot Documents */}
            <div className="ftd-sub-box" style={{ marginBottom: "1.25em" }}>
              <div style={{ fontWeight: 700, marginBottom: "0.45em" }}>
                Full Counsel &amp; Procurement Package (GitHub)
              </div>
              <ul style={{ paddingLeft: "1.25em", margin: 0, display: "grid", gap: "0.35em" }}>
                <li>
                  <a
                    href={`${githubUrl}/blob/main/docs/ENTERPRISE-DPA.md`}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ color: "var(--ftd-accent)", fontWeight: 600 }}
                  >
                    docs/ENTERPRISE-DPA.md
                  </a>{" "}
                  — Draft Enterprise DPA template (roles, PII vault, SCCs, sub-processors,
                  Deletion Certificates, and <code>[TO BE COMPLETED BY LEGAL COUNSEL]</code>{" "}
                  placeholders)
                </li>
                <li>
                  <a
                    href={`${githubUrl}/blob/main/docs/WHY-FTDP-IS-NOT-A-DATA-BROKER.md`}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ color: "var(--ftd-accent)", fontWeight: 600 }}
                  >
                    docs/WHY-FTDP-IS-NOT-A-DATA-BROKER.md
                  </a>{" "}
                  — Plain-English legal/procurement memo comparing FTDP cohorts vs. identity data
                  brokers (not legal advice; counsel review caveat included)
                </li>
                <li>
                  <a
                    href={`${githubUrl}/blob/main/docs/DESIGN-PARTNER-PILOT-KIT.md`}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ color: "var(--ftd-accent)", fontWeight: 600 }}
                  >
                    docs/DESIGN-PARTNER-PILOT-KIT.md
                  </a>{" "}
                  — 30-day pilot kit ($500 / $1,500 / $2,500 tiers, KPI rubric, API / MCP /
                  warehouse onboarding, blank case-study template)
                </li>
                <li>
                  <a
                    href={`${githubUrl}/blob/main/docs/SECURITY-AUDIT-BRIEF.md`}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ color: "var(--ftd-accent)", fontWeight: 600 }}
                  >
                    docs/SECURITY-AUDIT-BRIEF.md
                  </a>{" "}
                  — Scope, invariants, internal INT-01–INT-05 fixes, and external audit RFP
                </li>
                <li>
                  <a
                    href={`${githubUrl}/blob/main/docs/GROTH16-CEREMONY.md`}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ color: "var(--ftd-accent)", fontWeight: 600 }}
                  >
                    docs/GROTH16-CEREMONY.md
                  </a>{" "}
                  — 3+ party BLS12-381 Groth16 MPC ceremony runbook (pending live execution)
                </li>
              </ul>
            </div>

            <h3>1. Status Legend (Guarded Beta Transparency)</h3>
            <div className="ftd-row" style={{ gap: "0.5em", flexWrap: "wrap", marginBottom: "1em", fontSize: "0.82rem" }}>
              {(["Live", "Pending", "Planned", "Template"] as const).map((st) => (
                <span
                  key={st}
                  style={{
                    ...STATUS_BADGE_STYLE[st],
                    borderRadius: 6,
                    padding: "0.2em 0.6em",
                    fontWeight: 600,
                  }}
                >
                  {st}
                </span>
              ))}
              <span style={{ color: "var(--ftd-text-light-muted)" }}>
                <strong>Live</strong> = implemented in repo today · <strong>Pending</strong> = built
                / ready, execution or cutover remaining · <strong>Planned</strong> = roadmap, not
                certified · <strong>Template</strong> = requires legal counsel finalization.
              </span>
            </div>

            <h3>2. Top 20 Enterprise Security &amp; Privacy Questionnaire (CAIQ / SIG-Lite Style)</h3>
            <div style={{ overflowX: "auto" }}>
              <table
                style={{
                  width: "100%",
                  borderCollapse: "collapse",
                  fontSize: "0.88rem",
                  lineHeight: 1.48,
                }}
              >
                <thead>
                  <tr style={{ borderBottom: "2px solid var(--ftd-border-light)", textAlign: "left" }}>
                    <th style={{ padding: "0.6em 0.55em", whiteSpace: "nowrap" }}>ID</th>
                    <th style={{ padding: "0.6em 0.55em", whiteSpace: "nowrap" }}>Domain</th>
                    <th style={{ padding: "0.6em 0.55em", minWidth: 190 }}>Question</th>
                    <th style={{ padding: "0.6em 0.55em", whiteSpace: "nowrap" }}>Status</th>
                    <th style={{ padding: "0.6em 0.55em", minWidth: 260 }}>FTDP Answer</th>
                  </tr>
                </thead>
                <tbody>
                  {ENTERPRISE_SECURITY_QA.map((item, idx) => (
                    <tr
                      key={item.id}
                      style={{
                        borderBottom: "1px solid var(--ftd-border-light)",
                        background: idx % 2 === 1 ? "rgba(15, 23, 42, 0.025)" : "transparent",
                        verticalAlign: "top",
                      }}
                    >
                      <td className="mono" style={{ padding: "0.65em 0.55em", fontWeight: 700, whiteSpace: "nowrap" }}>
                        {item.id}
                      </td>
                      <td style={{ padding: "0.65em 0.55em", fontWeight: 600, whiteSpace: "nowrap" }}>
                        {item.domain}
                      </td>
                      <td style={{ padding: "0.65em 0.55em", fontWeight: 600 }}>
                        {item.question}
                      </td>
                      <td style={{ padding: "0.65em 0.55em", whiteSpace: "nowrap" }}>
                        <span
                          style={{
                            ...STATUS_BADGE_STYLE[item.status],
                            borderRadius: 6,
                            padding: "0.18em 0.55em",
                            fontSize: "0.78rem",
                            fontWeight: 700,
                            display: "inline-block",
                          }}
                        >
                          {item.status}
                        </span>
                      </td>
                      <td style={{ padding: "0.65em 0.55em" }}>
                        {item.answer}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <p style={{ marginTop: "1em", marginBottom: 0, fontSize: "0.86rem", color: "var(--ftd-text-light-muted)" }}>
              <strong>Disclaimer:</strong> This summary and questionnaire are provided for vendor
              risk assessment during guarded beta and do not constitute legal advice or a binding
              security warranty. Binding terms apply only upon execution of a finalized Order Form
              and counsel-reviewed DPA.
            </p>
          </article>
        )}
      </div>
    </main>
  );
}
