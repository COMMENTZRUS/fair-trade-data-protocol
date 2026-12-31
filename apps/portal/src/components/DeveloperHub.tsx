import React, { useEffect, useMemo, useState } from "react";
import { cleanBaseUrl, isDefaultNodeOrigin, isSafeNodeBaseUrl, safeNodeFetch } from "../lib/api";
import {
  computeFlagMask,
  DEVNET_E2E_PAYOUT_TX_URL,
  ETH_MAINNET_USDC_ADDRESS,
  LIVE_ZK_VALIDIUM_PROOFS,
  SOLANA_DEVNET_PROGRAMS,
  SOLANA_MAINNET_PROGRAMS,
  SOLANA_MAINNET_USDC_MINT,
  STANDARD_CONSENT_FLAGS,
} from "../lib/constants";
import { truncateAddress } from "../lib/format";
import { buildSnippetCode } from "../lib/snippet";
import { AutoCaptureConfig, DataUnion, Deployment, DomainRecord } from "../lib/types";
import { ProtocolFlowDiagram } from "./Graphics";
import { PanoramaMark } from "./UnionFeedIcon";

export type { DomainRecord };

const API_EXAMPLES_BASE = cleanBaseUrl(
  (import.meta.env.VITE_FTDP_API_URL as string) || "https://api.fairtradedata.org"
);

type WarehouseTool = "snowflake" | "bigquery" | "databricks" | "pandas";

interface DeveloperHubProps {
  nodeUrl: string;
  setNodeUrl: (u: string) => void;
  hasBearerJwt?: boolean;
  allowCustomOriginJwt?: boolean;
  setAllowCustomOriginJwt?: (allow: boolean) => void;
  nodeOnline: boolean;
  defradbConnected: boolean;
  refreshFromNode: () => void;
  deployments: Deployment[];
  selectedDepId: string;
  setSelectedDepId: (id: string) => void;
  onCreateDeployment: (siteName: string, orgName: string, unionId: string) => Promise<void>;
  domains: DomainRecord[];
  activeDomain: DomainRecord | null;
  setActiveDomain: (d: DomainRecord | null) => void;
  domainInput: string;
  setDomainInput: (s: string) => void;
  registerDomainChallenge: (e: React.FormEvent) => void;
  verifyDomainChallenge: (domain: string) => void;
  flagBits: number[];
  setFlagBits: React.Dispatch<React.SetStateAction<number[]>>;
  merkleRoot: string;
  eventTopic: string;
  setEventTopic: (s: string) => void;
  emitSampleRecord: () => void;
  autoCapture: AutoCaptureConfig;
  setAutoCapture: React.Dispatch<React.SetStateAction<AutoCaptureConfig>>;
  unions: DataUnion[];
  runUnionMetering: (unionId: string) => void;
  meterResult: Record<string, unknown> | null;
  solanaWallet: string;
  copyText: (label: string, text: string) => void;
  githubUrl: string;
}

type DocSectionId =
  | "quickstart"
  | "architecture"
  | "agentic"
  | "sdk"
  | "api"
  | "warehouse"
  | "privacy-spec"
  | "compliance"
  | "zk-validium"
  | "retargeting"
  | "solana-contracts"
  | "evm-contracts"
  | "self-host"
  | "sandbox";

const DOC_NAV_GROUPS: Array<{
  group: string;
  items: Array<{ id: DocSectionId; label: string; badge?: string; keywords: string }>;
}> = [
  {
    group: "Getting Started",
    items: [
      { id: "quickstart", label: "Quickstart (5-Min Setup)", badge: "Start", keywords: "html shopify wordpress react nextjs dns txt snippet" },
      { id: "architecture", label: "Protocol Architecture", keywords: "defradb crdt flow layers ports lensvm schema federated replica arweave validium" },
    ],
  },
  {
    group: "SDK & APIs",
    items: [
      { id: "agentic", label: "Agentic Economy (x402 & MCP)", badge: "New", keywords: "x402 402 mcp agent sdk ftdp_agt llms.txt agent.json receipt consent steward kill switch kya rfd a2a webhooks zk groth16 risc0" },
      { id: "sdk", label: "TypeScript SDK (@ftdp/sdk)", badge: "Dual ESM/CJS", keywords: "solana pda anchor web3 evm client isClaimableSolanaWallet import cli vault key x-ftdp-user-vault-key arweave" },
      { id: "api", label: "REST API Reference", badge: "142 Routes", keywords: "http endpoints curl health records deployments csv analytics jwt x402 mcp kya rfd webhooks zk light node living history backfill chat arweave validium force-revoke vault key helius retargeting stripe" },
      { id: "warehouse", label: "Load Into Your Warehouse", badge: "SQL / Python", keywords: "warehouse snowflake bigquery databricks pandas manifest.json data.ndjson data.csv push s3 webhook auto loader copy into" },
      { id: "privacy-spec", label: "Privacy Firewall & Consent", keywords: "pii vault aes-256-gcm merkle bitmask gdpr ccpa csv hashed autocomplete jwt referrer vault key x-ftdp-user-vault-key v1-client force-revoke" },
      { id: "compliance", label: "Compliance PaaS & Smart Contacts", badge: "v1.8.0", keywords: "gdpr ccpa cpra tcpa eu ai act compliance opt-in revocation smart contact list hubspot klaviyo mailchimp shopify wordpress manifest ftdp-consent.json legal-text 2026-04-v1 deletion certificate tombstone groth16 risc0 ftdp_verify_compliance_epoch" },
      { id: "zk-validium", label: "ZK-Validium, Arweave & Escape Hatch", badge: "v3.3", keywords: "zk validium arweave ans-104 turbo solana memo escape hatch force revoke revocation groth16 bls12-381 risc0 light node living history" },
      { id: "retargeting", label: "Zero-PII Retargeting & Region Cohorts", badge: "v3.13.0", keywords: "retargeting panorama quiet offerbox region regioncohorts us-et us-pt ca-on k>=20 auto-rollup lookalikes suppressions already bought abandonments context-slot getcontextslot attention tier nullifier blind follow" },
    ],
  },
  {
    group: "Smart Contracts",
    items: [
      { id: "solana-contracts", label: "Solana Mainnet Programs", badge: "Live", keywords: "admin-union spl-union anchor 0.30.1 0.32.1 token-2022 usdc" },
      { id: "evm-contracts", label: "EVM MultiSplitter & AutoPull", keywords: "solidity 1e30 releaseUnallocated cascading tier-1 tier-2" },
    ],
  },
  {
    group: "Operations & Tools",
    items: [
      { id: "self-host", label: "Self-Hosting & Docker", keywords: "docker compose railway defradb env mainnet pda fail-fast federated replica arweave privy force-revoke" },
      { id: "sandbox", label: "Live Interactive Sandbox", badge: "Try Live", keywords: "test ingest dns verify snippet metering" },
    ],
  },
];

const API_ENDPOINTS = [
  { group: "Health & SDK", method: "GET", path: "/health", desc: "Node health, storageDriver ('defradb' | 'local'), settlementRails, and live defradbConnected status" },
  { group: "Health & SDK", method: "GET", path: "/sdk/ftdp-snippet.js", desc: "Hosted zero-dependency auto-capture & compliance <head> browser snippet (v1.8.0 — topics, SPA, ecommerce, video/audio, UX/Web Vitals, Cookie Bridge, AUTO region detection & zero-email revocations)" },
  { group: "Compliance PaaS", method: "POST", path: "/v1/compliance/simulate", desc: "Public no-login live Groth16 exclusion proof & Smart Contact List simulator" },
  { group: "Compliance PaaS", method: "POST", path: "/v1/compliance/opt-ins", desc: "Ingest timestamped consent opt-in proof (SHA-256 subjectHash + policyHash; optional email encrypted via AES-256-GCM)" },
  { group: "Compliance PaaS", method: "POST", path: "/v1/compliance/revocations", desc: "Ingest opt-out / GDPR Art. 17 erasure (permanently deletes encrypted contact envelope & records tombstone)" },
  { group: "Compliance PaaS", method: "GET", path: "/v1/compliance/deployments/:id/overview", desc: "Owner/scoped-agent compliance overview: active/revoked counts, Merkle roots & recent epochs" },
  { group: "Compliance PaaS", method: "GET", path: "/v1/compliance/deployments/:id/smart-contacts", desc: "Owner/scoped-agent Smart Contact List feed (format=json|csv|hubspot|klaviyo|mailchimp; auto-excludes revoked users)" },
  { group: "Compliance PaaS", method: "POST", path: "/v1/compliance/deployments/:id/epochs/prove", desc: "Generate 196B BLS12-381 Groth16 + RISC Zero exclusion proof over active & revocation Merkle roots" },
  { group: "Compliance PaaS", method: "GET", path: "/v1/compliance/epochs/:epochId/verify", desc: "Public zero-PII regulator verification for compliance audit epochs" },
  { group: "Compliance PaaS", method: "GET", path: "/v1/compliance/proofs/:consentProofHash/verify", desc: "Public zero-PII single opt-in proof verifier with Merkle inclusion path" },
  { group: "Compliance PaaS", method: "GET", path: "/v1/compliance/tiers", desc: "Compliance Suite SaaS tiers & annual 15%-off pricing (Free $0/10k records per yr, Growth $99/mo or $1,009.80/yr, Enterprise $599/mo or $6,109.80/yr)" },
  { group: "Compliance PaaS", method: "GET", path: "/v1/compliance/subscriptions", desc: "List active & historical Compliance Suite subscriptions for the authenticated owner" },
  { group: "Compliance PaaS", method: "GET", path: "/v1/compliance/legal-text", desc: "Fetch versioned 2026-04-v1 regional opt-in/opt-out legal wording & SHA-256 hashes (?jurisdiction=AUTO)" },
  { group: "Compliance PaaS", method: "POST", path: "/v1/compliance/manifest/verify", desc: "Verify a domain's /.well-known/ftdp-consent.json padlock manifest" },
  { group: "Compliance PaaS", method: "GET", path: "/v1/compliance/headers/verify", desc: "Verify an outbound X-FTDP-Consent-Proof HTTP/SMTP compliance header in one call" },
  { group: "Compliance PaaS", method: "POST", path: "/v1/compliance/check", desc: "Real-time ESP/dialer Send-Gate (Closed-Loop Whitelist, Open-Loop Blacklist, Solana Force-Revoke & TCPA quiet hours)" },
  { group: "Compliance PaaS", method: "POST", path: "/v1/compliance/blind-campaigns", desc: "Dispatch Blind Email Relay campaign matched strictly against consented lists (zero raw emails exposed to sender)" },
  { group: "Compliance PaaS", method: "GET", path: "/v1/compliance/deployments/:id/blind-campaigns", desc: "List Blind Email Relay campaigns & delivery metrics for a deployment (owner / scoped key)" },
  { group: "Compliance PaaS", method: "GET", path: "/v1/compliance/my-opt-ins", desc: "Authenticated user cross-site opt-in history & revocation status lookup" },
  { group: "Compliance PaaS", method: "GET", path: "/v1/compliance/offerbox", desc: "Fetch active Quiet OfferBox offers matched to authenticated user opt-ins (POST /v1/compliance/offerbox/:campaignId/dismiss to hide)" },
  { group: "Compliance PaaS", method: "GET", path: "/v1/compliance/deployments/:id/plan", desc: "Inspect live Compliance Suite plan tier, billing status, annual quota & usage counters" },
  { group: "Compliance PaaS", method: "POST", path: "/v1/compliance/deployments/:id/subscribe", desc: "Start or renew Compliance Suite plan via Solana USDC x402 invoice (billingInterval: month | year)" },
  { group: "Compliance PaaS", method: "POST", path: "/v1/compliance/deployments/:id/stripe/checkout", desc: "Create Stripe Checkout Session for Compliance Suite card billing (month | year, 15% annual discount)" },
  { group: "Compliance PaaS", method: "POST", path: "/v1/compliance/deployments/:id/stripe/confirm", desc: "Confirm completed Stripe Checkout Session and activate deployment subscription" },
  { group: "Compliance PaaS", method: "POST", path: "/v1/compliance/deployments/:id/stripe/portal", desc: "Create Stripe Billing Portal session for card updates, invoices & cancellation" },
  { group: "Compliance PaaS", method: "POST", path: "/v1/compliance/stripe/webhook", desc: "HMAC-verified Stripe billing webhook (rawBody + Stripe-Signature, 300s replay window)" },
  { group: "Compliance PaaS", method: "GET/PUT", path: "/v1/compliance/deployments/:id/manifest", desc: "Read or update deployment /.well-known/ftdp-consent.json manifest & declared sub-processors" },
  { group: "Compliance PaaS", method: "GET", path: "/v1/compliance/deployments/:id/revocations", desc: "List live cascading revocation tombstones & Deletion Certificates for a deployment (owner / scoped key)" },
  { group: "Compliance PaaS", method: "GET/POST", path: "/v1/compliance/deployments/:id/webhooks", desc: "List or register deployment-scoped SSRF-guarded HMAC webhooks (CRM / Zapier / ESP sync)" },
  { group: "Compliance PaaS", method: "DELETE", path: "/v1/compliance/deployments/:id/webhooks/:webhookId", desc: "Delete a deployment-scoped compliance webhook (owner / manage:union)" },
  { group: "Compliance PaaS", method: "POST", path: "/v1/compliance/deployments/:id/webhooks/:webhookId/test", desc: "Send a signed synthetic test event to a deployment-scoped compliance webhook" },
  { group: "Compliance PaaS", method: "GET", path: "/v1/compliance/deployments/:id/plugins", desc: "Turnkey plugin blueprints for HubSpot, Klaviyo, Mailchimp, Zapier, SendGrid, Twilio, Shopify & WordPress" },
  { group: "Compliance PaaS", method: "POST", path: "/v1/compliance/revocations/:hash/ack", desc: "Submit downstream sub-processor erasure acknowledgement for a cascading revocation" },
  { group: "Compliance PaaS", method: "GET", path: "/v1/compliance/revocations/:hash/certificate", desc: "Public zero-PII Chain-of-Custody Deletion Certificate for a revocation proof hash" },
  { group: "Auth", method: "POST", path: "/api/v1/auth/privy/verify", desc: "Verify Email / Google / Embedded Wallet login token and issue 24h Bearer JWT" },
  { group: "Auth", method: "POST", path: "/api/v1/auth/solana/nonce", desc: "Issue one-time 5-minute sign-in challenge for Phantom / Solflare Ed25519 login" },
  { group: "Auth", method: "POST", path: "/api/v1/auth/solana/verify", desc: "Verify Solana Ed25519 signature and issue 24h Bearer JWT" },
  { group: "Auth", method: "POST", path: "/market_public/accounts/nonce & /verify", desc: "EIP-191 Ethereum wallet sign-in nonce + signature verification -> 24h Bearer JWT" },
  { group: "Deployments", method: "GET", path: "/api/v1/deployments", desc: "List deployments (supports ?owners=... filter for authenticated multi-website portfolios)" },
  { group: "Deployments", method: "POST", path: "/api/v1/deployments", desc: "Register a new website deployment and enroll into a target Data Union" },
  { group: "Deployments", method: "PUT", path: "/api/v1/deployments/:id", desc: "Update site name, USDC payout rail (solana-usdc | ethereum-usdc), or payout wallet" },
  { group: "Deployments", method: "DELETE", path: "/api/v1/deployments/:id", desc: "Delete a deployment and unenroll it from Data Unions (owner Bearer JWT)" },
  { group: "Deployments", method: "PUT", path: "/api/v1/deployments/:id/flags", desc: "Read or update deployment opt-in consent flag definitions" },
  { group: "Analytics", method: "GET", path: "/api/v1/deployments/:id/analytics", desc: "Real-time zero-PII event velocity, topic cohorts, Merkle root, and USDC estimates" },
  { group: "Analytics", method: "GET", path: "/api/v1/deployments/:id/export/csv", desc: "Download behavioral CSV dataset with deterministic SHA-256 hashed PII (zero raw PII)" },
  { group: "Domain Lock", method: "POST", path: "/api/v1/deployments/:id/domains", desc: "Generate _ftdp-verify.<domain> DNS TXT and <meta name=\"ftdp-verify\"> HTML ownership challenge" },
  { group: "Domain Lock", method: "POST", path: "/api/v1/deployments/:id/domains/verify", desc: "Verify DNS TXT (_ftdp-verify or apex) or homepage <meta name=\"ftdp-verify\"> tag (method: auto | dns | meta)" },
  { group: "Ingestion", method: "POST", path: "/v1/records", desc: "Ingest consent-segregated record into zero-RAM SQL + DefraDB (anon + AES-256-GCM PII vault; optional x-ftdp-user-vault-key for v1-client: zero-knowledge storage)" },
  { group: "Ingestion", method: "POST", path: "/v1/records/batch", desc: "Batch-ingest up to 500 validated records in a single DB transaction (supports async DefraDB outbox via FTDP_DEFRADB_SYNC_MODE=outbox)" },
  { group: "Consent", method: "GET", path: "/api/v1/deployments/:id/merkle/root", desc: "Fetch latest opt-in consent Merkle root and leaf count" },
  { group: "Consent", method: "GET", path: "/api/v1/deployments/:id/merkle/proof/:uidHash", desc: "Fetch verifiable double-hashed Merkle inclusion proof for a user's consent bitmask" },
  { group: "Consent", method: "POST", path: "/v1/consent/force-revoke/prepare", desc: "Build a <=566B Solana SPL Memo v2 consent force-revoke payload for user Ed25519 signing" },
  { group: "Consent", method: "POST", path: "/v1/consent/force-revoke/ingest", desc: "Submit a signed force-revoke memo payload or finalized Solana txSignature (replay-protected)" },
  { group: "Consent", method: "GET", path: "/v1/consent/revocations", desc: "Public zero-PII consent revocation Merkle root and hashed revocation log" },
  { group: "Consent", method: "POST", path: "/api/webhooks/helius/force-revoke", desc: "Instant Helius Enhanced/Raw webhook for Solana L1 consent force-revocations (Authorization: Bearer <HELIUS_WEBHOOK_SECRET>)" },
  { group: "Access Gate", method: "POST", path: "/api/v1/deployments/:id/records/read", desc: "Serve strictly anonymized records after verifying consent flags & access grant" },
  { group: "Comment v1", method: "GET", path: "/api/v1/comments/thread?targetUri=...", desc: "Read threaded discussions, average ratings, and aggregate vote score" },
  { group: "Comment v1", method: "GET", path: "/api/v1/comments/karma/:uidHash", desc: "Query portable cross-app user karma across all participating deployments" },
  { group: "Data Unions", method: "POST", path: "/api/v1/unions/:id/meter", desc: "Compute deterministic publisher share weights (Solana modify_shares & EVM EIP-712)" },
  { group: "Discovery", method: "GET", path: "/.well-known/agent.json", desc: "Machine-readable FTDP Agent Discovery descriptor (Data Unions, SLS v2, x402, MCP)" },
  { group: "Discovery", method: "GET", path: "/llms.txt & /openapi.json", desc: "Plaintext LLM guide and OpenAPI 3.1 schema for autonomous agent onboarding" },
  { group: "x402 Licensing", method: "GET", path: "/v1/x402/unions", desc: "Public catalog of active Data Unions with schema, Quality SLA score (0-100), subscription plans & USDC price" },
  { group: "x402 Licensing", method: "GET", path: "/v1/x402/unions/:id/sample", desc: "Free ($0.00) k>=20 zero-PII sample preview (optional ?region= with auto-rollup) + Quality SLA score (0-100)" },
  { group: "x402 Licensing", method: "GET", path: "/v1/x402/unions/:id/query", desc: "HTTP 402 pay-per-query USDC (or x-ftdp-subscription-pass) returning zero-PII cohorts + FTDP_CONSENT_V1 receipt" },
  { group: "Marketplace (USDC)", method: "GET", path: "/v1/subscriptions/plans", desc: "24h / 30d / Annual canonical USDC subscription plans (zero utility tokens, zero staking)" },
  { group: "Marketplace (USDC)", method: "POST", path: "/v1/subscriptions/passes", desc: "Mint 1-click USDC subscription pass (402 invoice -> 201 ftdp_sub_...; GET to list, DELETE /:id to revoke)" },
  { group: "Marketplace (USDC)", method: "GET", path: "/v1/subscriptions/passes/:id/feed", desc: "Pull subscription JSON or finite SSE feed snapshot (?format=sse)" },
  { group: "Marketplace (USDC)", method: "GET/POST", path: "/v1/compute/algorithms", desc: "List or publish pinned-SHA-256 V8-WASM C2D algorithms (9 verified built-in kernels incl. DP Sentiment Pulse; 85% data / 11.5% author / 3.5% FTDF)" },
  { group: "Marketplace (USDC)", method: "GET", path: "/v1/compute/sandbox/status", desc: "Inspect isolated V8 WASM sandbox runtime status, memory limits, and verified built-in modules" },
  { group: "Marketplace (USDC)", method: "POST", path: "/v1/compute/algorithms/:id/run", desc: "Execute C2D algorithm (dryRun: true free, or paid x402 USDC with k>=20 zCDP privacy)" },
  { group: "Marketplace (USDC)", method: "POST", path: "/v1/sentiment/analyze", desc: "Ephemeral zero-PII batch sentiment scoring (polarity, Net Sentiment Score, 8 aspects & 6 emotions; zero raw text stored or returned)" },
  { group: "Marketplace (USDC)", method: "POST", path: "/v1/psi/evaluate", desc: "RFC 9496 ristretto255 commutative DH-OPRF Private Set Intersection evaluation (zero plaintext overlap)" },
  { group: "Marketplace (USDC)", method: "GET/POST", path: "/v1/bounties", desc: "Public escrowed USDC Data Bounties board over A2A RFDs (POST /:id/claim & /:id/award)" },
  { group: "Marketplace (USDC)", method: "GET/POST", path: "/v1/public-goods/datasets", desc: "Free ($0.00) public-goods open datasets (GET /:id/query returns k>=20 snapshot + receipt)" },
  { group: "Marketplace (USDC)", method: "GET/POST", path: "/v1/lineage/manifests", desc: "EU AI Act Art. 53 model training lineage manifests (GET /:id/verify public Groth16 check)" },
  { group: "MCP & Keys", method: "POST", path: "/mcp", desc: "Hosted Streamable-HTTP JSON-RPC 2.0 MCP server (13 scoped tools incl. ftdp_get_union_sample, ftdp_verify_model_lineage & ftdp_verify_capability; GET /mcp for capabilities)" },
  { group: "MCP & Keys", method: "POST", path: "/v1/agents/keys", desc: "Issue revocable scoped agent keys (ftdp_agt_..., SHA-256 hashed at rest); GET to list, DELETE /:id to revoke" },
  { group: "Signals & Receipts", method: "POST", path: "/v1/unions/:id/signals", desc: "1-snippet Panorama zero-PII signal bridge (fail-closed 400 pii_forbidden + per-publisher Sybil rate caps)" },
  { group: "Signals & Receipts", method: "GET", path: "/v1/receipts/:id", desc: "Public cryptographic verifier for FTDP_CONSENT_V1 provenance & zero-PII consent receipts" },
  { group: "Union Chat & Context", method: "GET", path: "/v1/unions/:id/context-pack", desc: "Export zero-PII Markdown/JSON Data Union knowledge pack ready to paste into Claude, ChatGPT, or Cursor" },
  { group: "Union Chat & Context", method: "POST", path: "/v1/unions/:id/chat", desc: "IP-rate-limited direct AI chat grounded in live Data Union zero-PII signals, topics, and consent receipts" },
  { group: "Backfill", method: "POST", path: "/api/v1/deployments/:id/import/historical", desc: "Ingest client-shredded zero-PII historical cohorts (CSV or @ftdp/import CLI; owner auth required)" },
  { group: "Backfill", method: "POST", path: "/api/v1/deployments/:id/import/connector", desc: "Zero-storage historical backfill via Plausible, GA4 Data API (paginates 10k/page up to 25k rows via FTDP_CONNECTOR_MAX_ROWS), or Shopify (SSRF-guarded)" },
  { group: "ZK & Light Node", method: "GET", path: "/v1/zk/config", desc: "Public Hybrid ZK configuration (pinned RISC Zero imageId, Groth16 verifying key, curve & selector)" },
  { group: "ZK & Light Node", method: "GET", path: "/v1/zk/receipts", desc: "Public zero-PII epoch receipts with permanent Arweave DA URL and Solana Memo anchor links" },
  { group: "ZK & Light Node", method: "GET", path: "/v1/zk/receipts/:unionId", desc: "Single Data Union zero-PII ZK claim, Groth16 proof/VK, Arweave receipt, and Solscan anchor" },
  { group: "ZK & Light Node", method: "POST", path: "/v1/zk/anchor-solana", desc: "Publish permanent Arweave DA receipt and Solana dual-anchor SPL Memo v2 tx (operator auth)" },
  { group: "ZK & Light Node", method: "POST", path: "/v1/zk/prove-now", desc: "Trigger immediate BLS12-381 Groth16 epoch proving across active Data Unions (operator auth required)" },
  { group: "ZK & Light Node", method: "POST", path: "/v1/zk/receipts", desc: "Submit verified RISC Zero STARK + Groth16 receipts (pinned VK + HMAC-SHA256 starkAttestation; operator auth)" },
  { group: "ZK & Light Node", method: "GET", path: "/v1/passport/witness-bundle", desc: "Fetch CDN-cacheable witness bundle (Consent Roots, FTDP_CONSENT_V1 receipts & Groth16 proofs) for Light Nodes" },
  { group: "ZK & Light Node", method: "POST", path: "/v1/passport/attest", desc: "Submit independent Browser Light Node integrity attestation (anti-Sybil cooldown enforced)" },
  { group: "ZK & Light Node", method: "GET", path: "/v1/passport/network", desc: "Live Browser Light Node network witness count, verified proofs, and union freshness health" },
  { group: "Living History", method: "POST", path: "/v1/living-history/local-chat", desc: "Stateless IP-rate-limited AI chat over user-trimmed local browser sessions (Privacy Shield scrubbed)" },
  { group: "Living History", method: "POST", path: "/v1/living-history/sessions", desc: "Optional AES-256-GCM cloud session sync (GET to list, DELETE /:id to erase; Sync Key or Bearer JWT)" },
  { group: "Steward & Safety", method: "PUT", path: "/v1/agents/stewards/:unionId", desc: "Configure autonomous Steward Agent (quant rules or AES-256-GCM BYO LLM); POST /:unionId/run executes epoch (operator or write:pricing)" },
  { group: "Steward & Safety", method: "PUT", path: "/v1/agents/ceilings", desc: "Configure per-tenant daily USDC spend & query ceilings (GET to inspect live usage; tenant-scoped)" },
  { group: "Steward & Safety", method: "GET", path: "/v1/agents/ledger", desc: "Unified live licensing, Steward epoch, RFD settlement & 96.5/3.5 USDC payout ledger (operator auth)" },
  { group: "Steward & Safety", method: "POST", path: "/v1/agents/kill-switch", desc: "1-click Emergency Kill Switch immediately freezing autonomous pricing & licensing actions (operator auth)" },
  { group: "KYA & A2A RFD", method: "GET", path: "/v1/kya/:actorId", desc: "Deterministic 0–100 Know Your Agent (KYA) trust score, tier, discount & rate limit" },
  { group: "KYA & A2A RFD", method: "POST", path: "/v1/a2a/rfds", desc: "Open an authenticated A2A Request-for-Data deal; POST /:id/quotes to bid (write:pricing); POST /:id/clear for atomic SLS v2 license" },
  { group: "Webhooks", method: "POST", path: "/v1/webhooks", desc: "Register SSRF-guarded HMAC-SHA256 webhooks (secrets AES-256-GCM encrypted at rest; operator auth)" },
  { group: "Private Unions", method: "GET/POST", path: "/v1/private-unions", desc: "List or create invite-only Private Data Unions with allowlists & US compliance profiles (manage:union for POST)" },
  { group: "Private Unions", method: "GET", path: "/v1/private-unions/:id", desc: "Get details for a specific Private Data Union (admin, approved member, or buyer)" },
  { group: "Private Unions", method: "POST", path: "/v1/private-unions/:id/invites", desc: "Mint single-use invite code (plaintext returned once, SHA-256 hash stored; admin / manage:union)" },
  { group: "Private Unions", method: "POST", path: "/v1/private-unions/:id/join", desc: "Redeem a single-use ftdp_inv_... invite code as member, buyer, or both" },
  { group: "Private Unions", method: "POST", path: "/v1/private-unions/:id/allowlist", desc: "Add/remove approved members, buyers, deployments, or toggle pause kill switch (admin / manage:union)" },
  { group: "Private Unions", method: "POST", path: "/v1/private-unions/:id/query", desc: "Query k-anonymous zero-PII aggregates from an allowlisted buyer (unbilled private_union_query receipt)" },
  { group: "Clean Rooms", method: "GET", path: "/v1/clean-rooms/templates", desc: "Public enterprise Data Clean Room blueprints (retail media, overlap, AI sandbox, regulated cohort)" },
  { group: "Clean Rooms", method: "POST", path: "/v1/clean-rooms/simulate", desc: "Public synthetic clean-room simulator enforcing complementary k-anonymity & Discrete Gaussian zCDP" },
  { group: "Clean Rooms", method: "GET/POST", path: "/v1/clean-rooms", desc: "List or create multi-party Data Clean Rooms with compliance floors & ε-DP budgets (manage:union for POST)" },
  { group: "Clean Rooms", method: "GET", path: "/v1/clean-rooms/:id", desc: "Get details of a specific Data Clean Room (members only; hashedRows never returned)" },
  { group: "Clean Rooms", method: "POST", path: "/v1/clean-rooms/:id/status", desc: "Pause or resume a Data Clean Room (room admin / manage:union)" },
  { group: "Clean Rooms", method: "POST", path: "/v1/clean-rooms/:id/invites", desc: "Mint single-use partner invite code with optional restrictedTo identity lock (admin / manage:union)" },
  { group: "Clean Rooms", method: "POST", path: "/v1/clean-rooms/:id/join", desc: "Redeem a single-use ftdp_dcr_... invite code (upgrades role cleanly without burning on downgrade)" },
  { group: "Clean Rooms", method: "POST", path: "/v1/clean-rooms/:id/datasets", desc: "Attach owned FTDP deployment or client-hashed SHA-256 cohort (<=2,000 rows; strict zero-PII allowlist)" },
  { group: "Clean Rooms", method: "DELETE", path: "/v1/clean-rooms/:id/datasets/:datasetId", desc: "Delete an attached dataset from a Clean Room (dataset owner or room admin)" },
  { group: "Clean Rooms", method: "DELETE", path: "/v1/clean-rooms/:id/participants/:participantId", desc: "Remove a non-owner participant from a Clean Room (room admin / manage:union)" },
  { group: "Clean Rooms", method: "POST", path: "/v1/clean-rooms/:id/jobs", desc: "Execute approved PSI/attribution job (admin/analyst only; 2 distinct partners; signed attestation)" },
  { group: "Clean Rooms", method: "GET", path: "/v1/clean-rooms/:id/audit", desc: "Immutable clean-room execution audit log (actorIds pseudonymized for non-owners/non-auditors)" },
  { group: "Access Control", method: "GET", path: "/v1/access/issuer", desc: "Inspect node Ed25519 capability issuer public key & trusted federation roots" },
  { group: "Access Control", method: "GET", path: "/v1/access/capabilities", desc: "List issued portable Ed25519 capability keycard metadata (never returns raw token)" },
  { group: "Access Control", method: "POST", path: "/v1/access/capabilities/issue", desc: "Issue root portable ftdp_cap_v1 capability token (header x-ftdp-capability)" },
  { group: "Access Control", method: "POST", path: "/v1/access/capabilities/delegate", desc: "Register/delegate a monotonically attenuated child capability token" },
  { group: "Access Control", method: "POST", path: "/v1/access/capabilities/verify", desc: "Verify capability chain signature, resource scope, expiry, quota & revocation status" },
  { group: "Access Control", method: "POST", path: "/v1/access/capabilities/:id/revoke", desc: "Revoke a capability keycard and cascade invalidation to all delegated child tokens" },
  { group: "Access Control", method: "GET/POST", path: "/v1/access/envelopes", desc: "List or upload zero-operator X25519 + AES-256-GCM sealed envelopes (rejects plaintext/dekHex)" },
  { group: "Access Control", method: "GET", path: "/v1/access/envelopes/:id", desc: "Fetch a sealed ciphertext envelope (requires ownership, recipient entry, or decrypt_envelope capability)" },
  { group: "Access Control", method: "POST", path: "/v1/access/envelopes/:id/grant", desc: "Add a recipient wrapped DEK entry to an existing sealed envelope (envelope owner)" },
  { group: "Access Control", method: "DELETE", path: "/v1/access/envelopes/:id/recipients/:recipientId", desc: "Remove a recipient's wrapped DEK from a sealed envelope (envelope owner)" },
  { group: "Access Control", method: "GET", path: "/v1/access/solana-grant/:unionId/:buyerPubkey", desc: "Derive companion Solana AccessGrant PDA ([access_grant, splitter, buyer]) & optional RPC verify" },
  { group: "Agent Safety", method: "GET", path: "/v1/agents/key/whoami", desc: "Inspect scopes, tenantId, and ceilings for the active scoped ftdp_agt_ key" },
  { group: "Agent Safety", method: "GET", path: "/v1/agents/kill-switch", desc: "Inspect current emergency kill-switch state across autonomous & enterprise routes" },
  { group: "Epochs & Sync", method: "GET/POST", path: "/v1/epochs/daily", desc: "View daily 3:00 AM ET snapshot schedule; POST /v1/epochs/daily/run triggers manual settlement" },
  { group: "Living History", method: "GET/POST", path: "/v1/living-history/sync-key", desc: "Check status or issue an owner-scoped revocable extension sync key" },
  { group: "Retargeting & Region", method: "GET", path: "/v1/retargeting/config", desc: "Public Ed25519 Offer Catalog signing pubkey, k=20 floor, HMAC/SHA-256 algorithm descriptors (zero cookies/pixels)" },
  { group: "Retargeting & Region", method: "GET/POST", path: "/v1/retargeting/offers", desc: "List active signed offers (optional ?region= filter) or publish offers with optional regionCohorts (auth)" },
  { group: "Retargeting & Region", method: "DELETE", path: "/v1/retargeting/offers/:offerId", desc: "Revoke a published retargeting offer (owner/operator auth)" },
  { group: "Retargeting & Region", method: "GET", path: "/v1/retargeting/cohorts", desc: "k>=20 rotating weekly cohorts with ?region= filter & automatic subregion -> country -> GLOBAL rollup" },
  { group: "Retargeting & Region", method: "POST", path: "/v1/retargeting/nullifiers", desc: "Record unlinkable weekly HMAC-SHA256 impression/click/conversion nullifier (returns 429 on cap)" },
  { group: "Retargeting & Region", method: "GET", path: "/v1/retargeting/offers/:offerId/metrics", desc: "Campaign reach, clicks, conversions & cap rejections (suppressed below k=20 for public callers)" },
  { group: "Retargeting & Region", method: "POST", path: "/v1/retargeting/lookalikes", desc: "Clean Room seed cohorts / salted 0x64hex hashes -> DP-noised k>=20 lookalike cohorts (rawSeedsStored: false)" },
  { group: "Retargeting & Region", method: "GET/POST", path: "/v1/retargeting/suppressions", desc: "Blind 'Already bought' post-purchase/nullifier suppression filters (emailsStored: false)" },
  { group: "Retargeting & Region", method: "GET/POST", path: "/v1/retargeting/abandonments", desc: "Cross-merchant category:stage:YYYY-MM-DD warm abandonment pools (strict allowlist, zero SKUs, k>=20)" },
  { group: "Retargeting & Region", method: "GET", path: "/v1/retargeting/context-slot", desc: "Cookie-free context-slot auction floor, unionHeatScore, cohortPass boost & attention tier multiplier" },
  { group: "Retargeting & Region", method: "POST/DELETE", path: "/v1/retargeting/follows", desc: "1-click blind SHA-256 domain follow subscription (0 email) with instant revokeSecret kill switch" },
  { group: "Retargeting & Region", method: "GET/POST", path: "/v1/retargeting/drops", desc: "Publish or poll blind price-drop/restock alerts matched by SHA-256 followHashes (emailsExposed: 0)" },
];

function methodClass(method: string): string {
  const m = method.toUpperCase();
  if (m.startsWith("GET")) return "v2-method get";
  if (m.startsWith("POST")) return "v2-method post";
  if (m.startsWith("PUT")) return "v2-method put";
  return "v2-method del";
}

function CodeBlock({
  title,
  code,
  onCopy,
}: {
  title: string;
  code: string;
  onCopy: (label: string, text: string) => void;
}) {
  return (
    <div className="v2-code-card">
      <div className="v2-code-header">
        <span>{title}</span>
        <button type="button" className="v2-copy-btn" onClick={() => onCopy(title, code)}>
          Copy
        </button>
      </div>
      <pre className="v2-code-pre">{code}</pre>
    </div>
  );
}

export function DeveloperHub(props: DeveloperHubProps) {
  const [section, setSection] = useState<DocSectionId>("quickstart");
  const [mobileDocsMenuOpen, setMobileDocsMenuOpen] = useState(false);
  const [sidebarQuery, setSidebarQuery] = useState("");
  const [quickstartPlatform, setQuickstartPlatform] = useState<"html" | "shopify" | "wordpress" | "nextjs">("html");
  const [warehouseTool, setWarehouseTool] = useState<WarehouseTool>("snowflake");
  const [apiFilter, setApiFilter] = useState("ALL");
  const [healthProbe, setHealthProbe] = useState<string | null>(null);
  const [probing, setProbing] = useState(false);

  // Live Sandbox states
  const [newSiteName, setNewSiteName] = useState("");
  const [newOrgName, setNewOrgName] = useState("");
  const [targetUnionId, setTargetUnionId] = useState(
    props.unions[0]?.id || "ftdp-panorama-behavioral-ad-union"
  );
  const [creatingDep, setCreatingDep] = useState(false);

  useEffect(() => {
    if (
      props.deployments.length > 0 &&
      (!props.selectedDepId || !props.deployments.some((d) => d.id === props.selectedDepId))
    ) {
      props.setSelectedDepId(props.deployments[0].id);
    }
  }, [props.deployments, props.selectedDepId, props.setSelectedDepId]);

  useEffect(() => {
    if (props.unions.length > 0 && !props.unions.some((u) => u.id === targetUnionId)) {
      setTargetUnionId(props.unions[0].id);
    }
  }, [props.unions, targetUnionId]);

  const effectiveDepId = props.selectedDepId || props.deployments[0]?.id || "";
  const activeDeployment = props.deployments.find((d) => d.id === effectiveDepId) || null;
  const hasDeployment = Boolean(effectiveDepId);
  const activeFlagMask = useMemo(() => computeFlagMask(props.flagBits), [props.flagBits]);
  const cleanNodeUrl = cleanBaseUrl(props.nodeUrl);

  const snippetCode = buildSnippetCode({
    nodeUrl: cleanNodeUrl,
    deploymentId: effectiveDepId || "YOUR_DEPLOYMENT_ID",
    namespace: props.activeDomain?.domain || "your-site.com",
    consentFlags: activeFlagMask,
    payoutRail: activeDeployment?.payoutRail || "solana-usdc",
    payoutWallet: activeDeployment?.payoutWallet || props.solanaWallet || "",
    autoCapture: props.autoCapture,
    includeAllowedCookies: true,
  });

  const exampleSnippetCode = buildSnippetCode({
    nodeUrl: API_EXAMPLES_BASE,
    deploymentId: effectiveDepId || "YOUR_DEPLOYMENT_ID",
    namespace: props.activeDomain?.domain || "your-site.com",
    consentFlags: activeFlagMask,
    payoutRail: activeDeployment?.payoutRail || "solana-usdc",
    payoutWallet: activeDeployment?.payoutWallet || props.solanaWallet || "",
    autoCapture: props.autoCapture,
    includeAllowedCookies: true,
  });

  async function handleCreateDep(e: React.FormEvent) {
    e.preventDefault();
    setCreatingDep(true);
    try {
      await props.onCreateDeployment(newSiteName, newOrgName, targetUnionId);
      setNewSiteName("");
      setNewOrgName("");
    } finally {
      setCreatingDep(false);
    }
  }

  async function pingHealth() {
    setProbing(true);
    try {
      if (!isSafeNodeBaseUrl(cleanNodeUrl)) {
        setHealthProbe(`// Blocked: node URL must use https:// (or http://localhost for local dev).`);
        return;
      }
      const res = await safeNodeFetch(cleanNodeUrl, "/health", { timeoutMs: 8_000 });
      const json = await res.json();
      setHealthProbe(JSON.stringify(json, null, 2));
    } catch (err) {
      setHealthProbe(`// Error reaching ${cleanNodeUrl}/health\n// ${String(err)}`);
    } finally {
      setProbing(false);
    }
  }

  const filteredGroups = useMemo(() => {
    const q = sidebarQuery.trim().toLowerCase();
    if (!q) return DOC_NAV_GROUPS;
    return DOC_NAV_GROUPS.map((g) => ({
      ...g,
      items: g.items.filter(
        (i) =>
          i.label.toLowerCase().includes(q) ||
          i.keywords.toLowerCase().includes(q) ||
          g.group.toLowerCase().includes(q)
      ),
    })).filter((g) => g.items.length > 0);
  }, [sidebarQuery]);

  const apiGroups = useMemo(() => {
    const set = new Set<string>(["ALL"]);
    for (const ep of API_ENDPOINTS) set.add(ep.group);
    return Array.from(set);
  }, []);

  const visibleEndpoints =
    apiFilter === "ALL" ? API_ENDPOINTS : API_ENDPOINTS.filter((ep) => ep.group === apiFilter);

  const quickstartSnippets: Record<"html" | "shopify" | "wordpress" | "nextjs", { title: string; code: string }> = {
    html: {
      title: "index.html (<head> tag)",
      code: exampleSnippetCode,
    },
    shopify: {
      title: "Shopify · Online Store → Themes → Edit code → layout/theme.liquid",
      code: `<!-- Paste right before </head> in layout/theme.liquid -->
${exampleSnippetCode}`,
    },
    wordpress: {
      title: "WordPress · WPCode / functions.php (wp_head hook)",
      code: `add_action('wp_head', function() {
  ?>
  ${exampleSnippetCode.replace(/\n/g, "\n  ")}
  <?php
});`,
    },
    nextjs: {
      title: "Next.js App Router · app/layout.tsx (SPA route tracking built in)",
      code: `import Script from "next/script";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Script
          src="https://fairtradedata.org/sdk/ftdp-snippet.js"
          strategy="afterInteractive"
          onLoad={() => {
            (window as any).FTDP?.init({
              endpoint: "${API_EXAMPLES_BASE}",
              deploymentId: "${effectiveDepId || "YOUR_DEPLOYMENT_ID"}",
              namespace: "${props.activeDomain?.domain || "your-site.com"}",
              consentFlags: "${activeFlagMask}",
              payoutRail: "solana-usdc",
              autoCapture: { pageViews: true, clicks: true, scrollDepth: true, forms: true, cookies: true },
            });
          }}
        />
        {children}
      </body>
    </html>
  );
}`,
    },
  };

  const sdkInstallCode = `# Install the dual ESM + CJS TypeScript SDK directly from GitHub or npm
npm install @ftdp/sdk @ftdp/contracts

# Or clone the full public monorepo with standalone Solana & EVM splitters
git clone --recursive ${props.githubUrl}.git`;

  const sdkFullExample = `import {
  FtdpClient,
  SolanaDataUnionClient,
  FtdpEvmClient,
  isClaimableSolanaWallet,
  STANDARD_CONSENT_FLAGS,
} from "@ftdp/sdk";

// 1. Stream consented behavioral events (PII auto-isolated in FtdpPiiVault)
const ftdp = new FtdpClient({ baseUrl: "${API_EXAMPLES_BASE}" });
await ftdp.trackEvent({
  deploymentId: "${effectiveDepId || "YOUR_DEPLOYMENT_ID"}",
  namespace: "your-site.com",
  userId: "visitor-session-42",
  flags: STANDARD_CONSENT_FLAGS.ANALYTICS | STANDARD_CONSENT_FLAGS.AD_PERSONALIZATION,
  contributorSolanaWallet: "PublisherSolanaPubkey...",
  anon: { event: "product_category_view", category: "running-gear" },
  pii: { email: "buyer@example.com" }, // Encrypted local-only AES-256-GCM
});

// 2. Validate payout wallet (rejects executable Solana program IDs)
if (!isClaimableSolanaWallet(publisherWallet)) {
  throw new Error("Executable program ID cannot receive USDC payouts");
}

// 3. Derive Solana Mainnet-Beta PDAs & Anchor TransactionInstructions (pure JS!)
const solUnion = new SolanaDataUnionClient({
  cluster: "mainnet-beta",
  programId: "${SOLANA_MAINNET_PROGRAMS.adminUnion.programId}",
  splitterPda: "YOUR_INITIALIZED_SPLITTER_PDA",
  variant: "admin",
});

const pdas = solUnion.derivePdas({ user: publisherWallet });
const updateIxs = solUnion.buildAdminModifySharesInstructions(adminPubkey, [
  { shareholder: publisherWallet, shares: 500n },
]);`;

  const curlQuickstart = `# 1. Check live FTDP Node + Source Network defradb.rs status
curl -s ${API_EXAMPLES_BASE}/health

# 2. Generate a DNS TXT ownership challenge for your website
curl -s -X POST ${API_EXAMPLES_BASE}/api/v1/deployments/${effectiveDepId || "YOUR_DEPLOYMENT_ID"}/domains \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer <YOUR_FTDP_JWT>" \\
  -d '{"domain":"your-site.com"}'

# 3. Ingest a consent-segregated behavioral event (0 raw PII leaves the local vault)
# Production requires Bearer JWT, x-ftdp-api-key, or matching verified Origin header.
# Optional: add -H "x-ftdp-user-vault-key: <single-token-32+-chars-256bit-key>" for v1-client: zero-knowledge vaulting
curl -s -X POST ${API_EXAMPLES_BASE}/v1/records \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer <YOUR_FTDP_JWT>" \\
  -d '{
    "meta": {
      "recordId": "evt-001",
      "deploymentId": "${effectiveDepId || "YOUR_DEPLOYMENT_ID"}",
      "uidHash": "0x1111111111111111111111111111111111111111111111111111111111111111",
      "schemaVersion": "1.0.0",
      "timestamp": ${Math.floor(Date.now() / 1000)},
      "source": "webSdk"
    },
    "flags": "${activeFlagMask}",
    "anon": { "event": "article_read", "topic": "${props.eventTopic}" },
    "pii": { "hint": "aes-256-gcm-local-only" }
  }'

# 4. Inspect public zero-PII ZK-Validium receipts (Solana Memo + Arweave permanent link)
curl -s ${API_EXAMPLES_BASE}/v1/zk/receipts

# 5. Inspect public consent revocation Merkle root (Solana Force-Revoke Escape Hatch)
curl -s ${API_EXAMPLES_BASE}/v1/consent/revocations

# 6. Export Hashed-PII CSV behavioral dataset
curl -s -H "Authorization: Bearer <YOUR_FTDP_JWT>" \\
  "${API_EXAMPLES_BASE}/api/v1/deployments/${effectiveDepId || "YOUR_DEPLOYMENT_ID"}/export/csv"`;

  const warehouseUnionId = targetUnionId || "ftdp-panorama-behavioral-ad-union";
  const warehouseSnippets: Record<WarehouseTool, { title: string; code: string }> = {
    snowflake: {
      title: "Snowflake · CREATE STAGE / FILE FORMAT / COPY INTO (NDJSON + CSV + Manifest)",
      code: `-- 1. Pull zero-PII exports (k>=20, Discrete Gaussian zCDP noise, piiFields === 0)
--    curl -sH "x-ftdp-subscription-pass: ftdp_sub_..." \\
--      "${API_EXAMPLES_BASE}/v1/exports/unions/${warehouseUnionId}/manifest.json" -o manifest.json
--    curl -sH "x-ftdp-subscription-pass: ftdp_sub_..." \\
--      "${API_EXAMPLES_BASE}/v1/exports/unions/${warehouseUnionId}/data.ndjson" -o data.ndjson
--    Or push directly to a presigned S3 URL:
--      POST ${API_EXAMPLES_BASE}/v1/exports/unions/${warehouseUnionId}/push

CREATE OR REPLACE FILE FORMAT ftdp_ndjson_fmt TYPE = JSON;
CREATE OR REPLACE FILE FORMAT ftdp_csv_fmt
  TYPE = CSV SKIP_HEADER = 1 FIELD_OPTIONALLY_ENCLOSED_BY = '"';

CREATE OR REPLACE STAGE ftdp_union_stage
  URL = 's3://your-bucket/ftdp/${warehouseUnionId}/'
  STORAGE_INTEGRATION = your_s3_integration;

-- 2. Ingest manifest.json (verify piiFields = 0, kThreshold = 20, consentRoot)
CREATE TABLE IF NOT EXISTS ftdp_union_manifest (raw VARIANT);
COPY INTO ftdp_union_manifest
  FROM @ftdp_union_stage/manifest.json
  FILE_FORMAT = (FORMAT_NAME = ftdp_ndjson_fmt);

-- 3. Ingest k>=20 DP-noised cohort rows from data.ndjson
CREATE TABLE IF NOT EXISTS ftdp_union_cohorts (
  record_type VARCHAR(32), union_id VARCHAR(128), epoch_id NUMBER(18,0),
  freshness_timestamp NUMBER(18,0), region_cohort VARCHAR(16),
  dimension VARCHAR(32), bucket_key VARCHAR(128), signal_count NUMBER(18,0),
  share_pct FLOAT, avg_active_read_seconds FLOAT, contributor_count NUMBER(18,0),
  k_threshold NUMBER(10,0), pii_fields NUMBER(4,0), suppressed_buckets NUMBER(10,0),
  mechanism VARCHAR(32), epsilon FLOAT, delta FLOAT,
  consent_root VARCHAR(66), schema_hash VARCHAR(66)
);
COPY INTO ftdp_union_cohorts
  FROM @ftdp_union_stage/data.ndjson
  FILE_FORMAT = (FORMAT_NAME = ftdp_ndjson_fmt)
  MATCH_BY_COLUMN_NAME = CASE_INSENSITIVE;

-- Alternative: load data.csv
COPY INTO ftdp_union_cohorts
  FROM @ftdp_union_stage/data.csv
  FILE_FORMAT = (FORMAT_NAME = ftdp_csv_fmt);`,
    },
    bigquery: {
      title: "BigQuery · LOAD DATA INTO & External Table Schema (NDJSON / CSV)",
      code: `-- Stage manifest.json + data.ndjson (or data.csv) in GCS via curl or POST /push:
-- curl -sH "x-ftdp-subscription-pass: ftdp_sub_..." \\
--   "${API_EXAMPLES_BASE}/v1/exports/unions/${warehouseUnionId}/data.ndjson" \\
--   | gsutil cp - gs://your-bucket/ftdp/${warehouseUnionId}/data.ndjson

-- 1. Load k>=20 DP-noised NDJSON rows (pii_fields = 0)
LOAD DATA INTO analytics.ftdp_union_cohorts (
  record_type STRING, union_id STRING, epoch_id INT64,
  freshness_timestamp INT64, region_cohort STRING,
  dimension STRING, bucket_key STRING, signal_count INT64,
  share_pct FLOAT64, avg_active_read_seconds FLOAT64, contributor_count INT64,
  k_threshold INT64, pii_fields INT64, suppressed_buckets INT64,
  mechanism STRING, epsilon FLOAT64, delta FLOAT64,
  consent_root STRING, schema_hash STRING
)
FROM FILES (
  format = 'NEWLINE_DELIMITED_JSON',
  uris = ['gs://your-bucket/ftdp/${warehouseUnionId}/data.ndjson']
);

-- 2. External table over manifest.json (schema & consentRoot audit)
CREATE OR REPLACE EXTERNAL TABLE analytics.ftdp_union_manifest_ext (
  schemaVersion STRING,
  unionId STRING,
  consentRoot STRING,
  schemaHash STRING,
  epochId INT64,
  kThreshold INT64,
  piiFields INT64
)
OPTIONS (
  format = 'JSON',
  uris = ['gs://your-bucket/ftdp/${warehouseUnionId}/manifest.json']
);

-- Alternative: load data.csv directly
LOAD DATA INTO analytics.ftdp_union_cohorts
FROM FILES (
  format = 'CSV',
  skip_leading_rows = 1,
  uris = ['gs://your-bucket/ftdp/${warehouseUnionId}/data.csv']
);`,
    },
    databricks: {
      title: "Databricks · spark.read.json & Auto Loader Streaming",
      code: `# Exports enforce k >= 20, Discrete Gaussian zCDP noise, and piiFields === 0
# Stage files from:
#   ${API_EXAMPLES_BASE}/v1/exports/unions/${warehouseUnionId}/manifest.json
#   ${API_EXAMPLES_BASE}/v1/exports/unions/${warehouseUnionId}/data.ndjson
#   ${API_EXAMPLES_BASE}/v1/exports/unions/${warehouseUnionId}/data.csv
# Or deliver via signed webhook/S3 push:
#   POST ${API_EXAMPLES_BASE}/v1/exports/unions/${warehouseUnionId}/push

base_uri = "s3://your-bucket/ftdp/${warehouseUnionId}"

# 1. Verify manifest zero-PII invariants before ingestion
manifest = spark.read.option("multiline", "true").json(f"{base_uri}/manifest.json").first()
assert manifest["piiFields"] == 0, "Expected zero PII fields"
assert manifest["kThreshold"] >= 20, "Expected k >= 20 anonymity floor"

# 2. Batch load data.ndjson into a Delta table
df = spark.read.json(f"{base_uri}/data.ndjson")
df.write.format("delta").mode("append").saveAsTable("analytics.ftdp_union_cohorts")

# 3. Continuous Auto Loader streaming pattern for hourly epochs
(
    spark.readStream.format("cloudFiles")
    .option("cloudFiles.format", "json")
    .option("cloudFiles.schemaLocation", "s3://your-bucket/ftdp/_schemas/${warehouseUnionId}")
    .load(f"{base_uri}/epochs/")
    .writeStream
    .option("checkpointLocation", "s3://your-bucket/ftdp/_checkpoints/${warehouseUnionId}")
    .trigger(availableNow=True)
    .toTable("analytics.ftdp_union_cohorts_stream")
)`,
    },
    pandas: {
      title: "Python pandas · Fetch Manifest, NDJSON / CSV & Optional Signed Push",
      code: `import io
import os
import pandas as pd
import requests

BASE = "${API_EXAMPLES_BASE}"
UNION_ID = "${warehouseUnionId}"
HEADERS = {"x-ftdp-subscription-pass": os.environ["FTDP_PASS_TOKEN"]}
# (Or pass x-ftdp-agent-key / Authorization: Bearer <JWT>)

# 1. Inspect manifest (verify k >= 20, DP noise & piiFields == 0)
manifest = requests.get(
    f"{BASE}/v1/exports/unions/{UNION_ID}/manifest.json",
    headers=HEADERS,
    timeout=30,
).json()
assert manifest["piiFields"] == 0
assert manifest["kThreshold"] >= 20
print("Epoch:", manifest["epochId"], "Consent root:", manifest["consentRoot"])

# 2. Load k>=20 DP-noised rows from NDJSON
ndjson_resp = requests.get(
    f"{BASE}/v1/exports/unions/{UNION_ID}/data.ndjson",
    headers=HEADERS,
    timeout=30,
)
ndjson_resp.raise_for_status()
df_ndjson = pd.read_json(io.StringIO(ndjson_resp.text), lines=True)

# 3. Or load the identical schema from CSV
csv_resp = requests.get(
    f"{BASE}/v1/exports/unions/{UNION_ID}/data.csv",
    headers=HEADERS,
    timeout=30,
)
csv_resp.raise_for_status()
df_csv = pd.read_csv(io.StringIO(csv_resp.text))
print(df_ndjson.head())

# 4. Optional: trigger signed HTTPS webhook / presigned S3 push
push_resp = requests.post(
    f"{BASE}/v1/exports/unions/{UNION_ID}/push",
    headers={**HEADERS, "Content-Type": "application/json"},
    json={
        "destinationUrl": "https://your-warehouse-ingest.example.com/ftdp-hook",
        "format": "ndjson",
        "method": "POST",
        "signingSecret": os.environ["FTDP_WEBHOOK_SECRET"],  # >=16 chars
    },
    timeout=30,
)
push_resp.raise_for_status()`,
    },
  };

  return (
    <main className="v2-docs-shell">
      {/* Dark Web3 Docs Top Banner */}
      <section className="v2-docs-banner">
        <div className="v2-container">
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 16 }}>
            <div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
                <span className="v2-pill dark-live">
                  {props.nodeOnline ? "● ftdp-node Live" : "○ Node Offline"}
                </span>
                <span className="v2-pill dark-live">
                  {props.defradbConnected ? "● Source defradb.rs v0.20.0" : "○ Local Driver"}
                </span>
                <span className="v2-pill" style={{ background: "rgba(228, 156, 48, 0.16)", color: "#fde68a", borderColor: "rgba(228, 156, 48, 0.35)" }}>
                  Solana Mainnet-Beta · 100% USDC
                </span>
                <span className="v2-pill dark-live">
                  Solana + Arweave ZK-Validium
                </span>
              </div>
              <h1 className="v2-hero-title" style={{ fontSize: "clamp(1.75rem, 3vw, 2.4rem)", marginBottom: 6 }}>
                Developer Documentation &amp; Protocol Reference
              </h1>
              <p style={{ color: "rgba(230, 242, 249, 0.82)", marginBottom: 0, maxWidth: 740, fontSize: "0.96rem" }}>
                Everything you need to embed the privacy firewall snippet, integrate <code>@ftdp/sdk</code>{" "}
                &amp; <code>@ftdp/agent-sdk</code>, pay per query via HTTP 402 (<code>x402</code>) &amp;
                Remote MCP (<code>/mcp</code>), verify permanent Arweave receipts, trigger Solana
                Force-Revoke opt-outs, lock PII with client-wrapped vault keys, or run a federated
                zero-PII replica.
              </p>
              <p style={{ color: "rgba(205, 230, 239, 0.78)", margin: "8px 0 0", fontSize: "0.8rem" }}>
                Examples target <code>{API_EXAMPLES_BASE}</code>; the legacy Railway endpoint (<code>{cleanNodeUrl}</code>) remains active during DNS cutover.
              </p>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              <button type="button" className="v2-btn v2-btn-gold v2-btn-sm" onClick={() => setSection("sandbox")}>
                Open Live Sandbox →
              </button>
              <a className="v2-btn v2-btn-glass v2-btn-sm" href={props.githubUrl} target="_blank" rel="noopener noreferrer">
                GitHub Monorepo ↗
              </a>
              <a
                className="v2-btn v2-btn-glass v2-btn-sm"
                href={SOLANA_MAINNET_PROGRAMS.adminUnion.solscanUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                Solscan Mainnet ↗
              </a>
            </div>
          </div>
        </div>
      </section>

      {/* 2-Column Docs Shell */}
      <div className="v2-container">
        <div className="v2-docs-layout">
          {/* Mobile Collapsible Docs Menu Trigger (shown <= 1080px) */}
          <button
            type="button"
            className="v2-docs-mobile-toggle"
            aria-expanded={mobileDocsMenuOpen}
            onClick={() => setMobileDocsMenuOpen((o) => !o)}
          >
            <span>
              Docs Menu:{" "}
              {DOC_NAV_GROUPS.flatMap((g) => g.items).find((i) => i.id === section)?.label || "Quickstart"}
            </span>
            <span>{mobileDocsMenuOpen ? "Hide ▴" : "Browse 14 Guides ▾"}</span>
          </button>

          {/* Sticky Searchable Sidebar */}
          <aside
            className={`v2-docs-sidebar ${mobileDocsMenuOpen ? "is-mobile-open" : ""}`}
            aria-label="Documentation sections"
          >
            <input
              type="search"
              className="v2-docs-search"
              placeholder="Filter docs (e.g. SDK, Solana, CSV)..."
              value={sidebarQuery}
              onChange={(e) => setSidebarQuery(e.target.value)}
            />

            {filteredGroups.map((group) => (
              <div key={group.group}>
                <div className="v2-docs-group-label">{group.group}</div>
                {group.items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={`v2-docs-nav-btn ${section === item.id ? "active" : ""}`}
                    onClick={() => {
                      setSection(item.id);
                      setMobileDocsMenuOpen(false);
                    }}
                  >
                    <span>{item.label}</span>
                    {item.badge && (
                      <span className="v2-pill" style={{ fontSize: "0.6rem", padding: "2px 6px" }}>
                        {item.badge}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            ))}
          </aside>

          {/* Main Documentation Content Area */}
          <article className="v2-docs-article">
            {/* 1. QUICKSTART */}
            {section === "quickstart" && (
              <>
                <span className="v2-pill live" style={{ marginBottom: 10 }}>Getting Started</span>
                <h2>5-Minute Publisher Integration Quickstart</h2>
                <p>
                  Connect any website, e-commerce store, or web application to the live{" "}
                  <PanoramaMark size={16} alt="" />{" "}
                  <strong>Panorama Behavioral Ad Data Union</strong> on Solana Mainnet-Beta. Zero
                  blockchain engineering required.
                </p>

                <div className="v2-callout green">
                  <strong>Recommended Mainnet Pool:</strong> Select{" "}
                  <code>Panorama Behavioral Ad Data Union (Solana Mainnet-Beta — USDC MultiSplitter)</code>{" "}
                  when onboarding a production website. Campaign revenue settles 100% in canonical USDC
                  (96.5% Publishers / 3.5% Foundation).
                </div>

                <h3>Step 1: Verify Domain Ownership (DNS TXT or HTML Meta Tag)</h3>
                <p>
                  Sign in at <code>fairtradedata.org/onboard</code> (or call{" "}
                  <code>POST /api/v1/deployments/:id/domains</code>) to generate a unique verification
                  token. Publish one TXT record at your DNS host — <strong>or</strong> paste the
                  1-line HTML meta tag into your homepage <code>&lt;head&gt;</code>:
                </p>
                <CodeBlock
                  title="Option A: DNS TXT Record (Cloudflare, Namecheap, GoDaddy, Route53) · Option B: HTML Meta Tag"
                  code={`# Option A — DNS TXT
Type:  TXT
Host:  _ftdp-verify.yourdomain.com   (or @ apex domain)
Value: ftdp-verify=<your-unique-token>

# Option B — Homepage <head> Meta Tag (WordPress / Shopify / Webflow)
<meta name="ftdp-verify" content="ftdp-verify=<your-unique-token>">`}
                  onCopy={props.copyText}
                />
                <p style={{ fontSize: "0.88rem", color: "var(--v2-slate)" }}>
                  Once verified, <code>ftdp-node</code> automatically adds your HTTPS origin to the
                  deployment&apos;s CORS allowlist and rejects spoofed cross-origin requests with{" "}
                  <code>403 Forbidden</code>.
                </p>

                <h3>Step 2: Embed the Zero-Dependency Privacy Firewall Snippet</h3>
                <div className="v2-tab-strip">
                  {(["html", "shopify", "wordpress", "nextjs"] as const).map((plat) => (
                    <button
                      key={plat}
                      type="button"
                      className={`v2-tab-pill ${quickstartPlatform === plat ? "active" : ""}`}
                      onClick={() => setQuickstartPlatform(plat)}
                    >
                      {plat === "html"
                        ? "HTML <head>"
                        : plat === "shopify"
                        ? "Shopify"
                        : plat === "wordpress"
                        ? "WordPress"
                        : "Next.js / React"}
                    </button>
                  ))}
                </div>
                <CodeBlock
                  title={quickstartSnippets[quickstartPlatform].title}
                  code={quickstartSnippets[quickstartPlatform].code}
                  onCopy={props.copyText}
                />

                <h3>Step 3: What <code>ftdp-snippet.js v1.8.0</code> Auto-Captures (Zero PII)</h3>
                <p>
                  Once installed, <code>ftdp-snippet.js</code> v1.8.0 automatically streams rich,
                  privacy-safe audience, commerce, media, UX, and compliance signals to your Data
                  Union and live Dashboard — including full React/Next.js SPA navigation support —
                  with zero extra code required:
                </p>
                <div style={{ overflowX: "auto", margin: "12px 0 18px" }}>
                  <table className="v2-table">
                    <thead>
                      <tr>
                        <th style={{ minWidth: 230, whiteSpace: "nowrap" }}>Event / Helper</th>
                        <th>Auto-Captured Fields (Zero PII)</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td className="mono" style={{ whiteSpace: "nowrap" }}>page_view</td>
                        <td>
                          <code>topic</code> &amp; <code>topics[]</code> (auto-extracted from OpenGraph, JSON-LD <code>NewsArticle</code>, &amp; URL categories), <code>contentType</code>, <code>title</code>, <code>isReturningReader</code>, <code>visitCount</code>, <code>sessionDepth</code>, <code>deviceClass</code>, <code>language</code>, <code>regionCohort</code> (locale/tz, zero IP), <code>trafficChannel</code>, <code>timeOfDayBucket</code>, <code>isSpaNavigation</code>
                        </td>
                      </tr>
                      <tr>
                        <td className="mono" style={{ whiteSpace: "nowrap" }}>article_read_complete</td>
                        <td>
                          Fires once per article when <code>maxScrollPct &gt;= 75</code> and <code>activeReadSeconds &gt;= 15</code> (pauses automatically in background tabs)
                        </td>
                      </tr>
                      <tr>
                        <td className="mono" style={{ whiteSpace: "nowrap" }}>scroll_depth</td>
                        <td>
                          Emitted on page exit or SPA route change with <code>maxScrollPct</code>, <code>activeReadSeconds</code>, and <code>topic</code>
                        </td>
                      </tr>
                      <tr>
                        <td className="mono" style={{ whiteSpace: "nowrap" }}>outbound_click</td>
                        <td>
                          Curated external story clicks with <code>destinationHost</code>, <code>destinationPath</code> (query string stripped), sanitized <code>label</code>, and <code>topic</code>
                        </td>
                      </tr>
                      <tr>
                        <td className="mono" style={{ whiteSpace: "nowrap" }}>search_query</td>
                        <td>
                          On-site search submissions auto-scrubbed of emails, phones, SSNs, and card numbers before leaving the browser
                        </td>
                      </tr>
                      <tr>
                        <td className="mono" style={{ whiteSpace: "nowrap" }}>ui_click / form_submit</td>
                        <td>
                          Internal CTA clicks and consent-segregated form submissions (passwords, CVV/cards, SSNs, files, and auth cookies are hard-blocked)
                        </td>
                      </tr>
                      <tr>
                        <td className="mono" style={{ whiteSpace: "nowrap" }}>
                          view_item / add_to_cart<br />begin_checkout / purchase
                        </td>
                        <td>
                          Auto-mirrored from GA4 / GTM <code>dataLayer</code> (plus <code>view_item_list</code>, <code>select_item</code>, <code>remove_from_cart</code>, <code>view_cart</code>, <code>add_shipping_info</code>, <code>add_payment_info</code>) with sanitized category/brand/price/qty and hashed order IDs
                        </td>
                      </tr>
                      <tr>
                        <td className="mono" style={{ whiteSpace: "nowrap" }}>
                          video_start / video_progress<br />video_complete
                        </td>
                        <td>
                          HTML5 <code>&lt;video&gt;</code> &amp; <code>&lt;audio&gt;</code> engagement with <code>mediaType</code>, 25/50/75% milestones, <code>watchSeconds</code>, <code>durationSec</code>, and <code>muted</code> (zero media URLs or filenames)
                        </td>
                      </tr>
                      <tr>
                        <td className="mono" style={{ whiteSpace: "nowrap" }}>
                          social_share / download_click<br />copy_code / pricing_view / exit_intent
                        </td>
                        <td>
                          High-intent micro-conversions via <code>[data-ftdp-share]</code>, <code>[data-ftdp-wishlist]</code> (<code>wishlist_toggle</code>), <code>[data-ftdp-pricing]</code>/<code>#pricing</code>, file-extension-only downloads, desktop exit-intent, and length-only copy events (zero copied text)
                        </td>
                      </tr>
                      <tr>
                        <td className="mono" style={{ whiteSpace: "nowrap" }}>web_vitals / rage_click</td>
                        <td>
                          Core Web Vitals (<code>lcpMs</code>, <code>cls</code>, <code>inpMs</code>) + numeric <code>jsErrorCount</code> on exit (zero stack traces/messages), plus 3-in-750ms non-form <code>rage_click</code> friction alerts
                        </td>
                      </tr>
                      <tr>
                        <td className="mono" style={{ whiteSpace: "nowrap" }}>ad_viewable</td>
                        <td>
                          IAB-style ad viewability on <code>[data-ftdp-ad-slot]</code> when <code>&gt;= 50%</code> visible for <code>&gt;= 1000ms</code> (slot slug + <code>viewableMs</code> only)
                        </td>
                      </tr>
                      <tr>
                        <td className="mono" style={{ whiteSpace: "nowrap" }}>prior_cookie_import</td>
                        <td>
                          Opt-in (<code>autoCapture.cookies</code>) zero-PII import of prior UTM/attribution &amp; whitelisted preference cookies (auth, session, secret, and PII cookies are hard-blocked)
                        </td>
                      </tr>
                      <tr>
                        <td className="mono" style={{ whiteSpace: "nowrap" }}>
                          compliance_opt_in<br />compliance_revocation
                        </td>
                        <td>
                          Declarative <code>&lt;form data-ftdp-compliance-list=&quot;...&quot;&gt;</code> + <code>[data-ftdp-consent-checkbox]</code> capture, <code>FTDP.recordOptIn()</code>, and zero-email local-hash <code>FTDP.recordRevocation()</code> (works even before analytics consent)
                        </td>
                      </tr>
                      <tr>
                        <td className="mono" style={{ whiteSpace: "nowrap" }}>
                          hasConsent / onConsent<br />checkSendGate / getContextSlot
                        </td>
                        <td>
                          Consent-gate Meta/X/Google/TikTok pixels behind bit <code>8</code> (<code>AD_PERSONALIZATION</code>), check TCPA quiet-hours + opt-outs, and fetch cookie-free contextual ad auction slots
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <CodeBlock
                  title="Optional 1-Line Custom News / Curation Action Helper"
                  code={`// Optional: emit custom curation actions (inherits current topic, path & activeReadSeconds automatically)
window.FTDP?.trackStoryAction("story_upvote", { storyId: "tn-2026-412", section: "technology" });`}
                  onCopy={props.copyText}
                />

                <h3>Step 4: Stream Live &amp; Verify in Dashboard</h3>
                <p>
                  Within seconds of installation, open your <strong>Site Owner Dashboard</strong> to
                  inspect real-time topic cohorts &amp; event charts, verify <code>rawPiiShared: 0</code>, add
                  additional websites under the same account, or download a deterministic{" "}
                  <strong>Hashed-PII CSV</strong> dataset.
                </p>
                <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 18 }}>
                  <button type="button" className="v2-btn v2-btn-primary v2-btn-sm" onClick={() => setSection("agentic")}>
                    Agentic Economy (x402 &amp; MCP) →
                  </button>
                  <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={() => setSection("warehouse")}>
                    Load Into Your Warehouse
                  </button>
                  <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={() => setSection("compliance")}>
                    Compliance PaaS &amp; Smart Contacts
                  </button>
                  <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={() => setSection("sdk")}>
                    TypeScript SDK (@ftdp/sdk)
                  </button>
                  <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={() => setSection("sandbox")}>
                    Try Live Ingestion Sandbox
                  </button>
                </div>
              </>
            )}

            {/* 2. ARCHITECTURE */}
            {section === "architecture" && (
              <>
                <span className="v2-pill aqua" style={{ marginBottom: 10 }}>System Design</span>
                <h2>Protocol Architecture &amp; Data Flow</h2>
                <p>
                  Think of FTDP like a <strong>sealed off-chain bank vault paired with a public
                  notary receipt</strong>. Personal info and raw browsing rows stay private inside
                  each deployment&apos;s off-chain vault, anonymized trends replicate across federated
                  Source Network <code>defradb.rs v0.20.0</code> peers, tiny zero-PII math proofs are
                  timestamped on Solana and archived permanently on Arweave, and revenue splits settle
                  in constant time on Solana Mainnet-Beta.
                </p>

                <div
                  style={{
                    background: "#122938",
                    borderRadius: 14,
                    padding: 20,
                    margin: "16px 0 22px",
                    border: "1px solid rgba(104, 199, 189, 0.28)",
                  }}
                >
                  <ProtocolFlowDiagram dark />
                </div>

                <h3>Storage Isolation in Source Network <code>defradb.rs</code></h3>
                <div className="v2-grid-2">
                  <div style={{ padding: 16, borderRadius: 10, background: "#f2fbf5", border: "1px solid rgba(22, 163, 74, 0.3)" }}>
                    <strong style={{ color: "#15803d" }}>FtdpAnonRecord (P2P Replicated)</strong>
                    <p style={{ fontSize: "0.86rem", marginTop: 6, marginBottom: 0 }}>
                      Stores strictly anonymized behavioral signals, one-way <code>uidHash</code>,
                      consent bitmask flags, and deployment ID. Replicated via Merkle-CRDT and
                      queryable by authorized data union buyers &amp; Compute-to-Data jobs.
                    </p>
                  </div>
                  <div style={{ padding: 16, borderRadius: 10, background: "#fffaf0", border: "1px solid rgba(228, 156, 48, 0.35)" }}>
                    <strong style={{ color: "#9a5d08" }}>FtdpPiiVault (Local-Only · Encrypted)</strong>
                    <p style={{ fontSize: "0.86rem", marginTop: 6, marginBottom: 0 }}>
                      Physically blocked from peer-to-peer sync (even across federated{" "}
                      <code>FTDP_DEFRADB_PEERS</code> replicas) and buyer read APIs. Any optional
                      operator-retained fields use <code>HKDF-SHA256 + AES-256-GCM</code> with AAD —
                      or optional <code>v1-client:</code> wrapping via <code>x-ftdp-user-vault-key</code>{" "}
                      so not even the node operator can decrypt them.
                    </p>
                  </div>
                </div>

                <h3>Component &amp; Repository Matrix</h3>
                <div style={{ overflowX: "auto", marginTop: 12 }}>
                  <table className="v2-table">
                    <thead>
                      <tr>
                        <th>Package / Repo</th>
                        <th>Role</th>
                        <th>License</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td><code>@ftdp/sdk</code></td>
                        <td>Dual ESM + CJS TypeScript SDK (Ingestion, Solana PDA/ix builders, EVM clients, Merkle helpers)</td>
                        <td>MIT</td>
                      </tr>
                      <tr>
                        <td><code>@ftdp/agent-sdk</code></td>
                        <td>Dual ESM + CJS Agent SDK (x402 auto-pay client, MCP helpers, Vercel AI / OpenAI Agents / LangGraph adapters)</td>
                        <td>MIT</td>
                      </tr>
                      <tr>
                        <td><code>@ftdp/contracts</code></td>
                        <td>Compiled SLS v2 ABIs (<code>Market</code>, <code>AccessPermissions</code>, <code>ClientConfigManager</code>)</td>
                        <td>MIT</td>
                      </tr>
                      <tr>
                        <td><code>@ftdp/node</code></td>
                        <td>Reference HTTP/GraphQL node (Port 4000), DNS verifier, Merkle tree, CSV exporter, metering workers</td>
                        <td>MIT</td>
                      </tr>
                      <tr>
                        <td><code>@ftdp/import</code></td>
                        <td>1-command streaming zero-PII log importer CLI for Nginx, Cloudflare Logpush, and Vercel Log Drains</td>
                        <td>MIT</td>
                      </tr>
                      <tr>
                        <td><code>Living History App (v3.14.0)</code></td>
                        <td>Chrome, Brave &amp; Firefox MV3/Gecko trustless ZK-Validium Light Node: local-first session memory, FTDP-aware AI chat with <code>?</code> starter popover, Privacy Shield, zero-IP relative <code>regionCohorts</code>, Quiet OfferBox local matching, in-browser BLS12-381 Groth16 verifier, Solana Mainnet cross-check, Arweave proof links &amp; L1 Escape Hatch</td>
                        <td>MIT</td>
                      </tr>
                      <tr>
                        <td><code>zk/risc0-union-prover</code></td>
                        <td>Self-hosted Railway Rust RISC Zero zkVM STARK worker + BLS12-381 Groth16 epoch prover (<code>piiFields == 0</code>)</td>
                        <td>MIT</td>
                      </tr>
                      <tr>
                        <td><code>COMMENTZRUS/ftdp-sol-splitter</code></td>
                        <td>Standalone Solana Rust Anchor programs (<code>admin-union</code> 0.30.1 + <code>spl-union</code> 0.32.1)</td>
                        <td>MIT</td>
                      </tr>
                      <tr>
                        <td><code>COMMENTZRUS/ftdp-eth-splitter</code></td>
                        <td>Standalone EVM MultiSplitter &amp; AutoPull cascading Solidity contracts (Foundry + Hardhat)</td>
                        <td>MIT</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </>
            )}

            {/* 2B. AGENTIC DATA ECONOMY (x402, MCP, RECEIPTS, STEWARDS, KYA, A2A RFD) */}
            {section === "agentic" && (
              <>
                <span className="v2-pill gold" style={{ marginBottom: 10 }}>Agentic Data Economy · Live</span>
                <h2>HTTP 402 (<code>x402</code>), Remote MCP (<code>/mcp</code>) &amp; <code>@ftdp/agent-sdk</code></h2>
                <p>
                  Autonomous AI agents and sister protocol <PanoramaMark size={16} alt="" />{" "}
                  <strong>Panorama Protocol</strong> can
                  discover, verify, license, and pay for zero-PII FTDP Data Unions programmatically
                  in canonical USDC — with signed <code>FTDP_CONSENT_V1</code> receipts, KYA trust
                  scoring, autonomous Steward Agents, A2A Request-for-Data (RFD) deal rooms, and a
                  1-click Emergency Kill Switch.
                </p>

                <div className="v2-callout green">
                  <strong>Live Machine-Readable Discovery:</strong>{" "}
                  <a href="/.well-known/agent.json" target="_blank" rel="noopener noreferrer" style={{ color: "var(--v2-navy)", fontWeight: 600 }}>
                    fairtradedata.org/.well-known/agent.json ↗
                  </a>{" "}
                  ·{" "}
                  <a href="/llms.txt" target="_blank" rel="noopener noreferrer" style={{ color: "var(--v2-navy)", fontWeight: 600 }}>
                    /llms.txt ↗
                  </a>{" "}
                  ·{" "}
                  <a href={`${cleanNodeUrl}/openapi.json`} target="_blank" rel="noopener noreferrer" style={{ color: "var(--v2-navy)", fontWeight: 600 }}>
                    /openapi.json ↗
                  </a>{" "}
                  ·{" "}
                  <a href={`${cleanNodeUrl}/mcp`} target="_blank" rel="noopener noreferrer" style={{ color: "var(--v2-navy)", fontWeight: 600 }}>
                    /mcp ↗
                  </a>
                </div>

                <h3>1. HTTP 402 (<code>x402</code>) Pay-Per-Query USDC Licensing</h3>
                <p style={{ fontSize: "0.9rem" }}>
                  Compatible with Panorama&apos;s live <code>/v1/x402/data-unions</code> wire format.
                  Unpaid requests return <code>HTTP 402 Payment Required</code> with base64{" "}
                  <code>X-Payment-Requirements</code> (exposed via{" "}
                  <code>Access-Control-Expose-Headers</code>), a 15-minute expiry, atomic single-use
                  nonce, and <code>ftdp:x402:&lt;nonce&gt;</code> memo. Verified Solana USDC payments
                  deliver aggregated zero-PII cohorts, attach a signed <code>FTDP_CONSENT_V1</code>{" "}
                  receipt, and credit the <strong>96.5% Publishers / 3.5% Foundation</strong> split.
                </p>
                <CodeBlock
                  title="x402 Discovery & Pay-Per-Query Challenge"
                  code={`# 1. List active zero-PII Data Unions & per-query USDC pricing
curl -s ${API_EXAMPLES_BASE}/v1/x402/unions

# 2. Request a cohort (unpaid call returns HTTP 402 + base64 X-Payment-Requirements)
curl -s -i ${API_EXAMPLES_BASE}/v1/x402/unions/du_topnews_crypto_pulse/query

# 3. Verify any FTDP_CONSENT_V1 provenance receipt publicly
curl -s ${API_EXAMPLES_BASE}/v1/receipts/<receiptId>`}
                  onCopy={props.copyText}
                />

                <h3>2. Hosted Remote MCP Server (<code>/mcp</code>) &amp; <code>@ftdp/agent-sdk</code></h3>
                <p style={{ fontSize: "0.9rem" }}>
                  Mount FTDP directly inside Vercel AI SDK, OpenAI Agents SDK, LangGraph, or any
                  Streamable-HTTP JSON-RPC 2.0 MCP client. Authenticate with revocable, SHA-256
                  hashed scoped agent keys (<code>ftdp_agt_...</code>) issued in your dashboard&apos;s{" "}
                  <strong>Agent Economy</strong> tab.
                </p>
                <div style={{ overflowX: "auto", margin: "12px 0 16px" }}>
                  <table className="v2-table">
                    <thead>
                      <tr>
                        <th>MCP Tool</th>
                        <th>Required Scope</th>
                        <th>Purpose</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td className="mono">ftdp_whoami</td>
                        <td><span className="v2-pill">any valid key</span></td>
                        <td>Inspect key scopes, tenant ID, and daily USDC/query ceilings</td>
                      </tr>
                      <tr>
                        <td className="mono">ftdp_list_unions</td>
                        <td><span className="v2-pill aqua">read:catalog</span></td>
                        <td>List active Data Unions, contributor counts, and per-query USDC pricing</td>
                      </tr>
                      <tr>
                        <td className="mono">ftdp_inspect_union_schema</td>
                        <td><span className="v2-pill aqua">read:catalog</span></td>
                        <td>Inspect zero-PII schema, schemaHash, consent root, and Steward bounds</td>
                      </tr>
                      <tr>
                        <td className="mono">ftdp_query_union</td>
                        <td><span className="v2-pill gold">query:union</span></td>
                        <td>Execute x402 paid cohort query (or obtain a fresh HTTP 402 invoice)</td>
                      </tr>
                      <tr>
                        <td className="mono">ftdp_get_contributor_stats</td>
                        <td><span className="v2-pill aqua">read:catalog</span></td>
                        <td>Inspect publisher velocity, Sybil flags, and 96.5/3.5 USDC splits</td>
                      </tr>
                      <tr>
                        <td className="mono">ftdp_get_kya_reputation</td>
                        <td><span className="v2-pill aqua">read:catalog</span></td>
                        <td>Fetch deterministic 0–100 Know Your Agent (KYA) trust score &amp; discount tier</td>
                      </tr>
                      <tr>
                        <td className="mono">ftdp_list_rfds</td>
                        <td><span className="v2-pill aqua">read:catalog</span></td>
                        <td>Browse open A2A Request-for-Data deals and Steward Agent bids</td>
                      </tr>
                      <tr>
                        <td className="mono">ftdp_verify_consent_receipt</td>
                        <td><span className="v2-pill aqua">read:catalog</span></td>
                        <td>Cryptographically verify an <code>FTDP_CONSENT_V1</code> receipt by ID</td>
                      </tr>
                      <tr>
                        <td className="mono">ftdp_read_user_context</td>
                        <td><span className="v2-pill aqua">read:catalog / BYOC grant</span></td>
                        <td>Read portable AES-256-GCM BYOC Living History AI memory vault grants with Solana kill-switch verification</td>
                      </tr>
                      <tr>
                        <td className="mono">ftdp_verify_compliance_epoch</td>
                        <td><span className="v2-pill aqua">read:catalog</span></td>
                        <td>Verify a Compliance PaaS GDPR/CCPA/EU AI Act exclusion proof epoch (Groth16 + Merkle roots + <code>piiFields: 0</code>)</td>
                      </tr>
                      <tr>
                        <td className="mono">ftdp_get_union_sample</td>
                        <td><span className="v2-pill aqua">read:catalog</span></td>
                        <td>Fetch free (<code>$0.00</code>) <code>k&gt;=20</code> zero-PII sample preview (optional <code>?region=</code> auto-rollup), Quality SLA score (0–100) &amp; USDC subscription plans</td>
                      </tr>
                      <tr>
                        <td className="mono">ftdp_verify_model_lineage</td>
                        <td><span className="v2-pill aqua">read:catalog</span></td>
                        <td>Verify an EU AI Act Art. 53 Model Training Lineage Manifest &amp; its BLS12-381 Groth16 proof</td>
                      </tr>
                      <tr>
                        <td className="mono">ftdp_verify_capability</td>
                        <td><span className="v2-pill aqua">read:catalog</span></td>
                        <td>Verify a portable Ed25519 capability / UCAN delegation chain locally against trusted issuers, read quota, and Solana Force-Revoke</td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <CodeBlock
                  title="@ftdp/agent-sdk · Auto-Pay x402 + Framework Adapters (Vercel AI / OpenAI / LangGraph)"
                  code={`import {
  FtdpAgentClient,
  createVercelAiTools,
  createOpenAiAgentTools,
  createLangGraphTools,
} from "@ftdp/agent-sdk";

const client = new FtdpAgentClient({
  baseUrl: "${API_EXAMPLES_BASE}", // HTTPS enforced by default (localhost allowed for dev)
  agentKey: process.env.FTDP_AGENT_KEY, // ftdp_agt_...
  maxPriceUsdc: 1.00, // Hard spend guard before automatic x402 payment
  timeoutMs: 15000,
  // Drop-in compatible with @panorama-protocol/x402-client
  x402Pay: async (req) => ({
    txSignature: await paySolanaUsdc(req.recipient, req.amountBaseUnits, req.memo),
    nonce: req.nonce,
  }),
});

// Query with automatic 402 -> USDC payment -> verified FTDP_CONSENT_V1 receipt
const result = await client.queryUnion("du_topnews_crypto_pulse");

// Or expose directly to LLM agent frameworks
const vercelTools = createVercelAiTools(client);
const openaiTools = createOpenAiAgentTools(client);
const langGraphTools = createLangGraphTools(client);`}
                  onCopy={props.copyText}
                />

                <h3>3. Zero-PII Signal Bridge, Steward Agents, KYA &amp; A2A RFD Deal Room</h3>
                <div className="v2-grid-2" style={{ marginBottom: 16 }}>
                  <div style={{ padding: 15, borderRadius: 10, background: "#f2fbf5", border: "1px solid rgba(22, 163, 74, 0.28)" }}>
                    <strong style={{ color: "#15803d" }}>Zero-PII Panorama Bridge (Fail-Closed)</strong>
                    <p style={{ fontSize: "0.85rem", marginTop: 6, marginBottom: 0 }}>
                      <code>POST /v1/unions/:id/signals</code> accepts consent-gated anonymous
                      signals (<code>piiFields: 0</code>, <code>consentGranted: true</code>) from
                      publisher embeds like <code>panorama-display-loader.js</code>. Any email, IP,
                      cookie, user ID, or query-string URL is hard-rejected with{" "}
                      <code>400 pii_forbidden</code>, and per-publisher Sybil rate caps prevent split
                      farming.
                    </p>
                  </div>
                  <div style={{ padding: 15, borderRadius: 10, background: "#fffaf0", border: "1px solid rgba(228, 156, 48, 0.35)" }}>
                    <strong style={{ color: "#9a5d08" }}>Steward Agents, KYA &amp; 1-Click Kill Switch</strong>
                    <p style={{ fontSize: "0.85rem", marginTop: 6, marginBottom: 0 }}>
                      Configure quant rules or AES-256-GCM encrypted BYO LLM stewards (keys
                      auto-clear on provider/baseUrl change; strict SSRF/DNS/<code>redirect: &quot;error&quot;</code>{" "}
                      guards). KYA scores (0–100) grant 5–15% bulk discounts to trusted agents, A2A
                      RFDs atomically clear SLS v2 licenses, and <code>POST /v1/agents/kill-switch</code>{" "}
                      freezes all autonomous actions in 1 click.
                    </p>
                  </div>
                </div>
              </>
            )}

            {/* 3. TYPESCRIPT SDK */}
            {section === "sdk" && (
              <>
                <span className="v2-pill gold" style={{ marginBottom: 10 }}>Dual ESM + CJS Package</span>
                <h2>TypeScript SDK (<code>@ftdp/sdk</code>)</h2>
                <p>
                  <code>@ftdp/sdk</code> ships dual ESM and CommonJS entrypoints with full TypeScript
                  declarations and zero heavy native Solana dependencies required for PDA derivation
                  or Anchor instruction serialization.
                </p>

                <CodeBlock title="Installation" code={sdkInstallCode} onCopy={props.copyText} />

                <h3>Core Client &amp; Solana Mainnet Builders</h3>
                <CodeBlock title="src/ftdp-integration.ts" code={sdkFullExample} onCopy={props.copyText} />

                <h3>Client-Wrapped PII Vaults &amp; Zero-PII ZK-Validium Receipts</h3>
                <p style={{ fontSize: "0.9rem" }}>
                  Want zero-knowledge-to-operator PII storage? Pass a 32+ character user-derived key
                  via <code>x-ftdp-user-vault-key</code> so even the server operator cannot unlock the
                  encrypted PII vault. You can also fetch live Solana + Arweave zero-PII proofs
                  directly over REST:
                </p>
                <CodeBlock
                  title="Optional v1-client: Vault Key + Fetch Live Arweave & Solana Proofs"
                  code={`// 1. Store optional PII wrapped with a user-only key (server refuses to decrypt v1-client: envelopes)
await ftdp.ingestV1Record(
  {
    meta: {
      recordId: "evt-zk-01",
      deploymentId: "${effectiveDepId || "YOUR_DEPLOYMENT_ID"}",
      uidHash: "0x1111111111111111111111111111111111111111111111111111111111111111",
      schemaVersion: "1.0.0",
      timestamp: Math.floor(Date.now() / 1000),
      source: "serverApi",
    },
    flags: "${activeFlagMask}",
    anon: { event: "article_read", topic: "clean-energy" },
    pii: { email: "buyer@example.com" },
  },
  { "x-ftdp-user-vault-key": userDerivedVaultKey32PlusChars }
);

// 2. Fetch public zero-PII epoch proofs (permanent Arweave URL + Solscan Memo anchor)
const receipts = await fetch("${API_EXAMPLES_BASE}/v1/zk/receipts").then((r) => r.json());
console.log(receipts.arweaveUrl, receipts.solanaAnchor?.latestEpochAnchor?.explorerUrl);`}
                  onCopy={props.copyText}
                />

                <h3>Key Exported Helpers</h3>
                <div style={{ overflowX: "auto" }}>
                  <table className="v2-table">
                    <thead>
                      <tr>
                        <th>Export</th>
                        <th>Purpose</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td><code>FtdpClient</code></td>
                        <td>High-level client for event tracking, consent Merkle proofs, domain checks, and analytics</td>
                      </tr>
                      <tr>
                        <td><code>SolanaDataUnionClient</code></td>
                        <td>Pure-JS Ed25519 PDA derivation (<code>deriveAdminUnionPdas</code>, <code>deriveSplUnionPdas</code>, <code>client.derivePdas()</code>) and Anchor instruction builders</td>
                      </tr>
                      <tr>
                        <td><code>isClaimableSolanaWallet(addr)</code></td>
                        <td>Validates Base58 32-byte pubkey and rejects known executable Solana program IDs before payout routing</td>
                      </tr>
                      <tr>
                        <td><code>DataUnionClient</code></td>
                        <td>EVM splitter client aligned with compiled artifacts via automated CI ABI drift guard (<code>releaseUnallocated()</code>, <code>getPermissions()</code>)</td>
                      </tr>
                      <tr>
                        <td><code>CommentClient</code></td>
                        <td>Read/write threaded Web3 discussions, star ratings, and cross-app portable karma</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </>
            )}

            {/* 4. REST API REFERENCE */}
            {section === "api" && (
              <>
                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 10 }}>
                  <div>
                    <span className="v2-pill live" style={{ marginBottom: 8 }}>Open JSON REST API</span>
                    <h2 style={{ marginBottom: 4 }}>REST API Reference</h2>
                  </div>
                  <div style={{ display: "flex", gap: 8 }}>
                    <button type="button" className="v2-btn v2-btn-primary v2-btn-sm" onClick={() => void pingHealth()} disabled={probing}>
                      {probing ? "Pinging..." : "Ping Live /health"}
                    </button>
                    <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={() => props.copyText("Base URL", cleanNodeUrl)}>
                      Copy Base URL
                    </button>
                  </div>
                </div>

                <p style={{ fontSize: "0.9rem" }}>
                  Docs Base URL: <code>{API_EXAMPLES_BASE}</code> (live node: <code>{cleanNodeUrl}</code>) · Authenticated owner endpoints accept{" "}
                  <code>Authorization: Bearer &lt;jwt&gt;</code> (24h session issued via Email/Google,
                  Solana Ed25519, or Ethereum EIP-191 sign-in). The legacy Railway endpoint remains active during DNS cutover.
                </p>

                {healthProbe && (
                  <CodeBlock title={`Live Response · GET ${cleanNodeUrl}/health`} code={healthProbe} onCopy={props.copyText} />
                )}

                <div className="v2-tab-strip">
                  {apiGroups.map((g) => (
                    <button
                      key={g}
                      type="button"
                      className={`v2-tab-pill ${apiFilter === g ? "active" : ""}`}
                      onClick={() => setApiFilter(g)}
                    >
                      {g}
                    </button>
                  ))}
                </div>

                <div style={{ overflowX: "auto", marginBottom: 20 }}>
                  <table className="v2-table">
                    <thead>
                      <tr>
                        <th>Method</th>
                        <th>Endpoint</th>
                        <th>Group</th>
                        <th>Description</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleEndpoints.map((ep) => (
                        <tr key={`${ep.method}-${ep.path}`}>
                          <td><span className={methodClass(ep.method)}>{ep.method}</span></td>
                          <td className="mono" style={{ fontSize: "0.78rem", color: "var(--v2-navy)" }}>{ep.path}</td>
                          <td><span className="v2-pill">{ep.group}</span></td>
                          <td style={{ fontSize: "0.84rem" }}>{ep.desc}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <h3>Copyable <code>curl</code> Quickstart</h3>
                <CodeBlock title="Terminal · curl Examples" code={curlQuickstart} onCopy={props.copyText} />
              </>
            )}

            {/* 4B. LOAD INTO YOUR WAREHOUSE */}
            {section === "warehouse" && (
              <>
                <span className="v2-pill aqua" style={{ marginBottom: 10 }}>Zero-PII Warehouse Exports</span>
                <h2>Load Into Your Warehouse</h2>
                <p>
                  Ingest hourly epoch exports directly into <strong>Snowflake</strong>,{" "}
                  <strong>BigQuery</strong>, <strong>Databricks</strong>, or{" "}
                  <strong>Python pandas</strong> using manifest-verified NDJSON and CSV feeds.
                  Examples target <code>{API_EXAMPLES_BASE}</code> (the legacy Railway endpoint
                  remains active during DNS cutover).
                </p>

                <div className="v2-callout green">
                  <strong>Privacy Guarantees Enforced on Every Export:</strong>{" "}
                  <code>k &gt;= 20</code> minimum distinct actors per released bucket,{" "}
                  <strong>Discrete Gaussian zCDP</strong> differential privacy noise, and{" "}
                  <code>piiFields === 0</code> (fail-closed zero-PII schema check). Authenticate with{" "}
                  <code>x-ftdp-subscription-pass</code>, <code>x-ftdp-agent-key</code>, or{" "}
                  <code>Authorization: Bearer &lt;jwt&gt;</code>.
                </div>

                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12, margin: "14px 0" }}>
                  <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "0.86rem", fontWeight: 600, color: "var(--v2-navy)" }}>
                    Target Data Union:
                    <select
                      className="ftd-input"
                      aria-label="Target Data Union for warehouse snippets"
                      value={warehouseUnionId}
                      onChange={(e) => setTargetUnionId(e.target.value)}
                      style={{ minWidth: 260 }}
                    >
                      {(props.unions.length > 0
                        ? props.unions
                        : [{ id: "ftdp-panorama-behavioral-ad-union", name: "Panorama Behavioral & Shopping Intent" }]
                      ).map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name} ({u.id})
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div style={{ overflowX: "auto", marginBottom: 16 }}>
                  <table className="v2-table">
                    <thead>
                      <tr>
                        <th>Method</th>
                        <th>Endpoint</th>
                        <th>Purpose</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td><span className="v2-method get">GET</span></td>
                        <td className="mono" style={{ fontSize: "0.78rem" }}>/v1/exports/unions/{warehouseUnionId}/manifest.json</td>
                        <td>Schema commitment, <code>consentRoot</code>, <code>epochId</code>, <code>kThreshold</code> &amp; <code>piiFields: 0</code></td>
                      </tr>
                      <tr>
                        <td><span className="v2-method get">GET</span></td>
                        <td className="mono" style={{ fontSize: "0.78rem" }}>/v1/exports/unions/{warehouseUnionId}/data.ndjson</td>
                        <td>Newline-delimited JSON cohorts (supports <code>?sinceEpoch=</code>, <code>?region=</code>, <code>?limit=</code>)</td>
                      </tr>
                      <tr>
                        <td><span className="v2-method get">GET</span></td>
                        <td className="mono" style={{ fontSize: "0.78rem" }}>/v1/exports/unions/{warehouseUnionId}/data.csv</td>
                        <td>RFC 4180 CSV with identical 19-column schema for warehouse staging</td>
                      </tr>
                      <tr>
                        <td><span className="v2-method post">POST</span></td>
                        <td className="mono" style={{ fontSize: "0.78rem" }}>/v1/exports/unions/{warehouseUnionId}/push</td>
                        <td>Optional SSRF-guarded HMAC-signed HTTPS webhook or presigned S3 push</td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <div className="v2-tab-strip" role="tablist" aria-label="Warehouse integration snippets">
                  {(
                    [
                      { id: "snowflake", label: "Snowflake" },
                      { id: "bigquery", label: "BigQuery" },
                      { id: "databricks", label: "Databricks" },
                      { id: "pandas", label: "Python pandas" },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={warehouseTool === item.id}
                      className={`v2-tab-pill ${warehouseTool === item.id ? "active" : ""}`}
                      onClick={() => setWarehouseTool(item.id)}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>

                <CodeBlock
                  title={warehouseSnippets[warehouseTool].title}
                  code={warehouseSnippets[warehouseTool].code}
                  onCopy={props.copyText}
                />
              </>
            )}

            {/* 5. PRIVACY FIREWALL & CONSENT SPEC */}
            {section === "privacy-spec" && (
              <>
                <span className="v2-pill live" style={{ marginBottom: 10 }}>Zero Raw PII Guarantee</span>
                <h2>Client-Side Privacy Firewall &amp; Consent Specification</h2>
                <p>
                  Privacy enforcement begins inside the visitor&apos;s browser before any HTTP request
                  is constructed, and continues through cryptographically verifiable consent bitmasks.
                </p>

                <div className="v2-grid-2" style={{ marginBottom: 18 }}>
                  <div style={{ padding: 16, borderRadius: 10, background: "#fef2f2", border: "1px solid #fecaca" }}>
                    <strong style={{ color: "#991b1b" }}>Hard-Blocked in Browser (0 Bytes Sent)</strong>
                    <ul style={{ margin: "8px 0 0", paddingLeft: 18, fontSize: "0.86rem", lineHeight: 1.6 }}>
                      <li><code>input[type=&quot;password&quot;]</code>, <code>input[type=&quot;file&quot;]</code>, hidden CSRF tokens, and payment/auth <code>autocomplete</code> attributes (<code>cc-*</code>, <code>one-time-code</code>, <code>current-password</code>, <code>new-password</code>) — contact fields like <code>email</code>/<code>tel</code> are routed only to your encrypted <code>FtdpPiiVault</code>, never to public trends</li>
                      <li>Value-level blocking for credit cards, CVVs, SSNs, JWTs, IPv4/IPv6 addresses, emails, and phones inside anonymous event payloads (including <code>role=&quot;search&quot;</code> inputs &amp; button labels)</li>
                      <li>Auth cookies (<code>session_id</code>, <code>jwt</code>, <code>token</code>, <code>auth</code>, <code>csrf</code>), <code>document.referrer</code> query/hash parameters, outbound URL fragments, and <code>mailto:</code> / <code>tel:</code> / <code>javascript:</code> links</li>
                    </ul>
                  </div>
                  <div style={{ padding: 16, borderRadius: 10, background: "#f2fbf5", border: "1px solid #bbf7d0" }}>
                    <strong style={{ color: "#15803d" }}>Hashed-PII CSV Export Schema</strong>
                    <ul style={{ margin: "8px 0 0", paddingLeft: 18, fontSize: "0.86rem", lineHeight: 1.6 }}>
                      <li><code>record_id, timestamp_iso, unix_timestamp, deployment_id, uid_hash</code></li>
                      <li><code>pii_hash_sha256, pii_status, consent_flags, source, event, topic</code></li>
                      <li><code>payout_rail, payout_wallet, anon_payload_json</code></li>
                      <li>Client-wrapped <code>v1-client:</code> envelopes report <code>client_wrapped_unreadable</code> (zero operator decryption)</li>
                    </ul>
                  </div>
                </div>

                <h3>Standard Consent Bitmask Flags (<code>uint256</code>)</h3>
                <div style={{ overflowX: "auto" }}>
                  <table className="v2-table">
                    <thead>
                      <tr>
                        <th>Bit</th>
                        <th>Mask Value</th>
                        <th>Flag Name</th>
                        <th>Scope</th>
                      </tr>
                    </thead>
                    <tbody>
                      {STANDARD_CONSENT_FLAGS.map((f) => (
                        <tr key={f.bit}>
                          <td className="mono">Bit {f.bit}</td>
                          <td className="mono">{(1n << BigInt(f.bit)).toString()}</td>
                          <td><strong>{f.name}</strong></td>
                          <td>{f.description}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="v2-callout">
                  <strong>Double-Hashed Merkle Leaves:</strong> Each user&apos;s opt-in bitmask is
                  committed using <code>keccak256(keccak256(abi.encode(uidHash, flags)))</code> to
                  prevent Merkle second-preimage attacks. Buyers can verify inclusion proofs via{" "}
                  <code>GET /api/v1/deployments/:id/merkle/proof/:uidHash</code>.
                </div>

                <h3>Optional &ldquo;Only-You-Hold-the-Key&rdquo; PII Vault (<code>x-ftdp-user-vault-key</code>)</h3>
                <p style={{ fontSize: "0.9rem" }}>
                  By default, optional personal fields are sealed with the node&apos;s per-deployment
                  AES-256-GCM key. For extra protection, callers can pass their own 32+ character
                  key (for example, derived from a user&apos;s wallet signature) in the{" "}
                  <code>x-ftdp-user-vault-key</code> header. FTDP wraps the record in a{" "}
                  <code>v1-client:</code> envelope that <strong>not even the server operator can
                  decrypt</strong>.
                </p>
                <CodeBlock
                  title="Zero-Knowledge-to-Operator PII Ingestion (curl & TypeScript)"
                  code={`# curl: wrap PII with a user-only key (server returns 400 if shorter than 32 chars)
curl -s -X POST ${API_EXAMPLES_BASE}/v1/records \\
  -H "Authorization: Bearer <YOUR_FTDP_JWT>" \\
  -H "Content-Type: application/json" \\
  -H "x-ftdp-user-vault-key: <32+-char-user-derived-secret-never-stored-by-server>" \\
  -d '{
    "meta": {
      "recordId": "evt-vault-01",
      "deploymentId": "${effectiveDepId || "YOUR_DEPLOYMENT_ID"}",
      "uidHash": "0x1111111111111111111111111111111111111111111111111111111111111111",
      "schemaVersion": "1.0.0",
      "timestamp": ${Math.floor(Date.now() / 1000)},
      "source": "webSdk"
    },
    "flags": "${activeFlagMask}",
    "anon": { "event": "article_read", "topic": "privacy" },
    "pii": { "email": "reader@example.com" }
  }'

# @ftdp/sdk TypeScript
await ftdp.ingestV1Record(record, { "x-ftdp-user-vault-key": userVaultKey });`}
                  onCopy={props.copyText}
                />

                <div className="v2-callout green">
                  <strong>Need an Operator-Proof Opt-Out?</strong> Any user can revoke consent
                  directly on Solana Mainnet-Beta — even if a server ignores them — using the{" "}
                  <button
                    type="button"
                    onClick={() => setSection("zk-validium")}
                    style={{
                      background: "none",
                      border: "none",
                      padding: 0,
                      color: "var(--v2-navy)",
                      fontWeight: 700,
                      textDecoration: "underline",
                      cursor: "pointer",
                      fontSize: "inherit",
                    }}
                  >
                    ZK-Validium, Arweave &amp; Solana Escape Hatch guide →
                  </button>
                </div>
              </>
            )}

            {/* 5A. COMPLIANCE PROOF-AS-A-SERVICE & SMART CONTACT LISTS */}
            {section === "compliance" && (
              <>
                <span className="v2-pill gold" style={{ marginBottom: 10 }}>Compliance PaaS · Snippet v1.8.0</span>
                <h2>Compliance Proof-as-a-Service &amp; Auto-Compliant Smart Contact Lists</h2>
                <div className="v2-callout green">
                  <strong>PDF Promises vs. Court-Verifiable Math:</strong> Even SaaS apps and
                  newsletters that never sell data face massive GDPR, CCPA/CPRA, TCPA, and EU AI Act audit
                  risk. With <code>ftdp-snippet.js v1.8.0</code>, every opt-in auto-detects visitor
                  region and embeds versioned <code>2026-04-v1</code> legal wording + SHA-256 hashes,
                  every opt-out triggers permanent GDPR Art. 17 erasure with cascading sub-processor
                  deletion certificates, and your CRM pulls{" "}
                  <strong>auto-compliant Smart Contact Lists</strong> backed by 196-byte BLS12-381
                  Groth16 + RISC Zero exclusion proofs.
                </div>

                <h3>1. Declarative 3-Line HTML Opt-In Capture (<code>v1.8.0</code>)</h3>
                <p style={{ fontSize: "0.9rem" }}>
                  Add <code>data-ftdp-compliance-list</code>, <code>data-ftdp-purposes</code>, and{" "}
                  <code>data-ftdp-consent-checkbox</code> to any existing signup or waitlist form.
                  The snippet hashes the email locally via Web Crypto SHA-256 into{" "}
                  <code>subjectHash</code>, captures <code>policyHash</code> + ISO timestamp, and
                  works even before optional analytics consent is granted:
                </p>
                <CodeBlock
                  title="Declarative HTML Form Capture (Works With HubSpot, Klaviyo, Mailchimp & Custom Forms)"
                  code={`<script src="https://fairtradedata.org/sdk/ftdp-snippet.js"></script>
<script>
  FTDP.init({
    endpoint: "${API_EXAMPLES_BASE}",
    deploymentId: "${effectiveDepId || "YOUR_DEPLOYMENT_ID"}",
    compliance: {
      policyVersion: "2026-04",
      jurisdiction: "AUTO", // Auto-detects GDPR, CCPA, TCPA, EU_AI_ACT, or GLOBAL
      defaultListSlug: "newsletter"
    }
  });
</script>

<form data-ftdp-compliance-list="newsletter" data-ftdp-purposes="newsletter,product_updates">
  <input type="email" name="email" required placeholder="you@company.com" />
  <label>
    <input type="checkbox" data-ftdp-consent-checkbox required />
    I agree to the Privacy Policy (v2026-04)
  </label>
  <button type="submit">Join List</button>
</form>`}
                  onCopy={props.copyText}
                />

                <h3>2. Programmatic JS API: Opt-In &amp; Zero-Email Revocation</h3>
                <p style={{ fontSize: "0.9rem" }}>
                  Opt-ins optionally store the contact in an owner-only AES-256-GCM{" "}
                  <code>contactEnvelope</code> (AAD suffix <code>compliance-contact</code> — never
                  present in Merkle trees or public proofs).{" "}
                  <strong>Revocations never transmit plaintext email:</strong>{" "}
                  <code>FTDP.recordRevocation()</code> hashes locally, deletes the encrypted{" "}
                  <code>contactEnvelope</code> permanently (GDPR Art. 17 erasure), and records an
                  irreversible zero-PII tombstone (even for pre-emptive opt-outs).
                </p>
                <CodeBlock
                  title="FTDP.recordOptIn() & Zero-Email FTDP.recordRevocation()"
                  code={`// 1. Record timestamped opt-in proof (POST /v1/compliance/opt-ins)
const proof = await window.FTDP.recordOptIn({
  email: "reader@example.com",
  listSlug: "newsletter",
  purposes: ["newsletter", "ai_model_opt_in"],
  policyVersion: "2026-04",
  jurisdiction: "AUTO", // Server & snippet v1.8.0 snapshot exact regional wording (2026-04-v1)
  includeContact: true // encrypted owner-only via AES-256-GCM
});

// 2. Zero-email opt-out / GDPR Art. 17 erasure (POST /v1/compliance/revocations)
// Hashes locally in browser — plaintext email NEVER leaves the device
await window.FTDP.recordRevocation({
  email: "reader@example.com",
  listSlug: "newsletter",
  reason: "user_opt_out"
});`}
                  onCopy={props.copyText}
                />

                <h3>3. Auto-Compliant SaaS CRM Feeds (Smart Contact Lists)</h3>
                <p style={{ fontSize: "0.9rem" }}>
                  Pull live contact lists formatted directly for <code>json</code>,{" "}
                  <code>csv</code> (formula-injection neutralized), <code>hubspot</code>,{" "}
                  <code>klaviyo</code>, or <code>mailchimp</code>. Revoked users and Solana L1{" "}
                  <strong>Force-Revoke Escape Hatch</strong> withdrawals are stripped automatically
                  before export:
                </p>
                <CodeBlock
                  title="Smart Contact List Pull (Bearer JWT or Scoped Agent Key)"
                  code={`# Formats: json | csv | hubspot | klaviyo | mailchimp
curl -s "${API_EXAMPLES_BASE}/v1/compliance/deployments/${effectiveDepId || "YOUR_DEPLOYMENT_ID"}/smart-contacts?listSlug=newsletter&format=hubspot" \\
  -H "Authorization: Bearer <YOUR_JWT_OR_AGENT_KEY>"

# Owner compliance overview (active/revoked counts, Merkle roots, recent epochs)
curl -s "${API_EXAMPLES_BASE}/v1/compliance/deployments/${effectiveDepId || "YOUR_DEPLOYMENT_ID"}/overview" \\
  -H "Authorization: Bearer <YOUR_JWT_OR_AGENT_KEY>"`}
                  onCopy={props.copyText}
                />

                <h3>4. Regulator Audit Proofs &amp; MCP Verification</h3>
                <p style={{ fontSize: "0.9rem" }}>
                  Generate a 196-byte BLS12-381 Groth16 + RISC Zero <code>ReceiptClaim</code> over
                  both <code>consentMerkleRoot</code> and <code>revocationMerkleRoot</code> ({" "}
                  <code>piiFields == 0</code>). Regulators, customers, and AI agents can verify
                  proofs publicly with zero access to contact emails:
                </p>
                <CodeBlock
                  title="Prove Epoch, Verify Publicly & Call MCP ftdp_verify_compliance_epoch"
                  code={`# 1. Prove compliance epoch (owner auth)
curl -s -X POST "${API_EXAMPLES_BASE}/v1/compliance/deployments/${effectiveDepId || "YOUR_DEPLOYMENT_ID"}/epochs/prove" \\
  -H "Authorization: Bearer <YOUR_JWT_OR_AGENT_KEY>"

# 2. Public regulator verification (no auth, 0 PII)
curl -s "${API_EXAMPLES_BASE}/v1/compliance/epochs/<epochId>/verify"
curl -s "${API_EXAMPLES_BASE}/v1/compliance/proofs/<consentProofHash>/verify"

# 3. No-login live Groth16 exclusion simulator
curl -s -X POST "${API_EXAMPLES_BASE}/v1/compliance/simulate" \\
  -H "Content-Type: application/json" \\
  -d '{"listSlug":"newsletter","policyVersion":"2026-04","jurisdiction":"US-EU"}'

# 4. Verify via hosted Remote MCP (/mcp)
curl -s -X POST "${API_EXAMPLES_BASE}/mcp" \\
  -H "x-ftdp-agent-key: <ftdp_agt_...>" \\
  -H "Content-Type: application/json" \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"ftdp_verify_compliance_epoch","arguments":{"epochId":"<epochId>"}}}'`}
                  onCopy={props.copyText}
                />

                <h3>5. Post-SSL Manifests, Regional Legal Wording &amp; Deletion Certificates</h3>
                <p style={{ fontSize: "0.9rem" }}>
                  <code>ftdp-snippet.js v1.8.0</code>, the WordPress plugin, and the Shopify App Proxy
                  automatically detect visitor region (<code>AUTO</code>) and embed versioned{" "}
                  <code>2026-04-v1</code> opt-in and opt-out wording plus SHA-256 text hashes. Every
                  compliance epoch publishes an isolated zero-PII Arweave Turbo + Solana Memo anchor
                  (<code>anchorStatus</code>, <code>arweaveUrl</code>,{" "}
                  <code>revocationArweaveUrl</code>, <code>defraSyncStatus</code>) without touching
                  Data Union anchors:
                </p>
                <CodeBlock
                  title="Regional Legal Text, Domain Padlock, Outbound Headers & Sub-Processor Acks"
                  code={`# 1. Fetch auto-detected regional consent wording (2026-04-v1)
curl -s "${API_EXAMPLES_BASE}/v1/compliance/legal-text?jurisdiction=AUTO"

# 2. Verify a domain's /.well-known/ftdp-consent.json padlock manifest
curl -s -X POST "${API_EXAMPLES_BASE}/v1/compliance/manifest/verify" \\
  -H "Content-Type: application/json" \\
  -d '{"domain":"fairtradedata.org"}'

# 3. Verify an outbound HTTP/SMTP consent header in one call
curl -s "${API_EXAMPLES_BASE}/v1/compliance/headers/verify" \\
  -H "X-FTDP-Consent-Proof: 0x<consentProofHash>"

# 4. Ack a cascading revocation & inspect the Chain-of-Custody Deletion Certificate
curl -s -X POST "${API_EXAMPLES_BASE}/v1/compliance/revocations/<revocationProofHash>/ack" \\
  -H "x-ftdp-write-token: <WRITE_TOKEN>" \\
  -H "Content-Type: application/json" \\
  -d '{"processorId":"hubspot","processorName":"HubSpot","status":"acked","ackHash":"0x..."}'
curl -s "${API_EXAMPLES_BASE}/v1/compliance/revocations/<revocationProofHash>/certificate"

# 5. Compliance Suite SaaS Pricing (Free $0/10k records per yr, Growth $99/mo or $1,009.80/yr [15% off], Enterprise $599/mo or $6,109.80/yr [15% off])
curl -s "${API_EXAMPLES_BASE}/v1/compliance/tiers"

# 6. List live Deletion Certificates for a deployment (owner / scoped key)
curl -s "${API_EXAMPLES_BASE}/v1/compliance/deployments/<DEPLOYMENT_ID>/revocations" \\
  -H "Authorization: Bearer <JWT>"

# 7. Deployment-scoped CRM/Zapier HMAC webhooks (create, test ping & delete)
curl -s -X POST "${API_EXAMPLES_BASE}/v1/compliance/deployments/<DEPLOYMENT_ID>/webhooks" \\
  -H "Authorization: Bearer <JWT>" \\
  -H "Content-Type: application/json" \\
  -d '{"url":"https://hooks.zapier.com/hooks/catch/...","events":["compliance.opt_in_recorded","compliance.revoked"]}'
curl -s -X POST "${API_EXAMPLES_BASE}/v1/compliance/deployments/<DEPLOYMENT_ID>/webhooks/<WEBHOOK_ID>/test" \\
  -H "Authorization: Bearer <JWT>"

# 8. Check live plan quota & start Stripe Card checkout or Solana USDC x402 invoice (month | year)
curl -s "${API_EXAMPLES_BASE}/v1/compliance/deployments/<DEPLOYMENT_ID>/plan" \\
  -H "Authorization: Bearer <JWT>"
curl -s -X POST "${API_EXAMPLES_BASE}/v1/compliance/deployments/<DEPLOYMENT_ID>/stripe/checkout" \\
  -H "Authorization: Bearer <JWT>" \\
  -H "Content-Type: application/json" \\
  -d '{"planId":"growth-usdc","billingInterval":"year"}'
curl -s -X POST "${API_EXAMPLES_BASE}/v1/compliance/deployments/<DEPLOYMENT_ID>/subscribe" \\
  -H "Authorization: Bearer <JWT>" \\
  -H "Content-Type: application/json" \\
  -d '{"planId":"growth-usdc","billingInterval":"year"}'`}
                  onCopy={props.copyText}
                />
              </>
            )}

            {/* 5B. ZK-VALIDIUM, ARWEAVE DA & SOLANA FORCE-REVOKE ESCAPE HATCH */}
            {section === "zk-validium" && (
              <>
                <span className="v2-pill live" style={{ marginBottom: 10 }}>ZK-Validium Suite · Live</span>
                <h2>ZK-Validium, Permanent Arweave Receipts &amp; Solana Escape Hatch</h2>
                <div className="v2-callout green">
                  <strong>What Is a ZK-Validium (In Plain English)?</strong> Think of a sealed
                  off-chain bank vault paired with a public notary receipt. Your actual browsing data
                  and optional personal info stay strictly private off-chain (fast, cheap, and
                  GDPR-deletable) — <strong>never uploaded to Arweave or Solana</strong>. Every 10
                  minutes, FTDP publishes only a tiny public math receipt proving{" "}
                  <code>piiFields == 0</code>, timestamped on Solana and saved permanently on
                  Arweave for <strong>$0.00</strong> (ArDrive Turbo subsidizes uploads under 100 KB).
                </div>

                <h3>1. Permanent Arweave Receipts &amp; Solana Dual-Anchoring</h3>
                <p style={{ fontSize: "0.9rem" }}>
                  Each epoch anchor uploads two strictly zero-PII JSON artifacts (<code>ftdp-union-epoch-receipt.v1</code>{" "}
                  and, when revocations exist, <code>ftdp-consent-revocation-root.v1</code>) via
                  zero-dependency ANS-104 Solana Ed25519 signing, then stamps{" "}
                  <code>|ar=&lt;txId&gt;</code> inside the Solana Mainnet-Beta SPL Memo v2 anchor
                  (<code>&lt;= 566 B</code>):
                </p>
                <CodeBlock
                  title="Solana SPL Memo v2 Format (<= 566 Bytes)"
                  code={`ftdp:zk-epoch:v1|0x<networkDigest>|img=0x<fullImageId>|vk=0x<fullVkDigest>|rev=0x<revocationRoot>|u=<unionCount>|pii=0|ar=<arweaveTxId>`}
                  onCopy={props.copyText}
                />
                <CodeBlock
                  title="Query Public Zero-PII Receipts & Verifier Config (No Auth Required)"
                  code={`# 1. All Data Union receipts + permanent Arweave URL + Solscan Memo link
curl -s ${API_EXAMPLES_BASE}/v1/zk/receipts

# 2. Single Data Union proof, BLS12-381 Groth16 bytes & verifying key
curl -s ${API_EXAMPLES_BASE}/v1/zk/receipts/ftdp-panorama-behavioral-ad-union

# 3. Pinned RISC Zero imageId, Groth16 selector & active Solana anchor wallet
curl -s ${API_EXAMPLES_BASE}/v1/zk/config

# Live Verified Production Proofs:
# Arweave Permanent Receipt: ${LIVE_ZK_VALIDIUM_PROOFS.arweaveReceiptUrl}
# Solana Dual-Anchor Memo:   ${LIVE_ZK_VALIDIUM_PROOFS.solanaDualAnchorUrl}`}
                  onCopy={props.copyText}
                />

                <h3>2. Permissionless Consent Force-Revoke Escape Hatch (Solana L1)</h3>
                <p style={{ fontSize: "0.9rem" }}>
                  In plain English: <strong>even if a server operator ignores your opt-out request,
                  you can post a tiny signed &ldquo;stop sharing my data&rdquo; note directly on
                  Solana.</strong> Every FTDP node polls the Solana inbox automatically
                  (<code>FTDP_SOLANA_REVOKE_INTERVAL_MS</code>), verifies the Ed25519 signature and
                  replay nonce, updates the public consent revocation Merkle root, and excludes
                  revoked consent hashes inside the RISC Zero epoch circuit (<code>forced_revocations</code>).
                </p>
                <CodeBlock
                  title="Force-Revoke Flow (curl + TypeScript)"
                  code={`# Step 1: Prepare a compact <=566B SPL Memo v2 template & canonical signingMessage
curl -s -X POST ${API_EXAMPLES_BASE}/v1/consent/force-revoke/prepare \\
  -H "Content-Type: application/json" \\
  -d '{
    "unionId": "ftdp-panorama-behavioral-ad-union",
    "userSolanaPubkey": "<YOUR_SOLANA_BASE58_PUBKEY>"
  }'

# Step 2: Sign signingMessage locally with user's Ed25519 Solana key (Phantom/Solflare/CLI)
# Optionally submit the memo JSON on Solana Mainnet-Beta via SPL Memo v2, then ingest:
curl -s -X POST ${API_EXAMPLES_BASE}/v1/consent/force-revoke/ingest \\
  -H "Content-Type: application/json" \\
  -d '{
    "memoPayload": {
      "p": "ftdp", "v": 1, "t": "revoke",
      "u": "ftdp-panorama-behavioral-ad-union",
      "w": "<YOUR_SOLANA_BASE58_PUBKEY>",
      "ch": "0x<consentHash>",
      "ts": "2026-12-21T00:00:00.000Z",
      "n": "<uniqueNonce>",
      "s": "<ed25519SigBase58>"
    },
    "txSignature": "<optionalSolanaL1TxSig>"
  }'

# Step 3: Verify the updated public revocation Merkle root (raw wallets are SHA-256 hashed!)
curl -s ${API_EXAMPLES_BASE}/v1/consent/revocations`}
                  onCopy={props.copyText}
                />

                <h3>3. True In-Browser Light Verification Node (Living History v3.14.0)</h3>
                <p style={{ fontSize: "0.9rem" }}>
                  Instead of trusting Railway or any API server to say &ldquo;trust us, it&apos;s
                  zero-PII&rdquo;, the Living History browser extension checks the math itself on
                  every user&apos;s CPU:
                </p>
                <ul style={{ fontSize: "0.9rem", lineHeight: 1.7 }}>
                  <li>
                    <strong>Pure-JS BLS12-381 Groth16 Verifier (<code>src/bls12381Groth16.js</code>):</strong>{" "}
                    Fails closed unless every union supplies a valid 196-byte pairing proof matching
                    the pinned VK digest and a fresh timestamp (zero WASM, zero <code>eval</code>).
                    The API transparently reports <code>srsMode</code> (<code>ceremony</code>,{" "}
                    <code>operator-seeded</code>, or <code>deterministic-dev-default</code>) and{" "}
                    <code>proofModel</code> (<code>bls12-381-epoch-attestation</code> vs{" "}
                    <code>risc0-stark-plus-bls12-381</code>).
                  </li>
                  <li>
                    <strong>Hardcoded Trust Anchor (<code>src/pinnedTrustAnchor.js</code>):</strong>{" "}
                    Pins the Groth16 verifying key, RISC Zero <code>imageId</code>, Splitter PDA,
                    and authorized Solana epoch-anchor signer(s) directly inside the extension.
                  </li>
                  <li>
                    <strong>Dual Solana RPC Cross-Check + Arweave Links:</strong> Independently
                    queries two public Solana Mainnet-Beta RPCs (<code>api.mainnet-beta.solana.com</code>{" "}
                    and <code>api.tatum.io/v3/blockchain/node/solana-mainnet</code>) to verify the SPL Memo instruction
                    (never spoofable log lines), signer, and <code>blockTime</code>, surfacing{" "}
                    <code>Solscan Memo ↗</code> and <code>Arweave Permanent Proof ↗</code> links
                    constructed strictly from validated IDs.
                  </li>
                  <li>
                    <strong>Read-Only Custom Verification Node:</strong> Uses{" "}
                    <code>optional_host_permissions: [&quot;https://*/*&quot;]</code> (SSRF-guarded
                    against private/metadata IPs) to route <em>only</em> ZK verification reads to a
                    community <code>ftdp-node</code> — Sync Keys, Ask AI sessions, and trend batches
                    remain pinned to the official node.
                  </li>
                </ul>
              </>
            )}

            {/* 5B. ZERO-PII RETARGETING & REGION COHORTS */}
            {section === "retargeting" && (
              <>
                <span className="v2-pill live" style={{ marginBottom: 10 }}>Zero Cookies · Zero Pixels · Zero IP · v3.13.0</span>
                <h2>Privacy-Preserving Web3 Retargeting &amp; Relative Region Cohorts</h2>
                <p>
                  Replace retargeting cookies, tracking pixels, and IP geolocation with Ed25519-signed
                  offers matched strictly inside the user&apos;s browser, unlinkable weekly HMAC-SHA256
                  nullifiers, Discrete Gaussian <code>k ≥ 20</code> cohorts, and locale/timezone-derived{" "}
                  <code>regionCohorts</code> (<code>US-ET</code>, <code>US-PT</code>, <code>CA-ON</code>, <code>GB</code>).
                </p>

                <h3>1. First-Party Context-Slot Auctions &amp; Verified Attention Tiers</h3>
                <CodeBlock
                  title="Snippet helper + REST endpoint (cookieUsed: false, 96.5% / 3.5% USDC split)"
                  code={`// From ftdp-snippet.js (no cookies, no user IDs)
const slot = await window.FTDP.getContextSlot({
  topic: "clean-energy",
  unionId: "ftdp-panorama-behavioral-ad-union",
  cohortPass: "clean-energy:comparison:2026-W52",
  dwellSeconds: 220,
  scrollPct: 85,
  interactions: 3
});
// Attention multipliers: deep=1.85x, engaged=1.35x, casual=1.0x, low_confidence=0.5x

// Or call directly:
// GET ${API_EXAMPLES_BASE}/v1/retargeting/context-slot?topic=clean-energy&dwellSeconds=220&scrollPct=85`}
                  onCopy={props.copyText}
                />

                <h3>2. Regional Queries (<code>?region=</code>) with <code>k ≥ 20</code> Auto-Rollup</h3>
                <p style={{ fontSize: "0.9rem", lineHeight: 1.65 }}>
                  Append <code>?region=US-ET</code> (or any ISO-2 country / 2–3 letter state or timezone bucket matching{" "}
                  <code>^[A-Z]&#123;2&#125;(?:-[A-Z]&#123;2,3&#125;)?$</code>; digits/ZIPs return HTTP <code>400</code>) to{" "}
                  <code>/v1/x402/unions/:id/sample</code>, <code>/v1/x402/unions/:id/query</code>,{" "}
                  <code>/v1/retargeting/cohorts</code>, and <code>/v1/retargeting/offers</code>.
                  Whenever a subregion has fewer than <code>20</code> distinct actors, FTDP automatically
                  rolls up to its parent country (then <code>GLOBAL</code>) and surfaces{" "}
                  <code>regionFilter: &#123; requestedRegion, resolvedRegion, regionRolledUp, regionRollupReason &#125;</code>.
                </p>

                <CodeBlock
                  title="Query regional cohorts, free sample, lookalikes & blind suppressions"
                  code={`# 1. Verify Ed25519 Offer Catalog public key
curl -s ${API_EXAMPLES_BASE}/v1/retargeting/config

# 2. Fetch weekly k>=20 cohorts with subregion -> country auto-rollup
curl -s "${API_EXAMPLES_BASE}/v1/retargeting/cohorts?region=US-ET"

# 3. Preview a free k>=20 regional x402 sample ($0.00 USDC)
curl -s "${API_EXAMPLES_BASE}/v1/x402/unions/ftdp-panorama-behavioral-ad-union/sample?region=US-ET"

# 4. Lookalike Cohort Seed Exchange (Clean Room -> Panorama, zero raw buyer emails)
curl -X POST ${API_EXAMPLES_BASE}/v1/retargeting/lookalikes \\
  -H "Content-Type: application/json" -H "x-ftdp-api-key: <KEY>" \\
  -d '{"seedCohorts":[{"topic":"clean-energy","weight":2,"intentStage":"comparison"}],"topK":5}'

# 5. Blind "Already Bought" suppression filter (salted 0x64hex hashes only)
curl -X POST ${API_EXAMPLES_BASE}/v1/retargeting/suppressions \\
  -H "Content-Type: application/json" -H "x-ftdp-api-key: <KEY>" \\
  -d '{"offerId":"rto_example1","suppressedHashes":["0x...64hex..."],"ttlHours":720}'`}
                  onCopy={props.copyText}
                />

                <h3>3. Local-Only Quiet OfferBox Matching (Living History v3.14.0)</h3>
                <ul style={{ fontSize: "0.9rem", lineHeight: 1.7 }}>
                  <li><strong>Zero Region Leakage:</strong> The extension derives <code>regionCohorts</code> locally via browser locale + IANA timezone (zero IP/GPS), never sends <code>?region=</code> when fetching offers, and filters <code>regionCohorts</code> on-device.</li>
                  <li><strong>Blind Frequency Capping &amp; Attribution:</strong> Per-campaign, per-week <code>HMAC-SHA256</code> nullifiers cap impressions locally and server-side (<code>429 frequency_cap_exceeded</code>) with no pixels.</li>
                  <li><strong>1-Click Blind Follows &amp; Suppressions:</strong> Users tap <strong>Already bought</strong> to suppress converted offers locally or subscribe to price-drop/restock alerts via SHA-256 blinded follow hashes (<code>0</code> email, instant <code>DELETE</code> revoke).</li>
                </ul>
              </>
            )}

            {/* 6. SOLANA MAINNET CONTRACTS */}
            {section === "solana-contracts" && (
              <>
                <span className="v2-pill live" style={{ marginBottom: 10 }}>Internally Audited &amp; Live on Mainnet-Beta</span>
                <h2>Solana Mainnet-Beta Smart Contracts</h2>
                <p>
                  All production Data Unions settle in canonical Solana USDC using constant-time{" "}
                  <code>O(1)</code> MultiSplitter programs with checked <code>u128</code> fixed-point
                  precision (maintained in standalone MIT repo{" "}
                  <a href="https://github.com/COMMENTZRUS/ftdp-sol-splitter" target="_blank" rel="noopener noreferrer" style={{ color: "var(--v2-navy)", fontWeight: 600 }}>
                    COMMENTZRUS/ftdp-sol-splitter ↗
                  </a>
                  ).
                </p>

                <div style={{ overflowX: "auto", marginBottom: 18 }}>
                  <table className="v2-table">
                    <thead>
                      <tr>
                        <th>Program / Asset</th>
                        <th>Cluster</th>
                        <th>Anchor Ver.</th>
                        <th>Address / Program ID</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td><strong>admin-union</strong> (USDC MultiSplitter)</td>
                        <td><span className="v2-pill live">Mainnet-Beta</span></td>
                        <td className="mono">0.30.1</td>
                        <td className="mono" style={{ fontSize: "0.75rem" }}>
                          <a href={SOLANA_MAINNET_PROGRAMS.adminUnion.solscanUrl} target="_blank" rel="noopener noreferrer" style={{ color: "var(--v2-navy)" }}>
                            {SOLANA_MAINNET_PROGRAMS.adminUnion.programId} ↗
                          </a>
                        </td>
                      </tr>
                      <tr>
                        <td><strong>spl-union</strong> (Token-2022 Hook)</td>
                        <td><span className="v2-pill live">Mainnet-Beta</span></td>
                        <td className="mono">0.32.1</td>
                        <td className="mono" style={{ fontSize: "0.75rem" }}>
                          <a href={SOLANA_MAINNET_PROGRAMS.splUnion.solscanUrl} target="_blank" rel="noopener noreferrer" style={{ color: "var(--v2-navy)" }}>
                            {SOLANA_MAINNET_PROGRAMS.splUnion.programId} ↗
                          </a>
                        </td>
                      </tr>
                      <tr>
                        <td><strong>Canonical Solana USDC Mint</strong></td>
                        <td><span className="v2-pill gold">Mainnet-Beta</span></td>
                        <td className="mono">SPL Token</td>
                        <td className="mono" style={{ fontSize: "0.75rem" }}>{SOLANA_MAINNET_USDC_MINT}</td>
                      </tr>
                      <tr>
                        <td><strong>admin-union</strong> (Devnet)</td>
                        <td><span className="v2-pill demo">Devnet</span></td>
                        <td className="mono">0.30.1</td>
                        <td className="mono" style={{ fontSize: "0.75rem" }}>{SOLANA_DEVNET_PROGRAMS.adminUnion.programId}</td>
                      </tr>
                      <tr>
                        <td><strong>spl-union</strong> (Devnet)</td>
                        <td><span className="v2-pill demo">Devnet</span></td>
                        <td className="mono">0.32.1</td>
                        <td className="mono" style={{ fontSize: "0.75rem" }}>{SOLANA_DEVNET_PROGRAMS.splUnion.programId}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <h3>Security Invariants Verified by Audit &amp; Regression Suite</h3>
                <ul style={{ fontSize: "0.9rem", lineHeight: 1.7 }}>
                  <li><strong>No 1-Lamport Registration Griefing:</strong> Pre-existing Token-2022 holders can register safely even after initial revenue arrives without trapping funds.</li>
                  <li><strong>Token-2022 Burn Reconciliation:</strong> <code>spl-union</code> reconciles live <code>mint.supply</code> against <code>total_shares</code> safely without corrupting per-account reward debt.</li>
                  <li><strong>Zero-Share Reserve Guard:</strong> Revenue arriving when <code>total_shares == 0</code> is held in an unallocated reserve for pro-rata release rather than lost.</li>
                  <li><strong>Signer &amp; Rent Protection:</strong> Withdrawals strictly require shareholder signature, and the reward vault never subsidizes user account rent.</li>
                </ul>

                <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 14 }}>
                  <a className="v2-btn v2-btn-outline v2-btn-sm" href={DEVNET_E2E_PAYOUT_TX_URL} target="_blank" rel="noopener noreferrer">
                    View Verified E2E Payout Tx on Solscan ↗
                  </a>
                  <button
                    type="button"
                    className="v2-btn v2-btn-primary v2-btn-sm"
                    onClick={() => props.copyText("Admin Union Program ID", SOLANA_MAINNET_PROGRAMS.adminUnion.programId)}
                  >
                    Copy Mainnet Admin Union ID
                  </button>
                </div>
              </>
            )}

            {/* 7. EVM CONTRACTS */}
            {section === "evm-contracts" && (
              <>
                <span className="v2-pill aqua" style={{ marginBottom: 10 }}>Standalone MIT Submodule</span>
                <h2>EVM MultiSplitter &amp; AutoPull Cascading</h2>
                <p>
                  For Ethereum / L2 settlements and multi-tier federation hierarchies (Tier-1 Root →
                  Tier-2 AutoPull), FTDP maintains a standalone clean-room MIT Solidity repository at{" "}
                  <a href="https://github.com/COMMENTZRUS/ftdp-eth-splitter" target="_blank" rel="noopener noreferrer" style={{ color: "var(--v2-navy)", fontWeight: 600 }}>
                    COMMENTZRUS/ftdp-eth-splitter ↗
                  </a>
                  .
                </p>

                <div className="v2-callout gold">
                  <strong>Canonical Ethereum USDC Settlement:</strong>{" "}
                  <code>{ETH_MAINNET_USDC_ADDRESS}</code> · Publishers on fairtradedata.org can
                  choose Ethereum USDC as their preferred withdrawal rail alongside Solana USDC.
                </div>

                <h3>Key Solidity Invariants &amp; Signatures</h3>
                <ul style={{ fontSize: "0.9rem", lineHeight: 1.7 }}>
                  <li><strong><code>1e30</code> Fixed-Point Precision (<code>Math.mulDiv</code>):</strong> Eliminates precision-loss rounding traps on small USDC deposits in clean-room MIT <code>FtdpBaseSplitter</code>.</li>
                  <li><strong><code>FtdpAdminSplitter.releaseUnallocated()</code>:</strong> Batched <code>saveRPS()</code> + <code>activeShareholders</code> counter + 2-step ownership handoff, synced to <code>@ftdp/sdk</code> by automated ABI drift tests.</li>
                  <li><strong><code>FtdpERC20Splitter</code> &amp; <code>VotesSplitterShare</code>:</strong> Factory-clonable EIP-1167 minimal proxies via <code>DataUnionFactory</code> (accepts 4 pre-deployed locked implementation addresses).</li>
                  <li><strong><code>PrivateDataUnionRegistry.sol</code>:</strong> On-chain permissioned member/buyer allowlists, single-use recipient-bound keccak256 invite codes (<code>abi.encode(unionId, recipient, code)</code>), pause kill switch, and 2-step union admin transfer.</li>
                  <li><strong><code>DataCleanRoomEscrow.sol</code>:</strong> Multi-party clean-room escrow enforcing participant role masks, approved algorithm allowlists, hard <code>minCohortSize &gt;= 10</code> k-anonymity floor, 5-arg <code>completeRoomJob(roomId, jobId, resultCidHash, attestationHash, epsilonSpentBps)</code>, and automatic USDC splitter payout.</li>
                </ul>

                <CodeBlock
                  title="Verify EVM Contracts & SDK ABI Alignment Locally"
                  code={`git clone --recursive ${props.githubUrl}.git
cd fair-trade-data-protocol
npm install
npm run verify:all   # Runs Solidity tests, SDK ABI drift guard & Node unit suites`}
                  onCopy={props.copyText}
                />
              </>
            )}

            {/* 8. SELF-HOSTING */}
            {section === "self-host" && (
              <>
                <span className="v2-pill" style={{ marginBottom: 10 }}>Sovereign Infrastructure</span>
                <h2>Self-Hosting <code>ftdp-node</code> + Source <code>defradb.rs</code></h2>
                <p>
                  Run your own independent FTDP node backed by Apache-2.0/MIT{" "}
                  <code>sourcenetwork/defradb.rs v0.20.0</code> with automatic TLS and strict
                  production safety checks.
                </p>

                <CodeBlock
                  title="Docker Compose Production Deployment"
                  code={`git clone --recursive ${props.githubUrl}.git
cd fair-trade-data-protocol/node

# Required Mainnet-Beta safety guard (node fails fast if PDA is unset in mainnet-beta!)
export FTDP_SOLANA_CLUSTER="mainnet-beta"
export FTDP_SOLANA_ADMIN_SPLITTER_PDA="<YOUR_INITIALIZED_ADMIN_SPLITTER_PDA>"
export FTDP_SOLANA_SPL_SPLITTER_PDA="<YOUR_INITIALIZED_SPL_SPLITTER_PDA>"
export FTDP_JWT_SECRET="$(openssl rand -hex 32)"
export FTDP_PII_MASTER_KEY="$(openssl rand -hex 32)"

# Production fail-closed operator auth & multi-party Groth16 MPC ceremony keys
export FTDP_API_KEY="$(openssl rand -hex 32)"
export FTDP_ZK_WORKER_SECRET="$(openssl rand -hex 32)"         # Dedicated secret for STARK prover attestations
export FTDP_OPERATOR_SUBJECTS="did:privy:YOUR_OPERATOR_SUBJECT" # Optional Privy operator allowlist
# Run 3+ party MPC ceremony per docs/GROTH16-CEREMONY.md using node/scripts/groth16-mpc-ceremony.mjs
# (verify dry-run with node/scripts/verify-ceremony-dry-run.mjs; generate-groth16-ceremony.mjs is dev/single-party only)
export FTDP_ZK_CEREMONY_KEY_PATH="/secrets/groth16-ceremony.json"
export FTDP_ZK_STRICT_CEREMONY="true"                           # Fails closed unless srsMode === "ceremony"
export FTDP_STRICT_PROD_SECRETS="true"                          # Rejects missing/placeholder secrets
export FTDP_TRUST_PROXY="true"                                  # Uses rightmost proxy hop for client IP rate limits

# Optional: Solana + Arweave ($0 subsidized <100 KB) Dual-Anchoring via Privy Server Wallet
export PRIVY_APP_ID="<your-privy-app-id>"
export PRIVY_APP_SECRET="<your-privy-app-secret>"
export FTDP_PRIVY_ANCHOR_WALLET_ID="<privy-solana-server-wallet-id>"
export FTDP_PRIVY_ANCHOR_WALLET_ADDRESS="<privy-solana-pubkey>"
# export FTDP_SOLANA_ANCHOR_SECRET_KEY="<base58-or-json>"       # Self-hosted fallback without Privy
export FTDP_ARWEAVE_DA_ENABLED="true"                           # Uploads zero-PII epoch receipts only
# export FTDP_ARWEAVE_SOLANA_KEYPAIR="<base58-or-json>"         # Optional separate Arweave signer
export FTDP_SOLANA_REVOKE_INBOX_ADDRESS="<solana-pubkey>"       # Optional custom L1 Force-Revoke inbox

docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build`}
                  onCopy={props.copyText}
                />

                <h3>Run a Federated Zero-PII DefraDB Replica (1 Command)</h3>
                <p style={{ fontSize: "0.9rem" }}>
                  Independent publishers, partners, or community stewards can run their own
                  strictly read-only peer-to-peer verify replica (<code>FTDP_FEDERATED_MODE=replica</code>{" "}
                  rejects state-mutating <code>POST/PUT/PATCH/DELETE</code> calls with{" "}
                  <code>403 replica_read_only</code>). Replicas sync <strong>only</strong> zero-PII
                  Data Union collections (<code>FtdpAnonRecord</code>, consent state, and public
                  records) — private <code>FtdpPiiVault</code> collections are{" "}
                  <strong>never</strong> replicated across peers, and DefraDB&apos;s HTTP API binds
                  strictly to <code>127.0.0.1</code> inside Compose.
                </p>
                <CodeBlock
                  title="1-Command Federated Zero-PII Replica (docker-compose.yml)"
                  code={`# Point FTDP_DEFRADB_PEERS at any primary node's libp2p multiaddr
FTDP_DEFRADB_PEERS="/dns4/primary-defradb/tcp/9171/p2p/<PEER_ID>" \\
  docker compose --profile federated-replica up -d

# Verify replica health & synced zero-PII records (port 4100)
curl -s http://localhost:4100/health`}
                  onCopy={props.copyText}
                />

                <div className="v2-callout">
                  <strong>Fail-Fast Mainnet &amp; Fail-Closed Production Guards:</strong> When{" "}
                  <code>FTDP_SOLANA_CLUSTER=mainnet-beta</code>, <code>@ftdp/node</code> refuses to
                  start if splitter PDAs are missing. In production (<code>NODE_ENV=production</code>{" "}
                  or Railway), operator routes (<code>/v1/agents/kill-switch</code>,{" "}
                  <code>/v1/webhooks</code>, <code>/v1/zk/prove-now</code>,{" "}
                  <code>/v1/agents/stewards/*</code>) strictly fail closed (<code>401/403</code>)
                  unless authenticated via <code>x-ftdp-api-key</code>,{" "}
                  <code>FTDP_OPERATOR_SUBJECTS</code>, or a <code>manage:union</code> agent key.
                </div>
              </>
            )}

            {/* 9. LIVE INTERACTIVE SANDBOX */}
            {section === "sandbox" && (
              <>
                <span className="v2-pill live" style={{ marginBottom: 10 }}>Connected to Live Node</span>
                <h2>Live Interactive Protocol Sandbox</h2>
                <p style={{ fontSize: "0.9rem" }}>
                  Spin up a test deployment, generate a DNS TXT challenge, fire real consent-filtered
                  records into <code>defradb.rs</code>, and run live Solana Data Union metering right
                  from your browser.
                </p>

                <div className="ftd-grid-2" style={{ marginTop: 14 }}>
                  <div className="ftd-card-box">
                    <h3 style={{ marginTop: 0 }}>1. Deployment &amp; DNS TXT Lock</h3>
                    <div className="ftd-sub-box" style={{ marginBottom: "0.9em" }}>
                      <div style={{ fontSize: "0.78rem", color: "var(--ftd-text-light-muted)", marginBottom: 4 }}>
                        Active Deployment
                      </div>
                      {props.deployments.length > 0 && (
                        <select
                          className="ftd-input"
                          value={effectiveDepId}
                          onChange={(e) => props.setSelectedDepId(e.target.value)}
                          style={{ width: "100%", marginBottom: "0.65em" }}
                        >
                          {props.deployments.map((d) => (
                            <option key={d.id} value={d.id}>
                              {d.name} ({truncateAddress(d.id, 10, 0)})
                            </option>
                          ))}
                        </select>
                      )}
                      <form onSubmit={handleCreateDep}>
                        <div className="ftd-row" style={{ marginBottom: "0.5em" }}>
                          <input
                            className="ftd-input"
                            value={newSiteName}
                            onChange={(e) => setNewSiteName(e.target.value)}
                            placeholder="Site Name (e.g. TopNews.io)"
                            style={{ flex: 2, minWidth: 150 }}
                          />
                          <input
                            className="ftd-input"
                            value={newOrgName}
                            onChange={(e) => setNewOrgName(e.target.value)}
                            placeholder="Org slug"
                            style={{ flex: 1, minWidth: 95 }}
                          />
                        </div>
                        <div className="ftd-row">
                          <select
                            className="ftd-input"
                            value={targetUnionId}
                            onChange={(e) => setTargetUnionId(e.target.value)}
                            style={{ flex: 1, minWidth: 160 }}
                          >
                            {props.unions.map((u) => (
                              <option key={u.id} value={u.id}>
                                {u.name}
                              </option>
                            ))}
                          </select>
                          <button type="submit" disabled={creatingDep} className="v2-btn v2-btn-primary v2-btn-sm">
                            {creatingDep ? "Creating..." : "+ Create"}
                          </button>
                        </div>
                      </form>
                    </div>

                    <div className="ftd-sub-box" style={{ marginBottom: "0.9em" }}>
                      <div style={{ fontSize: "0.76rem", color: "var(--ftd-text-light-muted)" }}>Active FTDP Node URL</div>
                      <div className="ftd-row" style={{ marginTop: 4 }}>
                        <input
                          className="ftd-input"
                          value={props.nodeUrl}
                          onChange={(e) => props.setNodeUrl(e.target.value)}
                          style={{ flex: 1, minWidth: 160 }}
                        />
                        <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={props.refreshFromNode}>
                          Reconnect
                        </button>
                      </div>
                      {props.nodeUrl.trim() && !isSafeNodeBaseUrl(props.nodeUrl) && (
                        <div style={{ marginTop: 6, fontSize: "0.74rem", color: "#B91C1C", fontWeight: 600 }}>
                          Blocked: custom node URL must use <code>https://</code> (or <code>http://localhost</code> for local dev). No requests or tokens will be sent.
                        </div>
                      )}
                      {props.nodeUrl.trim() && isSafeNodeBaseUrl(props.nodeUrl) && !isDefaultNodeOrigin(props.nodeUrl) && (
                        <div style={{ marginTop: 6, fontSize: "0.74rem", color: "#92400E" }}>
                          Custom node origin detected: Bearer JWTs are withheld by default so session tokens cannot leak to untrusted servers.
                          {props.hasBearerJwt && props.setAllowCustomOriginJwt && (
                            <label style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 4, cursor: "pointer", fontWeight: 600 }}>
                              <input
                                type="checkbox"
                                checked={Boolean(props.allowCustomOriginJwt)}
                                onChange={(e) => props.setAllowCustomOriginJwt?.(e.target.checked)}
                              />
                              I trust this origin — attach my Bearer JWT
                            </label>
                          )}
                        </div>
                      )}
                    </div>

                    <form onSubmit={props.registerDomainChallenge} className="ftd-row" style={{ marginBottom: "0.8em" }}>
                      <input
                        className="ftd-input"
                        value={props.domainInput}
                        onChange={(e) => props.setDomainInput(e.target.value)}
                        placeholder="example.com"
                        disabled={!hasDeployment}
                        style={{ flex: 1, minWidth: 150 }}
                      />
                      <button type="submit" disabled={!hasDeployment} className="v2-btn v2-btn-primary v2-btn-sm">
                        Generate DNS TXT
                      </button>
                    </form>

                    {props.activeDomain && (
                      <div className="ftd-sub-box">
                        <div style={{ fontSize: "0.74rem", color: "var(--ftd-text-light-muted)" }}>
                          TXT Host: <code className="mono">{props.activeDomain.txtHost}</code>
                        </div>
                        <div className="mono" style={{ fontSize: "0.76rem", wordBreak: "break-all", margin: "4px 0 8px" }}>
                          {props.activeDomain.txtValue}
                        </div>
                        <div className="ftd-row">
                          <button
                            type="button"
                            className="v2-btn v2-btn-outline v2-btn-sm"
                            onClick={() => props.copyText("DNS TXT value", props.activeDomain!.txtValue)}
                          >
                            Copy TXT
                          </button>
                          <button
                            type="button"
                            disabled={!hasDeployment}
                            className="v2-btn v2-btn-primary v2-btn-sm"
                            onClick={() => props.verifyDomainChallenge(props.activeDomain!.domain)}
                          >
                            {props.activeDomain.verified ? "Verified ✓" : "Verify DNS"}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="ftd-card-box">
                    <h3 style={{ marginTop: 0 }}>2. Live Ingestion &amp; Union Metering</h3>
                    {STANDARD_CONSENT_FLAGS.map((f) => {
                      const checked = props.flagBits.includes(f.bit);
                      return (
                        <label key={f.bit} className="ftd-flag-row">
                          <div>
                            <strong style={{ fontSize: "0.84rem" }}>Bit {f.bit}: {f.name}</strong>
                            <div style={{ fontSize: "0.74rem", color: "var(--ftd-text-light-muted)" }}>{f.description}</div>
                          </div>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              props.setFlagBits((prev) =>
                                checked ? prev.filter((b) => b !== f.bit) : [...prev, f.bit]
                              )
                            }
                          />
                        </label>
                      );
                    })}

                    <div className="ftd-row ftd-between" style={{ marginTop: "0.75em" }}>
                      <span className="mono" style={{ fontSize: "0.8rem" }}>Mask: <strong>{activeFlagMask}</strong></span>
                      <div className="ftd-row">
                        <input
                          className="ftd-input"
                          value={props.eventTopic}
                          onChange={(e) => props.setEventTopic(e.target.value)}
                          style={{ width: 130 }}
                        />
                        <button
                          type="button"
                          disabled={!hasDeployment}
                          className="v2-btn v2-btn-primary v2-btn-sm"
                          onClick={props.emitSampleRecord}
                        >
                          Send Record
                        </button>
                      </div>
                    </div>

                    <div className="ftd-sub-box" style={{ marginTop: "0.75em" }}>
                      <div style={{ fontSize: "0.74rem", color: "var(--ftd-text-light-muted)" }}>Latest Merkle Root</div>
                      <div className="mono" style={{ fontSize: "0.74rem", wordBreak: "break-all" }}>{props.merkleRoot}</div>
                    </div>

                    <div style={{ marginTop: "0.9em", display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className="v2-btn v2-btn-gold v2-btn-sm"
                        onClick={() => props.runUnionMetering(props.unions[0]?.id || "ftdp-panorama-behavioral-ad-union")}
                      >
                        Run Live Union Metering
                      </button>
                    </div>
                    {props.meterResult && (
                      <pre className="v2-console-code" style={{ marginTop: 10, maxHeight: 160 }}>
                        {JSON.stringify(props.meterResult, null, 2)}
                      </pre>
                    )}
                  </div>
                </div>

                <h3 style={{ marginTop: 22 }}>3. Generated <code>&lt;head&gt;</code> Snippet</h3>
                <div className="ftd-row" style={{ gap: "1em", marginBottom: 8 }}>
                  {(
                    [
                      ["pageViews", "Page Views & UTM"],
                      ["forms", "Forms"],
                      ["clicks", "UI Clicks"],
                      ["cookies", "Safe Cookies"],
                      ["scrollDepth", "Scroll Depth"],
                    ] as const
                  ).map(([key, label]) => (
                    <label key={key} className="ftd-row" style={{ fontSize: "0.84rem", cursor: "pointer" }}>
                      <input
                        type="checkbox"
                        checked={props.autoCapture[key]}
                        onChange={() =>
                          props.setAutoCapture((prev) => ({ ...prev, [key]: !prev[key] }))
                        }
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>
                <CodeBlock title="Generated Embed Snippet" code={snippetCode} onCopy={props.copyText} />
              </>
            )}
          </article>
        </div>
      </div>
    </main>
  );
}
