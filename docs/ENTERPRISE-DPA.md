# Fair Trade Data Protocol — Enterprise Data Processing Agreement (Template)

> **Status & Counsel Notice:** This Enterprise Data Processing Agreement ("**DPA**") is a **draft template** provided for procurement and legal review during the Fair Trade Data Protocol ("**FTDP**") guarded beta. Bracketed placeholders marked `[TO BE COMPLETED BY LEGAL COUNSEL]` must be completed, reviewed, and executed by qualified legal counsel before binding commercial use. This document does not constitute legal advice.

---

## 1. Parties, Identifiers & Effective Date

| Field | Value |
| --- | --- |
| **Processor / Service Provider Legal Entity Name** | `[TO BE COMPLETED BY LEGAL COUNSEL — e.g., Fair Trade Data Foundation legal entity]` |
| **Processor Registered Address** | `[TO BE COMPLETED BY LEGAL COUNSEL]` |
| **Processor Legal / Privacy Notice Email** | `[TO BE COMPLETED BY LEGAL COUNSEL]` (interim public notice channel: `https://github.com/COMMENTZRUS/fair-trade-data-protocol/issues`; private security advisories: `https://github.com/COMMENTZRUS/fair-trade-data-protocol/security/advisories/new`) |
| **Controller / Business ("Customer") Legal Entity Name** | `[TO BE COMPLETED BY LEGAL COUNSEL]` |
| **Customer Registered Address & Notice Email** | `[TO BE COMPLETED BY LEGAL COUNSEL]` |
| **Effective Date** | `[TO BE COMPLETED BY LEGAL COUNSEL]` |
| **Underlying Commercial Agreement** | `[TO BE COMPLETED BY LEGAL COUNSEL — Master Services Agreement / Order Form / Design Partner Pilot Agreement]` |
| **Governing Law & Jurisdiction** | `[TO BE COMPLETED BY LEGAL COUNSEL]` |
| **EU / UK Representative & DPO (if applicable)** | `[TO BE COMPLETED BY LEGAL COUNSEL]` |

---

## 2. Transparency Snapshot: Live Today vs. Planned / Pending

To support accurate procurement and vendor risk assessment, this schedule distinguishes controls that are **implemented in the codebase and live today** from items that are **planned or pending**:

| Control / Milestone | Current Status | Factual Detail |
| --- | --- | --- |
| **Zero-PII Behavioral Separation** | **Live today** | `FtdpAnonRecord` (behavioral cohorts) is physically separated from `FtdpPiiVault` (AES-256-GCM envelope-encrypted local-only vault, blocked from DefraDB P2P replication). |
| **Differential Privacy & `k >= 20`** | **Live today** | Strict anti-reconstruction mode (auto-on in production): `k >= 20` actor floor with complementary suppression, residual-`k` region rollup, contribution clamping (`<= 3` events/`uidHash`/epoch), frozen hourly UTC epochs, HMAC-seeded Discrete Gaussian (zCDP) noise, and rolling 7-day cross-epoch budget (`> 6` distinct epochs blocked with HTTP `429`). |
| **Client Revocation & Deletion Certificates** | **Live today** | `FTDP.recordRevocation()` hashes identifiers locally in the browser, erases encrypted `compliance-contact` envelopes, records irreversible tombstones, and generates `ftdp-deletion-certificate.v1` receipts. Solana L1 Force-Revoke Escape Hatch (`POST /v1/consent/force-revoke/*`) and optional Helius webhook (`POST /api/webhooks/helius/force-revoke`) are implemented. |
| **BLS12-381 Groth16 SRS Setup** | **Pending multi-party ceremony** | Default runtime currently uses `deterministic-dev-default` (`soundness: "dev-attestation-only"`). Tooling and runbook for a 3+ party toxic-waste-free MPC ceremony (`soundness: "ceremony-groth16"`, `FTDP_ZK_STRICT_CEREMONY=true`, `FTDP_ZK_DISALLOW_DEV_DEFAULT=true`) exist in `node/scripts/groth16-mpc-ceremony.mjs` and `docs/GROTH16-CEREMONY.md`; live ceremony execution and extension key rotation are pending. |
| **Smart Contract & Off-Chain Security Audit** | **Internal hardening done; 3rd-party audit pending** | Pre-audit internal review patched INT-01 through INT-05 on Solana Anchor programs (`docs/SECURITY-AUDIT-BRIEF.md`). Independent external firm audit (RFP open for OtterSec, Neodyme, Zellic, Sec3, Halborn, or Cantina/Code4rena) is pending. |
| **Solana Mainnet-Beta Upgrade Authority** | **Pending multisig handover** | Both mainnet programs (`5wHkEuLUCebJJ99fTbCqDJsHd6sY2ydfabcUTSb1y8uK`, `7SnCic1zDU5M7a4GvYTNHjZH7y4ykbrRknLC5nRmyFsw`) currently use guarded-beta upgrade authority `8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui` (distinct from deployer `F492nBY4JzRBaYWtM2uXj3v6Eu4twj9tyiHkg5uXrAJP`). Squads v4 multisig handover is pending post-audit. |
| **SOC 2 Type II / ISO 27001** | **Planned (not currently certified)** | No SOC 2 Type II or ISO 27001 attestation is held today. Formal SOC 2 Type II readiness is planned following external security audit and general availability. |
| **Hosted API Domain** | **Transition pending** | Hosted reference node currently runs at `https://ftdp-node-production.up.railway.app`. Cutover to `https://api.fairtradedata.org` is pending Railway custom domain CNAME and `VITE_FTDP_NODE_URL` redeployment. |
| **Storage Persistence** | **Live (configurable by deployment)** | `node/src/storageBackend.ts` supports `sqlite` (zero-RAM persistent mode), `defradb` (`defradb.rs`), `postgres` (`PostgresStorageBackend`), `file`, and `memory`. Production backup schedules depend on the hosting environment; `[TO BE CONFIRMED PER SIGNED ORDER FORM]`. |

---

## 3. Roles & Scope of Processing

1. **Applicable Data Protection Roles.**
   - **Customer as Controller / Business:** Where Customer deploys `ftdp-snippet.js`, `@ftdp/sdk`, or Compliance Proof-as-a-Service on its own domains, or uploads first-party opt-in records to a hosted `ftdp-node`, Customer acts as the **Controller** (under GDPR/UK GDPR) and **Business** (under CCPA/CPRA).
   - **FTDP Hosted Node Operator as Processor / Service Provider:** To the extent the Processor entity named in Section 1 hosts `ftdp-node` on Customer's behalf to store, encrypt, aggregate, or emit consent/deletion proofs for Customer Personal Data, it acts strictly as a **Processor** (GDPR Art. 28) and **Service Provider** (Cal. Civ. Code § 1798.140(ag)) processing solely on Customer's documented instructions.
   - **Self-Hosted Deployments:** Because FTDP software is open-source (MIT / Apache-2.0), when Customer self-hosts `ftdp-node`, Customer controls the infrastructure directly and the Processor entity does not receive Customer Personal Data unless explicitly transmitted to a hosted endpoint.
   - **Downstream Data Union Buyers (Zero-PII Aggregates Only):** Buyers consuming Data Union cohorts via x402 API, MCP, or `ftdp-warehouse-export.v1` receive **strictly de-identified, DP-noised aggregate cohort metrics (`piiFields: 0`)** — never raw emails, phone numbers, names, IP addresses, third-party cookies, or individual row-level records.

2. **Processor / Service Provider Prohibitions (CCPA/CPRA & GDPR Art. 28).**
   For Personal Data processed on Customer's behalf (including optional `FtdpPiiVault` or `compliance-contact` records), Processor shall NOT:
   - "Sell" or "share" (for cross-context behavioral advertising) Personal Data;
   - Retain, use, or disclose Personal Data for any purpose other than providing the contracted services specified in the Agreement or as otherwise permitted by law;
   - Retain, use, or disclose Personal Data outside the direct business relationship between Processor and Customer; or
   - Combine Personal Data from Customer's `FtdpPiiVault` with Personal Data received from other sources, except to generate de-identified, `k >= 20`, Discrete Gaussian zCDP aggregate behavioral metrics strictly for consented Data Union bits authorized by Customer and the end user.

3. **Customer Responsibilities.**
   Customer warrants that it has established a lawful basis and provided transparent privacy notices (including cookie/consent banners where required by GDPR, ePrivacy, or CCPA/CPRA) for any data collected on Customer's domains, verified domain ownership (`_ftdp-verify` DNS TXT where required), and honored Global Privacy Control (GPC) and end-user consent preferences.

---

## 4. Technical & Organizational Privacy Controls (Annex II)

### 4.1 Strict Zero-PII Physical & Cryptographic Segregation
- **Anonymized Behavioral Layer (`FtdpAnonRecord`):** Stores consented pseudonymous behavioral signals (e.g., topic affinity, dwell time, scroll depth, coarse region cohort) keyed by a salted hash (`uidHash`) and bound to an Opt-In Consent Merkle Tree.
- **Local-Only Encrypted PII Vault (`FtdpPiiVault`):** Optional contact records retained by a participating website are encrypted with per-`(deploymentId, kmsKeyVersion)` **AES-256-GCM** envelope encryption using `deploymentId` as Associated Authenticated Data (AAD), isolated in local vault storage, and hard-blocked from DefraDB P2P replication and all buyer/advertiser queries.
- **Optional Zero-Operator Key Custody:** Callers may supply client-wrapped vault keys (`x-ftdp-user-vault-key` / `v1-client:`) or use X25519 + HKDF-SHA256 + AES-256-GCM sealed envelopes (`/v1/access/envelopes`) so the hosted node operator cannot decrypt stored vault entries.
- **Compliance Opt-In Envelopes (`compliance-contact`):** Opt-in contact info submitted via `FTDP.recordOptIn()` or `data-ftdp-compliance-list` forms embeds versioned legal wording (`2026-04-v1`) in owner-only AES-256-GCM envelopes excluded from public Merkle trees, Groth16 proofs, Arweave receipts, and buyer endpoints.
- **Browser Snippet Hard-Blocks (`ftdp-snippet.js`):** Passwords, payment card numbers, CVVs, SSNs, file inputs, and authentication/session/JWT/CSRF cookies are dropped inside the visitor's browser before transmission.

### 4.2 Anti-Reconstruction & Differential Privacy
For Data Union buyer queries and `ftdp-warehouse-export.v1` exports (strict anti-reconstruction mode auto-on in production):
- **Minimum Cohort Floor:** `k >= 20` distinct actors per released bucket, with complementary suppression and residual-`k` coarse region rollup.
- **Differential Privacy:** Deterministic HMAC-seeded **Discrete Gaussian (zCDP)** noise calibrated per frozen hourly UTC epoch.
- **Contribution Clamping:** Capped at `<= 3` events per `uidHash` per epoch.
- **Cross-Epoch Query Budget:** Rolling 7-day budget per `(unionId, topic, buyerKey)`; repeat queries inside the same hourly epoch consume zero extra budget, while querying across `> 6` distinct epochs in 7 days is blocked with HTTP `429`.
- **Fail-Closed PII Scrubber & SSRF Guards:** All outbound cohort payloads pass `scanForRawPii` / zero-PII enforcement (`piiFields: 0`). Outbound webhooks and warehouse push URLs pass SSRF validation (`ssrfGuard.ts`).

### 4.3 Authentication, Authorization & On-Chain Boundaries
- Wallet authentication (`POST /api/v1/auth/solana/nonce` + `/verify`, EIP-191) enforces single-use expiring nonces before issuing 24-hour JWT sessions.
- Portable Ed25519 UCAN-style capabilities (`ftdp_cap_v1`, `x-ftdp-capability`) and scoped agent keys (`read:catalog`, `query:union`, `write:pricing`, `write:signals`, `manage:union`, `export:contacts`) restrict access; PII-bearing Smart Contact exports require explicit `export:contacts` or `manage:union` scope.
- Atomic x402 nonce/tx replay protection prevents double-spending or replay.
- **Public Ledger Boundary:** Raw browsing history, URLs, emails, and PII are **never** written to Arweave or Solana. Only zero-PII epoch proof receipts (`piiFields: 0`), hashed consent/revocation roots, and public settlement transactions (public wallet addresses and USDC transfers) appear on public ledgers.

---

## 5. Data Subject Rights, Revocation & Deletion Certificates

1. **Direct Revocation (`FTDP.recordRevocation()`):** Hashes the data subject's identifier locally in the browser (zero plaintext email transmitted on opt-out), permanently erases the encrypted `compliance-contact` envelope (supporting GDPR Art. 17 erasure), updates the Opt-In Consent Merkle Root, and records an irreversible zero-PII tombstone so future queries, Smart Contact Lists, and epoch proofs exclude the subject.
2. **Permissionless Solana L1 Force-Revoke Escape Hatch:** Any data subject may prepare and sign a Solana SPL Memo v2 opt-out payload directly on-chain (`POST /v1/consent/force-revoke/prepare`, `POST /v1/consent/force-revoke/ingest`). Participating nodes observe revocations (including via optional Helius webhook `POST /api/webhooks/helius/force-revoke`) and exclude revoked consent hashes automatically.
3. **Cascading Sub-Processor Deletion Certificates (`ftdp-deletion-certificate.v1`):** For any recorded revocation, Customer or auditors may retrieve a deterministic, SHA-256-digested deletion certificate at `GET /v1/compliance/revocations/:revocationProofHash/certificate` containing:
   - `revocationProofHash`, `deploymentId`, `subjectHash`, `revokedTimestampIso`;
   - `certificateStatus` (`pending`, `partial`, `complete`, or `no_processors_declared`);
   - Per-sub-processor acknowledgment status, timestamps (`T+<deltaSeconds>s`), and verification mode (`webhook_response`, `signed_callback`, `write_token`, `owner_self_attested`, `operator`, or `pending`);
   - `groth16EpochId` proving exclusion from subsequent epoch proofs; and
   - `piiFields: 0` plus `certificateDigest`.
4. **Assistance with DSARs:** Processor shall reasonably assist Customer in responding to access, rectification, portability, restriction, or erasure requests under GDPR, UK GDPR, and CCPA/CPRA within statutory timelines, taking into account the zero-PII / client-encrypted nature of FTDP vaults (if Customer supplies `v1-client:` keys, only Customer can decrypt vault entries).

---

## 6. Authorized Sub-Processors (Annex III)

### 6.1 Core Hosted Infrastructure Sub-Processors
Customer authorizes the following infrastructure sub-processors for the hosted FTDP portal and reference node (self-hosted nodes use only the providers selected by Customer):

| Sub-Processor | Purpose | Data Processed | Location / Notes |
| --- | --- | --- | --- |
| **Railway** (`railway.app`) | Hosted reference API node (`ftdp-node`) compute & persistent storage | API requests, `FtdpAnonRecord`, encrypted `FtdpPiiVault` (if enabled), operational logs | `[TO BE COMPLETED BY LEGAL COUNSEL — pin deployment region]` |
| **Vercel** (`vercel.com`) | Web portal hosting (`fairtradedata.org`) | Standard HTTP request metadata & static portal assets | Global edge CDN |
| **Arweave / ArDrive Turbo** | Permanent public Data Availability (DA) anchoring | **Strictly zero-PII** epoch proof receipts & hashed revocation roots (`piiFields: 0`) | Decentralized permanent ledger (public, immutable) |
| **Solana RPC Providers** (`api.mainnet-beta.solana.com`, Tatum, and optional **Helius** webhook) | Read-only USDC/program verification, Memo v2 anchoring, Force-Revoke ingestion | Public wallet addresses, tx signatures, hashed revocation notes (zero raw PII / browsing history) | Public blockchain RPC network |
| **Privy** (`privy.io`) | Optional B2B publisher dashboard authentication & embedded wallets | Account ID, optional login email / OAuth token, public wallet addresses | Enabled only when a publisher signs into the Dashboard |
| **Stripe** (`stripe.com`) *(optional)* | Optional card / invoice billing for Compliance SaaS & Data Union subscriptions | Billing contact, payment tokens, invoice & webhook event IDs (never raw browsing data) | Enabled only when Customer selects Stripe instead of USDC |
| **Google Gemini / OpenAI-Compatible LLM** *(optional)* | Ephemeral inference for Data Union Chat, Talk to Your Data & Ask AI | User prompt and minimal scrubbed session context (never persisted on FTDP servers) | Self-hosted operators may substitute any `FTDP_CHAT_BASE_URL` or user-side OpenRouter OAuth PKCE |
| **Google Fonts** | Portal typography stylesheets | Standard browser request IP / headers | `fairtradedata.org` frontend only |

### 6.2 Customer-Declared Downstream Sub-Processors (Compliance PaaS)
For Compliance Proof-as-a-Service Smart Contact Lists, Customer independently selects and contracts with its own CRM/ESP/SMS sub-processors (default schema presets include **HubSpot**, **Klaviyo**, **Mailchimp**, **SendGrid**, and **Twilio**). Customer acts as direct Controller for transfers it initiates to those systems; FTDP coordinates revocation webhooks and Deletion Certificate tracking only where configured.

### 6.3 Changes to Sub-Processors
Processor shall maintain an updated list of core sub-processors and provide `[TO BE COMPLETED BY LEGAL COUNSEL — e.g., 30 days']` advance written notice before authorizing a new sub-processor processing Customer Personal Data, allowing Customer to object on reasonable data-protection grounds.

---

## 7. Security Incident & Personal Data Breach Notification

1. **Notification Timeline:** Upon confirming a Personal Data Breach affecting Customer Personal Data processed by hosted `ftdp-node`, Processor shall notify Customer without undue delay and no later than `[TO BE COMPLETED BY LEGAL COUNSEL — recommended target: 72 hours]` after confirmation, to assist Customer in meeting GDPR Art. 33/34 and applicable US state notification obligations.
2. **Incident Details & Containment:** Notification shall describe, to the extent known, the nature of the breach, categories and approximate count of affected records, likely consequences, and remediation measures taken (including activation of the operator kill switch `agentic_kill_switch_active`, which fails closed with HTTP `503` on queries and exports).
3. **Private Vulnerability Reporting:** External researchers and Customer security teams should report suspected vulnerabilities privately via `https://github.com/COMMENTZRUS/fair-trade-data-protocol/security/advisories/new`.
4. **No Admission of Fault:** Notification does not constitute an acknowledgment of fault or liability.

---

## 8. International Data Transfers

Where Personal Data subject to the EEA GDPR, UK GDPR, or Swiss FADP is transferred outside an adequate jurisdiction to Processor or its sub-processors, the Parties agree to incorporate, upon execution by legal counsel:
- **EU Standard Contractual Clauses (SCCs)** — Commission Implementing Decision (EU) 2021/914 of 4 June 2021 (`[TO BE COMPLETED BY LEGAL COUNSEL — Module Two (Controller-to-Processor) and/or Module Three (Processor-to-Processor), Annexes I–III, optional clauses, governing Member State law]`);
- **UK International Data Transfer Addendum** to the EU SCCs (version B1.0, `[TO BE COMPLETED BY LEGAL COUNSEL]`);
- **Swiss FADP Addendum** adaptations (`[TO BE COMPLETED BY LEGAL COUNSEL]`); and
- **Transfer Impact Assessment (TIA) Cooperation:** Processor shall provide technical documentation (including encryption specifications and zero-PII architecture details) reasonably requested to support Customer's TIA.

---

## 9. Audit Rights & Verification

1. **Self-Service & Open-Source Inspection:** Customer may continuously inspect:
   - Full protocol, smart contract, and node source code (MIT / Apache-2.0) at `https://github.com/COMMENTZRUS/fair-trade-data-protocol`;
   - Public pre-audit hardening brief (`docs/SECURITY-AUDIT-BRIEF.md`) and Groth16 MPC runbook (`docs/GROTH16-CEREMONY.md`);
   - Cryptographic `FTDP_CONSENT_V1` query receipts, `ftdp-deletion-certificate.v1` revocation certificates, and zero-PII Arweave/Solana receipts.
2. **Third-Party Audit Reports:** Once independent external smart-contract/security audits (and, when completed, future SOC 2 Type II reports) are issued, Processor shall share executive summary reports subject to confidentiality obligations.
3. **Customer Audit Requests:** No more than once per 12-month period (or following a confirmed Personal Data Breach or regulator mandate), on `[TO BE COMPLETED BY LEGAL COUNSEL — e.g., 30 days']` written notice, Processor shall answer reasonable written security questionnaires and, if still insufficient, allow a mutually scoped remote/on-site audit at Customer's expense without accessing other customers' isolated vaults.

---

## 10. Data Return, Deletion & Survival

Upon termination of the Agreement or written instruction from Customer, Processor shall (subject to legal retention obligations and immutable zero-PII public ledger entries that contain no Personal Data):
- Return or export Customer's authorized `FtdpPiiVault` / Smart Contact records in JSON or CSV format within `[TO BE COMPLETED BY LEGAL COUNSEL — e.g., 30 days]`; and
- Permanently delete remaining Customer Personal Data from active hosted databases and rotate/destroy deployment-specific encryption keys, issuing written confirmation. Zero-PII aggregate epochs (`piiFields: 0`) and hashed public revocation roots remain immutable by design and cannot be used to reconstruct deleted Personal Data.

---

## 11. Liability Cap & General Provisions

1. **Limitation of Liability:** Each Party's aggregate liability under this DPA is subject to the exclusions and liability cap set forth in the underlying Agreement (`[TO BE COMPLETED BY LEGAL COUNSEL — specify super-cap or carve-outs if applicable]`).
2. **Order of Precedence:** In the event of conflict between this DPA and the underlying Agreement with respect to Personal Data protection, this DPA prevails.
3. **Execution:**

| **For Processor (`[TO BE COMPLETED BY LEGAL COUNSEL]`)** | **For Customer (`[TO BE COMPLETED BY LEGAL COUNSEL]`)** |
| --- | --- |
| Signature: `___________________________` | Signature: `___________________________` |
| Name / Title: `[TO BE COMPLETED]` | Name / Title: `[TO BE COMPLETED]` |
| Date: `[TO BE COMPLETED]` | Date: `[TO BE COMPLETED]` |

---

## Annex I — Details of Processing (Summary)

- **Subject Matter & Duration:** Operation of consented behavioral Data Unions, zero-PII epoch proof anchoring, optional encrypted first-party contact vaults, and compliance revocation tracking for the term of the Agreement.
- **Categories of Data Subjects:** Website visitors (pseudonymous consented behavioral signals), optional opt-in newsletter/CRM contacts (strictly where Customer enables `compliance-contact` / `FtdpPiiVault`), and Customer's authorized business personnel/administrators.
- **Categories of Personal Data:** Business account metadata (user ID, optional email, domain, public payout wallet); optional AES-256-GCM encrypted first-party contact info (local-only, excluded from buyer queries); pseudonymous hashed behavioral identifiers (`uidHash`). **Excluded:** Passwords, payment cards, CVVs, SSNs, raw browsing URLs in Data Union outputs, raw IPs in buyer payloads, and special-category GDPR Art. 9 data.
- **Frequency of Processing:** Continuous for active integrations; hourly UTC frozen epoch snapshots for aggregate exports.
