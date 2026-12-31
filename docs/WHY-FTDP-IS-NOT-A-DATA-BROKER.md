# Why Fair Trade Data Protocol (FTDP) Is Not a Traditional Data Broker

> **Legal Notice:** This memorandum is a plain-English architectural briefing prepared for legal, privacy, and procurement teams evaluating the **Fair Trade Data Protocol ("FTDP")**. **It is not legal advice.** Data-broker definitions, registration thresholds, and "sale" / "sharing" interpretations vary by jurisdiction and use case. Organizations should consult independent privacy counsel regarding their specific legal obligations (including California Delete Act / CPPA, Vermont, Texas, Oregon, Nevada, GDPR/UK GDPR, ePrivacy, and FTC guidance).

---

## Executive Summary

Enterprise procurement teams rightly scrutinize any external behavioral data source under data-broker, GDPR, and CCPA/CPRA rules. **Traditional third-party identity data brokers** scrape, purchase, or stitch together personal identifiers (emails, phone numbers, physical addresses, cookies, IP addresses, mobile ad IDs) into shadow dossiers on individuals and resell those profiles without a direct consent relationship.

**FTDP is architected to eliminate individual profile resale entirely.** Participating first-party websites collect strictly consented behavioral signals (`FTDP_CONSENT_V1`), strip direct identifiers before aggregation, enforce a **`k >= 20` minimum cohort floor**, add **Discrete Gaussian zero-concentrated differential privacy (zCDP)** noise, and expose **only aggregate cohort statistics (`piiFields: 0`)** to buyers — backed by user-side, permissionless revocation on Solana L1.

---

## Side-by-Side Comparison

| Dimension | Traditional Third-Party Data Broker | Fair Trade Data Protocol (FTDP) |
| --- | --- | --- |
| **Source of Data** | Scraped web data, resold lists, ad-tech bidstream exhaust, cross-site tracking pixels | First-party B2B websites & publishers verified via DNS TXT (`_ftdp-verify`) with explicit snippet consent flags |
| **Consent Provenance** | Opaque or chained third-party attestations; hard to audit | Opt-In Consent Merkle Tree + signed **`FTDP_CONSENT_V1`** query receipts; Global Privacy Control (GPC) immediately sets `consentFlags: "0"` |
| **Identifiers Sold to Buyers** | Hashed/raw emails, MAIDs (IDFA/AAID), IPs, third-party cookies, household graphs | **None (`piiFields: 0`)** — zero raw emails, phone numbers, names, IPs, cookies, or device IDs in Data Union or warehouse export outputs |
| **Row-Level Profiles** | Yes — individual dossiers sold or matched per user | **No** — buyers receive frozen hourly aggregate cohort buckets only (topic, engagement, channel, device class, coarse region) |
| **Minimum Group Size** | Often 1 (individual targeting) | **`k >= 20` distinct actors** per released bucket with complementary suppression & residual-`k` coarse region rollup |
| **Mathematical Privacy** | None or ad-hoc hashing (vulnerable to linkage/rainbow tables) | HMAC-seeded **Discrete Gaussian (zCDP)** noise, contribution clamping (`<= 3` events/`uidHash`/epoch), rolling 7-day cross-epoch budget (`> 6` distinct epochs blocked with HTTP `429`) |
| **Sensitive Input Protection** | Varies; often collects checkout/form context | Browser snippet (`ftdp-snippet.js`) hard-blocks passwords, cards, CVVs, SSNs, file inputs, and auth/session/JWT cookies before transmission |
| **Optional First-Party PII** | Commingled with ad-broker identity graph | Physically separated in local-only **`FtdpPiiVault`** (AES-256-GCM per `(deploymentId, kmsKeyVersion)` with `deploymentId` AAD; optional client-wrapped `v1-client:` key); blocked from DefraDB P2P replication & buyer queries |
| **Revocation & Deletion** | Slow manual opt-out portals; downstream copies persist | Local-hash `FTDP.recordRevocation()` (zero plaintext email transmitted) + permanent erasure + irreversible tombstone + permissionless **Solana L1 Force-Revoke Escape Hatch** + `ftdp-deletion-certificate.v1` |
| **AI / Regulatory Lineage** | Rarely disclosed | Optional **EU AI Act Article 53** signed training lineage manifests (`/v1/lineage/manifests`, `/v1/lineage/manifests/:id/verify`) |
| **Revenue & Incentives** | Broker captures margin; source websites often receive $0 | Non-custodial USDC settlement split: **96.5% to participating B2B websites / 3.5% Foundation**; zero utility tokens |
| **Auditability** | Black-box proprietary pipeline | Open-source **MIT / Apache-2.0** repository, verifiable zero-PII Arweave/Solana receipts, fail-closed `scanForRawPii` checks |

---

## Six Architectural Reasons Counsel Often Distinguishes FTDP

### 1. Consent-Gated Behavioral Signals (`FTDP_CONSENT_V1`)
Every behavioral signal stored in `FtdpAnonRecord` carries a visitor consent bitmask (Analytics bit `0`, News Data Union bit `1`, AI Training bit `2`, Ad Personalization bit `3`, Karma/Reputation bit `4`). On `fairtradedata.org`, Ad Personalization is **off by default** and third-party ad cookies are disabled (`cookies: false`). Whenever a visitor's browser sends a **Global Privacy Control (GPC)** signal, consent drops immediately to `"0"`. Authorized queries emit verifiable **`FTDP_CONSENT_V1`** receipts anchored to the union's Opt-In Consent Merkle Root — giving procurement teams provable lineage rather than trusting a broker's PDF attestation.

### 2. Zero Raw PII in Buyer Outputs (`piiFields: 0`)
Buyers never receive:
- Email addresses (plaintext or unsalted/re-linkable hashes);
- IP addresses or precise GPS coordinates (region filters roll up to coarse cohorts such as `GLOBAL`, `US`, or `US-CA` only when `k >= 20` is satisfied);
- Third-party advertising cookies or mobile advertising IDs;
- Phone numbers, legal names, physical addresses, or individual event rows.

Warehouse exports (`ftdp-warehouse-export.v1` for Snowflake, BigQuery, and Databricks) explicitly declare `pii_fields = 0` on every row and pass a fail-closed PII scanner prior to delivery.

### 3. Strong Anti-Reconstruction Controls (`k >= 20` + Discrete Gaussian zCDP)
Simple "anonymization" fails when an adversary queries overlapping filters or averages repeated snapshots over time. In production (`antiReconstructionStrict`), FTDP combines five layers:
1. **`k >= 20` actor floor** with complementary suppression so no single small bucket leaks by subtraction;
2. **Residual-`k` region rollup** automatically aggregating sparse geographies upward until `k >= 20` holds;
3. **Contribution clamping** (`<= 3` events per `uidHash` per hourly epoch) so outliers cannot dominate counts;
4. **Frozen hourly UTC epochs** (repeat queries in the same hour return the exact same noised snapshot at zero additional privacy loss); and
5. **Deterministic HMAC-seeded Discrete Gaussian (zCDP) noise** plus a **rolling 7-day cross-epoch query budget** blocking patient differencing across more than `6` distinct hourly epochs (HTTP `429`).

### 4. Censorship-Resistant User Revocation
With typical brokers, submitting an opt-out relies on trusting the broker to honor it. In FTDP:
- `FTDP.recordRevocation()` hashes the subject's identifier locally in the browser (no plaintext email leaves the device), deletes the owner-only `compliance-contact` AES-256-GCM envelope (GDPR Art. 17 erasure), and records an irreversible zero-PII tombstone.
- The **Solana L1 Force-Revoke Escape Hatch** lets any user publish a signed SPL Memo v2 opt-out directly on Solana even if an operator ignores a request. Nodes ingest those revocations (including via optional Helius webhooks) and automatically exclude revoked hashes from future epoch proofs.
- `ftdp-deletion-certificate.v1` produces a SHA-256-digested timeline tracking downstream sub-processor acknowledgments (`T+<seconds>`) and Groth16 epoch exclusion.

### 5. GDPR, CCPA/CPRA & Optional EU AI Act Alignment
- **GDPR / UK GDPR:** Supports data minimization (Art. 5(1)(c)), privacy by design and default (Art. 25), encryption & pseudonymization (Art. 32), right to erasure (Art. 17), and Article 28 processing separation via `docs/ENTERPRISE-DPA.md`.
- **CCPA / CPRA:** Designed to separate first-party Service Provider vault processing (`FtdpPiiVault`, prohibited from selling/sharing) from truly de-identified, DP-noised aggregate statistical outputs (`k >= 20`, Discrete Gaussian zCDP).
- **EU AI Act Article 53:** Optional training lineage manifests (`/v1/lineage/manifests`, `/v1/lineage/manifests/:id/verify`) allow AI labs and model builders to document provenance of authorized, non-PII training datasets.

### 6. Honest Open-Source Transparency
Because FTDP is MIT / Apache-2.0 licensed, legal and security teams do not have to rely solely on vendor marketing. Every privacy guard (`node/src/agentic/x402.ts`, `privacyMath.ts`, `piiGuard.ts`, `forceRevoke.ts`, `postSsl.ts`, `warehouseExports.ts`) and smart contract is publicly inspectable.

---

## Important Legal & Technical Caveats (Please Read Carefully)

To ensure honest, counsel-ready transparency, procurement teams should note the following caveats:

1. **Not Legal Advice / Jurisdiction-Specific Thresholds:** Whether FTDP, a participating publisher, or a downstream buyer triggers **data-broker registration statutes** (such as the **California Delete Act / CPPA**, Vermont, Texas, Oregon, or Nevada) or constitutes a "sale" / "sharing" under CCPA/CPRA or "processing of personal data" under GDPR depends on statutory definitions, contractual relationships, and how the data is used. In particular:
   - Some state laws evaluate whether an entity *collects and sells personal information about consumers with whom it does not have a direct relationship* — counsel should confirm whether de-identified, `k >= 20`, zCDP aggregate cohorts qualify for applicable statutory exemptions (e.g., CCPA's "deidentified" / "aggregate consumer information" definitions, which also require contractual commitments not to attempt re-identification).
   - **Buyers must contractually commit not to attempt re-identification** or combine FTDP cohorts with external identity graphs to single out individuals.
2. **Optional First-Party Compliance Contact Lists:** If a participating website explicitly enables `compliance` mode / `data-ftdp-compliance-list` to retain owner-only encrypted contacts (`FtdpPiiVault` / `compliance-contact`) and exports them to its own HubSpot/Klaviyo/Mailchimp/SendGrid/Twilio accounts, *that website* acts as a Controller handling personal data for those CRM flows — separate from FTDP's zero-PII Data Union cohorts.
3. **Current Cryptographic & Audit Maturity (Guarded Beta):**
   - FTDP's browser-verifiable BLS12-381 Groth16 proofs currently run on the default dev SRS (`deterministic-dev-default` / `soundness: "dev-attestation-only"`). A live 3+ party MPC ceremony (`docs/GROTH16-CEREMONY.md`) is prepared in code and pending execution.
   - Internal pre-audit remediation (INT-01–INT-05) is complete (`docs/SECURITY-AUDIT-BRIEF.md`); an independent third-party firm audit is pending.
   - SOC 2 Type II certification is **planned**, not currently held.
4. **Statistical Privacy Is Not Magic:** Differential privacy and `k >= 20` substantially reduce re-identification risk, but regulators (e.g., FTC, EDPB) assess anonymization holistically against available auxiliary data and contractual safeguards. Always have your privacy counsel sign off on your specific deployment and order form.

---

## Companion Documents

- Enterprise Data Processing Agreement template: [`docs/ENTERPRISE-DPA.md`](./ENTERPRISE-DPA.md)
- Pre-Audit Security Brief & Contract Inventory: [`docs/SECURITY-AUDIT-BRIEF.md`](./SECURITY-AUDIT-BRIEF.md)
- Groth16 Multi-Party Ceremony Runbook: [`docs/GROTH16-CEREMONY.md`](./GROTH16-CEREMONY.md)
- 30-Day Design Partner Pilot Kit: [`docs/DESIGN-PARTNER-PILOT-KIT.md`](./DESIGN-PARTNER-PILOT-KIT.md)
