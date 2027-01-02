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
  "ftdp_read_user_context",
  "ftdp_verify_compliance_epoch",
  "ftdp_get_union_sample",
  "ftdp_verify_model_lineage",
  "ftdp_verify_capability",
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
    versions: {
      browserSnippet: "1.7.0",
      livingHistoryExtension: "3.13.0",
      sitePolicyVersion: "2026-04",
      consentPolicyVersion: "2026-04-v1",
    },
    authentication: {
      schemes: ["scoped-agent-key", "siws-ed25519", "eip-191", "bearer-jwt"],
      agentKeyHeader: "x-ftdp-agent-key",
      agentKeyPrefix: "ftdp_agt_",
      scopes: ["read:catalog", "query:union", "write:pricing", "write:signals", "manage:union", "export:contacts"],
      dashboardPortal: `${webBase}/#dashboard`,
    },
    privacyGuarantees: {
      zeroPiiGuaranteed: true,
      piiFieldsOnUnionFeeds: 0,
      kAnonymityPublicThreshold: 20,
      regionCohortAutoRollup: true,
      receiptFormat: "FTDP_CONSENT_V1",
      receiptVerifierEndpoint: `${cleanApi}/v1/receipts/{receiptId}`,
      merkleConsentProofs: `${cleanApi}/api/v1/deployments/{deploymentId}/merkle/proof/{uidHash}`,
      arweaveDaEnabled: true,
      solanaMemoEpochAnchoring: true,
      permissionlessForceRevoke: true,
      heliusForceRevokeWebhook: true,
      clientWrappedVaultKeys: true,
      complianceProofAsAService: true,
      smartContactLists: true,
      gdprArt17ErasureTombstones: true,
      zeroPiiRetargeting: true,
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
      agentKeys: `${cleanApi}/v1/agents/keys`,
      agentKeyWhoami: `${cleanApi}/v1/agents/key/whoami`,
      x402Unions: `${cleanApi}/v1/x402/unions`,
      x402DataUnionsAlias: `${cleanApi}/v1/x402/data-unions`,
      x402Query: `${cleanApi}/v1/x402/unions/{id}/query`,
      unionFreeSample: `${cleanApi}/v1/x402/unions/{id}/sample`,
      signalBridge: `${cleanApi}/v1/unions/{id}/signals`,
      unionContextPack: `${cleanApi}/v1/unions/{id}/context-pack`,
      unionChat: `${cleanApi}/v1/unions/{id}/chat`,
      consentReceipts: `${cleanApi}/v1/receipts/{receiptId}`,
      epochsDaily: `${cleanApi}/v1/epochs/daily`,
      epochsDailyRun: `${cleanApi}/v1/epochs/daily/run`,
      zkConfig: `${cleanApi}/v1/zk/config`,
      zkReceipts: `${cleanApi}/v1/zk/receipts`,
      zkReceiptByUnion: `${cleanApi}/v1/zk/receipts/{unionId}`,
      forceRevokePrepare: `${cleanApi}/v1/consent/force-revoke/prepare`,
      forceRevokeIngest: `${cleanApi}/v1/consent/force-revoke/ingest`,
      consentRevocations: `${cleanApi}/v1/consent/revocations`,
      heliusForceRevokeWebhook: `${cleanApi}/api/webhooks/helius/force-revoke`,
      witnessBundle: `${cleanApi}/v1/passport/witness-bundle`,
      passportSignals: `${cleanApi}/v1/passport/signals`,
      passportStats: `${cleanApi}/v1/passport/stats`,
      passportBatchSignals: `${cleanApi}/v1/passport/batch-signals`,
      passportAttest: `${cleanApi}/v1/passport/attest`,
      passportNetwork: `${cleanApi}/v1/passport/network`,
      passportNetworkHealthAlias: `${cleanApi}/v1/passport/network-health`,
      livingHistoryLocalChat: `${cleanApi}/v1/living-history/local-chat`,
      livingHistorySyncKey: `${cleanApi}/v1/living-history/sync-key`,
      livingHistorySessions: `${cleanApi}/v1/living-history/sessions`,
      livingHistoryChat: `${cleanApi}/v1/living-history/chat`,
      livingHistoryContextGrants: `${cleanApi}/v1/living-history/context-grants`,
      livingHistoryTraitProofs: `${cleanApi}/v1/living-history/trait-proofs`,
      kyaReputation: `${cleanApi}/v1/kya/{actorId}`,
      a2aDealRoom: `${cleanApi}/v1/a2a/rfds`,
      a2aQuotes: `${cleanApi}/v1/a2a/rfds/{id}/quotes`,
      a2aClear: `${cleanApi}/v1/a2a/rfds/{id}/clear`,
      stewardAgents: `${cleanApi}/v1/agents/stewards/{unionId}`,
      agentCeilings: `${cleanApi}/v1/agents/ceilings`,
      agentLedger: `${cleanApi}/v1/agents/ledger`,
      killSwitch: `${cleanApi}/v1/agents/kill-switch`,
      webhooks: `${cleanApi}/v1/webhooks`,
      privateUnions: `${cleanApi}/v1/private-unions`,
      cleanRoomTemplates: `${cleanApi}/v1/clean-rooms/templates`,
      cleanRoomSimulate: `${cleanApi}/v1/clean-rooms/simulate`,
      cleanRooms: `${cleanApi}/v1/clean-rooms`,
      complianceSimulate: `${cleanApi}/v1/compliance/simulate`,
      complianceOptIns: `${cleanApi}/v1/compliance/opt-ins`,
      complianceRevocations: `${cleanApi}/v1/compliance/revocations`,
      complianceSendGate: `${cleanApi}/v1/compliance/check`,
      compliancePlugins: `${cleanApi}/v1/compliance/deployments/{deploymentId}/plugins`,
      complianceBlindCampaigns: `${cleanApi}/v1/compliance/blind-campaigns`,
      complianceDeploymentBlindCampaigns: `${cleanApi}/v1/compliance/deployments/{deploymentId}/blind-campaigns`,
      complianceMyOptIns: `${cleanApi}/v1/compliance/my-opt-ins`,
      complianceOfferBox: `${cleanApi}/v1/compliance/offerbox`,
      complianceOfferBoxDismiss: `${cleanApi}/v1/compliance/offerbox/{campaignId}/dismiss`,
      complianceTiers: `${cleanApi}/v1/compliance/tiers`,
      complianceSubscriptions: `${cleanApi}/v1/compliance/subscriptions`,
      compliancePlan: `${cleanApi}/v1/compliance/deployments/{deploymentId}/plan`,
      complianceSubscribeUsdc: `${cleanApi}/v1/compliance/deployments/{deploymentId}/subscribe`,
      complianceStripeCheckout: `${cleanApi}/v1/compliance/deployments/{deploymentId}/stripe/checkout`,
      complianceStripeConfirm: `${cleanApi}/v1/compliance/deployments/{deploymentId}/stripe/confirm`,
      complianceStripePortal: `${cleanApi}/v1/compliance/deployments/{deploymentId}/stripe/portal`,
      complianceStripeWebhook: `${cleanApi}/v1/compliance/stripe/webhook`,
      complianceLegalText: `${cleanApi}/v1/compliance/legal-text`,
      complianceManifest: `${cleanApi}/v1/compliance/deployments/{deploymentId}/manifest`,
      complianceManifestVerify: `${cleanApi}/v1/compliance/manifest/verify`,
      complianceHeaderVerify: `${cleanApi}/v1/compliance/headers/verify`,
      complianceRevocationList: `${cleanApi}/v1/compliance/deployments/{deploymentId}/revocations`,
      complianceRevocationAck: `${cleanApi}/v1/compliance/revocations/{revocationProofHash}/ack`,
      complianceDeletionCertificate: `${cleanApi}/v1/compliance/revocations/{revocationProofHash}/certificate`,
      complianceWebhooks: `${cleanApi}/v1/compliance/deployments/{deploymentId}/webhooks`,
      complianceWebhookItem: `${cleanApi}/v1/compliance/deployments/{deploymentId}/webhooks/{webhookId}`,
      complianceWebhookTest: `${cleanApi}/v1/compliance/deployments/{deploymentId}/webhooks/{webhookId}/test`,
      complianceOverview: `${cleanApi}/v1/compliance/deployments/{deploymentId}/overview`,
      complianceSmartContacts: `${cleanApi}/v1/compliance/deployments/{deploymentId}/smart-contacts`,
      complianceProveEpoch: `${cleanApi}/v1/compliance/deployments/{deploymentId}/epochs/prove`,
      complianceVerifyEpoch: `${cleanApi}/v1/compliance/epochs/{epochId}/verify`,
      complianceVerifyProof: `${cleanApi}/v1/compliance/proofs/{consentProofHash}/verify`,
      retargetingConfig: `${cleanApi}/v1/retargeting/config`,
      retargetingOffers: `${cleanApi}/v1/retargeting/offers`,
      retargetingOfferItem: `${cleanApi}/v1/retargeting/offers/{offerId}`,
      retargetingOfferMetrics: `${cleanApi}/v1/retargeting/offers/{offerId}/metrics`,
      retargetingCohorts: `${cleanApi}/v1/retargeting/cohorts`,
      retargetingNullifiers: `${cleanApi}/v1/retargeting/nullifiers`,
      retargetingFollows: `${cleanApi}/v1/retargeting/follows`,
      retargetingFollowItem: `${cleanApi}/v1/retargeting/follows/{followId}`,
      retargetingDrops: `${cleanApi}/v1/retargeting/drops`,
      retargetingLookalikes: `${cleanApi}/v1/retargeting/lookalikes`,
      retargetingSuppressions: `${cleanApi}/v1/retargeting/suppressions`,
      retargetingAbandonments: `${cleanApi}/v1/retargeting/abandonments`,
      retargetingContextSlot: `${cleanApi}/v1/retargeting/context-slot`,
      subscriptionPlans: `${cleanApi}/v1/subscriptions/plans`,
      subscriptionPasses: `${cleanApi}/v1/subscriptions/passes`,
      computeAlgorithms: `${cleanApi}/v1/compute/algorithms`,
      dataBounties: `${cleanApi}/v1/bounties`,
      publicGoodDatasets: `${cleanApi}/v1/public-goods/datasets`,
      modelLineageManifests: `${cleanApi}/v1/lineage/manifests`,
      modelLineageVerify: `${cleanApi}/v1/lineage/manifests/{id}/verify`,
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
        kThreshold: 20,
        supportsRegionFilter: true,
        revenueSplit: { publishersPct: 95, protocolPct: 5 },
        unionsEndpoint: `${cleanApi}/v1/x402/unions`,
        queryTemplate: `${cleanApi}/v1/x402/unions/{id}/query`,
      },
      complianceBilling: {
        paymentRails: ["stripe-card", "solana-usdc-x402"],
        model: "pay-as-you-go-and-enterprise",
        freeLifetimeRecords: 50000,
        paygMaxMonthlyRecords: 150000,
        pricePerRecordUsd: 0.01,
        creditPacks: [
          { id: "pack-200", amountUsd: 200, recordsIncluded: 20000, expires: false },
          { id: "pack-2000", amountUsd: 2000, recordsIncluded: 200000, expires: false },
        ],
        tiers: {
          payg: { firstFreeRecords: 50000, pricePerRecordUsd: 0.01, maxRecordsPerMonth: 150000 },
          enterprise: { minRecordsPerMonth: 150001, customPricing: true, contactEmail: "unstoppablecodeventurestudio@gmail.com" },
        },
      },
      retargeting: {
        enabled: true,
        cookiesRequired: false,
        ipTracking: false,
        kThreshold: 20,
        regionFilterAutoRollup: true,
        routesCount: 13,
        configEndpoint: `${cleanApi}/v1/retargeting/config`,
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
        panoramaCatalogUrl:
          (process.env.FTDP_PANORAMA_CATALOG_URL || "").trim() ||
          "https://panorama-market-api-production.up.railway.app/v1/x402/data-unions",
        webhooks: [
          "union.query_settled",
          "union.epoch_distributed",
          "rfd.cleared",
          "compliance.opt_in_recorded",
          "compliance.revoked",
          "compliance.blind_campaign_sent",
        ],
      },
      decentralizedAccessControl: {
        replaces: ["Lit Protocol", "SourceHub x/acp"],
        utilityTokensRequired: false,
        portableCapabilities: {
          format: "ftdp_cap_v1 (Ed25519 UCAN-style delegation chains)",
          header: "x-ftdp-capability",
          issuerEndpoint: `${cleanApi}/v1/access/issuer`,
          listEndpoint: `${cleanApi}/v1/access/capabilities`,
          issueEndpoint: `${cleanApi}/v1/access/capabilities/issue`,
          delegateEndpoint: `${cleanApi}/v1/access/capabilities/delegate`,
          verifyEndpoint: `${cleanApi}/v1/access/capabilities/verify`,
          revokeEndpoint: `${cleanApi}/v1/access/capabilities/{id}/revoke`,
        },
        sealedEnvelopes: {
          cipher: "X25519 + HKDF-SHA256 + AES-256-GCM (zero-operator custody)",
          endpoint: `${cleanApi}/v1/access/envelopes`,
        },
        solanaAccessGrantPda: {
          seed: "access_grant",
          programId: progs.adminUnionMainnet,
          lookupTemplate: `${cleanApi}/v1/access/solana-grant/{unionId}/{buyerPubkey}`,
        },
        mcpToolsCount: MCP_TOOL_NAMES.length,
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
        `- ${u.id} (${u.category}): $${u.pricePerQueryUsdc} USDC/query | 95% publishers / 5% protocol | zero PII (piiFields: 0) | GET ${cleanApi}/v1/x402/unions/${u.id}/query`
    )
    .join("\n");

  return `# Fair Trade Data Protocol (FTDP) — Agentic Data Economy

> Privacy-first B2B behavioral Data Union network settling 100% in USDC (95% participating websites / 5% Fair Trade Data Foundation). Every licensed payload contains zero raw PII (piiFields: 0) and carries a cryptographically verifiable FTDP_CONSENT_V1 provenance receipt.

## Canonical Discovery
- Web Portal: ${webBase}
- Agent Discovery JSON: ${webBase}/.well-known/agent.json and ${cleanApi}/.well-known/agent.json
- OpenAPI 3.1 Spec: ${cleanApi}/openapi.json
- Hosted Remote MCP Server (Streamable HTTP JSON-RPC 2.0): ${cleanApi}/mcp

## Authentication (Scoped Agent Keys)
- Key prefix: ftdp_agt_... (SHA-256 hashed at rest; pass via \`Authorization: Bearer ftdp_agt_...\` or \`x-ftdp-agent-key\`)
- Scopes: \`read:catalog\`, \`query:union\`, \`write:pricing\`, \`write:signals\`, \`manage:union\`, \`export:contacts\`

## HTTP 402 (x402) Pay-Per-Query Data Unions (Solana USDC)
- Catalog: GET ${cleanApi}/v1/x402/unions (alias: GET ${cleanApi}/v1/x402/data-unions)
- Query: GET ${cleanApi}/v1/x402/unions/:id/query (?topic=&region=; k>=20 auto-rollup)
- Context Pack & Direct Chat: GET ${cleanApi}/v1/unions/:id/context-pack | POST ${cleanApi}/v1/unions/:id/chat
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
- Zero-PII ZK Proofs, Arweave DA & Light Node Witness:
  - GET ${cleanApi}/v1/zk/config
  - GET ${cleanApi}/v1/zk/receipts (permanent Arweave URL + Solana Memo anchor; zero raw user data on-chain)
  - GET ${cleanApi}/v1/zk/receipts/:unionId
  - GET ${cleanApi}/v1/passport/witness-bundle
- Permissionless Solana L1 Consent Force-Revoke Escape Hatch:
  - POST ${cleanApi}/v1/consent/force-revoke/prepare
  - POST ${cleanApi}/v1/consent/force-revoke/ingest
  - POST ${cleanApi}/api/webhooks/helius/force-revoke (Helius Bearer webhook using HELIUS_WEBHOOK_SECRET)
  - GET ${cleanApi}/v1/consent/revocations
- Daily Epoch Snapshots & Browser Light Node (Living History v3.13.0):
  - GET ${cleanApi}/v1/epochs/daily | POST ${cleanApi}/v1/epochs/daily/run
  - POST ${cleanApi}/v1/passport/signals | GET ${cleanApi}/v1/passport/stats | POST ${cleanApi}/v1/passport/batch-signals | POST ${cleanApi}/v1/passport/attest | GET ${cleanApi}/v1/passport/network (alias: /v1/passport/network-health)
- Living History Encrypted Vault & BYOC Context Grants:
  - GET/POST ${cleanApi}/v1/living-history/sync-key (write-only upload key for POST /sessions)
  - POST/GET/DELETE ${cleanApi}/v1/living-history/sessions | DELETE ${cleanApi}/v1/living-history/sessions/:id | POST ${cleanApi}/v1/living-history/chat | POST ${cleanApi}/v1/living-history/local-chat
  - GET/POST ${cleanApi}/v1/living-history/context-grants | GET ${cleanApi}/v1/living-history/context-grants/read | POST ${cleanApi}/v1/living-history/context-grants/:id/kill-switch | DELETE ${cleanApi}/v1/living-history/context-grants/:id
  - GET/POST ${cleanApi}/v1/living-history/trait-proofs | GET ${cleanApi}/v1/living-history/trait-proofs/:id/verify
- Optional Client-Wrapped Zero-Knowledge PII Vault: Pass \`x-ftdp-user-vault-key\` (32+ chars) on POST /v1/records for \`v1-client:\` AES-256-GCM encryption the node operator cannot decrypt.
- Know Your Agent (KYA) Trust Score (0-100): GET ${cleanApi}/v1/kya/:actorId
- Scoped Agent Keys & Signed Webhooks:
  - GET ${cleanApi}/v1/agents/key/whoami | GET/POST ${cleanApi}/v1/agents/keys | DELETE ${cleanApi}/v1/agents/keys/:id
  - GET/POST ${cleanApi}/v1/webhooks | DELETE ${cleanApi}/v1/webhooks/:id
- A2A Request-for-Data (RFD) Deal Room: POST ${cleanApi}/v1/a2a/rfds -> POST ${cleanApi}/v1/a2a/rfds/:id/quotes -> POST ${cleanApi}/v1/a2a/rfds/:id/clear
- Steward Agents, Ceilings, Live Ledger & Emergency Kill Switch:
  - GET/PUT ${cleanApi}/v1/agents/stewards/:unionId
  - POST ${cleanApi}/v1/agents/stewards/:unionId/run
  - GET/PUT ${cleanApi}/v1/agents/ceilings
  - GET ${cleanApi}/v1/agents/ledger
  - POST ${cleanApi}/v1/agents/kill-switch

## MCP Tools (${cleanApi}/mcp)
${MCP_TOOL_NAMES.map((t) => `- ${t}`).join("\n")}

## Private Data Unions (Permissioned / Invite-Only)
- Create / List / Delete: POST/GET ${cleanApi}/v1/private-unions | DELETE ${cleanApi}/v1/private-unions/:id
- Invite & Join: POST ${cleanApi}/v1/private-unions/:id/invites -> POST ${cleanApi}/v1/private-unions/:id/join
- Allowlist / Pause: POST ${cleanApi}/v1/private-unions/:id/allowlist
- Authorized Query: POST ${cleanApi}/v1/private-unions/:id/query (returns zero-PII aggregates + FTDP_CONSENT_V1 receipt)

## Enterprise Data Clean Rooms (PSI + k-Anonymity + Discrete Gaussian zCDP)
- Public Blueprints: GET ${cleanApi}/v1/clean-rooms/templates
- Live Synthetic Simulator: POST ${cleanApi}/v1/clean-rooms/simulate
- Create / List / Delete Rooms: POST/GET ${cleanApi}/v1/clean-rooms | DELETE ${cleanApi}/v1/clean-rooms/:id
- Pause / Resume: POST ${cleanApi}/v1/clean-rooms/:id/status
- Invite / Join / Remove Partner: POST ${cleanApi}/v1/clean-rooms/:id/invites -> POST ${cleanApi}/v1/clean-rooms/:id/join | DELETE ${cleanApi}/v1/clean-rooms/:id/participants/:participantId
- Attach / Delete Client-Hashed Dataset: POST ${cleanApi}/v1/clean-rooms/:id/datasets | DELETE ${cleanApi}/v1/clean-rooms/:id/datasets/:datasetId (SHA-256 hashed identifiers only; raw PII rejected)
- Execute Approved Compute Job: POST ${cleanApi}/v1/clean-rooms/:id/jobs (zero raw rows exported; enforces k-anonymity & ε-DP budget)
- Audit Log: GET ${cleanApi}/v1/clean-rooms/:id/audit

## Compliance Proof-as-a-Service & Auto-Compliant Smart Contact Lists (GDPR, CCPA, TCPA & EU AI Act)
- Browser Snippet (v1.8.0): Zero-PII behavioral, ecommerce, media, UX/Web Vitals + declarative \`<form data-ftdp-compliance-list="..." data-ftdp-purposes="...">\` + \`[data-ftdp-consent-checkbox]\`, site \`policyVersion: "2026-04"\` vs regional legal-text \`consentPolicyVersion: "2026-04-v1"\`, E.164 SMS/Voice TCPA support, \`FTDP.recordOptIn()\`, zero-email local-hash \`FTDP.recordRevocation()\`, and \`FTDP.checkSendGate()\`
- Public Groth16 Exclusion Simulator (no auth): POST ${cleanApi}/v1/compliance/simulate
- Record Timestamped Opt-In Proof: POST ${cleanApi}/v1/compliance/opt-ins (supports email, E.164 phone, channel=email|sms|voice|web, TCPA quietHoursTimezone; emits signed webhook \`compliance.opt_in_recorded\`)
- Zero-Email Opt-Out / GDPR Art. 17 Erasure: POST ${cleanApi}/v1/compliance/revocations (accepts subjectHash [recommended], email, or E.164 phone; deletes encrypted contactEnvelope & writes zero-PII tombstone; emits signed webhook \`compliance.revoked\`)
- Real-Time ESP / Dialer Send-Gate: POST ${cleanApi}/v1/compliance/check (Closed-Loop Whitelist or Open-Loop Blacklist + Solana Force-Revoke + TCPA 8 AM-9 PM quiet hours)
- Turnkey Plugin Blueprints: GET ${cleanApi}/v1/compliance/deployments/:id/plugins (HubSpot, Klaviyo, Mailchimp, Zapier, SendGrid, Twilio, Shopify, WordPress)
- Smart Contact Lists Export (owner / scoped key): GET ${cleanApi}/v1/compliance/deployments/:id/smart-contacts?format=json|csv|hubspot|klaviyo|mailchimp|zapier|suppression (auto-excludes off-chain & Solana L1 Force-Revoke withdrawals)
- Blind Email Relay & Quiet OfferBox: POST ${cleanApi}/v1/compliance/blind-campaigns | GET ${cleanApi}/v1/compliance/deployments/:id/blind-campaigns (zero emails exposed to sender)
- Cross-Site Opt-In History & Quiet OfferBox (auth required): GET ${cleanApi}/v1/compliance/my-opt-ins | GET ${cleanApi}/v1/compliance/offerbox | POST ${cleanApi}/v1/compliance/offerbox/:campaignId/dismiss
- Compliance Overview (owner / scoped key): GET ${cleanApi}/v1/compliance/deployments/:id/overview
- Prove Audit Epoch (owner / scoped key): POST ${cleanApi}/v1/compliance/deployments/:id/epochs/prove (196B BLS12-381 Groth16 + RISC Zero ReceiptClaim, piiFields: 0)
- Public Regulator Verification (no auth, 0 PII): GET ${cleanApi}/v1/compliance/epochs/:epochId/verify | GET ${cleanApi}/v1/compliance/proofs/:consentProofHash/verify
- Post-SSL Protocol (Domain Manifests, Headers, Deletion Certs & Scoped Webhooks): GET/PUT ${cleanApi}/v1/compliance/deployments/:id/manifest | POST ${cleanApi}/v1/compliance/manifest/verify | GET ${cleanApi}/v1/compliance/headers/verify | GET ${cleanApi}/v1/compliance/deployments/:id/revocations | POST ${cleanApi}/v1/compliance/revocations/:hash/ack | GET ${cleanApi}/v1/compliance/revocations/:hash/certificate | GET/POST ${cleanApi}/v1/compliance/deployments/:id/webhooks | DELETE ${cleanApi}/v1/compliance/deployments/:id/webhooks/:webhookId | POST ${cleanApi}/v1/compliance/deployments/:id/webhooks/:webhookId/test
- Compliance Suite Billing (Pay-As-You-Go: first 50,000 records free, then $0.01/record up to 150,000/mo via $200 or $2,000 Stripe/USDC credit packs | Enterprise 150,000+/mo custom via unstoppablecodeventurestudio@gmail.com): GET ${cleanApi}/v1/compliance/legal-text | GET ${cleanApi}/v1/compliance/tiers | GET ${cleanApi}/v1/compliance/subscriptions | GET ${cleanApi}/v1/compliance/deployments/:id/plan | POST ${cleanApi}/v1/compliance/deployments/:id/credits/purchase | POST ${cleanApi}/v1/compliance/deployments/:id/stripe/credit-checkout | POST ${cleanApi}/v1/compliance/deployments/:id/stripe/credit-confirm | POST ${cleanApi}/v1/compliance/deployments/:id/stripe/portal | POST ${cleanApi}/v1/compliance/stripe/webhook
- MCP Tools: \`ftdp_verify_compliance_epoch\` & \`ftdp_read_user_context\` (BYOC AI Memory Vaults, Living History v3.13.0)

## Zero-Cookie / Zero-Pixel Web3 Retargeting Suite (Ed25519 Offers, k>=20 Cohorts & ZK Nullifier Caps)
- Config & Offers: GET ${cleanApi}/v1/retargeting/config | GET/POST ${cleanApi}/v1/retargeting/offers | DELETE ${cleanApi}/v1/retargeting/offers/:offerId | GET ${cleanApi}/v1/retargeting/offers/:offerId/metrics
- k>=20 Cohorts, Nullifier Frequency Caps & Lookalikes: GET ${cleanApi}/v1/retargeting/cohorts | POST ${cleanApi}/v1/retargeting/nullifiers | POST ${cleanApi}/v1/retargeting/lookalikes
- Blind Follows, Drops, Suppressions, Warm Pools & Context-Slot Auction: POST ${cleanApi}/v1/retargeting/follows | DELETE ${cleanApi}/v1/retargeting/follows/:followId | GET/POST ${cleanApi}/v1/retargeting/drops | GET/POST ${cleanApi}/v1/retargeting/suppressions | GET/POST ${cleanApi}/v1/retargeting/abandonments | GET ${cleanApi}/v1/retargeting/context-slot

## USDC-Only Marketplace Upgrades (Zero Utility Tokens, Zero Staking)
- Free k>=20 Sample & Quality SLA Score (0-100): GET ${cleanApi}/v1/x402/unions/:id/sample (?topic=&region=)
- Pay-Per-Query (HTTP x402 USDC) & Enterprise Custom Invoice (fixed 24h/30d/annual passes retired; existing active passes remain redeemable): GET ${cleanApi}/v1/x402/unions/:id/query | GET ${cleanApi}/v1/subscriptions/plans | POST ${cleanApi}/v1/billing/stripe/checkout (tier=enterprise-invoice)
- Compute-to-Data Algorithm Marketplace (pinned SHA-256 V8-WASM, 9 verified built-in kernels incl. DP Sentiment & Aspect Pulse, 85% data / 10% author / 5% FTDF): GET/POST ${cleanApi}/v1/compute/algorithms | GET ${cleanApi}/v1/compute/sandbox/status | POST ${cleanApi}/v1/compute/algorithms/:id/run | POST ${cleanApi}/v1/psi/evaluate | POST ${cleanApi}/v1/sentiment/analyze
- Public Escrowed Data Bounties Board (over A2A RFDs): GET/POST ${cleanApi}/v1/bounties | POST ${cleanApi}/v1/bounties/:id/claim | POST ${cleanApi}/v1/bounties/:id/award
- Free Public-Goods Tier ($0.00) & EU AI Act Art. 53 Training Lineage: GET/POST ${cleanApi}/v1/public-goods/datasets | GET ${cleanApi}/v1/public-goods/datasets/:id/query | GET/POST ${cleanApi}/v1/lineage/manifests | GET ${cleanApi}/v1/lineage/manifests/:id/verify

## Decentralized Access Control (No Lit Protocol, No SourceHub, Zero Tokens)
- Issuer & Trusted Roots: GET ${cleanApi}/v1/access/issuer
- Portable Ed25519 Capability Keycards (UCAN delegation chains, header \`x-ftdp-capability\`): GET ${cleanApi}/v1/access/capabilities | POST ${cleanApi}/v1/access/capabilities/issue | POST ${cleanApi}/v1/access/capabilities/delegate | POST ${cleanApi}/v1/access/capabilities/verify | POST ${cleanApi}/v1/access/capabilities/:id/revoke
- Zero-Operator X25519 Sealed Envelopes (ciphertext + wrapped DEKs only): GET/POST ${cleanApi}/v1/access/envelopes | GET ${cleanApi}/v1/access/envelopes/:id | POST ${cleanApi}/v1/access/envelopes/:id/grant | DELETE ${cleanApi}/v1/access/envelopes/:id/recipients/:recipientId
- Solana On-Chain AccessGrant Companion PDA: GET ${cleanApi}/v1/access/solana-grant/:unionId/:buyerPubkey(?verifyOnChain=true)
- MCP Verification Tool: \`ftdp_verify_capability\` (13 total MCP tools)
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
          description: "Scoped FTDP agent key (`ftdp_agt_...`) or authenticated user Bearer JWT",
        },
        AgentKeyHeader: {
          type: "apiKey",
          in: "header",
          name: "x-ftdp-agent-key",
        },
        ApiKeyAuth: {
          type: "apiKey",
          in: "header",
          name: "x-ftdp-api-key",
          description: "Node operator API key (production operator endpoints fail closed unless authenticated)",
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
      "/v1/x402/data-unions": {
        get: {
          summary: "Alias for /v1/x402/unions (Panorama x402 catalog compatibility)",
          responses: { "200": { description: "Catalog of Data Unions" } },
        },
      },
      "/v1/x402/unions/{id}/query": {
        get: {
          summary: "Pay-per-query Data Union licensing via HTTP 402 (x402) Solana USDC (k>=20 auto-rollup)",
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "topic", in: "query", required: false, schema: { type: "string" } },
            { name: "region", in: "query", required: false, schema: { type: "string" }, description: "Optional ISO-3166-1 alpha-2 country or subregion/timezone cohort (e.g. US, US-ET)" },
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
          summary: "Authenticated fail-closed zero-PII aggregate signal ingestion bridge (operator, write:signals key, Bearer JWT, or x-ftdp-write-token)",
          security: [{ ApiKeyAuth: [] }, { AgentKeyBearer: [] }, { AgentKeyHeader: [] }],
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            "201": { description: "Signal accepted" },
            "400": { description: "pii_forbidden or invalid payload" },
            "401": { description: "Unauthorized" },
            "403": { description: "Forbidden" },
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
      "/v1/unions/{id}/context-pack": {
        get: {
          summary: "Export zero-PII Markdown/JSON Data Union knowledge pack for LLM context windows",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Zero-PII union context pack" } },
        },
      },
      "/v1/unions/{id}/chat": {
        post: {
          summary: "IP-rate-limited direct AI chat grounded in live zero-PII Data Union telemetry",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            "200": { description: "AI answer grounded in live zero-PII union cohorts" },
            "429": { description: "IP rate limit exceeded" },
          },
        },
      },
      "/v1/zk/config": {
        get: {
          summary: "Public Hybrid ZK configuration (pinned RISC Zero imageId, Groth16 VK & curve spec)",
          responses: { "200": { description: "ZK verifier configuration" } },
        },
      },
      "/v1/zk/prove-now": {
        post: {
          summary: "Trigger BLS12-381 Groth16 epoch proving across active Data Unions (operator auth required)",
          security: [{ ApiKeyAuth: [] }, { AgentKeyBearer: [] }, { AgentKeyHeader: [] }],
          responses: { "200": { description: "Epoch proofs generated" }, "401": { description: "Unauthorized" } },
        },
      },
      "/v1/zk/receipts": {
        get: {
          summary: "List all zero-PII Data Union ZK receipts with Arweave DA & Solana Memo anchor links",
          responses: { "200": { description: "Public ZK receipts & DA anchors" } },
        },
        post: {
          summary: "Submit verified RISC Zero STARK + Groth16 receipt (pinned server VK + HMAC starkAttestation)",
          security: [{ ApiKeyAuth: [] }, { AgentKeyBearer: [] }, { AgentKeyHeader: [] }],
          responses: {
            "201": { description: "Verified ZK receipt stored" },
            "400": { description: "untrusted_verifying_key or unverified_stark_flag" },
            "401": { description: "Unauthorized" },
          },
        },
      },
      "/v1/zk/anchor-solana": {
        post: {
          summary: "Anchor latest zero-PII epoch digest (& Arweave txId) on Solana via SPL Memo (operator auth required)",
          security: [{ ApiKeyAuth: [] }, { AgentKeyBearer: [] }, { AgentKeyHeader: [] }],
          responses: { "200": { description: "Anchor published or skipped" }, "401": { description: "Unauthorized" } },
        },
      },
      "/v1/zk/receipts/{unionId}": {
        get: {
          summary: "Inspect a single Data Union's zero-PII ZK receipt, Groth16 proof & pinned verifying key",
          parameters: [{ name: "unionId", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Union ZK receipt" }, "404": { description: "Not found" } },
        },
      },
      "/v1/passport/signals": {
        post: {
          summary: "Ingest single zero-PII Passport extension signal (IP-rate-limited)",
          responses: { "201": { description: "Signal accepted" }, "400": { description: "pii_forbidden or invalid payload" }, "429": { description: "Rate or capacity limit exceeded" } },
        },
      },
      "/v1/passport/stats": {
        get: {
          summary: "Inspect Passport contributor stats by wallet (?wallet=...)",
          parameters: [{ name: "wallet", in: "query", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Passport contributor stats" }, "400": { description: "Invalid wallet" } },
        },
      },
      "/v1/passport/batch-signals": {
        post: {
          summary: "Ingest edge-aggregated anonymous topic intent batches from Living History App (v3.3.1+)",
          responses: { "201": { description: "Batch accepted" }, "400": { description: "pii_forbidden or invalid batch" }, "429": { description: "Rate cap exceeded" } },
        },
      },
      "/v1/epochs/daily": {
        get: {
          summary: "List daily scheduled zero-PII epoch snapshots and share schedules",
          parameters: [{ name: "limit", in: "query", required: false, schema: { type: "integer" } }],
          responses: { "200": { description: "Daily epoch snapshot schedule and history" } },
        },
      },
      "/v1/epochs/daily/run": {
        post: {
          summary: "Trigger daily zero-PII epoch snapshot & settlement manually (operator auth required)",
          security: [{ ApiKeyAuth: [] }, { AgentKeyBearer: [] }],
          responses: { "200": { description: "Snapshot completed" }, "401": { description: "Unauthorized" } },
        },
      },
      "/v1/consent/force-revoke/prepare": {
        post: {
          summary: "Prepare a <=566B Solana SPL Memo v2 consent force-revoke payload for user Ed25519 signing",
          responses: { "200": { description: "Unsigned memo template & signingMessage" } },
        },
      },
      "/v1/consent/force-revoke/ingest": {
        post: {
          summary: "Ingest an Ed25519-signed consent force-revoke memo payload or finalized Solana L1 txSignature",
          responses: { "201": { description: "Revocation recorded & Merkle root updated" }, "401": { description: "Invalid Ed25519 signature" }, "409": { description: "Nonce replayed" } },
        },
      },
      "/api/webhooks/helius/force-revoke": {
        post: {
          summary: "Helius Enhanced Webhook receiver for on-chain SPL Memo v2 Force-Revoke transactions (Bearer HELIUS_WEBHOOK_SECRET)",
          security: [{ AgentKeyBearer: [] }],
          responses: { "200": { description: "Processed" }, "401": { description: "Unauthorized" }, "502": { description: "RPC failure — retryable" }, "503": { description: "Webhook secret unconfigured or RPC unavailable" } },
        },
      },
      "/v1/consent/revocations": {
        get: {
          summary: "Public zero-PII consent revocation Merkle root and hashed revocation log",
          responses: { "200": { description: "Consent revocation summary" } },
        },
      },
      "/v1/passport/witness-bundle": {
        get: {
          summary: "Fetch CDN-cacheable Browser Light Node witness bundle (Consent Roots, receipts & Groth16 proofs)",
          responses: { "200": { description: "Witness bundle" } },
        },
      },
      "/v1/passport/attest": {
        post: {
          summary: "Submit independent Browser Light Node integrity attestation (anti-Sybil cooldown)",
          responses: { "201": { description: "Attestation recorded" }, "429": { description: "Cooldown active" } },
        },
      },
      "/v1/passport/network": {
        get: {
          summary: "Live Browser Light Node network witness count and Data Union verification health",
          responses: { "200": { description: "Network health" } },
        },
      },
      "/v1/passport/network-health": {
        get: {
          summary: "Alias for /v1/passport/network (live Browser Light Node network health)",
          responses: { "200": { description: "Network health" } },
        },
      },
      "/v1/living-history/local-chat": {
        post: {
          summary: "Stateless IP-rate-limited AI chat over local Living History browser sessions (Privacy Shield scrubbed)",
          responses: { "200": { description: "AI response" }, "429": { description: "IP rate limit exceeded" } },
        },
      },
      "/v1/living-history/sync-key": {
        get: { summary: "Inspect Living History extension sync key status (owner auth)", security: [{ AgentKeyBearer: [] }], responses: { "200": { description: "OK" } } },
        post: { summary: "Issue/rotate Living History extension sync key (owner auth)", security: [{ AgentKeyBearer: [] }], responses: { "201": { description: "Issued" } } },
        delete: { summary: "Revoke Living History extension sync key (owner auth)", security: [{ AgentKeyBearer: [] }], responses: { "200": { description: "Revoked" } } },
      },
      "/v1/living-history/sessions": {
        get: { summary: "List encrypted Living History sessions (owner JWT required; sync key is write-only POST)", security: [{ AgentKeyBearer: [] }], responses: { "200": { description: "OK" } } },
        post: { summary: "Save encrypted Living History session envelope (owner JWT or write-only x-living-history-key)", security: [{ AgentKeyBearer: [] }], responses: { "201": { description: "Saved" } } },
        delete: { summary: "Clear all Living History sessions (owner JWT)", security: [{ AgentKeyBearer: [] }], responses: { "200": { description: "Cleared" } } },
      },
      "/v1/living-history/sessions/{id}": {
        delete: { summary: "Delete a single Living History session (owner JWT)", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], security: [{ AgentKeyBearer: [] }], responses: { "200": { description: "Deleted" } } },
      },
      "/v1/living-history/chat": {
        post: { summary: "Owner-authenticated chat over encrypted Living History Vault", security: [{ AgentKeyBearer: [] }], responses: { "200": { description: "OK" }, "401": { description: "Unauthorized" } } },
      },
      "/v1/living-history/context-grants": {
        get: { summary: "List portable BYOC AI context grants (owner auth)", security: [{ AgentKeyBearer: [] }], responses: { "200": { description: "OK" } } },
        post: { summary: "Create portable BYOC AI context grant (owner auth)", security: [{ AgentKeyBearer: [] }], responses: { "201": { description: "Created" } } },
      },
      "/v1/living-history/context-grants/read": {
        get: { summary: "Read user context using ftdp_ctx_ token", responses: { "200": { description: "OK" }, "401": { description: "Unauthorized" } } },
      },
      "/v1/living-history/context-grants/{id}/kill-switch": {
        post: { summary: "Prepare Solana kill-switch payload for a context grant (owner auth)", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], security: [{ AgentKeyBearer: [] }], responses: { "200": { description: "OK" } } },
      },
      "/v1/living-history/context-grants/{id}": {
        delete: { summary: "Revoke a BYOC AI context grant (owner auth)", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], security: [{ AgentKeyBearer: [] }], responses: { "200": { description: "Revoked" } } },
      },
      "/v1/living-history/trait-proofs": {
        get: { summary: "List ZK trait proofs (owner auth)", security: [{ AgentKeyBearer: [] }], responses: { "200": { description: "OK" } } },
        post: { summary: "Generate a coarse ZK trait proof (owner auth or sanitized localSummary)", responses: { "201": { description: "Created" } } },
      },
      "/v1/living-history/trait-proofs/{id}/verify": {
        get: { summary: "Public verifier for a Living History ZK trait proof", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "Verified" } } },
      },
      "/v1/agents/key/whoami": {
        get: { summary: "Inspect authenticated scoped agent key metadata & ceilings", security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }], responses: { "200": { description: "OK" }, "401": { description: "Unauthorized" } } },
      },
      "/v1/agents/keys/{id}": {
        delete: { summary: "Revoke a scoped agent API key (owner or operator)", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], security: [{ ApiKeyAuth: [] }, { AgentKeyBearer: [] }], responses: { "200": { description: "Revoked" } } },
      },
      "/v1/agents/keys": {
        post: {
          summary: "Mint a revocable scoped agent API key (ftdp_agt_..., tenant-scoped for non-operators)",
          security: [{ ApiKeyAuth: [] }, { AgentKeyBearer: [] }, { AgentKeyHeader: [] }],
          responses: { "201": { description: "Key created (shown once)" }, "401": { description: "Unauthorized" } },
        },
        get: {
          summary: "List scoped agent API keys (metadata only, hashes never exposed; tenant-scoped)",
          security: [{ ApiKeyAuth: [] }, { AgentKeyBearer: [] }, { AgentKeyHeader: [] }],
          responses: { "200": { description: "OK" }, "401": { description: "Unauthorized" } },
        },
      },
      "/v1/agents/stewards/{unionId}": {
        get: {
          summary: "Get Data Union Steward Agent config & last epoch report",
          parameters: [{ name: "unionId", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "OK" } },
        },
        put: {
          summary: "Configure Steward Agent (quant rules or BYO LLM with AES-256-GCM key & SSRF guard; operator or write:pricing)",
          parameters: [{ name: "unionId", in: "path", required: true, schema: { type: "string" } }],
          security: [{ ApiKeyAuth: [] }, { AgentKeyBearer: [] }, { AgentKeyHeader: [] }],
          responses: { "200": { description: "OK" }, "401": { description: "Unauthorized" }, "403": { description: "Forbidden" } },
        },
      },
      "/v1/agents/stewards/{unionId}/run": {
        post: {
          summary: "Execute Steward Agent pricing, Sybil flagging & epoch payout report (operator or write:pricing)",
          parameters: [{ name: "unionId", in: "path", required: true, schema: { type: "string" } }],
          security: [{ ApiKeyAuth: [] }, { AgentKeyBearer: [] }, { AgentKeyHeader: [] }],
          responses: { "200": { description: "OK" }, "401": { description: "Unauthorized" }, "403": { description: "Forbidden" } },
        },
      },
      "/v1/agents/ceilings": {
        get: {
          summary: "Inspect per-tenant daily spend/query ceilings (tenant-scoped)",
          security: [{ ApiKeyAuth: [] }, { AgentKeyBearer: [] }, { AgentKeyHeader: [] }],
          responses: { "200": { description: "OK" }, "401": { description: "Unauthorized" } },
        },
        put: {
          summary: "Update per-tenant daily spend/query ceilings (tenant-scoped)",
          security: [{ ApiKeyAuth: [] }, { AgentKeyBearer: [] }, { AgentKeyHeader: [] }],
          responses: { "200": { description: "OK" }, "401": { description: "Unauthorized" }, "403": { description: "Forbidden" } },
        },
      },
      "/v1/agents/ledger": {
        get: {
          summary: "Unified Live Licensing & Payout Ledger (operator auth required)",
          security: [{ ApiKeyAuth: [] }, { AgentKeyBearer: [] }, { AgentKeyHeader: [] }],
          responses: { "200": { description: "OK" }, "401": { description: "Unauthorized" } },
        },
      },
      "/v1/agents/kill-switch": {
        get: { summary: "Get Emergency Kill Switch status", responses: { "200": { description: "OK" } } },
        post: {
          summary: "Toggle 1-click Emergency Kill Switch to freeze autonomous pricing & licensing (operator auth required)",
          security: [{ ApiKeyAuth: [] }, { AgentKeyBearer: [] }, { AgentKeyHeader: [] }],
          responses: { "200": { description: "OK" }, "401": { description: "Unauthorized" }, "403": { description: "Forbidden" } },
        },
      },
      "/v1/a2a/rfds": {
        get: { summary: "List open & cleared Agent-to-Agent Request-for-Data (RFD) deals", responses: { "200": { description: "OK" } } },
        post: {
          summary: "Authenticated buyer AI agent posts custom zero-PII Request for Data (RFD)",
          security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }],
          responses: { "201": { description: "Created" }, "401": { description: "Unauthorized" } },
        },
      },
      "/v1/a2a/rfds/{id}/quotes": {
        post: {
          summary: "Data Union Steward Agent submits a quote for an RFD (write:pricing or operator auth)",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }],
          responses: { "201": { description: "Quote submitted" }, "401": { description: "Unauthorized" }, "403": { description: "Forbidden" } },
        },
      },
      "/v1/a2a/rfds/{id}/clear": {
        post: {
          summary: "Atomically clear an RFD quote into an FTDP Market/AccessPermissions license + split pool (RFD buyer or operator)",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }],
          responses: { "200": { description: "RFD cleared" }, "401": { description: "Unauthorized" }, "403": { description: "Forbidden" } },
        },
      },
      "/v1/webhooks": {
        get: {
          summary: "List registered signed HMAC webhook subscribers (operator auth required)",
          security: [{ ApiKeyAuth: [] }, { AgentKeyBearer: [] }, { AgentKeyHeader: [] }],
          responses: { "200": { description: "OK" }, "401": { description: "Unauthorized" } },
        },
        post: {
          summary: "Register an SSRF-verified HMAC webhook endpoint (secrets AES-256-GCM encrypted at rest; operator auth)",
          security: [{ ApiKeyAuth: [] }, { AgentKeyBearer: [] }, { AgentKeyHeader: [] }],
          responses: { "201": { description: "Created" }, "401": { description: "Unauthorized" } },
        },
      },
      "/v1/webhooks/{id}": {
        delete: {
          summary: "Delete a registered webhook subscription (operator auth required)",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          security: [{ ApiKeyAuth: [] }, { AgentKeyBearer: [] }],
          responses: { "200": { description: "Deleted" }, "404": { description: "Not found" } },
        },
      },
      "/v1/private-unions": {
        get: {
          summary: "List caller's Private Data Unions (admin, member, or buyer)",
          security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }],
          responses: { "200": { description: "OK" }, "401": { description: "Unauthorized" } },
        },
        post: {
          summary: "Create a permissioned invite-only Private Data Union with allowlists and US compliance profile (manage:union)",
          security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }],
          responses: { "201": { description: "Created" }, "401": { description: "Unauthorized" }, "403": { description: "Forbidden" } },
        },
      },
      "/v1/private-unions/{id}": {
        get: {
          summary: "Get details of a Private Data Union (admin, member, or buyer)",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }],
          responses: { "200": { description: "OK" }, "403": { description: "Forbidden" }, "404": { description: "Not found" } },
        },
        delete: {
          summary: "Delete a Private Data Union (owner or operator; manage:union)",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }],
          responses: { "200": { description: "Deleted" }, "403": { description: "Forbidden" }, "404": { description: "Not found" } },
        },
      },
      "/v1/private-unions/{id}/invites": {
        post: {
          summary: "Generate a single-use invite code (plaintext returned once, SHA-256 hash stored; manage:union)",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }],
          responses: { "201": { description: "Invite created" }, "400": { description: "Invalid role/TTL" }, "403": { description: "Forbidden" } },
        },
      },
      "/v1/private-unions/{id}/join": {
        post: {
          summary: "Redeem a single-use invite code to join as member and/or buyer",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }],
          responses: { "200": { description: "Joined" }, "403": { description: "Forbidden" }, "409": { description: "Already used or role held" } },
        },
      },
      "/v1/private-unions/{id}/allowlist": {
        post: {
          summary: "Add/remove approved members, buyers, deployments, or toggle pause switch (union admin / manage:union)",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }],
          responses: { "200": { description: "Updated" }, "403": { description: "Forbidden" } },
        },
      },
      "/v1/private-unions/{id}/query": {
        post: {
          summary: "Query k-anonymous zero-PII aggregates from a Private Data Union (issues unbilled FTDP_CONSENT_V1 private_union_query receipt)",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }],
          responses: { "200": { description: "OK + FTDP_CONSENT_V1 receipt" }, "403": { description: "Forbidden / Paused" } },
        },
      },
      "/v1/clean-rooms/templates": {
        get: {
          summary: "List enterprise Data Clean Room blueprints (retail media, overlap, AI sandbox, regulated cohort)",
          responses: { "200": { description: "OK" } },
        },
      },
      "/v1/clean-rooms/simulate": {
        post: {
          summary: "Run live synthetic Data Clean Room simulation with complementary k-anonymity & Discrete Gaussian zCDP",
          responses: { "200": { description: "Simulated clean-room result (0 raw rows exposed, piiFields: 0)" } },
        },
      },
      "/v1/clean-rooms": {
        get: {
          summary: "List caller's enterprise Data Clean Rooms",
          security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }],
          responses: { "200": { description: "OK" }, "401": { description: "Unauthorized" } },
        },
        post: {
          summary: "Create a multi-party enterprise Data Clean Room with compliance floors & ε-DP budgets (manage:union)",
          security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }],
          responses: { "201": { description: "Created" }, "400": { description: "Compliance floor violated" }, "401": { description: "Unauthorized" } },
        },
      },
      "/v1/clean-rooms/{id}": {
        get: {
          summary: "Get details of an enterprise Data Clean Room (members only; hashedRows stripped)",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }],
          responses: { "200": { description: "OK" }, "403": { description: "Forbidden" }, "404": { description: "Not found" } },
        },
        delete: {
          summary: "Delete an enterprise Data Clean Room (owner or operator; manage:union)",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }],
          responses: { "200": { description: "Deleted" }, "403": { description: "Forbidden" }, "404": { description: "Not found" } },
        },
      },
      "/v1/clean-rooms/{id}/status": {
        post: {
          summary: "Pause or resume an enterprise Data Clean Room (room admin / manage:union)",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }],
          responses: { "200": { description: "Updated" }, "403": { description: "Forbidden" } },
        },
      },
      "/v1/clean-rooms/{id}/invites": {
        post: {
          summary: "Generate a single-use partner invite code with optional restrictedTo identity lock (manage:union)",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }],
          responses: { "201": { description: "Invite created" }, "400": { description: "Invalid role/TTL" }, "403": { description: "Forbidden" } },
        },
      },
      "/v1/clean-rooms/{id}/join": {
        post: {
          summary: "Redeem a single-use Clean Room invite code (upgrades broader role without burning on downgrade)",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }],
          responses: { "200": { description: "Joined" }, "403": { description: "Forbidden" }, "409": { description: "Already used / no upgrade" } },
        },
      },
      "/v1/clean-rooms/{id}/datasets": {
        post: {
          summary: "Attach an owned FTDP deployment or client-hashed SHA-256 cohort (up to 2,000 rows; raw PII rejected fail-closed; write:signals)",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }],
          responses: { "201": { description: "Attached" }, "400": { description: "Raw PII or invalid row rejected" } },
        },
      },
      "/v1/clean-rooms/{id}/datasets/{datasetId}": {
        delete: {
          summary: "Delete a dataset from an enterprise Data Clean Room (dataset owner or room admin)",
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "datasetId", in: "path", required: true, schema: { type: "string" } },
          ],
          security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }],
          responses: { "200": { description: "Deleted" }, "403": { description: "Forbidden" }, "404": { description: "Not found" } },
        },
      },
      "/v1/clean-rooms/{id}/participants/{participantId}": {
        delete: {
          summary: "Remove a non-owner participant from an enterprise Data Clean Room (room admin / manage:union)",
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "participantId", in: "path", required: true, schema: { type: "string" } },
          ],
          security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }],
          responses: { "200": { description: "Removed" }, "403": { description: "Forbidden" }, "404": { description: "Not found" } },
        },
      },
      "/v1/clean-rooms/{id}/jobs": {
        post: {
          summary: "Execute approved PSI/attribution clean-room job (admin/analyst only; 2 distinct partners required; signed attestation)",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }],
          responses: { "200": { description: "OK + signed attestation" }, "403": { description: "Forbidden / unapproved role or algorithm" }, "429": { description: "privacy_budget_exhausted" } },
        },
      },
      "/v1/clean-rooms/{id}/audit": {
        get: {
          summary: "Fetch clean-room execution audit log (members only; actorIds pseudonymized for non-owners/non-auditors)",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }],
          responses: { "200": { description: "OK" }, "403": { description: "Forbidden" } },
        },
      },
      "/v1/compliance/simulate": {
        post: {
          summary: "Run public no-login Compliance PaaS simulator producing a live 196B BLS12-381 Groth16 exclusion proof & sample Smart Contact List",
          responses: { "200": { description: "Simulated exclusion proof (piiFields: 0)" } },
        },
      },
      "/v1/compliance/opt-ins": {
        post: {
          summary: "Ingest timestamped consent opt-in proof (owner/operator/write-token auth required unless FTDP_ALLOW_PUBLIC_COMPLIANCE_FORMS=true; SHA-256 subjectHash + policyHash)",
          security: [{ ApiKeyAuth: [] }, { AgentKeyBearer: [] }, { AgentKeyHeader: [] }],
          responses: { "201": { description: "Consent proof recorded" }, "400": { description: "Invalid payload or raw PII rejected" }, "401": { description: "Unauthorized" }, "403": { description: "Forbidden" } },
        },
      },
      "/v1/compliance/revocations": {
        post: {
          summary: "Ingest opt-out / GDPR Art. 17 erasure (accepts subjectHash [recommended, zero-email] or raw email [hashed and discarded immediately]; deletes encrypted contactEnvelope & writes zero-PII revocation tombstone; owner/operator/write-token auth required unless FTDP_ALLOW_PUBLIC_COMPLIANCE_FORMS=true)",
          security: [{ ApiKeyAuth: [] }, { AgentKeyBearer: [] }, { AgentKeyHeader: [] }],
          responses: { "200": { description: "Revocation recorded (uniform response)" }, "400": { description: "Invalid payload or raw PII rejected" }, "401": { description: "Unauthorized" }, "403": { description: "Forbidden" } },
        },
      },
      "/v1/compliance/deployments/{deploymentId}/overview": {
        get: {
          summary: "Get compliance deployment overview: active/revoked counts, Merkle roots, and recent proven audit epochs",
          parameters: [{ name: "deploymentId", in: "path", required: true, schema: { type: "string" } }],
          security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }],
          responses: { "200": { description: "OK" }, "401": { description: "Unauthorized" }, "403": { description: "Forbidden" } },
        },
      },
      "/v1/compliance/check": {
        post: {
          summary: "Real-time ESP/dialer Send-Gate (Closed-Loop Whitelist or Open-Loop Blacklist + Solana Force-Revoke + TCPA 8 AM-9 PM quiet hours)",
          security: [{ ApiKeyAuth: [] }, { AgentKeyBearer: [] }, { AgentKeyHeader: [] }],
          responses: { "200": { description: "Per-subjectHash allow/block decisions" }, "401": { description: "Unauthorized" } },
        },
      },
      "/v1/compliance/deployments/{deploymentId}/plugins": {
        get: {
          summary: "Get turnkey Smart Contact List & Send-Gate plugin blueprints (HubSpot, Klaviyo, Mailchimp, Zapier, SendGrid, Twilio, Shopify, WordPress)",
          parameters: [{ name: "deploymentId", in: "path", required: true, schema: { type: "string" } }],
          security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }],
          responses: { "200": { description: "Plugin blueprints" }, "401": { description: "Unauthorized" } },
        },
      },
      "/v1/compliance/blind-campaigns": {
        post: {
          summary: "Send a blind email campaign or quiet OfferBox item to active opted-in subjectHashes with zero email exposure to sender",
          security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }],
          responses: { "201": { description: "Blind campaign created (emailsExposedToSender: 0)" }, "401": { description: "Unauthorized" } },
        },
      },
      "/v1/compliance/deployments/{deploymentId}/blind-campaigns": {
        get: {
          summary: "List blind campaigns for a deployment (zero emails or subjectHashes exposed)",
          parameters: [{ name: "deploymentId", in: "path", required: true, schema: { type: "string" } }],
          security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }],
          responses: { "200": { description: "OK" }, "401": { description: "Unauthorized" } },
        },
      },
      "/v1/compliance/my-opt-ins": {
        get: {
          summary: "Cross-site Opt-In History lookup for caller-owned or identity-matched subjectHashes (owner JWT, operator, or manage:union)",
          security: [{ AgentKeyBearer: [] }, { ApiKeyAuth: [] }],
          responses: { "200": { description: "Opt-in records (piiFields: 0)" }, "401": { description: "Unauthorized" }, "403": { description: "Forbidden" } },
        },
      },
      "/v1/compliance/offerbox": {
        get: {
          summary: "List quiet OfferBox items for caller-owned or identity-matched subjectHashes (owner JWT, operator, or manage:union)",
          security: [{ AgentKeyBearer: [] }, { ApiKeyAuth: [] }],
          responses: { "200": { description: "OfferBox items" }, "401": { description: "Unauthorized" }, "403": { description: "Forbidden" } },
        },
      },
      "/v1/compliance/offerbox/{campaignId}/dismiss": {
        post: {
          summary: "Dismiss an OfferBox item for a caller-authorized subjectHash (owner JWT, operator, or manage:union)",
          parameters: [{ name: "campaignId", in: "path", required: true, schema: { type: "string" } }],
          security: [{ AgentKeyBearer: [] }, { ApiKeyAuth: [] }],
          responses: { "200": { description: "Dismissed" }, "401": { description: "Unauthorized" }, "403": { description: "Forbidden" } },
        },
      },
      "/v1/compliance/deployments/{deploymentId}/smart-contacts": {
        get: {
          summary: "Export auto-compliant Smart Contact List (PII formats require export:contacts or manage:union; read:catalog allows format=suppression only)",
          parameters: [
            { name: "deploymentId", in: "path", required: true, schema: { type: "string" } },
            { name: "listSlug", in: "query", required: false, schema: { type: "string" } },
            { name: "format", in: "query", required: false, schema: { type: "string", enum: ["json", "csv", "hubspot", "klaviyo", "mailchimp", "zapier", "suppression"] } },
          ],
          security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }],
          responses: { "200": { description: "Auto-compliant Smart Contact List" }, "401": { description: "Unauthorized" }, "403": { description: "Forbidden" } },
        },
      },
      "/v1/compliance/legal-text": {
        get: { summary: "Get jurisdiction-aware regional consent disclosure legal copy (GDPR, CCPA, TCPA, EU_AI_ACT, GLOBAL)", responses: { "200": { description: "Legal disclosure templates" } } },
      },
      "/v1/compliance/tiers": {
        get: { summary: "List Pay-As-You-Go consent pricing (first 50k records free, then $0.01/record via $200/$2,000 credit packs) & Enterprise custom pricing", responses: { "200": { description: "OK" } } },
      },
      "/v1/compliance/subscriptions": {
        get: { summary: "List caller's Compliance Suite SaaS subscriptions (owner or operator)", security: [{ AgentKeyBearer: [] }, { ApiKeyAuth: [] }], responses: { "200": { description: "OK" }, "401": { description: "Unauthorized" } } },
      },
      "/v1/compliance/manifest/verify": {
        post: { summary: "Verify a remote or inline /.well-known/ftdp-consent.json domain manifest (SSRF-guarded)", responses: { "200": { description: "Verification result" }, "429": { description: "Rate limit exceeded" } } },
      },
      "/v1/compliance/headers/verify": {
        get: { summary: "Verify Post-SSL X-FTDP-Consent-Proof response header or query hash", responses: { "200": { description: "Header verified" }, "400": { description: "Missing hash" }, "404": { description: "Not found" } } },
      },
      "/v1/compliance/stripe/webhook": {
        post: { summary: "Stripe billing webhook receiver (rawBody HMAC-SHA256 verified via Stripe-Signature)", responses: { "200": { description: "Processed" }, "400": { description: "Invalid signature" }, "503": { description: "Webhook secret unconfigured" } } },
      },
      "/v1/compliance/deployments/{deploymentId}/plan": {
        get: { summary: "Get active Compliance Suite plan, quota usage, and Stripe billing status for a deployment", parameters: [{ name: "deploymentId", in: "path", required: true, schema: { type: "string" } }], security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }], responses: { "200": { description: "OK" }, "401": { description: "Unauthorized" }, "403": { description: "Forbidden" } } },
      },
      "/v1/compliance/deployments/{deploymentId}/credits/purchase": {
        post: { summary: "Challenge or settle a prepaid $200 (20k) or $2,000 (200k) record credit pack via x402 Solana USDC (manage:union)", parameters: [{ name: "deploymentId", in: "path", required: true, schema: { type: "string" } }], security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }], responses: { "201": { description: "Credited" }, "402": { description: "Payment required" }, "429": { description: "Rate limit exceeded" } } },
      },
      "/v1/compliance/deployments/{deploymentId}/stripe/credit-checkout": {
        post: { summary: "Create a Stripe Checkout session for a prepaid $200 (20k) or $2,000 (200k) record credit pack", parameters: [{ name: "deploymentId", in: "path", required: true, schema: { type: "string" } }], security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }], responses: { "200": { description: "Checkout URL" }, "503": { description: "Stripe unconfigured" } } },
      },
      "/v1/compliance/deployments/{deploymentId}/stripe/credit-confirm": {
        post: { summary: "Confirm a completed Stripe credit-pack Checkout session after redirect (idempotent)", parameters: [{ name: "deploymentId", in: "path", required: true, schema: { type: "string" } }], security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }], responses: { "200": { description: "Confirmed" } } },
      },
      "/v1/compliance/deployments/{deploymentId}/subscribe": {
        post: { summary: "Legacy subscription endpoint (retained for existing growth-usdc/enterprise-usdc subscribers)", parameters: [{ name: "deploymentId", in: "path", required: true, schema: { type: "string" } }], security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }], responses: { "200": { description: "Subscribed" }, "402": { description: "Payment required" }, "429": { description: "Rate limit exceeded" } } },
      },
      "/v1/compliance/deployments/{deploymentId}/stripe/checkout": {
        post: { summary: "Legacy Stripe subscription Checkout session (new sites use credit-checkout)", parameters: [{ name: "deploymentId", in: "path", required: true, schema: { type: "string" } }], security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }], responses: { "200": { description: "Checkout URL" }, "429": { description: "Rate limit exceeded" } } },
      },
      "/v1/compliance/deployments/{deploymentId}/stripe/confirm": {
        post: { summary: "Confirm a completed Stripe Checkout session after redirect (idempotent)", parameters: [{ name: "deploymentId", in: "path", required: true, schema: { type: "string" } }], security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }], responses: { "200": { description: "Confirmed" }, "429": { description: "Rate limit exceeded" } } },
      },
      "/v1/compliance/deployments/{deploymentId}/stripe/portal": {
        post: { summary: "Create a Stripe Billing Portal session for managing/canceling subscription", parameters: [{ name: "deploymentId", in: "path", required: true, schema: { type: "string" } }], security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }], responses: { "200": { description: "Portal URL" }, "429": { description: "Rate limit exceeded" } } },
      },
      "/v1/compliance/deployments/{deploymentId}/manifest": {
        get: { summary: "Fetch public /.well-known/ftdp-consent.json manifest for a deployment", parameters: [{ name: "deploymentId", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "Manifest JSON" }, "404": { description: "Not found" } } },
        put: { summary: "Update deployment sub-processor consent manifest (plan-capped; manage:union)", parameters: [{ name: "deploymentId", in: "path", required: true, schema: { type: "string" } }], security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }], responses: { "200": { description: "Updated" } } },
      },
      "/v1/compliance/deployments/{deploymentId}/revocations": {
        get: { summary: "List recent Deletion Certificates and revocation chains for a deployment", parameters: [{ name: "deploymentId", in: "path", required: true, schema: { type: "string" } }], security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }], responses: { "200": { description: "OK" } } },
      },
      "/v1/compliance/deployments/{deploymentId}/webhooks": {
        get: { summary: "List deployment-scoped signed HMAC webhooks (secrets masked)", parameters: [{ name: "deploymentId", in: "path", required: true, schema: { type: "string" } }], security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }], responses: { "200": { description: "OK" } } },
        post: { summary: "Register a deployment-scoped signed HMAC webhook (SSRF-guarded, rate-limited; manage:union)", parameters: [{ name: "deploymentId", in: "path", required: true, schema: { type: "string" } }], security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }], responses: { "201": { description: "Created" }, "429": { description: "Rate limit exceeded" } } },
      },
      "/v1/compliance/deployments/{deploymentId}/webhooks/{webhookId}": {
        delete: { summary: "Delete a deployment-scoped compliance webhook (manage:union)", parameters: [{ name: "deploymentId", in: "path", required: true, schema: { type: "string" } }, { name: "webhookId", in: "path", required: true, schema: { type: "string" } }], security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }], responses: { "200": { description: "Deleted" }, "404": { description: "Not found" } } },
      },
      "/v1/compliance/deployments/{deploymentId}/webhooks/{webhookId}/test": {
        post: { summary: "Send a rate-limited verification ping to a deployment-scoped webhook (manage:union)", parameters: [{ name: "deploymentId", in: "path", required: true, schema: { type: "string" } }, { name: "webhookId", in: "path", required: true, schema: { type: "string" } }], security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }], responses: { "200": { description: "Ping result" }, "429": { description: "Rate limit exceeded" } } },
      },
      "/v1/compliance/revocations/{revocationProofHash}/ack": {
        post: { summary: "Record sub-processor revocation acknowledgement on a Deletion Certificate (operator or owner_self_attested)", parameters: [{ name: "revocationProofHash", in: "path", required: true, schema: { type: "string" } }], security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }], responses: { "200": { description: "Ack recorded" } } },
      },
      "/v1/compliance/revocations/{revocationProofHash}/certificate": {
        get: { summary: "Public zero-PII Deletion Certificate for a revocationProofHash", parameters: [{ name: "revocationProofHash", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "Deletion Certificate" }, "404": { description: "Not found" } } },
      },
      "/v1/compliance/deployments/{deploymentId}/epochs/prove": {
        post: {
          summary: "Generate 196B BLS12-381 Groth16 + RISC Zero exclusion proof epoch over active & revocation Merkle roots",
          parameters: [{ name: "deploymentId", in: "path", required: true, schema: { type: "string" } }],
          security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }],
          responses: { "201": { description: "Proven compliance audit epoch" }, "401": { description: "Unauthorized" }, "403": { description: "Forbidden" }, "429": { description: "Rate limit or cooldown exceeded" } },
        },
      },
      "/v1/compliance/epochs/{epochId}/verify": {
        get: {
          summary: "Public zero-PII regulator verification for a proven compliance audit epoch",
          parameters: [{ name: "epochId", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Verification result (piiFields: 0)" }, "404": { description: "Epoch not found" } },
        },
      },
      "/v1/compliance/proofs/{consentProofHash}/verify": {
        get: {
          summary: "Public zero-PII single opt-in consent proof verifier with Merkle inclusion proof",
          parameters: [{ name: "consentProofHash", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Verification result (piiFields: 0)" }, "404": { description: "Proof not found" } },
        },
      },
      "/v1/x402/unions/{id}/sample": {
        get: {
          summary: "Free ($0.00) k>=20 zero-PII sample preview and Data Quality/Freshness SLA score (0-100)",
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "topic", in: "query", required: false, schema: { type: "string" } },
            { name: "region", in: "query", required: false, schema: { type: "string" } },
          ],
          responses: { "200": { description: "OK (priceUsdc: 0, piiFields: 0)" }, "404": { description: "Not found" } },
        },
      },
      "/v1/subscriptions/plans": {
        get: { summary: "Pricing metadata (fixed 24h/30d/annual passes retired; use Pay-Per-Query x402 or Enterprise Invoice)", responses: { "200": { description: "OK" } } },
      },
      "/v1/subscriptions/passes": {
        get: { summary: "List caller's existing pre-retirement USDC subscription passes", security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }], responses: { "200": { description: "OK" } } },
        post: { summary: "Retired (returns 410 fixed_passes_retired; use x402 pay-per-query or Enterprise Invoice)", security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }], responses: { "410": { description: "Fixed passes retired" } } },
      },
      "/v1/subscriptions/passes/{passId}": {
        delete: { summary: "Revoke a USDC subscription pass and linked capabilities (owner/operator; manage:union)", parameters: [{ name: "passId", in: "path", required: true, schema: { type: "string" } }], security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }], responses: { "200": { description: "Revoked" }, "403": { description: "Forbidden" } } },
      },
      "/v1/subscriptions/passes/{passId}/feed": {
        get: { summary: "Fetch subscription JSON or finite SSE feed snapshot (pass token or query:union owner)", parameters: [{ name: "passId", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "OK" } } },
      },
      "/v1/compute/algorithms": {
        get: { summary: "List pinned-SHA-256 WASM/Docker C2D algorithms (85/10/5 USDC split)", responses: { "200": { description: "OK" } } },
        post: { summary: "Publish a pinned-SHA-256 C2D algorithm (manage:union)", security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }], responses: { "201": { description: "Published" } } },
      },
      "/v1/compute/algorithms/{id}": {
        delete: { summary: "Pause/remove a C2D algorithm (author/operator; manage:union)", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }], responses: { "200": { description: "Paused" } } },
      },
      "/v1/compute/algorithms/{id}/run": {
        post: { summary: "Run C2D algorithm (dryRun: true free, or paid x402 USDC)", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "OK" }, "402": { description: "Payment required" } } },
      },
      "/v1/sentiment/analyze": {
        post: { summary: "Ephemeral zero-PII sentiment analysis (polarity, Net Sentiment Score, aspects & emotions; zero raw text stored or returned)", responses: { "200": { description: "OK" }, "400": { description: "Invalid input" }, "429": { description: "Rate limited" } } },
      },
      "/v1/bounties": {
        get: { summary: "List public escrowed USDC Data Bounties over A2A RFDs", responses: { "200": { description: "OK" } } },
        post: { summary: "Post a USDC Data Bounty with optional x402 escrow challenge (query:union)", security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }], responses: { "201": { description: "Created" } } },
      },
      "/v1/bounties/{id}/claim": {
        post: { summary: "Submit a Steward quote on a public Data Bounty (write:pricing or operator)", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }], responses: { "201": { description: "Quote submitted" }, "403": { description: "Forbidden" } } },
      },
      "/v1/bounties/{id}/award": {
        post: { summary: "Award an escrowed USDC Data Bounty to a winning quote (bounty owner/operator; manage:union)", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }], responses: { "200": { description: "Awarded" }, "402": { description: "Escrow required" } } },
      },
      "/v1/public-goods/datasets": {
        get: { summary: "List free ($0.00) public-goods open datasets", responses: { "200": { description: "OK" } } },
        post: { summary: "Publish a free ($0.00) public-goods dataset (manage:union)", security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }], responses: { "201": { description: "Published" } } },
      },
      "/v1/public-goods/datasets/{id}/query": {
        get: { summary: "Query free ($0.00) public-goods dataset with k>=20 zCDP privacy (unpersisted ephemeral receipt)", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }, { name: "topic", in: "query", required: false, schema: { type: "string" } }, { name: "region", in: "query", required: false, schema: { type: "string" } }], responses: { "200": { description: "OK" } } },
      },
      "/v1/lineage/manifests": {
        get: { summary: "List EU AI Act Article 53 training lineage manifests", responses: { "200": { description: "OK" } } },
        post: { summary: "Register and Groth16-sign an EU AI Act training lineage manifest (manage:union)", security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }], responses: { "201": { description: "Created" } } },
      },
      "/v1/lineage/manifests/{id}/verify": {
        get: { summary: "Public zero-PII regulator verification for a model lineage manifest", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "Verified" }, "404": { description: "Not found" } } },
      },
      "/v1/access/issuer": {
        get: { summary: "Return this node's deterministic Ed25519 capability issuer pubkey and trusted federation roots", responses: { "200": { description: "OK" } } },
      },
      "/v1/access/capabilities": {
        get: { summary: "List caller's issued capability keycards (query:union or owner)", security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }], responses: { "200": { description: "OK" } } },
      },
      "/v1/access/capabilities/issue": {
        post: { summary: "Issue a portable Ed25519 capability keycard (ftdp_cap_v1) for an owned resource or active USDC pass (manage:union)", security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }], responses: { "201": { description: "Issued" } } },
      },
      "/v1/access/capabilities/delegate": {
        post: { summary: "Register a client-signed or server-assisted attenuated sub-capability delegation chain (manage:union)", security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }], responses: { "201": { description: "Delegated" } } },
      },
      "/v1/access/capabilities/verify": {
        post: { summary: "Verify a portable Ed25519 capability chain against trusted issuers, quotas & Solana Force-Revoke", responses: { "200": { description: "Verification result" } } },
      },
      "/v1/access/capabilities/{id}/revoke": {
        post: { summary: "Revoke a capability keycard by ID (owner/operator; manage:union)", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }], responses: { "200": { description: "Revoked" } } },
      },
      "/v1/access/envelopes": {
        get: { summary: "List caller's zero-operator X25519 sealed envelope metadata (manage:union)", security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }], responses: { "200": { description: "OK" } } },
        post: { summary: "Store a client-encrypted X25519 multi-recipient sealed envelope (rejects plaintext/DEK; manage:union)", security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }], responses: { "201": { description: "Stored" } } },
      },
      "/v1/access/envelopes/{id}": {
        get: { summary: "Fetch a sealed envelope ciphertext and caller wrapped DEK (owner/manage:union or x-ftdp-capability)", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "OK" }, "401": { description: "Unauthorized" } } },
      },
      "/v1/access/envelopes/{id}/grant": {
        post: { summary: "Grant a recipient wrapped DEK access to a sealed envelope (owner/operator; manage:union)", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }], responses: { "200": { description: "Granted" } } },
      },
      "/v1/access/envelopes/{id}/recipients/{recipientId}": {
        delete: { summary: "Revoke a recipient from a sealed envelope (owner/operator; manage:union)", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }, { name: "recipientId", in: "path", required: true, schema: { type: "string" } }], security: [{ AgentKeyBearer: [] }, { AgentKeyHeader: [] }, { ApiKeyAuth: [] }], responses: { "200": { description: "Revoked" } } },
      },
      "/v1/access/solana-grant/{unionId}/{buyerPubkey}": {
        get: { summary: "Derive companion Solana AccessGrant PDA, build grant/revoke ix plans, and optionally verify on-chain", parameters: [{ name: "unionId", in: "path", required: true, schema: { type: "string" } }, { name: "buyerPubkey", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "OK" } } },
      },
      "/v1/retargeting/config": {
        get: { summary: "Public Web3 Retargeting config (Ed25519 catalog pubkey, k>=20 threshold, zero cookies/pixels)", responses: { "200": { description: "OK" } } },
      },
      "/v1/retargeting/offers": {
        get: { summary: "List active Ed25519-signed zero-PII retargeting offers", parameters: [{ name: "unionId", in: "query", required: false, schema: { type: "string" } }, { name: "topic", in: "query", required: false, schema: { type: "string" } }, { name: "region", in: "query", required: false, schema: { type: "string" } }], responses: { "200": { description: "OK" } } },
        post: { summary: "Publish an Ed25519-signed zero-PII retargeting offer (DNS-verified domain if bound; manage:union)", security: [{ AgentKeyBearer: [] }, { ApiKeyAuth: [] }], responses: { "201": { description: "Created" }, "403": { description: "Forbidden / domain_not_verified" } } },
      },
      "/v1/retargeting/offers/{id}": {
        delete: { summary: "Revoke a retargeting offer (owner/operator; manage:union)", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], security: [{ AgentKeyBearer: [] }, { ApiKeyAuth: [] }], responses: { "200": { description: "Revoked" }, "403": { description: "Forbidden" } } },
      },
      "/v1/retargeting/offers/{id}/metrics": {
        get: { summary: "Fetch offer metrics (exact for owner/operator; k>=20 DP-noised for public)", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "OK" }, "404": { description: "Not found" } } },
      },
      "/v1/retargeting/cohorts": {
        get: { summary: "List k>=20 Discrete Gaussian zCDP rotating weekly retargeting cohorts (?unionId=&region=)", parameters: [{ name: "unionId", in: "query", required: false, schema: { type: "string" } }, { name: "region", in: "query", required: false, schema: { type: "string" } }], responses: { "200": { description: "OK" }, "429": { description: "Rate/budget limit exceeded" } } },
      },
      "/v1/retargeting/nullifiers": {
        post: { summary: "Record a blinded weekly frequency-cap or conversion nullifier (current+/-1 ISO week; operator, offer owner, or offer-scoped publisher grant required)", security: [{ AgentKeyBearer: [] }, { ApiKeyAuth: [] }], responses: { "200": { description: "Recorded" }, "401": { description: "Unauthorized" }, "403": { description: "Forbidden" }, "429": { description: "frequency_cap_exceeded, caller_nullifier_quota_exceeded, or capacity" } } },
      },
      "/v1/retargeting/follows": {
        post: { summary: "Create a 1-click blind domain follow subscription (zero email/cookie)", responses: { "201": { description: "Created (returns one-time revokeSecret)" } } },
      },
      "/v1/retargeting/follows/{id}": {
        delete: { summary: "Revoke a blind domain follow using timing-safe revokeSecret", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "Revoked" }, "403": { description: "Invalid revokeSecret" } } },
      },
      "/v1/retargeting/drops": {
        get: { summary: "Poll active blind merchant drops matching followHashes", parameters: [{ name: "followHashes", in: "query", required: true, schema: { type: "string" } }], responses: { "200": { description: "OK" } } },
        post: { summary: "Publish a blind merchant drop (DNS-verified domain required; k>=20 noised reach)", security: [{ AgentKeyBearer: [] }, { ApiKeyAuth: [] }], responses: { "201": { description: "Created" }, "403": { description: "domain_not_verified" } } },
      },
      "/v1/retargeting/lookalikes": {
        post: { summary: "Generate DP-noised k>=20 lookalike cohorts without storing raw seed hashes (manage:union)", security: [{ AgentKeyBearer: [] }, { ApiKeyAuth: [] }], responses: { "200": { description: "OK" }, "429": { description: "Budget/rate limited" } } },
      },
      "/v1/retargeting/suppressions": {
        get: { summary: "List blind post-purchase suppression hashes (auth + mandatory offerId/domain ownership required)", parameters: [{ name: "offerId", in: "query", required: false, schema: { type: "string" } }, { name: "domain", in: "query", required: false, schema: { type: "string" } }], security: [{ AgentKeyBearer: [] }, { ApiKeyAuth: [] }], responses: { "200": { description: "OK" }, "401": { description: "Unauthorized" }, "403": { description: "Forbidden" } } },
        post: { summary: "Publish blind post-purchase suppression hashes (offer/domain ownership required; manage:union)", security: [{ AgentKeyBearer: [] }, { ApiKeyAuth: [] }], responses: { "201": { description: "Created" }, "403": { description: "Forbidden" } } },
      },
      "/v1/retargeting/abandonments": {
        get: { summary: "List cross-merchant warm category abandonment pools (merchantCount >= 20, DP-noised)", parameters: [{ name: "category", in: "query", required: false, schema: { type: "string" } }], responses: { "200": { description: "OK" } } },
        post: { summary: "Record isolated zero-PII warm category abandonment count (merchant auth + write:signals required)", security: [{ AgentKeyBearer: [] }, { ApiKeyAuth: [] }], responses: { "201": { description: "Accepted" }, "401": { description: "Unauthorized" }, "429": { description: "Rate/daily cap reached" } } },
      },
      "/v1/retargeting/context-slot": {
        get: { summary: "Evaluate a zero-cookie first-party context-slot auction (k>=20 DP-noised heat score)", parameters: [{ name: "topic", in: "query", required: false, schema: { type: "string" } }, { name: "unionId", in: "query", required: false, schema: { type: "string" } }], responses: { "200": { description: "OK" } } },
      },
    },
  };
}
