import { ETH_MAINNET_USDC_ADDRESS, SOLANA_MAINNET_USDC_MINT } from "@ftdp/sdk";
import { FtdpStore } from "../store";
import { ensureAgenticState, getMainnetProgramsMetadata } from "./agenticStore";

export const MCP_TOOL_NAMES = [
  "ftdp_whoami",
  "ftdp_list_unions",
  "ftdp_inspect_union_schema",
  "ftdp_query_union",
  "ftdp_get_contributor_stats",
  "ftdp_get_kya_reputation",
  "ftdp_list_rfds",
  "ftdp_verify_consent_receipt",
] as const;

export function buildAgentDiscoveryJson(store: FtdpStore, apiBaseUrl: string) {
  const ag = ensureAgenticState(store);
  const cleanApi = apiBaseUrl.replace(/\/+$/, "");
  const webBase = (process.env.FTDP_WEB_URL || "https://fairtradedata.org").replace(/\/+$/, "");
  const progs = getMainnetProgramsMetadata();

  const unions = Object.values(ag.unionCatalog).map((u) => ({
    id: u.id,
    name: u.name,
    category: u.category,
    pricePerQueryUsdc: u.pricePerQueryUsdc,
    splitBps: u.splitBps,
    zeroPiiGuaranteed: true,
    queryUrl: `${cleanApi}/v1/x402/unions/${encodeURIComponent(u.id)}/query`,
  }));

  return {
    schemaVersion: "1.0",
    name: "Fair Trade Data Protocol (FTDP)",
    description:
      "Privacy-first B2B behavioral Data Union network on Solana Mainnet-Beta & EVM SLS v2. Autonomous AI agents can discover, verify, license, and pay for zero-PII behavioral cohorts via HTTP 402 (x402) USDC micropayments, Streamable-HTTP MCP tools, cryptographic FTDP_CONSENT_V1 receipts, KYA trust scoring, and A2A Request-for-Data (RFD) deal rooms.",
    url: webBase,
    documentationUrl: `${webBase}/#developers`,
    openapiUrl: `${cleanApi}/openapi.json`,
    llmsTxtUrl: `${webBase}/llms.txt`,
    apiBaseUrl: cleanApi,
    authentication: {
      schemes: ["scoped-agent-key", "siws-ed25519", "eip-191", "bearer-jwt"],
      agentKeyHeader: "x-ftdp-agent-key",
      agentKeyPrefix: "ftdp_agt_",
      scopes: ["read:catalog", "query:union", "write:pricing", "write:signals", "manage:union"],
      dashboardPortal: `${webBase}/#dashboard`,
    },
    privacyGuarantees: {
      zeroPiiGuaranteed: true,
      piiFieldsOnUnionFeeds: 0,
      receiptFormat: "FTDP_CONSENT_V1",
      receiptVerifierEndpoint: `${cleanApi}/v1/receipts/{receiptId}`,
      merkleConsentProofs: `${cleanApi}/api/v1/deployments/{deploymentId}/merkle/proof/{uidHash}`,
    },
    mcp: {
      package: "@ftdp/agent-sdk",
      remoteUrl: `${cleanApi}/mcp`,
      transport: ["streamable-http", "http"],
      authHeader: "authorization",
      alternateAuthHeader: "x-ftdp-agent-key",
      keyPrefix: "ftdp_agt_",
      whoamiEndpoint: "/v1/agents/key/whoami",
      tools: [...MCP_TOOL_NAMES],
    },
    sdks: {
      coreSdk: "@ftdp/sdk",
      agentSdk: "@ftdp/agent-sdk",
      panoramaX402Compatible: "@panorama-protocol/x402-client",
    },
    endpoints: {
      agentJson: `${cleanApi}/.well-known/agent.json`,
      llmsTxt: `${cleanApi}/llms.txt`,
      openapi: `${cleanApi}/openapi.json`,
      remoteMcp: `${cleanApi}/mcp`,
      x402Unions: `${cleanApi}/v1/x402/unions`,
      x402DataUnionsAlias: `${cleanApi}/v1/x402/data-unions`,
      x402Query: `${cleanApi}/v1/x402/unions/{id}/query`,
      signalBridge: `${cleanApi}/v1/unions/{id}/signals`,
      unionContextPack: `${cleanApi}/v1/unions/{id}/context-pack`,
      unionChat: `${cleanApi}/v1/unions/{id}/chat`,
      consentReceipts: `${cleanApi}/v1/receipts/{receiptId}`,
      kyaReputation: `${cleanApi}/v1/kya/{actorId}`,
      a2aDealRoom: `${cleanApi}/v1/a2a/rfds`,
      stewardAgents: `${cleanApi}/v1/agents/stewards/{unionId}`,
      agentLedger: `${cleanApi}/v1/agents/ledger`,
      killSwitch: `${cleanApi}/v1/agents/kill-switch`,
      webhooks: `${cleanApi}/v1/webhooks`,
    },
    capabilities: {
      x402: {
        enabled: true,
        scheme: "exact-solana-spl",
        network: "solana:mainnet-beta",
        asset: "USDC",
        mint: SOLANA_MAINNET_USDC_MINT,
        ethereumUsdc: ETH_MAINNET_USDC_ADDRESS,
        paymentRequirementsHeader: "X-Payment-Requirements",
        memoPrefix: "ftdp:x402:",
        nonceExpirySeconds: 900,
        revenueSplit: { publishersPct: 96.5, protocolPct: 3.5 },
        unionsEndpoint: `${cleanApi}/v1/x402/unions`,
        queryTemplate: `${cleanApi}/v1/x402/unions/{id}/query`,
      },
      slsV2Contracts: {
        standard: "FTDP SLS v2",
        contracts: ["AccessPermissions", "ClientConfigManager", "Market"],
        clientConfigAddress: process.env.FTDP_CLIENT_CONFIG_ADDRESS || "configurable-per-chain",
        accessPermissionsAddress: process.env.FTDP_ACCESS_PERMISSIONS_ADDRESS || "configurable-per-chain",
        marketAddress: process.env.FTDP_MARKET_ADDRESS || "configurable-per-chain",
      },
      solanaPrograms: progs,
      interoperability: {
        sisterProtocol: "Panorama Protocol",
        panoramaCatalogUrl: "https://panorama-market-api-production.up.railway.app/v1/x402/data-unions",
        webhooks: ["union.query_settled", "union.epoch_distributed", "rfd.cleared"],
      },
    },
    dataUnions: unions,
  };
}

export function buildLlmsTxt(store: FtdpStore, apiBaseUrl: string): string {
  const ag = ensureAgenticState(store);
  const cleanApi = apiBaseUrl.replace(/\/+$/, "");
  const webBase = (process.env.FTDP_WEB_URL || "https://fairtradedata.org").replace(/\/+$/, "");
  const progs = getMainnetProgramsMetadata();

  const unionLines = Object.values(ag.unionCatalog)
    .map(
      (u) =>
        `- ${u.id} (${u.category}): $${u.pricePerQueryUsdc} USDC/query | 96.5% publishers / 3.5% protocol | zero PII (piiFields: 0) | GET ${cleanApi}/v1/x402/unions/${u.id}/query`
    )
    .join("\n");

  return `# Fair Trade Data Protocol (FTDP) — Agentic Data Economy

> Privacy-first B2B behavioral Data Union network settling 100% in USDC (96.5% participating websites / 3.5% Fair Trade Data Foundation). Every licensed payload contains zero raw PII (piiFields: 0) and carries a cryptographically verifiable FTDP_CONSENT_V1 provenance receipt.

## Canonical Discovery
- Web Portal: ${webBase}
- Agent Discovery JSON: ${webBase}/.well-known/agent.json and ${cleanApi}/.well-known/agent.json
- OpenAPI 3.1 Spec: ${cleanApi}/openapi.json
- Hosted Remote MCP Server (Streamable HTTP JSON-RPC 2.0): ${cleanApi}/mcp

## Authentication (Scoped Agent Keys)
- Key prefix: ftdp_agt_... (SHA-256 hashed at rest; pass via \`Authorization: Bearer ftdp_agt_...\` or \`x-ftdp-agent-key\`)
- Scopes: \`read:catalog\`, \`query:union\`, \`write:pricing\`, \`write:signals\`, \`manage:union\`

## HTTP 402 (x402) Pay-Per-Query Data Unions (Solana USDC)
- Catalog: GET ${cleanApi}/v1/x402/unions (alias: GET ${cleanApi}/v1/x402/data-unions)
- Query: GET ${cleanApi}/v1/x402/unions/:id/query
- Unpaid requests return HTTP 402 Payment Required with base64 JSON in \`X-Payment-Requirements\`, 15-minute expiry, atomic single-use nonce, and \`ftdp:x402:<nonce>\` memo.
- Network: solana:mainnet-beta | Asset: USDC (${progs.usdcMintMainnet})
- Admin MultiSplitter Program: ${progs.adminUnionMainnet} (Splitter PDA: ${progs.panoramaSplitterPdaMainnet})
- Token-2022 Transfer-Hook Union: ${progs.splUnionMainnet}

## Active Data Unions
${unionLines}

## Zero-PII Signal Bridge (1-Snippet Panorama Integration)
- POST ${cleanApi}/v1/unions/:id/signals
- Required body: \`{ unionId, publisherId, category, engagementBucket, consentGranted: true, piiFields: 0 }\`
- Fail closed: raw emails, IPs, user IDs, cookies, or query-string URLs are rejected with HTTP 400 \`pii_forbidden\`.

## Cryptographic Consent Receipts, KYA & A2A Deal Room
- Receipt Verifier: GET ${cleanApi}/v1/receipts/:id (FTDP_CONSENT_V1)
- Know Your Agent (KYA) Trust Score (0-100): GET ${cleanApi}/v1/kya/:actorId
- A2A Request-for-Data (RFD) Deal Room: POST ${cleanApi}/v1/a2a/rfds -> POST ${cleanApi}/v1/a2a/rfds/:id/quotes -> POST ${cleanApi}/v1/a2a/rfds/:id/clear
- Steward Agents, Ceilings, Live Ledger & Emergency Kill Switch:
  - GET/PUT ${cleanApi}/v1/agents/stewards/:unionId
  - POST ${cleanApi}/v1/agents/stewards/:unionId/run
  - GET/PUT ${cleanApi}/v1/agents/ceilings
  - GET ${cleanApi}/v1/agents/ledger
  - POST ${cleanApi}/v1/agents/kill-switch

## MCP Tools (${cleanApi}/mcp)
${MCP_TOOL_NAMES.map((t) => `- ${t}`).join("\n")}
`;
}

export function buildOpenApiJson(apiBaseUrl: string) {
  const cleanApi = apiBaseUrl.replace(/\/+$/, "");
  return {
    openapi: "3.1.0",
    info: {
      title: "Fair Trade Data Protocol (FTDP) — Agentic Data Economy API",
      version: "2.0.0",
      description:
        "Machine-readable API for HTTP 402 (x402) zero-PII Data Union licensing, Streamable-HTTP MCP tools, FTDP_CONSENT_V1 provenance receipts, KYA trust scoring, Steward Agents, and A2A Request-for-Data (RFD) clearing.",
    },
    servers: [{ url: cleanApi }],
    components: {
      securitySchemes: {
        AgentKeyBearer: {
          type: "http",
          scheme: "bearer",
          description: "Scoped FTDP agent key (`ftdp_agt_...`) or operator JWT",
        },
        AgentKeyHeader: {
          type: "apiKey",
          in: "header",
          name: "x-ftdp-agent-key",
        },
      },
    },
    paths: {
      "/.well-known/agent.json": {
        get: { summary: "Machine-readable agent discovery document", responses: { "200": { description: "OK" } } },
      },
      "/llms.txt": {
        get: { summary: "Plain-text LLM/agent protocol summary", responses: { "200": { description: "OK" } } },
      },
      "/v1/x402/unions": {
        get: {
          summary: "List active zero-PII Data Unions with per-query USDC pricing and schema",
          responses: { "200": { description: "Catalog of Data Unions" } },
        },
      },
      "/v1/x402/unions/{id}/query": {
        get: {
          summary: "Pay-per-query Data Union licensing via HTTP 402 (x402) Solana USDC",
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "topic", in: "query", required: false, schema: { type: "string" } },
          ],
          responses: {
            "200": { description: "Zero-PII aggregated cohort payload + FTDP_CONSENT_V1 receipt" },
            "402": {
              description: "Payment Required with base64 X-Payment-Requirements header",
              headers: {
                "X-Payment-Requirements": { schema: { type: "string" } },
              },
            },
          },
        },
      },
      "/mcp": {
        post: {
          summary: "Streamable-HTTP JSON-RPC 2.0 MCP endpoint (scoped ftdp_agt_... keys)",
          security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }],
          responses: { "200": { description: "JSON-RPC 2.0 response" } },
        },
        get: {
          summary: "MCP Streamable-HTTP capability descriptor",
          responses: { "200": { description: "MCP transport metadata" } },
        },
      },
      "/v1/unions/{id}/signals": {
        post: {
          summary: "Fail-closed zero-PII aggregate signal ingestion bridge (Panorama 1-snippet compatible)",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            "201": { description: "Signal accepted" },
            "400": { description: "pii_forbidden or invalid payload" },
            "429": { description: "Per-publisher Sybil rate cap exceeded" },
          },
        },
      },
      "/v1/receipts/{id}": {
        get: {
          summary: "Public verifier for FTDP_CONSENT_V1 cryptographic consent & provenance receipts",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Verified receipt" }, "404": { description: "Not found" } },
        },
      },
      "/v1/kya/{actorId}": {
        get: {
          summary: "Deterministic 0-100 Know Your Agent (KYA) trust score & tier",
          parameters: [{ name: "actorId", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "KYA reputation profile" } },
        },
      },
      "/v1/agents/keys": {
        post: { summary: "Mint a revocable scoped agent API key (ftdp_agt_...)", responses: { "201": { description: "Key created (shown once)" } } },
        get: { summary: "List scoped agent API keys (metadata only, hashes never exposed)", responses: { "200": { description: "OK" } } },
      },
      "/v1/agents/stewards/{unionId}": {
        get: { summary: "Get Data Union Steward Agent config & last epoch report", responses: { "200": { description: "OK" } } },
        put: { summary: "Configure Steward Agent (quant rules or BYO LLM with AES-256-GCM key & SSRF guard)", responses: { "200": { description: "OK" } } },
      },
      "/v1/agents/stewards/{unionId}/run": {
        post: { summary: "Execute Steward Agent pricing, Sybil flagging & epoch payout report", responses: { "200": { description: "OK" } } },
      },
      "/v1/agents/ceilings": {
        get: { summary: "Inspect per-tenant daily spend/query ceilings", responses: { "200": { description: "OK" } } },
        put: { summary: "Update per-tenant daily spend/query ceilings", responses: { "200": { description: "OK" } } },
      },
      "/v1/agents/ledger": {
        get: { summary: "Unified Live Licensing & Payout Ledger", responses: { "200": { description: "OK" } } },
      },
      "/v1/agents/kill-switch": {
        get: { summary: "Get Emergency Kill Switch status", responses: { "200": { description: "OK" } } },
        post: { summary: "Toggle 1-click Emergency Kill Switch to freeze autonomous pricing & licensing", responses: { "200": { description: "OK" } } },
      },
      "/v1/a2a/rfds": {
        get: { summary: "List open & cleared Agent-to-Agent Request-for-Data (RFD) deals", responses: { "200": { description: "OK" } } },
        post: { summary: "Buyer AI agent posts custom zero-PII Request for Data (RFD)", responses: { "201": { description: "Created" } } },
      },
      "/v1/a2a/rfds/{id}/quotes": {
        post: { summary: "Data Union Steward Agent submits a quote for an RFD", responses: { "201": { description: "Quote submitted" } } },
      },
      "/v1/a2a/rfds/{id}/clear": {
        post: { summary: "Atomically clear an RFD quote into an FTDP Market/AccessPermissions license + split pool", responses: { "200": { description: "RFD cleared" } } },
      },
      "/v1/webhooks": {
        get: { summary: "List registered signed HMAC webhook subscribers", responses: { "200": { description: "OK" } } },
        post: { summary: "Register an SSRF-verified HMAC webhook endpoint", responses: { "201": { description: "Created" } } },
      },
    },
  };
}
