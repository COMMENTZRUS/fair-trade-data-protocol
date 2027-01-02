# FTDP 30-Day Design Partner Pilot Kit

A practical, procurement-ready kit for onboarding our **first 1–3 paying commercial buyers ($500–$2,500 / month)** onto Fair Trade Data Protocol ("**FTDP**") zero-PII behavioral Data Unions — with honest KPIs, real integration endpoints, clear exit terms, and a blank fillable case-study template.

> **Integrity Rule:** Never publish fabricated CTR, CVR, CPA, revenue, or audience numbers. Every performance slot below is intentionally blank and marked `[MEASURE — DO NOT FABRICATE]` until recorded from a live run and approved by the customer.

---

## 1. Pilot Scope & Guardrails

### In Scope
- Access to **1–3 agreed FTDP Data Unions** (e.g., `ftdp-panorama-behavioral-ad-union`, `du_topnews_crypto_pulse`, or custom agreed vertical union).
- Strictly **zero-PII, `k >= 20`, Discrete Gaussian zCDP** aggregate behavioral cohorts (`piiFields: 0`) with hourly UTC frozen epochs.
- **Cryptographic `FTDP_CONSENT_V1` query receipts** for every paid query/epoch exported.
- Choice of **one primary onboarding path** (REST/x402 API, Streamable-HTTP MCP, or `ftdp-warehouse-export.v1` Snowflake/BigQuery/Databricks export) plus optional read-only dashboard access.
- Weekly 20-minute sync during the live run + final Day 30 ROI readout deck.
- Draft [`docs/ENTERPRISE-DPA.md`](./ENTERPRISE-DPA.md) and [`docs/WHY-FTDP-IS-NOT-A-DATA-BROKER.md`](./WHY-FTDP-IS-NOT-A-DATA-BROKER.md) review package.

### Out of Scope
- Raw emails, phone numbers, names, IP addresses, third-party cookies, device IDs (IDFA/AAID), or individual row-level user profiles.
- Any attempt to re-identify individuals or join cohort outputs with external identity graphs (explicitly prohibited).
- Guaranteed ad-performance lift prior to live holdout/A-B measurement.
- Custom smart-contract development or utility token exposure (FTDP settles strictly in **USDC** or **Stripe card/invoice**; zero utility tokens).

---

## 2. Pilot Pricing Tiers

| Tier | Monthly Fee (30-Day Pilot) | Included Access | Annual Conversion Credit |
| --- | --- | --- | --- |
| **Explorer Pilot** | **$500 / mo** | 1 Data Union · REST API or CSV/NDJSON pull · up to `[CONFIRM QUOTA]` queries/epoch pulls · 1 weekly check-in · `FTDP_CONSENT_V1` receipts | **100% credited** toward a signed 12-month annual plan within 30 days of readout |
| **Growth Pilot** | **$1,500 / mo** | Up to 2 Data Unions · REST API + Streamable-HTTP MCP + Snowflake/BigQuery/Databricks export manifest · signed webhook push · dedicated Slack/email channel | **100% credited** toward a signed 12-month annual plan within 30 days of readout |
| **Enterprise Pilot** | **$2,500 / mo** | Up to 3 Data Unions + optional private/clean-room scoping · full warehouse push + EU AI Act Art. 53 lineage manifest walkthrough · counsel review call on DPA/broker memo · co-authored case study option | **100% credited** toward a signed 12-month annual plan within 30 days of readout |

- **Payment Rails:** Stripe card / invoice (`/v1/billing/stripe/*`) or USDC (`solana-usdc` / `ethereum-usdc`; protocol Data Union split is **95% participating B2B websites / 5% FTDF**).
- **No Auto-Lock-In:** Pilot terminates cleanly at Day 30 unless converted to a monthly or annual Order Form.
- **Commercial Terms Placeholder:** `[TO BE CONFIRMED BY SALES / LEGAL — exact query quota, SLA remedies, tax handling, and annual commitment floor]`.

---

## 3. 30-Day Timeline

| Phase | Days | Milestones & Deliverables | Owner |
| --- | --- | --- | --- |
| **1. Onboarding & Baseline** | **Days 1–5** | Execute Pilot Order Form + counsel review of DPA/memo; select Data Union(s) & region filter; provision API key / Enterprise Invoice / MCP endpoint / warehouse schema; capture **pre-pilot blind contextual baseline**; verify `FTDP_CONSENT_V1` receipt & `pii_fields = 0` on sample export. | FTDP Solutions + Buyer Engineering & Legal |
| **2. Live Run & Monitoring** | **Days 6–25** | Run controlled A/B or holdout campaign (FTDP behavioral cohorts vs. blind contextual baseline); ingest hourly UTC epochs; monitor cohort freshness, `k >= 20` suppression rates, and bot/PII rejection logs; hold Day 12 & Day 19 check-ins. | Buyer Growth/Data Team + FTDP Ops |
| **3. ROI Readout & Decision** | **Days 26–30** | Freeze measurement window; compute CTR, CVR, and CPA delta vs. baseline; review privacy/compliance receipt audit trail; deliver Day 30 Readout Report; decide: convert to annual (apply 100% pilot credit), extend 30 days, or clean exit; optionally approve anonymized/named case study. | Executive Sponsors + FTDP |

---

## 4. Success KPIs & Measurement Rubric

Keep **protocol-guaranteed technical invariants** clearly separated from **campaign-measured commercial KPIs**:

### A. Commercial KPIs (Buyer vs. Blind Contextual Baseline)

| KPI | Definition | Target (Discuss at Kickoff) | Actual Result |
| --- | --- | --- | --- |
| **CTR Lift (%)** | `(FTDP CTR − Baseline CTR) / Baseline CTR` | `[SET AT KICKOFF]` | `[MEASURE — DO NOT FABRICATE]` |
| **CVR Lift (%)** | `(FTDP CVR − Baseline CVR) / Baseline CVR` | `[SET AT KICKOFF]` | `[MEASURE — DO NOT FABRICATE]` |
| **CPA Change (%)** | `(FTDP CPA − Baseline CPA) / Baseline CPA` | `[SET AT KICKOFF — negative is better]` | `[MEASURE — DO NOT FABRICATE]` |
| **Incremental Qualified Traffic / Revenue** | Net delta over holdout/contextual cell | `[SET AT KICKOFF]` | `[MEASURE — DO NOT FABRICATE]` |
| **Attribution Confidence** | Sample size, p-value / holdout duration | `[SET AT KICKOFF — min 2 weeks live]` | `[MEASURE — DO NOT FABRICATE]` |

### B. Operational, Privacy & Quality SLAs

| Metric | How Verified | Pilot Expectation | Actual Result |
| --- | --- | --- | --- |
| **Epoch Freshness** | `freshness_timestamp` delta in `ftdp-warehouse-export.v1` | Hourly UTC frozen epochs (`3600s` cadence) | `[MEASURE — DO NOT FABRICATE]` |
| **Raw PII Leakage Rate** | Automated `scanForRawPii` + `pii_fields` column audit | **0% (`piiFields: 0` hard invariant)** | `[VERIFY IN LIVE LOGS]` |
| **Bot / Spoofed Traffic Rejection Rate** | Ingest/snippet guard + metering rejection counts | Tracked & reported in Day 30 readout | `[MEASURE — DO NOT FABRICATE]` |
| **Cohort Coverage (`k >= 20` Pass Rate)** | `suppressed_buckets` vs. total requested buckets | `[SET AT KICKOFF per target region/topic]` | `[MEASURE — DO NOT FABRICATE]` |
| **Consent Receipt Verification** | Valid **`FTDP_CONSENT_V1`** receipt on 100% of billed pulls | **100%** verified | `[VERIFY IN LIVE LOGS]` |

> **Cross-Epoch DP Budget Reminder:** In strict anti-reconstruction mode, repeated pulls inside the same hourly UTC epoch consume zero additional privacy budget; pulling across `> 6` distinct hourly epochs within a rolling 7-day window per `(unionId, topic, buyerKey)` triggers HTTP `429` by design. Plan ingestion cadences accordingly during kickoff.

---

## 5. Three Technical Onboarding Paths

> **Hosted API Base URL:** Currently `https://ftdp-node-production.up.railway.app`. Transition to `https://api.fairtradedata.org` is pending Railway custom domain CNAME and `VITE_FTDP_NODE_URL` cutover.

### Path A — REST / x402 API (Fastest Start: ~15 Minutes)
1. Provision a scoped buyer API key (`read:catalog`, `query:union`), pay-per-query x402 USDC client, or Enterprise Invoice (`unstoppablecodeventurestudio@gmail.com`).
2. Discover live unions and schemas via `GET /.well-known/agent.json` or `GET /llms.txt`.
3. Pull zero-PII cohorts via the Data Union x402/API query routes and archive each returned **`FTDP_CONSENT_V1`** receipt alongside your campaign log.
4. For card/invoice onboarding without a crypto wallet, check `GET /v1/billing/stripe/status?unionId=<unionId>`.

### Path B — Streamable-HTTP MCP (AI Agents & Internal Copilots: ~15 Minutes)
Connect any MCP-compatible client (e.g., Claude, Cursor, custom agent runner, `@ftdp/agent-sdk`) to `<API_BASE_URL>/mcp`. FTDP exposes **13 live MCP tools**:
- Discovery & Samples: `ftdp_whoami`, `ftdp_list_unions`, `ftdp_inspect_union_schema`, `ftdp_get_union_sample`, `ftdp_get_contributor_stats`, `ftdp_get_kya_reputation`, `ftdp_list_rfds`
- Queries & Context: `ftdp_query_union`, `ftdp_read_user_context`
- Cryptographic Verification: `ftdp_verify_consent_receipt`, `ftdp_verify_compliance_epoch`, `ftdp_verify_model_lineage`, `ftdp_verify_capability`

### Path C — Warehouse Export (Snowflake / BigQuery / Databricks: ~30–60 Minutes)
FTDP natively ships the **`ftdp-warehouse-export.v1`** schema with explicit column mappings for **Snowflake**, **BigQuery**, and **Databricks** (`node/src/agentic/warehouseExports.ts`):

| Endpoint | Method | Purpose |
| --- | --- | --- |
| `/v1/exports/unions/:id/manifest.json` | `GET` | Fetch typed schema manifest (`snowflakeType`, `bigqueryType`, `databricksType`), freshness metadata, and optional `?region=` preview |
| `/v1/exports/unions/:id/data.ndjson` | `GET` | Stream zero-PII cohort rows (`?sinceEpoch=`, `?region=`, `?limit=` up to `1000`) as NDJSON |
| `/v1/exports/unions/:id/data.csv` | `GET` | Download zero-PII cohort rows as CSV for Snowflake `COPY INTO`, BigQuery `bq load`, or Databricks `Auto Loader` |
| `/v1/exports/unions/:id/push` | `POST` | Push signed export batch to an SSRF-validated customer ingestion webhook |

**Canonical Columns (Guaranteed `pii_fields = 0`):** `record_type`, `union_id`, `epoch_id`, `freshness_timestamp`, `region_cohort`, `dimension`, `bucket_key`, `signal_count`, `share_pct`, `avg_active_read_seconds`, `contributor_count`, `k_threshold` (`20`), `pii_fields` (`0`), `suppressed_buckets`.

---

## 6. Fillable Case Study Template — Panorama + TopNews / UnstoppableCode

> **DO NOT PUBLISH WITH PLACEHOLDERS OR ESTIMATES.** Complete every bracketed cell strictly from audited Day 1–30 logs and obtain written permission from participating publishers/buyers before external distribution.

### Case Study Header
- **Title:** `[MEASURE — e.g., "<Buyer Name> Evaluates Zero-PII Behavioral Cohorts vs. Blind Contextual Across Panorama & TopNews/UnstoppableCode"]`
- **Pilot Window:** `[YYYY-MM-DD]` to `[YYYY-MM-DD]` (`[N]` live days)
- **Pilot Tier & Payment Rail:** `[Explorer $500 / Growth $1,500 / Enterprise $2,500]` · `[Stripe / Solana USDC / Ethereum USDC]`
- **Participating Data Unions:**
  - `ftdp-panorama-behavioral-ad-union` — *Panorama Behavioral & Shopping Intent* (partner domain: `panoramaprotocol.com` — `[CONFIRM LIVE CONTRIBUTOR STATUS]`)
  - `du_topnews_crypto_pulse` — *News, Media & Crypto Pulse* (first-party publisher pool, e.g. TopNews & `unstoppablecode.com` — `[CONFIRM LIVE CONTRIBUTOR STATUS]`)
- **Integration Path Used:** `[REST/x402 API / Streamable-HTTP MCP / Snowflake / BigQuery / Databricks]`
- **Attribution Approved By:** `[Buyer Name / Title / Date]` · `[Publisher Name / Title / Date]`

### 1. The Challenge
- **Buyer goal:** `[DESCRIBE CAMPAIGN OBJECTIVE, TARGET AUDIENCE VERTICAL, AND REGION]`
- **Previous baseline:** `[e.g., blind contextual placements / third-party cookie depreciation / compliance blocker]`
- **Why zero-PII mattered:** `[e.g., legal/procurement prohibition on third-party identity brokers]`

### 2. Pilot Setup & Privacy Verification
- **Control / Baseline Cell:** `[DESCRIBE EXACT CONTEXTUAL OR HOLDOUT CELL]`
- **Test Cell (FTDP):** `[UNION ID(S), TOPICS, REGION COHORTS, EPOCH CADENCE]`
- **Total Spend — Control / Test:** `[MEASURE — DO NOT FABRICATE]` / `[MEASURE — DO NOT FABRICATE]`
- **Impressions / Requests — Control / Test:** `[MEASURE — DO NOT FABRICATE]` / `[MEASURE — DO NOT FABRICATE]`
- **Privacy Verification Check:**
  - `pii_fields` verified across all pulls: `[MEASURE — DO NOT FABRICATE]` (expected: `0`)
  - `FTDP_CONSENT_V1` receipts validated: `[MEASURE — DO NOT FABRICATE]` / `[TOTAL]`
  - Sample Arweave / Solana anchor TX (zero-PII receipt): `[INSERT LIVE TX LINK]`

### 3. Measured Results (30-Day Live Run)

| Metric | Blind Contextual Baseline | FTDP Zero-PII Cohort | Delta (Abs / %) |
| --- | --- | --- | --- |
| **CTR** | `[MEASURE — DO NOT FABRICATE]` | `[MEASURE — DO NOT FABRICATE]` | `[MEASURE — DO NOT FABRICATE]` |
| **CVR** | `[MEASURE — DO NOT FABRICATE]` | `[MEASURE — DO NOT FABRICATE]` | `[MEASURE — DO NOT FABRICATE]` |
| **CPA** | `[MEASURE — DO NOT FABRICATE]` | `[MEASURE — DO NOT FABRICATE]` | `[MEASURE — DO NOT FABRICATE]` |
| **Qualified Clicks / Leads** | `[MEASURE — DO NOT FABRICATE]` | `[MEASURE — DO NOT FABRICATE]` | `[MEASURE — DO NOT FABRICATE]` |
| **Epoch Freshness (Median / P95)** | N/A | `[MEASURE — DO NOT FABRICATE]` | — |
| **Bot / Invalid / PII Rejections** | `[MEASURE — DO NOT FABRICATE]` | `[MEASURE — DO NOT FABRICATE]` | — |
| **USDC Settled to Publishers (95% share)** | N/A | `[MEASURE — DO NOT FABRICATE]` | — |

### 4. Customer & Publisher Quotes (Optional)
> `"[REAL APPROVED QUOTE FROM BUYER — DO NOT FABRICATE]"`
> — `[Name, Title, Company]`

> `"[REAL APPROVED QUOTE FROM TOPNEWS / UNSTOPPABLECODE / PANORAMA — DO NOT FABRICATE]"`
> — `[Name, Title, Publisher]`

### 5. What We Learned & Next Steps
- **What worked:** `[SUMMARIZE VERIFIED FINDINGS]`
- **Constraints / friction found:** `[e.g., k>=20 suppression on narrow geos, DP budget pacing, API domain migration]`
- **Post-pilot decision:** `[Convert to Annual / Extend / Exit]`

---

## 7. Pre-Launch Sign-Off Checklist

- [ ] Pilot Order Form executed with tier (`$500` / `$1,500` / `$2,500`), annual credit clause, and payment rail (Stripe or USDC).
- [ ] Buyer legal/privacy reviewed [`docs/ENTERPRISE-DPA.md`](./ENTERPRISE-DPA.md) and [`docs/WHY-FTDP-IS-NOT-A-DATA-BROKER.md`](./WHY-FTDP-IS-NOT-A-DATA-BROKER.md) (including guarded-beta status: `deterministic-dev-default` pending MPC ceremony, internal vs. pending external audit, SOC 2 Type II planned).
- [ ] Buyer accepted non-re-identification covenant (no linkage with external identity graphs).
- [ ] Baseline cell, attribution window, and Day 30 decision owner confirmed in writing.
- [ ] Integration smoke test passed (`FTDP_CONSENT_V1` receipt verified, `pii_fields === 0`, hourly epoch cadence tested).
- [ ] Written logo/quote permission policy agreed (anonymous vs. named case study).
