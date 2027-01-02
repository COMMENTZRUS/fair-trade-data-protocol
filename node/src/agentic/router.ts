import crypto from "crypto";
import { FtdpStore } from "../store";
import { PiiEnvelopeCrypto } from "../piiCrypto";
import { AuthSession, walletsEqual } from "../auth";
import {
  AgentKeyScope,
  ALL_AGENT_SCOPES,
  appendLedger,
  authenticateAgentKey,
  ensureAgenticState,
  evaluateKyaReputation,
  getOrInitEpochNoiseSecret,
  hasAgentScope,
  issueScopedAgentKey,
  recordKyaEvent,
  resolveCanonicalUnionId,
  WebhookEventName,
} from "./agenticStore";
import {
  buildDailySnapshotScheduleSummary,
  runDailyEpochSnapshotAndSettle,
} from "./dailySnapshot";
import { buildAgentDiscoveryJson, buildLlmsTxt, buildOpenApiJson } from "./discovery";
import { buildMcpGetDescriptor, handleMcpPost } from "./mcp";
import { PublisherSybilLimiter, validateZeroPiiSignalPayload } from "./piiGuard";
import {
  buildLightNodeNetworkHealth,
  buildLightNodeWitnessBundle,
  buildPassportContributorStats,
  buildPublicEpochReceiptPayload,
  ingestPassportBatchSignals,
  ingestPassportSignal,
  recordLightNodeAttestation,
  submitVerifiedRisc0Receipt,
} from "./passport";
import { resolvePinnedImageId, RISC0_CLAIM_SPEC, RISC0_GROTH16_SELECTOR } from "./risc0Verifier";
import { getFtdpGroth16Keypair, proveAllUnionsEpochGroth16 } from "./groth16Prover";
import {
  buildSolanaAnchorDescriptor,
  computeVerifyingKeyDigest,
  publishSolanaEpochAnchor,
} from "./solanaAnchor";
import {
  buildPublicRevocationRootArtifact,
  getConsentRevocationSummary,
  ingestForceRevoke,
  isConsentRevoked,
  prepareForceRevokePayload,
} from "./forceRevoke";
import {
  createContextGrant,
  createVaultTraitProof,
  listContextGrants,
  listVaultTraitProofs,
  prepareContextGrantKillSwitch,
  readContextWithGrant,
  revokeContextGrant,
  verifyVaultTraitProof,
} from "./contextVault";
import {
  buildCompliancePluginTemplates,
  checkSendGateAsync,
  exportSmartContactListAsync,
  getComplianceDeploymentOverviewAsync,
  lookupCrossSiteOptInsAsync,
  proveComplianceEpoch,
  recordComplianceOptIn,
  recordComplianceRevocationAsync,
  simulateComplianceProof,
  SmartContactExportFormat,
  verifyComplianceEpochPublic,
  verifyComplianceWriteAuth,
  verifyConsentProofPublicAsync,
} from "./complianceProofs";
import {
  createBlindCampaign,
  dismissOfferBoxItem,
  listBlindCampaignsForDeployment,
  listOfferBoxForSubjectHashesAsync,
} from "./blindRelay";
import { emitSignedWebhookEvent } from "./webhooks";
import {
  buildDeletionCertificate,
  buildDomainConsentManifest,
  buildPostSslHeaders,
  getComplianceTiers,
  initRevocationChain,
  recordProcessorRevocationAck,
  upsertDomainConsentManifest,
  verifyRemoteOrInlineManifest,
} from "./postSsl";
import {
  COMPLIANCE_CREDIT_PACKS,
  COMPLIANCE_SAAS_PLANS,
  detectConfiguredRelayProvider,
  ENTERPRISE_CONTACT_EMAIL,
  FREE_LIFETIME_CONSENT_RECORDS,
  getCompliancePlanStatus,
  mintOrChallengeComplianceCreditPack,
  mintOrChallengeCompliancePlan,
  PAYG_MAX_MONTHLY_CONSENT_RECORDS,
  PAYG_PRICE_PER_RECORD_USD,
  resolveComplianceTreasuryRecipient,
} from "./complianceBilling";
import {
  confirmStripeCheckoutSession,
  confirmStripeCreditCheckoutSession,
  createStripeBillingPortalSession,
  createStripeCheckoutSession,
  createStripeCreditCheckoutSession,
  handleStripeWebhookEvent,
  isStripeConfigured,
  isStripeWebhookConfigured,
} from "./stripeBilling";
import {
  detectJurisdictionFromHeaders,
  getRegionalLegalTemplate,
  listAllRegionalLegalTemplates,
} from "./regionalConsentText";
import {
  authenticateLivingHistorySyncKey,
  deleteLivingHistorySession,
  getLivingHistorySyncKeyStatus,
  handleLivingHistoryChat,
  handleLocalLivingHistoryChat,
  issueLivingHistorySyncKey,
  listLivingHistorySessions,
  resolveLivingHistoryOwnerKey,
  saveLivingHistorySession,
} from "./livingHistory";
import {
  listActiveRetargetingOffers,
  listBlindDropsForFollowHashes,
  listBlindSuppressions,
  listKAnonymousRetargetingCohorts,
  listWarmCategoryPools,
  publishBlindMerchantDrop,
  publishBlindSuppressions,
  recordRetargetingNullifier,
  recordWarmCategoryAbandonment,
  revokeBlindDomainFollow,
  revokeRetargetingOffer,
  createBlindDomainFollow,
  createSignedRetargetingOffer,
  evaluateContextSlotAuction,
  generateLookalikeCohorts,
  getRetargetingCatalogPublicKey,
  getRetargetingOfferMetrics,
  isDomainOwnedByCaller,
  RETARGETING_COHORT_K_THRESHOLD,
} from "./retargeting";
import { evaluateEncryptedHeAuction } from "./heMatch";
import { buildUnionAudienceBrief, syncAudienceBriefsToWebhooks } from "./audienceBriefSync";
import {
  addPrivateUnionPixel,
  getPrivateUnionPixelsForCaller,
  importDecoupledPixelDataToPublicUnion,
  removePrivateUnionPixel,
} from "./pixelBridge";
import { analyzeSentimentBatchZeroPii } from "./sentiment";
import { verifyConsentReceipt } from "./receipts";
import { assertSafeExternalUrl, SafeFetchOptions } from "./ssrfGuard";
import {
  clearA2aRfd,
  createA2aRfd,
  runStewardAgentEpoch,
  sanitizeStewardForResponse,
  submitA2aRfdQuote,
  upsertStewardAgentConfig,
} from "./stewardAndA2a";
import {
  buildUnionContextPack,
  handleUnionChat,
  UnionChatRateLimiter,
  UnionChatTurn,
} from "./unionChat";
import {
  addCleanRoomDataset,
  CLEAN_ROOM_BLUEPRINTS,
  createCleanRoom,
  createCleanRoomInvite,
  createPrivateUnion,
  createPrivateUnionInvite,
  deleteCleanRoom,
  deleteCleanRoomDataset,
  deletePrivateUnion,
  extractCallerIdentities,
  getCleanRoomForCaller,
  getPrivateUnionForCaller,
  joinCleanRoomWithInvite,
  joinPrivateUnionWithInvite,
  listCleanRoomsForCaller,
  listPrivateUnionsForCaller,
  queryPrivateUnion,
  removeCleanRoomParticipant,
  runCleanRoomJob,
  sanitizeCleanRoomAuditForCaller,
  simulateCleanRoomJob,
  toggleCleanRoomStatus,
  updatePrivateUnionAllowlist,
} from "./enterpriseRooms";
import {
  checkAndConsumeCrossEpochBudget,
  handleX402UnionQuery,
  listX402Catalog,
  X402_COARSE_DAILY_EPOCH_SEC,
  X402PaymentVerifier,
} from "./x402";
import { normalizeRegionCohort } from "./privacyMath";
import {
  authenticateSubscriptionPass,
  awardPublicBounty,
  buildFreeUnionSample,
  buildSubscriptionFeedPayload,
  buildSubscriptionPlansForUnion,
  claimPublicBounty,
  createModelLineageManifest,
  createPublicBounty,
  executeComputeAlgorithm,
  formatSseFeedResponse,
  listComputeAlgorithms,
  listModelLineageManifests,
  listPublicBounties,
  listPublicGoodDatasets,
  listSubscriptionPassesForCaller,
  mintOrChallengeSubscriptionPass,
  publishComputeAlgorithm,
  publishPublicGoodDataset,
  queryPublicGoodDataset,
  removeComputeAlgorithm,
  revokeSubscriptionPass,
  verifyModelLineageManifestPublic,
} from "./marketplace";
import { listBuiltinWasmModules } from "./builtinWasmModules";
import { getWasmSandboxStatus } from "./wasmSandbox";
import { evaluatePsiBlindSet } from "./privateSetIntersection";
import { lockEpochEpsilon } from "./openPrivacyAlgos";
import {
  delegateCapabilityFromApi,
  getNodeCapabilityIssuer,
  getSealedEnvelopeForCaller,
  getTrustedCapabilityRootIssuers,
  grantEnvelopeRecipientFromApi,
  issueCapabilityFromApi,
  listCapabilitiesForCaller,
  listSealedEnvelopesForCaller,
  lookupSolanaAccessGrant,
  revokeCapabilityFromApi,
  revokeEnvelopeRecipientFromApi,
  storeSealedEnvelopeFromApi,
  verifyCapabilityFromApi,
} from "./accessControl";
import { CapabilityAction } from "@ftdp/sdk";
import { detectMeteringAnomalies } from "../metering";
import {
  authenticateWarehouseExport,
  buildWarehouseExportFile,
  buildWarehouseExportManifest,
  pushWarehouseExport,
} from "./warehouseExports";
import {
  createUnionStripeCheckout,
  getUnionStripeStatus,
  handleUnionStripeWebhookEvent,
} from "./stripeUnionBilling";
import {
  buildPilotAttributionSummary,
  recordPilotObservation,
} from "./pilotAttribution";
import {
  buildInstallMetricsSummary,
  recordDownloadClick,
  recordInstallPing,
} from "./installMetrics";
import {
  buildIntegrationsCatalog,
  buildShopifyInstallRedirect,
  buildZapierManifest,
  createWordPressPairCode,
  deleteDeploymentConnection,
  exchangeWordPressPairCode,
  handleHostedShopifyProxyOptIn,
  handleHostedShopifyWebhook,
  listDeploymentConnections,
  runHostedSendGateDispatch,
  runManagedProviderSync,
  upsertDeploymentConnection,
} from "./integrationsGateway";

export interface AgenticRouterContext {
  store: FtdpStore;
  piiCrypto: PiiEnvelopeCrypto;
  defraClient?: import("../defraClient").DefraClient;
  signingSecret: string;
  sybilLimiter: PublisherSybilLimiter;
  chatLimiter?: UnionChatRateLimiter;
  chatEnv?: NodeJS.ProcessEnv;
  paymentVerifier?: X402PaymentVerifier;
  outboundFetchOpts?: Pick<SafeFetchOptions, "lookupAll" | "fetchImpl" | "timeoutMs">;
  antiReconstructionStrict?: boolean;
}

export interface AgenticRequestInput {
  method: string;
  pathname: string;
  url: URL;
  headers: Record<string, string | string[] | undefined>;
  parseBody: () => unknown;
  rawBody?: string;
  baseHeaders: Record<string, string>;
  session: AuthSession | null;
  hasValidApiKey: boolean;
  apiKeyConfigured: boolean;
  nowSec: number;
  apiBaseUrl: string;
  clientIp: string;
}

export interface AgenticResponseOutput {
  status: number;
  headers: Record<string, string>;
  body: string;
}

const VALID_WEBHOOK_EVENTS = new Set<WebhookEventName>([
  "union.query_settled",
  "union.epoch_distributed",
  "union.audience_brief_updated",
  "rfd.cleared",
  "compliance.opt_in_recorded",
  "compliance.revoked",
  "compliance.blind_campaign_sent",
]);

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

const MAX_IPS_PER_ROUTE = 2000;
const ROUTE_PRUNE_INTERVAL_MS = 60_000;
const ipRouteWindows = new Map<string, Map<string, { count: number; resetAtMs: number }>>();
const ipRouteLastPrunedMs = new Map<string, number>();

function consumeIpRouteLimit(routeKey: string, clientIp: string, maxPerWindow: number, windowMs: number, nowSec: number): boolean {
  const nowMs = nowSec * 1000;
  let routeMap = ipRouteWindows.get(routeKey);
  if (!routeMap) {
    routeMap = new Map();
    ipRouteWindows.set(routeKey, routeMap);
  }
  const lastPruned = ipRouteLastPrunedMs.get(routeKey) || 0;
  if (nowMs - lastPruned >= ROUTE_PRUNE_INTERVAL_MS && routeMap.size > 0) {
    ipRouteLastPrunedMs.set(routeKey, nowMs);
    for (const [k, v] of routeMap.entries()) {
      if (nowMs >= v.resetAtMs) routeMap.delete(k);
    }
  }
  const ipKey = clientIp || "unknown";
  let entry = routeMap.get(ipKey);
  if (!entry || nowMs >= entry.resetAtMs) {
    if (!entry && routeMap.size >= MAX_IPS_PER_ROUTE) {
      // Evict oldest expired entries if prune interval hasn't elapsed yet; otherwise fail closed for this route only
      for (const [k, v] of routeMap.entries()) {
        if (nowMs >= v.resetAtMs) routeMap.delete(k);
      }
      if (routeMap.size >= MAX_IPS_PER_ROUTE) {
        // True LRU eviction: drop the least-recently-used IP entry instead of globally locking out all new callers
        const oldestKey = routeMap.keys().next().value;
        if (oldestKey !== undefined) routeMap.delete(oldestKey);
      }
    }
    entry = { count: 0, resetAtMs: nowMs + windowMs };
    routeMap.set(ipKey, entry);
  } else {
    // Refresh LRU order on active hit
    routeMap.delete(ipKey);
    routeMap.set(ipKey, entry);
  }
  if (entry.count >= maxPerWindow) return false;
  entry.count += 1;
  return true;
}

function parsePlainObjectBody(parseBody: () => unknown): { ok: true; body: Record<string, unknown> } | { ok: false; error: string } {
  const raw = parseBody();
  if (raw === undefined || raw === null) return { ok: true, body: {} };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Request body must be a JSON object." };
  }
  return { ok: true, body: raw as Record<string, unknown> };
}

export async function tryHandleAgenticRoute(
  ctx: AgenticRouterContext,
  req: AgenticRequestInput
): Promise<AgenticResponseOutput | null> {
  const { store, piiCrypto, signingSecret, sybilLimiter } = ctx;
  const {
    method,
    pathname,
    url,
    headers,
    parseBody,
    rawBody,
    baseHeaders,
    session,
    hasValidApiKey,
    apiKeyConfigured,
    nowSec,
    apiBaseUrl,
    clientIp,
  } = req;

  const jsonReply = (status: number, payload: unknown, extraHeaders?: Record<string, string>): AgenticResponseOutput => ({
    status,
    headers: { ...baseHeaders, ...(extraHeaders || {}) },
    body: JSON.stringify(payload),
  });

  const agentKey = authenticateAgentKey(store, headers, nowSec);
  const operatorSubjects = new Set(
    (process.env.FTDP_OPERATOR_SUBJECTS || "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
  const isAllowlistedOperatorSession = Boolean(
    session && operatorSubjects.has(session.subject.toLowerCase())
  );
  // Federated read-only replica enforcement (H-12)
  const isReplicaMode = (process.env.FTDP_FEDERATED_MODE || "").trim().toLowerCase() === "replica";
  // Allow free dry-run algorithm previews even on read-only replicas
  const allowReplicaDryRun = (() => {
    if (!isReplicaMode || method !== "POST" || !/^\/v1\/compute\/algorithms\/[^/]+\/run$/.test(pathname)) {
      return false;
    }
    try {
      return Boolean((parseBody() as { dryRun?: boolean } | null)?.dryRun);
    } catch {
      return false;
    }
  })();
  const isAllowedReplicaPost =
    method === "POST" &&
    (pathname === "/v1/living-history/local-chat" ||
      pathname === "/v1/living-history/chat" ||
      pathname === "/v1/clean-rooms/simulate" ||
      pathname === "/v1/compliance/simulate" ||
      allowReplicaDryRun);
  const isMutatingReplicaGet =
    isReplicaMode &&
    method === "GET" &&
    (/^\/v1\/x402\/(?:unions|data-unions)\/[^/]+\/(?:query|sample)$/.test(pathname) ||
      /^\/v1\/subscriptions\/passes\/[^/]+\/feed$/.test(pathname) ||
      /^\/v1\/unions\/[^/]+\/context-pack$/.test(pathname) ||
      /^\/v1\/public-goods\/datasets\/[^/]+\/query$/.test(pathname) ||
      /^\/v1\/exports\/unions\/[^/]+\/data\.(?:ndjson|csv)$/.test(pathname) ||
      pathname === "/v1/retargeting/cohorts");
  if (
    isMutatingReplicaGet ||
    (isReplicaMode &&
      method !== "GET" &&
      method !== "HEAD" &&
      method !== "OPTIONS" &&
      !isAllowedReplicaPost)
  ) {
    return jsonReply(403, {
      error: "replica_read_only",
      message: "This federated replica node is read-only.",
    });
  }

  // Strict Node Operator privilege: NEVER satisfied by arbitrary signed-in Privy/wallet sessions OR scoped agent keys!
  // Fail closed when NODE_ENV=production unless FTDP_ALLOW_UNAUTHENTICATED_DEV=true.
  const isNodeOperator = Boolean(hasValidApiKey || isAllowlistedOperatorSession);
  const isProductionEnv =
    process.env.NODE_ENV === "production" ||
    Boolean(process.env.RAILWAY_ENVIRONMENT) ||
    process.env.FTDP_REQUIRE_AUTH === "true";
  const allowUnauthDev =
    !isProductionEnv &&
    (!apiKeyConfigured || process.env.FTDP_ALLOW_UNAUTHENTICATED_DEV === "true");
  const requireNodeOperator = () =>
    apiKeyConfigured ? isNodeOperator : allowUnauthDev;
  const operatorDenied = (message = "Forbidden: node operator privileges required") =>
    session || agentKey
      ? jsonReply(403, { error: message })
      : jsonReply(401, { error: "Unauthorized" });

  // Anti-spoofing actor identity: NEVER trust unauthenticated x-ftdp-actor-id for KYA or x402 discounts
  const rawActorHeader =
    typeof headers["x-ftdp-actor-id"] === "string" && headers["x-ftdp-actor-id"].trim()
      ? headers["x-ftdp-actor-id"].trim().slice(0, 96)
      : "";
  const anonIpHash = crypto
    .createHash("sha256")
    .update(`ftdp:anon-actor:${clientIp || "unknown"}`, "utf8")
    .digest("hex")
    .slice(0, 16);
  const actorId =
    agentKey?.tenantId ||
    session?.privyUserId ||
    session?.verifiedWallet ||
    (hasValidApiKey && rawActorHeader ? rawActorHeader : hasValidApiKey ? "operator" : `anon:${anonIpHash}`);

  // ==================== 1. MACHINE-READABLE AGENT DISCOVERY ====================
  if (method === "GET" && pathname === "/.well-known/agent.json") {
    return jsonReply(200, buildAgentDiscoveryJson(store, apiBaseUrl), {
      "Cache-Control": "public, max-age=120",
    });
  }
  if (method === "GET" && pathname === "/llms.txt") {
    return {
      status: 200,
      headers: {
        ...baseHeaders,
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "public, max-age=120",
      },
      body: buildLlmsTxt(store, apiBaseUrl),
    };
  }
  if (method === "GET" && pathname === "/openapi.json") {
    return jsonReply(200, buildOpenApiJson(apiBaseUrl), {
      "Cache-Control": "public, max-age=300",
    });
  }

  // ==================== 2. HTTP 402 (x402) PAY-PER-QUERY DATA UNIONS ====================
  if (method === "GET" && (pathname === "/v1/x402/unions" || pathname === "/v1/x402/data-unions")) {
    return jsonReply(200, { data: listX402Catalog(store, nowSec) });
  }
  const x402SampleMatch = pathname.match(/^\/v1\/x402\/(?:unions|data-unions)\/([^/]+)\/sample$/);
  if (x402SampleMatch && method === "GET") {
    if (!consumeIpRouteLimit("x402_sample", clientIp, 60, 60_000, nowSec)) {
      return jsonReply(429, { error: "rate_limited", message: "Too many free sample requests; retry shortly." });
    }
    const unionId = safeDecode(x402SampleMatch[1]);
    const topicFilter = url.searchParams.get("topic") || undefined;
    const regionFilter = url.searchParams.get("region") || undefined;
    const res = buildFreeUnionSample({
      store,
      unionId,
      topicFilter,
      regionFilter,
      buyerKey: agentKey?.tenantId || session?.privyUserId || session?.verifiedWallet || `ip:${anonIpHash}`,
      nowSec,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, res.sample, { "Cache-Control": "public, max-age=30" });
  }

  const x402QueryMatch = pathname.match(/^\/v1\/x402\/(?:unions|data-unions)\/([^/]+)\/query$/);
  if (x402QueryMatch && method === "GET") {
    if (!consumeIpRouteLimit("x402_query", clientIp, 120, 60_000, nowSec)) {
      return jsonReply(429, { error: "rate_limit_exceeded", message: "Too many x402 query requests from this IP" });
    }
    const unionId = safeDecode(x402QueryMatch[1]);
    if (agentKey && !hasAgentScope(agentKey, "query:union")) {
      return jsonReply(403, { error: "Forbidden: agent key lacks query:union scope" });
    }
    const result = await handleX402UnionQuery({
      store,
      unionId,
      topicFilter: url.searchParams.get("topic") || undefined,
      regionFilter: url.searchParams.get("region") || undefined,
      headers,
      queryProof: url.searchParams.get("paymentProof"),
      agentKey,
      actorId,
      nowSec,
      signingSecret,
      piiCrypto,
      paymentVerifier: ctx.paymentVerifier,
      webhookFetchOpts: ctx.outboundFetchOpts,
      antiReconstructionStrict: ctx.antiReconstructionStrict,
    });
    return jsonReply(result.status, result.body, result.extraHeaders);
  }

  // ==================== 3. HOSTED REMOTE MCP SERVER (/mcp) & SCOPED AGENT KEYS ====================
  if (pathname === "/mcp" && method === "GET") {
    return jsonReply(200, buildMcpGetDescriptor(apiBaseUrl));
  }
  if (pathname === "/mcp" && method === "POST") {
    const result = await handleMcpPost({
      store,
      piiCrypto,
      headers,
      body: parseBody(),
      nowSec,
      signingSecret,
      paymentVerifier: ctx.paymentVerifier,
      webhookFetchOpts: ctx.outboundFetchOpts,
      antiReconstructionStrict: ctx.antiReconstructionStrict,
    });
    return jsonReply(result.status, result.body);
  }

  if (pathname === "/v1/agents/key/whoami" && method === "GET") {
    if (!agentKey) return jsonReply(401, { error: "Valid scoped agent key (ftdp_agt_...) required" });
    return jsonReply(200, {
      id: agentKey.id,
      name: agentKey.name,
      keyPrefix: agentKey.keyPrefix,
      scopes: agentKey.scopes,
      tenantId: agentKey.tenantId,
      dailySpendCeilingUsdc: agentKey.dailySpendCeilingUsdc,
      dailyQueryCeiling: agentKey.dailyQueryCeiling,
    });
  }

  if (pathname === "/v1/agents/keys" && method === "GET") {
    const ag = ensureAgenticState(store);
    if (requireNodeOperator()) {
      const list = Object.values(ag.agentKeys).map(({ keyHash: _h, ...meta }) => meta);
      return jsonReply(200, { data: list });
    }
    if (session) {
      const ownerNorm = session.subject.toLowerCase();
      const list = Object.values(ag.agentKeys)
        .filter((k) => k.ownerAddress.toLowerCase() === ownerNorm)
        .map(({ keyHash: _h, ...meta }) => meta);
      return jsonReply(200, { data: list });
    }
    return jsonReply(401, { error: "Unauthorized" });
  }

  if (pathname === "/v1/agents/keys" && method === "POST") {
    const operatorCanMint = requireNodeOperator();
    if (!operatorCanMint && !session) return jsonReply(401, { error: "Unauthorized" });
    const body = parseBody() as Record<string, unknown>;
    const rawScopes = Array.isArray(body.scopes) ? body.scopes : ["read:catalog", "query:union"];
    const validScopes = rawScopes.filter(
      (s): s is AgentKeyScope => typeof s === "string" && (ALL_AGENT_SCOPES as readonly string[]).includes(s)
    );
    if (validScopes.length === 0) {
      return jsonReply(400, { error: "At least one valid scope is required", allowedScopes: ALL_AGENT_SCOPES });
    }
    if (!operatorCanMint) {
      // Non-operator sessions cannot mint privileged operator/steward scopes
      const forbidden = validScopes.filter((s) => s === "manage:union" || s === "write:pricing");
      if (forbidden.length > 0) {
        return jsonReply(403, {
          error: `Forbidden: scopes [${forbidden.join(", ")}] require node operator privileges`,
        });
      }
    }
    const resolvedTenantId = operatorCanMint
      ? typeof body.tenantId === "string" && body.tenantId.trim()
        ? body.tenantId.trim()
        : session?.subject || ""
      : session!.subject;
    if (!resolvedTenantId) {
      return jsonReply(400, { error: "Explicit non-empty tenantId is required when operator mints an agent key." });
    }
    const resolvedOwner = operatorCanMint ? session?.subject || "operator" : session!.subject;

    const { rawKey, record } = issueScopedAgentKey(store, {
      name: typeof body.name === "string" ? body.name : "Autonomous Agent Key",
      scopes: validScopes,
      tenantId: resolvedTenantId,
      ownerAddress: resolvedOwner,
      dailySpendCeilingUsdc: typeof body.dailySpendCeilingUsdc === "number" ? body.dailySpendCeilingUsdc : undefined,
      dailyQueryCeiling: typeof body.dailyQueryCeiling === "number" ? body.dailyQueryCeiling : undefined,
      nowSec,
    });
    const { keyHash: _h, ...meta } = record;
    return jsonReply(201, {
      key: rawKey,
      warning: "Store this key securely now — only its SHA-256 hash is persisted at rest.",
      data: meta,
    });
  }

  const revokeKeyMatch = pathname.match(/^\/v1\/agents\/keys\/([^/]+)$/);
  if (revokeKeyMatch && method === "DELETE") {
    const operatorCanRevoke = requireNodeOperator();
    if (!operatorCanRevoke && !session) return jsonReply(401, { error: "Unauthorized" });
    const keyId = safeDecode(revokeKeyMatch[1]);
    const ag = ensureAgenticState(store);
    const rec = Object.hasOwn(ag.agentKeys, keyId) ? ag.agentKeys[keyId] : undefined;
    if (!rec) return jsonReply(404, { error: "Agent key not found" });
    if (!operatorCanRevoke && rec.ownerAddress.toLowerCase() !== session!.subject.toLowerCase()) {
      return jsonReply(403, { error: "Forbidden: you can only revoke your own agent keys" });
    }
    rec.revokedAt = nowSec;
    store.persist();
    return jsonReply(200, { revoked: true, id: keyId, revokedAt: nowSec });
  }

  // ==================== 4. ZERO-PII SIGNAL INGESTION BRIDGE ====================
  const signalMatch = pathname.match(/^\/v1\/unions\/([^/]+)\/signals$/);
  if (signalMatch && method === "POST") {
    const unionId = resolveCanonicalUnionId(safeDecode(signalMatch[1]));
    const ag = ensureAgenticState(store);
    const profile = Object.hasOwn(ag.unionCatalog, unionId) ? ag.unionCatalog[unionId] : undefined;
    if (!profile) return jsonReply(404, { error: "Data Union not found", unionId });

    const parsedBody = parsePlainObjectBody(parseBody);
    if (!parsedBody.ok) return jsonReply(400, { error: parsedBody.error });
    const rawWriteToken =
      typeof headers["x-ftdp-write-token"] === "string" ? headers["x-ftdp-write-token"].trim() : "";
    const claimedDepId =
      typeof parsedBody.body.deploymentId === "string" ? parsedBody.body.deploymentId.trim() : "";
    const verifiedWriteDepId =
      claimedDepId && rawWriteToken && store.verifyDeploymentWriteToken(claimedDepId, rawWriteToken)
        ? claimedDepId
        : "";

    if (agentKey && !hasAgentScope(agentKey, "write:signals")) {
      return jsonReply(403, { error: "Forbidden: agent key lacks write:signals scope" });
    }
    const isAuthenticatedSignalCaller = Boolean(
      isNodeOperator || agentKey || session || verifiedWriteDepId || allowUnauthDev
    );
    if (!isAuthenticatedSignalCaller) {
      return jsonReply(401, {
        error: "Unauthorized: operator key, write:signals agent key, Bearer JWT, or valid x-ftdp-write-token required",
      });
    }

    const validation = validateZeroPiiSignalPayload(parsedBody.body, unionId);
    if (!validation.ok) {
      if (validation.code === "pii_forbidden") {
        recordKyaEvent(store, actorId, { policyViolations: 1 }, nowSec);
        store.persist();
      }
      return jsonReply(400, {
        error: validation.code,
        message: validation.error,
        ...(validation.field ? { field: validation.field } : {}),
      });
    }

    const sig = validation.signal;
    // Derive publisherId strictly from authenticated identity (never untrusted body) so attackers cannot spoof or poison victims' KYA
    const trustedPublisherId = verifiedWriteDepId
      ? verifiedWriteDepId
      : isNodeOperator || allowUnauthDev
      ? sig.publisherId
      : agentKey
      ? agentKey.tenantId
      : session!.subject;
    sig.publisherId = trustedPublisherId;

    const cap = sybilLimiter.consume(unionId, trustedPublisherId, nowSec * 1000);
    if (!cap.allowed) {
      recordKyaEvent(store, trustedPublisherId, { rateLimitHits: 1 }, nowSec);
      store.persist();
      return jsonReply(429, {
        error: "sybil_rate_cap_exceeded",
        message: `Publisher "${trustedPublisherId}" exceeded Sybil signal rate cap for union "${unionId}"`,
        resetAt: new Date(cap.resetAtMs).toISOString(),
      });
    }

    const signalId = `sig_${crypto.randomBytes(8).toString("hex")}`;
    if (!Object.hasOwn(ag.signals, unionId)) ag.signals[unionId] = [];
    ag.signals[unionId].push({ ...sig, signalId, receivedAt: nowSec });
    if (ag.signals[unionId].length > 5000) {
      ag.signals[unionId] = ag.signals[unionId].slice(-5000);
    }

    if (!Object.hasOwn(ag.publisherSignalCounts, unionId)) ag.publisherSignalCounts[unionId] = {};
    const pubCounts = ag.publisherSignalCounts[unionId];
    pubCounts[trustedPublisherId] =
      (Object.hasOwn(pubCounts, trustedPublisherId) ? pubCounts[trustedPublisherId] : 0) + (sig.weight || 1);

    profile.stats.signalCount += sig.weight || 1;
    profile.stats.lastSignalAt = nowSec;
    store.persist();

    return jsonReply(201, {
      accepted: true,
      signalId,
      unionId,
      publisherId: trustedPublisherId,
      piiFields: 0,
      remainingInWindow: cap.remaining,
    });
  }

  // ==================== 4A. OPT-IN FAIR TRADE PASSPORT EXTENSION ====================
  if (method === "POST" && pathname === "/v1/passport/signals") {
    if (!consumeIpRouteLimit("passport_signals", clientIp, 60, 600_000, nowSec)) {
      return jsonReply(429, { error: "rate_limit_exceeded", message: "Too many passport signal requests from this IP" });
    }
    const result = ingestPassportSignal({
      store,
      sybilLimiter,
      rawBody: parseBody(),
      nowSec,
      clientIp,
    });
    return jsonReply(result.status, result.payload);
  }

  if (method === "POST" && pathname === "/v1/passport/batch-signals") {
    if (!consumeIpRouteLimit("passport_batch", clientIp, 20, 600_000, nowSec)) {
      return jsonReply(429, { error: "rate_limit_exceeded", message: "Too many batch-signal requests from this IP" });
    }
    const result = ingestPassportBatchSignals({
      store,
      sybilLimiter,
      rawBody: parseBody(),
      nowSec,
      clientIp,
    });
    return jsonReply(result.status, result.payload);
  }

  if (method === "GET" && pathname === "/v1/passport/stats") {
    const wallet = (url.searchParams.get("wallet") || "").trim();
    if (!wallet || wallet.length < 20 || wallet.length > 64) {
      return jsonReply(400, { error: "Valid ?wallet=<solanaOrEvmWallet> query parameter is required" });
    }
    const fullStats = buildPassportContributorStats(store, wallet);
    const sessionWallet = typeof session?.verifiedWallet === "string" ? session.verifiedWallet.trim() : "";
    const isAuthorizedOwner = Boolean(
      isNodeOperator || (sessionWallet && walletsEqual(sessionWallet, wallet))
    );
    const responsePayload = isAuthorizedOwner
      ? fullStats
      : {
          ...fullStats,
          topTopics: [],
          lastSignalAt: null,
          detailsRedacted: true,
        };
    return jsonReply(200, responsePayload, {
      "Cache-Control": "no-store",
    });
  }

  if (method === "GET" && pathname === "/v1/passport/witness-bundle") {
    return jsonReply(200, buildLightNodeWitnessBundle(store, nowSec), {
      "Cache-Control": "public, max-age=30, s-maxage=30, stale-while-revalidate=60",
    });
  }

  if (method === "POST" && pathname === "/v1/passport/attest") {
    if (!consumeIpRouteLimit("passport_attest", clientIp, 12, 600_000, nowSec)) {
      return jsonReply(429, { error: "rate_limit_exceeded", message: "Too many Light Node attestations from this IP" });
    }
    const result = recordLightNodeAttestation({
      store,
      rawBody: parseBody(),
      nowSec,
    });
    return jsonReply(result.status, result.payload);
  }

  if (method === "GET" && (pathname === "/v1/passport/network" || pathname === "/v1/passport/network-health")) {
    return jsonReply(
      200,
      {
        ...buildLightNodeNetworkHealth(store, nowSec),
        dailySnapshotSchedule: buildDailySnapshotScheduleSummary(store, nowSec),
      },
      { "Cache-Control": "public, max-age=30" }
    );
  }

  // Zero-ID, client-deduplicated (Brave P3A-style) human install & download metrics
  if (method === "POST" && pathname === "/v1/passport/install-ping") {
    if (!consumeIpRouteLimit("install_ping", clientIp, 6, 60_000, nowSec)) {
      return jsonReply(429, { error: "rate_limit_exceeded", message: "Too many install pings from this IP" });
    }
    const ua = typeof headers["user-agent"] === "string" ? headers["user-agent"] : undefined;
    const result = recordInstallPing({ store, rawBody: parseBody(), userAgent: ua, nowSec });
    return jsonReply(result.status, result.payload);
  }

  if (method === "POST" && pathname === "/v1/metrics/install-intent") {
    if (!consumeIpRouteLimit("install_intent", clientIp, 20, 60_000, nowSec)) {
      return jsonReply(429, { error: "rate_limit_exceeded", message: "Too many download-click pings from this IP" });
    }
    const ua = typeof headers["user-agent"] === "string" ? headers["user-agent"] : undefined;
    const result = recordDownloadClick({ store, rawBody: parseBody(), userAgent: ua, nowSec });
    return jsonReply(result.status, result.payload);
  }

  if (method === "GET" && (pathname === "/v1/passport/install-metrics" || pathname === "/v1/metrics/installs")) {
    return jsonReply(200, buildInstallMetricsSummary(store, nowSec), {
      "Cache-Control": "public, max-age=30",
    });
  }

  // ==================== 4A-DAILY. DAILY 03:00 AM ET SNAPSHOTS & PROPORTIONAL SHARES ====================
  if (method === "GET" && pathname === "/v1/epochs/daily") {
    const ag = ensureAgenticState(store);
    const limit = Math.min(60, Math.max(1, Number(url.searchParams.get("limit") || "14")));
    return jsonReply(
      200,
      {
        schedule: buildDailySnapshotScheduleSummary(store, nowSec),
        snapshots: (ag.dailyEpochSnapshots || []).slice(0, limit),
      },
      { "Cache-Control": "public, max-age=30" }
    );
  }

  if (method === "POST" && pathname === "/v1/epochs/daily/run") {
    if (!requireNodeOperator()) {
      return operatorDenied("Forbidden: operator auth required to run daily epoch snapshot");
    }
    const body = (parseBody() || {}) as { force?: boolean };
    const snapshot = await runDailyEpochSnapshotAndSettle({
      store,
      nowSec,
      trigger: "manual",
      force: body.force !== false,
      fetchImpl: ctx.outboundFetchOpts?.fetchImpl,
    });
    return jsonReply(200, {
      ok: true,
      schedule: buildDailySnapshotScheduleSummary(store, nowSec),
      snapshot,
    });
  }

  // ==================== 4A-ZK. HYBRID RAILWAY RISC ZERO + BLS12-381 GROTH16 ====================
  if (method === "GET" && pathname === "/v1/zk/config") {
    const kp = getFtdpGroth16Keypair();
    return jsonReply(
      200,
      {
        zkEngine: "RISC Zero zkVM + Railway BLS12-381 Groth16 (Hybrid)",
        proverMode: "railway-hybrid-self-hosted",
        srsMode: kp.srsMode,
        soundness: kp.soundness,
        boundlessRequired: false,
        claimSpec: RISC0_CLAIM_SPEC,
        groth16Selector: RISC0_GROTH16_SELECTOR,
        pairingCurve: "BLS12-381",
        groth16CircuitId: kp.circuitId,
        groth16ProofBytes: 196,
        groth16VkDigest: computeVerifyingKeyDigest(kp.vk),
        groth16VerifyingKey: kp.vk,
        pinnedImageId: resolvePinnedImageId(),
        solanaAnchor: buildSolanaAnchorDescriptor(store),
        bonsaiConfigured: Boolean(process.env.BONSAI_API_KEY && process.env.BONSAI_API_URL),
        guestCrate: "zk/risc0-union-prover/methods/guest",
      },
      { "Cache-Control": "public, max-age=120" }
    );
  }

  if (method === "POST" && pathname === "/v1/zk/anchor-solana") {
    if (!requireNodeOperator()) return operatorDenied("Forbidden: operator auth required to anchor ZK epoch on Solana");
    const bundle = buildLightNodeWitnessBundle(store, nowSec);
    const revSummary = getConsentRevocationSummary(store);
    const body = (parseBody() || {}) as { upgradeMissingArweave?: boolean; force?: boolean };
    const epochReceiptPayload = buildPublicEpochReceiptPayload(bundle, revSummary);
    const revocationRootPayload = buildPublicRevocationRootArtifact(store, bundle.networkDigest, nowSec);
    const res = await publishSolanaEpochAnchor({
      store,
      networkDigest: bundle.networkDigest,
      pinnedImageId: bundle.pinnedImageId,
      groth16VkDigest: bundle.groth16VkDigest,
      unionCount: bundle.unionCount,
      nowSec,
      epochReceiptPayload,
      revocationRootPayload,
      consentRevocationRoot: revSummary.consentRevocationRoot,
      revokedCount: revSummary.revokedCount,
      upgradeMissingArweave: Boolean(body.upgradeMissingArweave),
      force: Boolean(body.force),
      fetchImpl: ctx.outboundFetchOpts?.fetchImpl,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, { ok: true, skipped: Boolean(res.skipped), anchor: res.anchor });
  }

  if (method === "GET" && pathname === "/v1/zk/receipts") {
    const bundle = buildLightNodeWitnessBundle(store, nowSec);
    const revSummary = getConsentRevocationSummary(store);
    const latestAnchor = bundle.solanaAnchor.latestEpochAnchor;
    return jsonReply(
      200,
      {
        bundleVersion: bundle.bundleVersion,
        proverMode: bundle.proverMode,
        srsMode: bundle.srsMode,
        soundness: bundle.soundness,
        proofModel: bundle.proofModel,
        pinnedImageId: bundle.pinnedImageId,
        groth16VkDigest: bundle.groth16VkDigest,
        networkDigest: bundle.networkDigest,
        consentRevocationRoot: revSummary.consentRevocationRoot,
        revokedCount: revSummary.revokedCount,
        arweaveTxId: latestAnchor?.arweaveTxId || null,
        arweaveUrl: latestAnchor?.arweaveUrl || null,
        revocationArweaveTxId: latestAnchor?.revocationArweaveTxId || null,
        revocationArweaveUrl: latestAnchor?.revocationArweaveUrl || null,
        solanaAnchor: bundle.solanaAnchor,
        dailySnapshotSchedule: buildDailySnapshotScheduleSummary(store, nowSec),
        unionCount: bundle.unionCount,
        receipts: bundle.unions.map((u) => ({
          unionId: u.unionId,
          name: u.name,
          consentRoot: u.consentRoot,
          schemaHash: u.schemaHash,
          signalCount: u.signalCount,
          piiFields: 0,
          epochUpToDate: u.epochUpToDate,
          zkClaim: u.zkClaim,
          arweaveTxId: latestAnchor?.arweaveTxId || null,
          arweaveUrl: latestAnchor?.arweaveUrl || null,
          solanaExplorerUrl: latestAnchor?.explorerUrl || null,
        })),
      },
      { "Cache-Control": "public, max-age=30" }
    );
  }

  if (method === "POST" && pathname === "/v1/zk/prove-now") {
    if (!requireNodeOperator()) return operatorDenied("Forbidden: operator auth required to trigger ZK epoch proving");
    const body = (parseBody() || {}) as { force?: boolean };
    const summary = proveAllUnionsEpochGroth16({ store, nowSec, force: Boolean(body.force) });
    return jsonReply(200, {
      ok: true,
      proverMode: "railway-hybrid-self-hosted",
      boundlessRequired: false,
      ...summary,
    });
  }

  if (method === "POST" && pathname === "/v1/zk/receipts") {
    if (!requireNodeOperator()) return operatorDenied("Forbidden: operator auth required to publish ZK receipts");
    const res = submitVerifiedRisc0Receipt({
      store,
      rawBody: parseBody(),
      nowSec,
      starkWorkerSecret: (process.env.FTDP_ZK_WORKER_SECRET || "").trim() || undefined,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error, ...(res.code ? { code: res.code } : {}) });
    return jsonReply(201, { accepted: true, receipt: res.receipt });
  }

  const zkReceiptMatch = pathname.match(/^\/v1\/zk\/receipts\/([^/]+)$/);
  if (zkReceiptMatch && method === "GET") {
    const unionId = safeDecode(zkReceiptMatch[1]);
    const bundle = buildLightNodeWitnessBundle(store, nowSec);
    const match = bundle.unions.find((u) => u.unionId === unionId);
    if (!match) return jsonReply(404, { error: "Data Union not found", unionId });
    const ag = ensureAgenticState(store);
    const stored =
      ag.zkReceipts && Object.hasOwn(ag.zkReceipts, unionId) ? ag.zkReceipts[unionId] : undefined;
    const kp = getFtdpGroth16Keypair();
    return jsonReply(200, {
      unionId: match.unionId,
      name: match.name,
      consentRoot: match.consentRoot,
      schemaHash: match.schemaHash,
      piiFields: 0,
      proverMode: "railway-hybrid-self-hosted",
      soundness: kp.soundness,
      boundlessRequired: false,
      arweaveTxId: bundle.arweaveTxId,
      arweaveUrl: bundle.arweaveUrl,
      solanaExplorerUrl: bundle.solanaAnchor.latestEpochAnchor?.explorerUrl || null,
      consentRevocationRoot: bundle.consentRevocationRoot,
      revokedCount: bundle.revokedCount,
      zkClaim: match.zkClaim,
      ...(stored?.groth16Proof
        ? {
            groth16Proof: stored.groth16Proof,
            groth16PublicInputs: stored.groth16PublicInputs,
            verifyingKey: kp.vk,
          }
        : {}),
    });
  }

  // ==================== 4A-REV. PERMISSIONLESS SOLANA CONSENT FORCE-REVOKE ESCAPE HATCH ====================
  if (method === "POST" && pathname === "/v1/consent/force-revoke/prepare") {
    if (!consumeIpRouteLimit("force_revoke_prepare", clientIp, 30, 600_000, nowSec)) {
      return jsonReply(429, { error: "rate_limit_exceeded", message: "Too many prepare requests from this IP" });
    }
    const body = (parseBody() || {}) as {
      unionId?: string;
      userSolanaPubkey?: string;
      consentHash?: string;
    };
    const res = prepareForceRevokePayload({
      unionId: body.unionId,
      userSolanaPubkey: String(body.userSolanaPubkey || ""),
      consentHash: body.consentHash,
      nowSec,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, res);
  }

  if (method === "POST" && pathname === "/v1/consent/force-revoke/ingest") {
    if (!consumeIpRouteLimit("force_revoke_ingest", clientIp, 20, 600_000, nowSec)) {
      return jsonReply(429, { error: "rate_limit_exceeded", message: "Too many revocation ingest requests from this IP" });
    }
    const body = (parseBody() || {}) as {
      memoPayload?: unknown;
      txSignature?: string;
    };
    const res = await ingestForceRevoke({
      store,
      memoPayload: body.memoPayload,
      txSignature: body.txSignature,
      source: "api",
      nowSec,
      fetchImpl: ctx.outboundFetchOpts?.fetchImpl,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error, ...(res.code ? { code: res.code } : {}) });
    return jsonReply(201, {
      accepted: true,
      revocation: res.revocation,
      consentRevocationRoot: res.consentRevocationRoot,
      revokedCount: res.revokedCount,
    });
  }

  if (method === "GET" && pathname === "/v1/consent/revocations") {
    const revSummary = getConsentRevocationSummary(store);
    const ag = ensureAgenticState(store);
    const limit = Math.min(500, Math.max(1, Number(url.searchParams.get("limit") || "100")));
    const offset = Math.max(0, Math.floor(Number(url.searchParams.get("offset") || "0")));
    const page = revSummary.revocations.slice(offset, offset + limit);
    return jsonReply(200, {
      piiFields: 0,
      consentRevocationRoot: revSummary.consentRevocationRoot,
      revokedCount: revSummary.revokedCount,
      limit,
      offset,
      arweaveTxId: ag.solanaEpochAnchor?.revocationArweaveTxId || ag.solanaEpochAnchor?.arweaveTxId || null,
      arweaveUrl: ag.solanaEpochAnchor?.revocationArweaveUrl || ag.solanaEpochAnchor?.arweaveUrl || null,
      revocations: page.map((r) => ({
        id: r.id,
        unionId: r.unionId,
        userPubkeyHash: r.userPubkeyHash,
        consentHash: r.consentHash,
        timestampIso: r.timestampIso,
        source: r.source,
        txSignature: r.txSignature || null,
        ingestedAt: r.ingestedAt,
      })),
    });
  }

  // ==================== 4A-LH. LIVING HISTORY APP (ENCRYPTED PERSONAL SESSION VAULT & AI CHAT) ====================
  if (pathname.startsWith("/v1/living-history/")) {
    const syncKeyHeader =
      typeof headers["x-living-history-key"] === "string" ? headers["x-living-history-key"].trim() : undefined;
    const jwtOwner = resolveLivingHistoryOwnerKey(session);
    const syncOwner = !jwtOwner && syncKeyHeader ? authenticateLivingHistorySyncKey(store, syncKeyHeader, nowSec) : null;
    // Sync keys (`x-living-history-key`) are strictly write-only for session uploads (never grant read/chat/grants/proofs)
    const uploadOwnerKey = jwtOwner || syncOwner;

    if (pathname === "/v1/living-history/sync-key" && method === "GET") {
      if (!jwtOwner) return jsonReply(401, { error: "Sign in to your FTDP account to manage your Living History Sync Key" });
      return jsonReply(200, getLivingHistorySyncKeyStatus(store, jwtOwner), { "Cache-Control": "no-store" });
    }

    if (pathname === "/v1/living-history/sync-key" && method === "POST") {
      if (!jwtOwner) return jsonReply(401, { error: "Sign in to your FTDP account to generate a Living History Sync Key" });
      const minted = issueLivingHistorySyncKey(store, jwtOwner, nowSec);
      return jsonReply(201, minted, { "Cache-Control": "no-store" });
    }

    if (pathname === "/v1/living-history/sessions" && method === "POST") {
      if (!uploadOwnerKey) {
        return jsonReply(401, {
          error: "Unauthorized: sign in or provide a valid x-living-history-key header to save sessions",
        });
      }
      const res = saveLivingHistorySession({
        store,
        piiCrypto,
        ownerKey: uploadOwnerKey,
        rawBody: parseBody(),
        nowSec,
      });
      if (!res.ok) return jsonReply(res.status, { error: res.error });
      return jsonReply(res.status, {
        saved: true,
        session: res.session,
        skippedSensitiveEntries: res.skippedSensitiveEntries,
      });
    }

    if (pathname === "/v1/living-history/sessions" && method === "GET") {
      if (!jwtOwner) {
        return jsonReply(401, { error: "Sign in to search your private Living History Vault" });
      }
      const parseTs = (raw: string | null): number | undefined => {
        if (!raw) return undefined;
        const trimmed = raw.trim();
        if (/^\d+$/.test(trimmed)) {
          const n = Number(trimmed);
          return n > 1e12 ? Math.floor(n / 1000) : n;
        }
        const parsed = Date.parse(trimmed);
        return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : undefined;
      };
      const monthsAgoRaw = url.searchParams.get("monthsAgo");
      const monthsAgo = monthsAgoRaw && Number.isFinite(Number(monthsAgoRaw)) ? Number(monthsAgoRaw) : undefined;
      const limitRaw = url.searchParams.get("limit");
      const limit = limitRaw && Number.isFinite(Number(limitRaw)) ? Number(limitRaw) : undefined;

      const data = listLivingHistorySessions({
        store,
        piiCrypto,
        ownerKey: jwtOwner,
        q: url.searchParams.get("q") || undefined,
        topic: url.searchParams.get("topic") || undefined,
        fromSec: parseTs(url.searchParams.get("from")),
        toSec: parseTs(url.searchParams.get("to")),
        monthsAgo,
        limit,
        nowSec,
      });
      return jsonReply(200, data, { "Cache-Control": "no-store" });
    }

    if (pathname === "/v1/living-history/sessions" && method === "DELETE") {
      if (!jwtOwner) return jsonReply(401, { error: "Sign in to clear your Living History Vault" });
      const res = deleteLivingHistorySession(store, jwtOwner);
      return jsonReply(200, { deleted: true, deletedCount: res.deletedCount });
    }

    const delSessionMatch = pathname.match(/^\/v1\/living-history\/sessions\/([^/]+)$/);
    if (delSessionMatch && method === "DELETE") {
      if (!jwtOwner) return jsonReply(401, { error: "Sign in to delete a Living History session" });
      const targetId = safeDecode(delSessionMatch[1]);
      const res = deleteLivingHistorySession(store, jwtOwner, targetId);
      if (res.deletedCount === 0) return jsonReply(404, { error: "Session not found" });
      return jsonReply(200, { deleted: true, sessionId: targetId });
    }

    if (pathname === "/v1/living-history/local-chat" && method === "POST") {
      const body = (parseBody() || {}) as Record<string, unknown>;
      if (ctx.chatLimiter) {
        // Rate limit by verified client IP so attackers cannot bypass by rotating body.nodeId
        const cap = ctx.chatLimiter.consume(`lh-local-ip:${clientIp || "unknown"}`, nowSec * 1000);
        if (!cap.allowed) {
          return jsonReply(429, {
            error: "chat_rate_limit_exceeded",
            message: "Too many Living History chat requests. Please wait a moment.",
          });
        }
      }
      const chatRes = await handleLocalLivingHistoryChat({
        rawBody: body,
        nowSec,
        env: ctx.chatEnv,
        outboundFetchOpts: ctx.outboundFetchOpts,
      });
      if (!chatRes.ok) return jsonReply(chatRes.status, { error: chatRes.error });
      return jsonReply(200, chatRes.data, { "Cache-Control": "no-store" });
    }

    if (pathname === "/v1/living-history/chat" && method === "POST") {
      if (!jwtOwner) return jsonReply(401, { error: "Sign in to chat with your Living History Vault" });
      if (ctx.chatLimiter) {
        const cap = ctx.chatLimiter.consume(`lh:${jwtOwner}`, nowSec * 1000);
        if (!cap.allowed) {
          return jsonReply(429, {
            error: "chat_rate_limit_exceeded",
            message: "Too many Living History chat requests. Please wait a moment.",
          });
        }
      }
      const body = (parseBody() || {}) as {
        message?: string;
        sessionId?: string;
        history?: UnionChatTurn[];
        fromSec?: number;
        toSec?: number;
      };
      const chatRes = await handleLivingHistoryChat({
        store,
        piiCrypto,
        ownerKey: jwtOwner,
        message: body.message || "",
        sessionId: typeof body.sessionId === "string" ? body.sessionId : undefined,
        history: body.history,
        fromSec: typeof body.fromSec === "number" ? body.fromSec : undefined,
        toSec: typeof body.toSec === "number" ? body.toSec : undefined,
        nowSec,
        env: ctx.chatEnv,
        outboundFetchOpts: ctx.outboundFetchOpts,
      });
      if (!chatRes.ok) return jsonReply(chatRes.status, { error: chatRes.error });
      return jsonReply(200, chatRes.data, { "Cache-Control": "no-store" });
    }

    // --- Portable "Bring Your Own Context" (BYOC) Grants & ZK Trait Proofs ---
    if (pathname === "/v1/living-history/context-grants/read" && method === "GET") {
      const authHeader = typeof headers.authorization === "string" ? headers.authorization : "";
      const bearerToken = authHeader.startsWith("Bearer ftdp_ctx_") ? authHeader.slice(7).trim() : "";
      const customHeader =
        typeof headers["x-ftdp-context-token"] === "string" ? headers["x-ftdp-context-token"].trim() : "";
      const rawToken = customHeader || bearerToken;
      const fmt = url.searchParams.get("format") === "markdown" ? "markdown" : "json";
      const readRes = readContextWithGrant({
        store,
        piiCrypto,
        rawToken,
        format: fmt,
        nowSec,
        readOnlyReplica: isReplicaMode,
      });
      if (!readRes.ok) return jsonReply(readRes.status, { error: readRes.error }, { "Cache-Control": "no-store" });
      if (fmt === "markdown") {
        return {
          status: 200,
          headers: {
            ...baseHeaders,
            "Content-Type": "text/markdown; charset=utf-8",
            "Cache-Control": "no-store",
          },
          body: String(readRes.payload.contextMarkdown || ""),
        };
      }
      return jsonReply(200, readRes.payload, { "Cache-Control": "no-store" });
    }

    if (pathname === "/v1/living-history/context-grants" && method === "GET") {
      if (!jwtOwner) return jsonReply(401, { error: "Sign in to manage AI context grants" });
      return jsonReply(200, { data: listContextGrants(store, jwtOwner, nowSec) }, { "Cache-Control": "no-store" });
    }

    if (pathname === "/v1/living-history/context-grants" && method === "POST") {
      if (!jwtOwner) return jsonReply(401, { error: "Sign in to create an AI context grant" });
      const created = await createContextGrant({
        store,
        ownerKey: jwtOwner,
        defraClient: ctx.defraClient,
        rawBody: parseBody(),
        nowSec,
        apiBaseUrl,
        signingSecret,
      });
      if (!created.ok) return jsonReply(created.status, { error: created.error });
      return jsonReply(201, {
        grant: created.grant,
        contextToken: created.contextToken,
        ...(created.capabilityToken ? { capabilityToken: created.capabilityToken } : {}),
        mcpConfig: created.mcpConfig,
        readEndpoint: created.readEndpoint,
      }, { "Cache-Control": "no-store" });
    }

    const grantKillMatch = pathname.match(/^\/v1\/living-history\/context-grants\/([^/]+)\/kill-switch$/);
    if (grantKillMatch && method === "POST") {
      if (!jwtOwner) return jsonReply(401, { error: "Sign in to prepare a Solana kill switch" });
      const grantId = safeDecode(grantKillMatch[1]);
      const body = (parseBody() || {}) as { solanaPubkey?: string };
      const res = prepareContextGrantKillSwitch({
        store,
        ownerKey: jwtOwner,
        grantId,
        solanaPubkey: typeof body.solanaPubkey === "string" ? body.solanaPubkey : undefined,
        nowSec,
      });
      if (!res.ok) return jsonReply(res.status, { error: res.error });
      return jsonReply(200, res, { "Cache-Control": "no-store" });
    }

    const grantDelMatch = pathname.match(/^\/v1\/living-history\/context-grants\/([^/]+)$/);
    if (grantDelMatch && method === "DELETE") {
      if (!jwtOwner) return jsonReply(401, { error: "Sign in to revoke an AI context grant" });
      const grantId = safeDecode(grantDelMatch[1]);
      const revoked = await revokeContextGrant({
        store,
        ownerKey: jwtOwner,
        grantId,
        defraClient: ctx.defraClient,
        nowSec,
      });
      if (!revoked.ok) return jsonReply(revoked.status, { error: revoked.error });
      return jsonReply(200, { revoked: true, grant: revoked.grant }, { "Cache-Control": "no-store" });
    }

    const traitVerifyMatch = pathname.match(/^\/v1\/living-history\/trait-proofs\/([^/]+)\/verify$/);
    if (traitVerifyMatch && method === "GET") {
      const proofId = safeDecode(traitVerifyMatch[1]);
      const verified = verifyVaultTraitProof(store, proofId, nowSec);
      if (!verified.ok) return jsonReply(verified.status, { error: verified.error });
      return jsonReply(200, verified.result, { "Cache-Control": "public, max-age=60" });
    }

    if (pathname === "/v1/living-history/trait-proofs" && method === "GET") {
      if (!jwtOwner) return jsonReply(401, { error: "Sign in to view your ZK trait proofs" });
      return jsonReply(200, { data: listVaultTraitProofs(store, jwtOwner) }, { "Cache-Control": "no-store" });
    }

    if (pathname === "/v1/living-history/trait-proofs" && method === "POST") {
      const body = (parseBody() || {}) as Record<string, unknown>;
      const hasLocalSummary = Boolean(body.localSummary && typeof body.localSummary === "object");
      if (!jwtOwner && !hasLocalSummary) {
        return jsonReply(401, { error: "Sign in or supply a sanitized localSummary to generate a ZK trait proof" });
      }
      if (!jwtOwner && ctx.chatLimiter) {
        const cap = ctx.chatLimiter.consume(`lh-trait-ip:${clientIp || "unknown"}`, nowSec * 1000);
        if (!cap.allowed) {
          return jsonReply(429, { error: "trait_proof_rate_limit_exceeded" });
        }
      }
      const res = createVaultTraitProof({
        store,
        piiCrypto,
        ownerKey: jwtOwner,
        rawBody: body,
        nowSec,
        apiBaseUrl,
      });
      if (!res.ok) return jsonReply(res.status, { error: res.error });
      return jsonReply(201, {
        proof: res.proof,
        verifyUrl: res.verifyUrl,
      }, { "Cache-Control": "no-store" });
    }
  }

  // ==================== 4B. DATA UNION CONTEXT PACK & DIRECT UNION CHAT ====================
  const contextPackMatch = pathname.match(/^\/v1\/unions\/([^/]+)\/context-pack$/);
  if (contextPackMatch && method === "GET") {
    const unionId = safeDecode(contextPackMatch[1]);
    if (!consumeIpRouteLimit("union_context_pack", clientIp, 60, 60_000, nowSec)) {
      return jsonReply(429, { error: "rate_limited" });
    }
    const agPack = ensureAgenticState(store);
    if (!Object.hasOwn(agPack.unionCatalog, unionId)) {
      return jsonReply(404, { error: "Data Union not found", unionId });
    }
    // Serve a single globally frozen daily (24h UTC) snapshot for the public context pack
    // (same bytes/noise for every visitor per day -> zero cross-hour averaging, zero 4-day lockout
    // on the public homepage widget, zero collision with paid hourly x402/query budgets).
    const pack = buildUnionContextPack(store, unionId, apiBaseUrl, nowSec, {
      antiReconstructionStrict: ctx.antiReconstructionStrict,
      epochDurationSec: X402_COARSE_DAILY_EPOCH_SEC,
    });
    if (!pack) {
      return jsonReply(404, { error: "Data Union not found", unionId });
    }
    const format = (url.searchParams.get("format") || "all").trim().toLowerCase();
    if (format === "markdown" || format === "md") {
      return {
        status: 200,
        headers: {
          ...baseHeaders,
          "Content-Type": "text/markdown; charset=utf-8",
          "Cache-Control": "public, max-age=300",
        },
        body: pack.formats.markdown,
      };
    }
    return jsonReply(200, pack, {
      "Cache-Control": "public, max-age=300",
    });
  }

  const unionChatMatch = pathname.match(/^\/v1\/unions\/([^/]+)\/chat$/);
  if (unionChatMatch && method === "POST") {
    const unionId = safeDecode(unionChatMatch[1]);
    // Rate limit strictly by verified client IP (never untrusted client-spoofable X-Forwarded-For[0])
    const rateKey = `union-chat-ip:${clientIp || "unknown"}`;
    if (ctx.chatLimiter) {
      const cap = ctx.chatLimiter.consume(rateKey, nowSec * 1000);
      if (!cap.allowed) {
        return jsonReply(429, {
          error: "chat_rate_limit_exceeded",
          message: "Too many Data Union chat requests. Please wait a moment and try again.",
          resetAt: new Date(cap.resetAtMs).toISOString(),
        });
      }
    }
    const agChat = ensureAgenticState(store);
    if (!Object.hasOwn(agChat.unionCatalog, unionId)) {
      return jsonReply(404, { error: `Unknown Data Union: ${unionId}` });
    }
    // Public union chat reads the same globally frozen daily (24h UTC) context-pack snapshot
    // and is DoS-capped by `chatLimiter` above, so evaluators never collide with hourly x402 DP budgets.
    const body = parseBody() as { message?: string; history?: UnionChatTurn[] };
    const result = await handleUnionChat({
      store,
      unionId,
      message: body?.message || "",
      history: body?.history,
      apiBaseUrl,
      nowSec,
      env: ctx.chatEnv,
      outboundFetchOpts: ctx.outboundFetchOpts,
      antiReconstructionStrict: ctx.antiReconstructionStrict,
      includeDebugFallbackReason: isNodeOperator,
    });
    if (!result.ok) {
      return jsonReply(result.status, { error: result.error });
    }
    return jsonReply(200, result.data);
  }

  // ==================== 5. CRYPTOGRAPHIC CONSENT & PROVENANCE RECEIPTS ====================
  const receiptMatch = pathname.match(/^\/v1\/receipts\/([^/]+)$/);
  if (receiptMatch && method === "GET") {
    const receiptId = safeDecode(receiptMatch[1]);
    const ag = ensureAgenticState(store);
    const rec = Object.hasOwn(ag.receipts, receiptId)
      ? ag.receipts[receiptId]
      : ag.privateUnionReceipts && Object.hasOwn(ag.privateUnionReceipts, receiptId)
      ? ag.privateUnionReceipts[receiptId]
      : undefined;
    if (!rec) return jsonReply(404, { verified: false, error: "Receipt not found", receiptId });
    const check = verifyConsentReceipt(rec, signingSecret);
    if (rec.licenseType === "private_union_query") {
      const callerIds = extractCallerIdentities(session, hasValidApiKey, agentKey, apiKeyConfigured);
      const union = ag.privateUnions && Object.hasOwn(ag.privateUnions, rec.unionId) ? ag.privateUnions[rec.unionId] : undefined;
      const isUnionOwner = Boolean(union && callerIds.ids.has(union.ownerId.trim().toLowerCase()));
      const isReceiptBuyer = Boolean(rec.buyerActorId && callerIds.ids.has(rec.buyerActorId.trim().toLowerCase()));
      if (!isNodeOperator && !isUnionOwner && !isReceiptBuyer) {
        const { buyerActorId: _buyer, amountUsdc: _amt, ...publicReceipt } = rec;
        return jsonReply(200, {
          verified: check.valid,
          ...(check.reason ? { reason: check.reason } : {}),
          redacted: true,
          receipt: publicReceipt,
        });
      }
    }
    return jsonReply(200, {
      verified: check.valid,
      ...(check.reason ? { reason: check.reason } : {}),
      receipt: rec,
    });
  }

  // ==================== 6. STEWARD AGENTS, CEILINGS, LIVE LEDGER & KILL SWITCH ====================
  const stewardRunMatch = pathname.match(/^\/v1\/agents\/stewards\/([^/]+)\/run$/);
  if (stewardRunMatch && method === "POST") {
    const hasPricingRight = Boolean(
      requireNodeOperator() || (agentKey && hasAgentScope(agentKey, "write:pricing"))
    );
    if (!hasPricingRight) return operatorDenied("Forbidden: write:pricing or operator auth required");
    const unionId = safeDecode(stewardRunMatch[1]);
    const res = await runStewardAgentEpoch({
      store,
      piiCrypto,
      unionId,
      nowSec,
      fetchOpts: ctx.outboundFetchOpts,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, { ok: true, unionId, report: res.report });
  }

  const stewardMatch = pathname.match(/^\/v1\/agents\/stewards\/([^/]+)$/);
  if (stewardMatch && method === "GET") {
    const unionId = safeDecode(stewardMatch[1]);
    const ag = ensureAgenticState(store);
    const profile = Object.hasOwn(ag.unionCatalog, unionId) ? ag.unionCatalog[unionId] : undefined;
    if (!profile) return jsonReply(404, { error: "Data Union not found" });
    const existing = Object.hasOwn(ag.stewards, unionId) ? ag.stewards[unionId] : undefined;
    return jsonReply(200, {
      data: existing
        ? sanitizeStewardForResponse(existing)
        : {
            unionId,
            enabled: false,
            mode: "quant_rules",
            minPriceUsdc: profile.minPriceUsdc,
            maxPriceUsdc: profile.maxPriceUsdc,
            targetQueriesPerHour: 50,
            sybilShareCapPct: 50,
            hasApiKey: false,
          },
    });
  }

  if (stewardMatch && method === "PUT") {
    const hasPricingRight = Boolean(
      requireNodeOperator() || (agentKey && hasAgentScope(agentKey, "write:pricing"))
    );
    if (!hasPricingRight) return operatorDenied("Forbidden: write:pricing or operator auth required");
    const unionId = safeDecode(stewardMatch[1]);
    const res = await upsertStewardAgentConfig({
      store,
      piiCrypto,
      unionId,
      input: (parseBody() || {}) as Record<string, unknown>,
      nowSec,
      lookupAll: ctx.outboundFetchOpts?.lookupAll,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, { data: res.steward, keyCleared: res.keyCleared });
  }

  if (pathname === "/v1/agents/ceilings" && method === "GET") {
    const ag = ensureAgenticState(store);
    if (requireNodeOperator()) {
      return jsonReply(200, { data: Object.values(ag.tenantCeilings) });
    }
    if (session) {
      const own = Object.hasOwn(ag.tenantCeilings, session.subject)
        ? ag.tenantCeilings[session.subject]
        : undefined;
      return jsonReply(200, { data: own ? [own] : [] });
    }
    return jsonReply(401, { error: "Unauthorized" });
  }

  if (pathname === "/v1/agents/ceilings" && method === "PUT") {
    const operatorCanEditAny = requireNodeOperator();
    if (!operatorCanEditAny && !session) return jsonReply(401, { error: "Unauthorized" });
    const body = parseBody() as Record<string, unknown>;
    const requestedTenant = typeof body.tenantId === "string" && body.tenantId.trim() ? body.tenantId.trim() : "";
    if (!operatorCanEditAny && requestedTenant && requestedTenant !== session!.subject) {
      return jsonReply(403, { error: "Forbidden: you can only modify your own tenant ceiling" });
    }
    const tenantId = operatorCanEditAny ? requestedTenant || "default" : session!.subject;
    if (
      body.dailySpendCeilingUsdc !== undefined &&
      (typeof body.dailySpendCeilingUsdc !== "number" ||
        !Number.isFinite(body.dailySpendCeilingUsdc) ||
        body.dailySpendCeilingUsdc < 0 ||
        body.dailySpendCeilingUsdc > 1_000_000)
    ) {
      return jsonReply(400, { error: "dailySpendCeilingUsdc must be a finite number between 0 and 1,000,000." });
    }
    if (
      body.dailyQueryCeiling !== undefined &&
      (typeof body.dailyQueryCeiling !== "number" ||
        !Number.isFinite(body.dailyQueryCeiling) ||
        body.dailyQueryCeiling < 0 ||
        body.dailyQueryCeiling > 1_000_000)
    ) {
      return jsonReply(400, { error: "dailyQueryCeiling must be a finite number between 0 and 1,000,000." });
    }
    const ag = ensureAgenticState(store);
    const existing = Object.hasOwn(ag.tenantCeilings, tenantId) ? ag.tenantCeilings[tenantId] : undefined;
    const maxSpendAllowed = operatorCanEditAny ? 1_000_000 : existing?.dailySpendCeilingUsdc ?? 25;
    const maxQueriesAllowed = operatorCanEditAny ? 1_000_000 : existing?.dailyQueryCeiling ?? 5000;
    const dailySpendCeilingUsdc =
      typeof body.dailySpendCeilingUsdc === "number" ? body.dailySpendCeilingUsdc : existing?.dailySpendCeilingUsdc ?? 25;
    const dailyQueryCeiling =
      typeof body.dailyQueryCeiling === "number" ? Math.floor(body.dailyQueryCeiling) : existing?.dailyQueryCeiling ?? 5000;
    if (!operatorCanEditAny && (dailySpendCeilingUsdc > maxSpendAllowed || dailyQueryCeiling > maxQueriesAllowed)) {
      return jsonReply(403, {
        error: "Forbidden: non-operators may only lower their own daily ceiling or stay within the default cap",
      });
    }
    ag.tenantCeilings[tenantId] = {
      tenantId,
      dailySpendCeilingUsdc,
      dailyQueryCeiling,
      dailyUsage: existing?.dailyUsage || {},
      updatedAt: nowSec,
    };
    store.persist();
    return jsonReply(200, { data: ag.tenantCeilings[tenantId] });
  }

  if (pathname === "/v1/agents/ledger" && method === "GET") {
    if (!requireNodeOperator()) return operatorDenied("Forbidden: node operator privileges required to view ledger");
    const ag = ensureAgenticState(store);
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") || "50")));
    const entries = ag.ledger.slice(-limit).reverse();
    const totals = Object.values(ag.unionCatalog).reduce(
      (acc, u) => {
        acc.queriesCount += u.stats.queriesCount;
        acc.totalUsdc = Number((acc.totalUsdc + u.stats.totalUsdc).toFixed(6));
        acc.publisherShareUsdc = Number((acc.publisherShareUsdc + u.stats.publisherShareUsdc).toFixed(6));
        acc.protocolFeeUsdc = Number((acc.protocolFeeUsdc + u.stats.protocolFeeUsdc).toFixed(6));
        return acc;
      },
      { queriesCount: 0, totalUsdc: 0, publisherShareUsdc: 0, protocolFeeUsdc: 0 }
    );
    return jsonReply(200, {
      killSwitch: ag.killSwitch,
      totals,
      entries,
    });
  }

  if (pathname === "/v1/agents/kill-switch" && method === "GET") {
    const ag = ensureAgenticState(store);
    if (isNodeOperator) {
      return jsonReply(200, { data: ag.killSwitch });
    }
    return jsonReply(200, {
      data: {
        active: ag.killSwitch.active,
        ...(ag.killSwitch.activatedAt ? { activatedAt: ag.killSwitch.activatedAt } : {}),
      },
    });
  }

  if (pathname === "/v1/agents/kill-switch" && method === "POST") {
    if (!requireNodeOperator()) return operatorDenied("Forbidden: node operator privileges required for kill switch");
    const body = parseBody() as Record<string, unknown>;
    const ag = ensureAgenticState(store);
    const active = typeof body.active === "boolean" ? body.active : !ag.killSwitch.active;
    const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 200) : undefined;
    ag.killSwitch = {
      active,
      ...(reason ? { reason } : {}),
      activatedAt: nowSec,
      activatedBy: actorId,
    };
    appendLedger(store, {
      timestamp: nowSec,
      kind: "kill_switch_toggled",
      actorId,
      summary: active
        ? `EMERGENCY KILL SWITCH ACTIVATED by ${actorId}${reason ? `: ${reason}` : ""}`
        : `Emergency Kill Switch cleared by ${actorId} — autonomous operations resumed`,
    });
    store.persist();
    return jsonReply(200, { data: ag.killSwitch });
  }

  // ==================== 7. KNOW YOUR AGENT (KYA) TRUST SCORES ====================
  const kyaMatch = pathname.match(/^\/v1\/kya\/([^/]+)$/);
  if (kyaMatch && method === "GET") {
    const targetActor = safeDecode(kyaMatch[1]);
    const kya = evaluateKyaReputation(store, targetActor, nowSec);
    const isSelf = Boolean(
      (agentKey || session) && (actorId === targetActor || agentKey?.tenantId === targetActor)
    );
    if (isNodeOperator || isSelf) {
      return jsonReply(200, { data: kya });
    }
    return jsonReply(200, {
      data: {
        actorId: `actor_${crypto.createHmac("sha256", getOrInitEpochNoiseSecret(store)).update(String(targetActor || ""), "utf8").digest("hex").slice(0, 8)}`,
        score: kya.score,
        tier: kya.tier,
        discountPct: kya.discountPct,
        rateLimitPerMinute: kya.rateLimitPerMinute,
        metricsRedacted: true,
      },
    });
  }

  const pseudoPublicActor = (raw: string) =>
    `actor_${crypto.createHmac("sha256", getOrInitEpochNoiseSecret(store)).update(String(raw || ""), "utf8").digest("hex").slice(0, 8)}`;

  const maskWebhookSecret = (rawSecret?: string, existingPrefix?: string) => {
    if (existingPrefix) return existingPrefix;
    if (!rawSecret) return "whsec_***";
    return rawSecret.startsWith("whsec_") ? `${rawSecret.slice(0, 8)}...` : "custom_***";
  };

  // ==================== 8. A2A REQUEST FOR DATA (RFD) DEAL ROOM ====================
  if (pathname === "/v1/a2a/rfds" && method === "GET") {
    const ag = ensureAgenticState(store);
    const statusFilter = url.searchParams.get("status");
    const all = Object.values(ag.rfds).sort((a, b) => b.createdAt - a.createdAt);
    const filtered = (statusFilter ? all.filter((r) => r.status === statusFilter) : all).map((r) =>
      isNodeOperator || (r.buyerActorId && r.buyerActorId === actorId)
        ? r
        : {
            ...r,
            buyerActorId: pseudoPublicActor(r.buyerActorId),
            quotes: r.quotes.map((q) => ({
              ...q,
              stewardActorId: q.stewardActorId === actorId ? q.stewardActorId : pseudoPublicActor(q.stewardActorId),
            })),
          }
    );
    return jsonReply(200, { data: filtered });
  }

  if (pathname === "/v1/a2a/rfds" && method === "POST") {
    if (!agentKey && !session && !isNodeOperator) {
      return jsonReply(401, { error: "Unauthorized: scoped agent key, signed-in session, or operator auth required" });
    }
    if (agentKey && !hasAgentScope(agentKey, "query:union") && !hasAgentScope(agentKey, "manage:union")) {
      return jsonReply(403, { error: "Forbidden: agent key lacks query:union scope" });
    }
    const body = (parseBody() || {}) as Record<string, unknown>;
    const buyer = isNodeOperator
      ? typeof body.buyerActorId === "string" && body.buyerActorId.trim()
        ? body.buyerActorId.trim()
        : actorId
      : actorId;
    const res = createA2aRfd({ store, buyerActorId: buyer, input: body, nowSec });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(201, { data: res.rfd });
  }

  const rfdQuoteMatch = pathname.match(/^\/v1\/a2a\/rfds\/([^/]+)\/quotes$/);
  if (rfdQuoteMatch && method === "POST") {
    const canQuote = Boolean(
      isNodeOperator || (agentKey && hasAgentScope(agentKey, "write:pricing"))
    );
    if (!canQuote) {
      return operatorDenied("Forbidden: Steward pricing authority (write:pricing or operator auth) required to quote RFDs");
    }
    const rfdId = safeDecode(rfdQuoteMatch[1]);
    const body = (parseBody() || {}) as Record<string, unknown>;
    const stewardActor =
      isNodeOperator && typeof body.stewardActorId === "string" && body.stewardActorId.trim()
        ? body.stewardActorId.trim()
        : actorId;
    const res = submitA2aRfdQuote({
      store,
      rfdId,
      stewardActorId: stewardActor,
      input: body,
      nowSec,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(201, { data: res.quote });
  }

  const rfdClearMatch = pathname.match(/^\/v1\/a2a\/rfds\/([^/]+)\/clear$/);
  if (rfdClearMatch && method === "POST") {
    if (!agentKey && !session && !isNodeOperator) {
      return jsonReply(401, { error: "Unauthorized: RFD buyer or operator auth required to clear deal" });
    }
    if (agentKey && !hasAgentScope(agentKey, "manage:union")) {
      return jsonReply(403, { error: "Forbidden: agent key lacks manage:union scope" });
    }
    const rfdId = safeDecode(rfdClearMatch[1]);
    const ag = ensureAgenticState(store);
    const existingRfd = Object.hasOwn(ag.rfds, rfdId) ? ag.rfds[rfdId] : undefined;
    if (!existingRfd) return jsonReply(404, { error: "RFD not found" });
    if (!isNodeOperator && existingRfd.buyerActorId !== actorId) {
      return jsonReply(403, { error: "Forbidden: only the RFD buyer or node operator can clear this RFD" });
    }
    const body = (parseBody() || {}) as Record<string, unknown>;
    const quoteId = typeof body.quoteId === "string" ? body.quoteId.trim() : "";
    if (!quoteId) return jsonReply(400, { error: "quoteId is required" });
    const res = await clearA2aRfd({
      store,
      piiCrypto,
      rfdId,
      quoteId,
      actorId,
      tenantId: agentKey?.tenantId || actorId,
      nowSec,
      signingSecret,
      webhookFetchOpts: ctx.outboundFetchOpts,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, { cleared: true, data: res.rfd, receipt: res.receipt });
  }

  // ==================== 9. SIGNED HMAC WEBHOOKS ====================
  if (pathname === "/v1/webhooks" && method === "GET") {
    if (!requireNodeOperator()) return operatorDenied();
    const ag = ensureAgenticState(store);
    const list = Object.values(ag.webhooks).map(
      ({ secret: _s, encryptedSecret: _enc, kmsKeyVersion: _kv, secretPrefix, ...pub }) => ({
        ...pub,
        secretPrefix: maskWebhookSecret(_s, secretPrefix),
      })
    );
    return jsonReply(200, { data: list });
  }

  if (pathname === "/v1/webhooks" && method === "POST") {
    if (!requireNodeOperator()) return operatorDenied();
    const body = (parseBody() || {}) as Record<string, unknown>;
    const targetUrl = typeof body.url === "string" ? body.url.trim() : "";
    if (!targetUrl) return jsonReply(400, { error: "url is required" });
    try {
      await assertSafeExternalUrl(targetUrl, ctx.outboundFetchOpts?.lookupAll);
    } catch (err) {
      return jsonReply(400, { error: err instanceof Error ? err.message : "Unsafe webhook URL" });
    }
    const rawEvents = Array.isArray(body.events)
      ? body.events
      : ["union.query_settled", "union.epoch_distributed", "rfd.cleared"];
    const events = rawEvents.filter(
      (e): e is WebhookEventName => typeof e === "string" && VALID_WEBHOOK_EVENTS.has(e as WebhookEventName)
    );
    if (events.length === 0) {
      return jsonReply(400, { error: "At least one valid webhook event is required" });
    }
    const id = `wh_${crypto.randomBytes(8).toString("hex")}`;
    const secret =
      typeof body.secret === "string" && body.secret.trim().length >= 16
        ? body.secret.trim()
        : `whsec_${crypto.randomBytes(24).toString("hex")}`;
    // Encrypt webhook HMAC secret at rest with AES-256-GCM bound to `webhook:<id>`
    const enc = piiCrypto.encrypt(`webhook:${id}`, { secret });
    const ag = ensureAgenticState(store);
    ag.webhooks[id] = {
      id,
      url: targetUrl,
      events: Array.from(new Set(events)),
      encryptedSecret: enc.piiCiphertext,
      kmsKeyVersion: enc.kmsKeyVersion,
      secretPrefix: maskWebhookSecret(secret),
      active: true,
      createdAt: nowSec,
    };
    store.persist();
    return jsonReply(201, {
      data: {
        id,
        url: targetUrl,
        events: ag.webhooks[id].events,
        secret,
        active: true,
        createdAt: nowSec,
      },
    });
  }

  const webhookDelMatch = pathname.match(/^\/v1\/webhooks\/([^/]+)$/);
  if (webhookDelMatch && method === "DELETE") {
    if (!requireNodeOperator()) return operatorDenied();
    const id = safeDecode(webhookDelMatch[1]);
    const ag = ensureAgenticState(store);
    if (!Object.hasOwn(ag.webhooks, id)) return jsonReply(404, { error: "Webhook not found" });
    delete ag.webhooks[id];
    store.persist();
    return jsonReply(200, { deleted: true, id });
  }

  // ==================== 10. PRIVATE DATA UNIONS (PERMISSIONED / INVITE-ONLY) ====================
  const enterpriseCaller = extractCallerIdentities(session, hasValidApiKey, agentKey, apiKeyConfigured);
  const hasEnterpriseAuth = Boolean(session || agentKey || hasValidApiKey);
  const resolveEnterpriseCaller = () => {
    if (hasEnterpriseAuth) return enterpriseCaller;
    if (allowUnauthDev && !isProductionEnv) {
      return {
        ids: new Set(["dev-local"]),
        primaryId: "dev-local",
        primaryLabel: "Local Dev",
        isOperator: true,
        session: null,
        hasValidApiKey: false,
        apiKeyConfigured: false,
      };
    }
    return null;
  };
  const checkEnterpriseScope = (scope: AgentKeyScope): AgenticResponseOutput | null => {
    if (agentKey && !hasAgentScope(agentKey, scope)) {
      return jsonReply(403, { error: `Forbidden: agent key lacks required scope "${scope}".` });
    }
    return null;
  };

  if (pathname === "/v1/private-unions" && method === "GET") {
    const caller = resolveEnterpriseCaller();
    if (!caller) return jsonReply(401, { error: "Sign in or provide an API key to view Private Data Unions." });
    const denied = checkEnterpriseScope("read:catalog");
    if (denied) return denied;
    return jsonReply(200, { data: listPrivateUnionsForCaller(store, caller) });
  }

  if (pathname === "/v1/private-unions" && method === "POST") {
    const caller = resolveEnterpriseCaller();
    if (!caller) return jsonReply(401, { error: "Sign in or provide an API key to create a Private Data Union." });
    const denied = checkEnterpriseScope("manage:union");
    if (denied) return denied;
    if (!consumeIpRouteLimit("pdu-create", clientIp, 30, 15 * 60 * 1000, nowSec)) {
      return jsonReply(429, { error: "Rate limit exceeded for creating Private Data Unions." });
    }
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const res = createPrivateUnion(store, caller, parsed.body, nowSec);
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    const view = getPrivateUnionForCaller(store, res.union.id, caller);
    return jsonReply(201, { data: view.ok ? view.view : res.union });
  }

  const pduDetailMatch = pathname.match(/^\/v1\/private-unions\/([^/]+)$/);
  if (pduDetailMatch && method === "GET") {
    const caller = resolveEnterpriseCaller();
    if (!caller) return jsonReply(401, { error: "Authentication required" });
    const denied = checkEnterpriseScope("read:catalog");
    if (denied) return denied;
    const res = getPrivateUnionForCaller(store, safeDecode(pduDetailMatch[1]), caller);
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, { data: res.view });
  }
  if (pduDetailMatch && method === "DELETE") {
    const caller = resolveEnterpriseCaller();
    if (!caller) return jsonReply(401, { error: "Authentication required" });
    const denied = checkEnterpriseScope("manage:union");
    if (denied) return denied;
    const res = deletePrivateUnion(store, safeDecode(pduDetailMatch[1]), caller);
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, { deleted: true, id: res.id });
  }

  const pduInviteMatch = pathname.match(/^\/v1\/private-unions\/([^/]+)\/invites$/);
  if (pduInviteMatch && method === "POST") {
    const caller = resolveEnterpriseCaller();
    if (!caller) return jsonReply(401, { error: "Authentication required" });
    const denied = checkEnterpriseScope("manage:union");
    if (denied) return denied;
    if (!consumeIpRouteLimit("pdu-invite", clientIp, 60, 15 * 60 * 1000, nowSec)) {
      return jsonReply(429, { error: "Rate limit exceeded for invite creation." });
    }
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const res = createPrivateUnionInvite(store, safeDecode(pduInviteMatch[1]), caller, parsed.body, nowSec);
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(201, res);
  }

  const pduJoinMatch = pathname.match(/^\/v1\/private-unions\/([^/]+)\/join$/);
  if (pduJoinMatch && method === "POST") {
    const caller = resolveEnterpriseCaller();
    if (!caller) return jsonReply(401, { error: "Sign in to redeem a Private Data Union invite code." });
    const denied = checkEnterpriseScope("query:union");
    if (denied) return denied;
    if (!consumeIpRouteLimit("pdu-join", clientIp, 20, 15 * 60 * 1000, nowSec)) {
      return jsonReply(429, { error: "Too many invite redemption attempts. Try again later." });
    }
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const inviteCode = typeof parsed.body.inviteCode === "string" ? parsed.body.inviteCode : "";
    const res = joinPrivateUnionWithInvite(store, safeDecode(pduJoinMatch[1]), caller, inviteCode, nowSec);
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, { joined: true, data: res.union });
  }

  const pduAllowMatch = pathname.match(/^\/v1\/private-unions\/([^/]+)\/allowlist$/);
  if (pduAllowMatch && method === "POST") {
    const caller = resolveEnterpriseCaller();
    if (!caller) return jsonReply(401, { error: "Authentication required" });
    const denied = checkEnterpriseScope("manage:union");
    if (denied) return denied;
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const res = updatePrivateUnionAllowlist(store, safeDecode(pduAllowMatch[1]), caller, parsed.body, nowSec);
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, { data: res.union });
  }

  const pduQueryMatch = pathname.match(/^\/v1\/private-unions\/([^/]+)\/query$/);
  if (pduQueryMatch && method === "POST") {
    const caller = resolveEnterpriseCaller();
    if (!caller) return jsonReply(401, { error: "Authentication required to query a Private Data Union." });
    const denied = checkEnterpriseScope("query:union");
    if (denied) return denied;
    if (!consumeIpRouteLimit("pdu-query", `${caller.primaryId}:${clientIp}`, 60, 15 * 60 * 1000, nowSec)) {
      return jsonReply(429, { error: "Rate limit exceeded for Private Data Union queries." });
    }
    const res = queryPrivateUnion(store, safeDecode(pduQueryMatch[1]), caller, signingSecret, nowSec);
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, { data: res.payload, receipt: res.receipt });
  }

  // 10B. Consent-Gated Pixel IDs attached to a Private Data Union (zero PII; visible to approved members & owner)
  const pduPixelsMatch = pathname.match(/^\/v1\/private-unions\/([^/]+)\/pixels$/);
  if (pduPixelsMatch && method === "GET") {
    const caller = resolveEnterpriseCaller();
    if (!caller) return jsonReply(401, { error: "Authentication required to view Private Data Union pixels." });
    const denied = checkEnterpriseScope("read:catalog");
    if (denied) return denied;
    const res = getPrivateUnionPixelsForCaller(store, safeDecode(pduPixelsMatch[1]), caller);
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, { data: res }, { "Cache-Control": "no-store" });
  }
  if (pduPixelsMatch && method === "POST") {
    const caller = resolveEnterpriseCaller();
    if (!caller) return jsonReply(401, { error: "Authentication required to add Pixel IDs." });
    const denied = checkEnterpriseScope("manage:union");
    if (denied) return denied;
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const res = addPrivateUnionPixel(store, safeDecode(pduPixelsMatch[1]), caller, parsed.body, nowSec);
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(201, { data: res }, { "Cache-Control": "no-store" });
  }
  const pduPixelItemMatch = pathname.match(/^\/v1\/private-unions\/([^/]+)\/pixels\/([^/]+)$/);
  if (pduPixelItemMatch && method === "DELETE") {
    const caller = resolveEnterpriseCaller();
    if (!caller) return jsonReply(401, { error: "Authentication required to remove Pixel IDs." });
    const denied = checkEnterpriseScope("manage:union");
    if (denied) return denied;
    const res = removePrivateUnionPixel(
      store,
      safeDecode(pduPixelItemMatch[1]),
      safeDecode(pduPixelItemMatch[2]),
      caller,
      nowSec
    );
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, { data: res }, { "Cache-Control": "no-store" });
  }

  // 10C. Public Data Union PII-Decoupled Pixel Data Import (shreds emails/phones/IPs/fbclid/gclid/fbp/fbc)
  const publicPixelImportMatch = pathname.match(/^\/v1\/unions\/([^/]+)\/pixel-import$/);
  if (publicPixelImportMatch && method === "POST") {
    if (!consumeIpRouteLimit("union_pixel_import", clientIp, 30, 60_000, nowSec)) {
      return jsonReply(429, { error: "rate_limited" });
    }
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const rawWriteToken =
      typeof headers["x-ftdp-write-token"] === "string" ? headers["x-ftdp-write-token"].trim() : "";
    const claimedDepId =
      typeof parsed.body.deploymentId === "string" ? parsed.body.deploymentId.trim() : "";
    const verifiedWriteDepId =
      claimedDepId && rawWriteToken && store.verifyDeploymentWriteToken(claimedDepId, rawWriteToken)
        ? claimedDepId
        : "";
    if (agentKey && !hasAgentScope(agentKey, "write:signals") && !hasAgentScope(agentKey, "manage:union")) {
      return jsonReply(403, { error: "Forbidden: agent key lacks write:signals or manage:union scope" });
    }
    const callerPublisherId = verifiedWriteDepId
      ? verifiedWriteDepId
      : isNodeOperator
        ? "operator"
        : agentKey
          ? `tenant:${agentKey.tenantId.trim().toLowerCase()}`
          : session
            ? session.subject
            : "";
    if (!callerPublisherId) {
      return jsonReply(401, {
        error: "Unauthorized: sign in or provide operator key, write:signals key, or x-ftdp-write-token",
      });
    }
    const sybilCap = sybilLimiter.consume("pixel-import", callerPublisherId, nowSec * 1000);
    if (!sybilCap.allowed) {
      return jsonReply(429, { error: "sybil_rate_cap_exceeded" });
    }
    const unionId = safeDecode(publicPixelImportMatch[1]);
    const res = importDecoupledPixelDataToPublicUnion({
      store,
      unionId,
      callerPublisherId,
      rawBody: parsed.body,
      nowSec,
    });
    if (!res.ok) {
      if (res.error.startsWith("pii_forbidden:")) {
        recordKyaEvent(store, callerPublisherId, { policyViolations: 1 }, nowSec);
        store.persist();
      }
      return jsonReply(res.status, { error: res.error });
    }
    return jsonReply(201, res, { "Cache-Control": "no-store" });
  }

  // ==================== 11. ENTERPRISE DATA CLEAN ROOMS ====================
  if (pathname === "/v1/clean-rooms/templates" && method === "GET") {
    return jsonReply(200, { data: CLEAN_ROOM_BLUEPRINTS });
  }

  if (pathname === "/v1/clean-rooms/simulate" && method === "POST") {
    if (!consumeIpRouteLimit("clean-room-sim", clientIp, 30, 15 * 60 * 1000, nowSec)) {
      return jsonReply(429, { error: "Rate limit exceeded for clean-room simulator. Try again shortly." });
    }
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const result = simulateCleanRoomJob(parsed.body, nowSec);
    return jsonReply(200, { simulated: true, data: result });
  }

  if (pathname === "/v1/clean-rooms" && method === "GET") {
    const caller = resolveEnterpriseCaller();
    if (!caller) return jsonReply(401, { error: "Sign in or provide an API key to view Data Clean Rooms." });
    const denied = checkEnterpriseScope("read:catalog");
    if (denied) return denied;
    return jsonReply(200, { data: listCleanRoomsForCaller(store, caller) });
  }

  if (pathname === "/v1/clean-rooms" && method === "POST") {
    const caller = resolveEnterpriseCaller();
    if (!caller) return jsonReply(401, { error: "Sign in or provide an API key to create a Data Clean Room." });
    const denied = checkEnterpriseScope("manage:union");
    if (denied) return denied;
    if (!consumeIpRouteLimit("dcr-create", clientIp, 30, 15 * 60 * 1000, nowSec)) {
      return jsonReply(429, { error: "Rate limit exceeded for creating Data Clean Rooms." });
    }
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const res = createCleanRoom(store, caller, parsed.body, nowSec);
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    const view = getCleanRoomForCaller(store, res.room.id, caller, nowSec);
    return jsonReply(201, { data: view.ok ? view.view : res.room });
  }

  const dcrDetailMatch = pathname.match(/^\/v1\/clean-rooms\/([^/]+)$/);
  if (dcrDetailMatch && method === "GET") {
    const roomId = safeDecode(dcrDetailMatch[1]);
    if (roomId === "templates" || roomId === "simulate") return jsonReply(404, { error: "Clean Room not found" });
    const caller = resolveEnterpriseCaller();
    if (!caller) return jsonReply(401, { error: "Authentication required" });
    const denied = checkEnterpriseScope("read:catalog");
    if (denied) return denied;
    const res = getCleanRoomForCaller(store, roomId, caller, nowSec);
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, { data: res.view });
  }
  if (dcrDetailMatch && method === "DELETE") {
    const roomId = safeDecode(dcrDetailMatch[1]);
    if (roomId === "templates" || roomId === "simulate") return jsonReply(404, { error: "Clean Room not found" });
    const caller = resolveEnterpriseCaller();
    if (!caller) return jsonReply(401, { error: "Authentication required" });
    const denied = checkEnterpriseScope("manage:union");
    if (denied) return denied;
    const res = deleteCleanRoom(store, roomId, caller);
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, { deleted: true, id: res.id });
  }

  const dcrStatusMatch = pathname.match(/^\/v1\/clean-rooms\/([^/]+)\/status$/);
  if (dcrStatusMatch && method === "POST") {
    const caller = resolveEnterpriseCaller();
    if (!caller) return jsonReply(401, { error: "Authentication required" });
    const denied = checkEnterpriseScope("manage:union");
    if (denied) return denied;
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    if (typeof parsed.body.active !== "boolean") {
      return jsonReply(400, { error: 'Field "active" (boolean) is required.' });
    }
    const res = toggleCleanRoomStatus(store, safeDecode(dcrStatusMatch[1]), caller, parsed.body.active, nowSec);
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, { data: res.room });
  }

  const dcrDatasetDelMatch = pathname.match(/^\/v1\/clean-rooms\/([^/]+)\/datasets\/([^/]+)$/);
  if (dcrDatasetDelMatch && method === "DELETE") {
    const caller = resolveEnterpriseCaller();
    if (!caller) return jsonReply(401, { error: "Authentication required" });
    const denied = checkEnterpriseScope("write:signals");
    if (denied) return denied;
    const res = deleteCleanRoomDataset(
      store,
      safeDecode(dcrDatasetDelMatch[1]),
      safeDecode(dcrDatasetDelMatch[2]),
      caller,
      nowSec
    );
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, { data: res.room });
  }

  const dcrParticipantDelMatch = pathname.match(/^\/v1\/clean-rooms\/([^/]+)\/participants\/([^/]+)$/);
  if (dcrParticipantDelMatch && method === "DELETE") {
    const caller = resolveEnterpriseCaller();
    if (!caller) return jsonReply(401, { error: "Authentication required" });
    const denied = checkEnterpriseScope("manage:union");
    if (denied) return denied;
    const res = removeCleanRoomParticipant(
      store,
      safeDecode(dcrParticipantDelMatch[1]),
      safeDecode(dcrParticipantDelMatch[2]),
      caller,
      nowSec
    );
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, { data: res.room });
  }

  const dcrDatasetMatch = pathname.match(/^\/v1\/clean-rooms\/([^/]+)\/datasets$/);
  if (dcrDatasetMatch && method === "POST") {
    const caller = resolveEnterpriseCaller();
    if (!caller) return jsonReply(401, { error: "Authentication required" });
    const denied = checkEnterpriseScope("write:signals");
    if (denied) return denied;
    if (!consumeIpRouteLimit("dcr-dataset", clientIp, 40, 15 * 60 * 1000, nowSec)) {
      return jsonReply(429, { error: "Rate limit exceeded for clean-room dataset uploads." });
    }
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const res = addCleanRoomDataset(store, safeDecode(dcrDatasetMatch[1]), caller, parsed.body, nowSec);
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(201, { data: res.dataset });
  }

  const dcrInviteMatch = pathname.match(/^\/v1\/clean-rooms\/([^/]+)\/invites$/);
  if (dcrInviteMatch && method === "POST") {
    const caller = resolveEnterpriseCaller();
    if (!caller) return jsonReply(401, { error: "Authentication required" });
    const denied = checkEnterpriseScope("manage:union");
    if (denied) return denied;
    if (!consumeIpRouteLimit("dcr-invite", clientIp, 60, 15 * 60 * 1000, nowSec)) {
      return jsonReply(429, { error: "Rate limit exceeded for clean-room invites." });
    }
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const res = createCleanRoomInvite(store, safeDecode(dcrInviteMatch[1]), caller, parsed.body, nowSec);
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(201, res);
  }

  const dcrJoinMatch = pathname.match(/^\/v1\/clean-rooms\/([^/]+)\/join$/);
  if (dcrJoinMatch && method === "POST") {
    const caller = resolveEnterpriseCaller();
    if (!caller) return jsonReply(401, { error: "Sign in to redeem a Clean Room invite code." });
    const denied = checkEnterpriseScope("query:union");
    if (denied) return denied;
    if (!consumeIpRouteLimit("dcr-join", clientIp, 20, 15 * 60 * 1000, nowSec)) {
      return jsonReply(429, { error: "Too many invite redemption attempts. Try again later." });
    }
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const inviteCode = typeof parsed.body.inviteCode === "string" ? parsed.body.inviteCode : "";
    const res = joinCleanRoomWithInvite(store, safeDecode(dcrJoinMatch[1]), caller, inviteCode, nowSec);
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, { joined: true, data: res.room });
  }

  const dcrJobMatch = pathname.match(/^\/v1\/clean-rooms\/([^/]+)\/jobs$/);
  if (dcrJobMatch && method === "POST") {
    const caller = resolveEnterpriseCaller();
    if (!caller) return jsonReply(401, { error: "Authentication required" });
    const denied = checkEnterpriseScope("query:union");
    if (denied) return denied;
    if (!consumeIpRouteLimit("dcr-job", `${caller.primaryId}:${clientIp}`, 60, 15 * 60 * 1000, nowSec)) {
      return jsonReply(429, { error: "Rate limit exceeded for clean-room jobs." });
    }
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const res = runCleanRoomJob(store, safeDecode(dcrJobMatch[1]), caller, parsed.body, nowSec, signingSecret);
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, { data: res.result, auditEntry: res.auditEntry });
  }

  const dcrAuditMatch = pathname.match(/^\/v1\/clean-rooms\/([^/]+)\/audit$/);
  if (dcrAuditMatch && method === "GET") {
    const caller = resolveEnterpriseCaller();
    if (!caller) return jsonReply(401, { error: "Authentication required" });
    const denied = checkEnterpriseScope("read:catalog");
    if (denied) return denied;
    const res = getCleanRoomForCaller(store, safeDecode(dcrAuditMatch[1]), caller, nowSec);
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, { data: sanitizeCleanRoomAuditForCaller(res.room, caller) });
  }

  // ==================== 12. COMPLIANCE PROOF-AS-A-SERVICE & SMART CONTACT LISTS ====================
  if (pathname === "/v1/compliance/simulate" && method === "POST") {
    if (!consumeIpRouteLimit("compliance-sim", clientIp, 30, 15 * 60 * 1000, nowSec)) {
      return jsonReply(429, { error: "Rate limit exceeded for compliance proof simulator." });
    }
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    return jsonReply(200, simulateComplianceProof(parsed.body, nowSec));
  }

  const cmpEpochVerifyMatch = pathname.match(/^\/v1\/compliance\/epochs\/([^/]+)\/verify$/);
  if (cmpEpochVerifyMatch && method === "GET") {
    const res = verifyComplianceEpochPublic(store, safeDecode(cmpEpochVerifyMatch[1]));
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, res.result, { "Cache-Control": "public, max-age=60" });
  }

  const cmpProofVerifyMatch = pathname.match(/^\/v1\/compliance\/proofs\/([^/]+)\/verify$/);
  if (cmpProofVerifyMatch && method === "GET") {
    const res = await verifyConsentProofPublicAsync(store, safeDecode(cmpProofVerifyMatch[1]));
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, res.result, { "Cache-Control": "public, max-age=60" });
  }

  const canAccessComplianceDeployment = (deploymentId: string, requiredScope: AgentKeyScope) => {
    const dep = Object.hasOwn(store.state.deployments, deploymentId)
      ? store.state.deployments[deploymentId]
      : undefined;
    if (!dep) return { ok: false as const, status: 404, error: "Deployment not found" };
    if (isNodeOperator) return { ok: true as const, dep };
    if (!session && !agentKey) {
      return { ok: false as const, status: 401, error: "Authentication required" };
    }
    const zeroAddr = "0x0000000000000000000000000000000000000000";
    const hasVerifiedOwner = Boolean(
      (dep.ownerPrivyId && dep.ownerPrivyId.trim()) ||
      (dep.ownerVerifiedWallet && dep.ownerVerifiedWallet.trim() && dep.ownerVerifiedWallet.toLowerCase() !== zeroAddr)
    );
    if (agentKey) {
      if (!hasAgentScope(agentKey, requiredScope)) {
        return { ok: false as const, status: 403, error: `Forbidden: ${requiredScope} scope required` };
      }
      const tenant = agentKey.tenantId.trim().toLowerCase();
      const candidateFields = hasVerifiedOwner
        ? [dep.id, dep.ownerPrivyId, dep.ownerVerifiedWallet]
        : [dep.id, dep.adminAddress, dep.ownerEmail];
      const ownsTenant = candidateFields.some(
        (v) => v && v.toLowerCase() === tenant && v.toLowerCase() !== zeroAddr
      );
      if (ownsTenant) return { ok: true as const, dep };
      return { ok: false as const, status: 403, error: "Forbidden: deployment access denied" };
    }
    if (session) {
      const sPrivy = (session.privyUserId || "").toLowerCase();
      const sWallet = (session.verifiedWallet || "").toLowerCase();
      const sSub = (session.subject || "").toLowerCase();
      const dPrivy = (dep.ownerPrivyId || "").toLowerCase();
      const dVerified = (dep.ownerVerifiedWallet || "").toLowerCase();
      if (hasVerifiedOwner) {
        const matchedVerified =
          (sPrivy && dPrivy && sPrivy === dPrivy) ||
          (sWallet && sWallet !== zeroAddr && dVerified && dVerified !== zeroAddr && sWallet === dVerified) ||
          (sSub && sSub !== zeroAddr && ((dPrivy && sSub === dPrivy) || (dVerified && dVerified !== zeroAddr && sSub === dVerified)));
        if (matchedVerified) return { ok: true as const, dep };
        return { ok: false as const, status: 403, error: "Forbidden: deployment owner access required" };
      }
      const dAdmin = (dep.adminAddress || "").toLowerCase();
      const dEmail = (dep.ownerEmail || "").toLowerCase();
      const matchedLegacy =
        (sWallet && sWallet !== zeroAddr && dAdmin && dAdmin !== zeroAddr && sWallet === dAdmin) ||
        (sSub && sSub !== zeroAddr && dEmail && sSub === dEmail);
      if (matchedLegacy) return { ok: true as const, dep };
    }
    return { ok: false as const, status: 403, error: "Forbidden: deployment owner access required" };
  };

  if (pathname === "/v1/compliance/opt-ins" && method === "POST") {
    if (!consumeIpRouteLimit("compliance-optin", clientIp, 120, 15 * 60 * 1000, nowSec)) {
      return jsonReply(429, { error: "Rate limit exceeded for compliance opt-in ingestion." });
    }
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const depId = typeof parsed.body.deploymentId === "string" ? parsed.body.deploymentId.trim() : "";
    const isOwnerOrOperator = Boolean(
      isNodeOperator ||
      (depId && (session || (agentKey && hasAgentScope(agentKey, "write:signals"))) && canAccessComplianceDeployment(depId, "write:signals").ok)
    );
    const writeAuth = verifyComplianceWriteAuth({
      store,
      deploymentId: depId,
      headers,
      hasValidApiKey,
      isOwnerOrOperator,
    });
    if (!writeAuth.ok) {
      return jsonReply(writeAuth.status, { error: writeAuth.error });
    }
    const res = await recordComplianceOptIn({
      store,
      piiCrypto,
      defraClient: ctx.defraClient,
      rawBody: parsed.body,
      headers,
      nowSec,
      apiBaseUrl,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    const { manifestHash } = buildDomainConsentManifest({
      store,
      deploymentId: res.consent.deploymentId,
      apiBaseUrl,
    });
    await emitSignedWebhookEvent(
      store,
      "compliance.opt_in_recorded",
      {
        deploymentId: res.consent.deploymentId,
        consentId: res.consent.consentId,
        subjectHash: res.consent.subjectHash,
        listSlug: res.consent.listSlug,
        purposes: res.consent.purposes,
        jurisdiction: res.consent.jurisdiction,
        channel: res.consent.channel || "web",
        consentProofHash: res.consent.consentProofHash,
        manifestHash,
        consentTimestampIso: res.consent.consentTimestampIso,
        verifyUrl: res.verifyUrl,
        piiFields: 0,
      },
      nowSec,
      ctx.outboundFetchOpts,
      piiCrypto
    );
    const postSslHeaders = buildPostSslHeaders({
      consentProofHash: res.consent.consentProofHash,
      receiptId: res.consent.consentId,
      manifestHash,
    });
    return jsonReply(res.status, {
      saved: true,
      consent: res.consent,
      verifyUrl: res.verifyUrl,
      outboundHeaders: postSslHeaders,
    }, { "Cache-Control": "no-store", ...postSslHeaders });
  }

  if (pathname === "/v1/compliance/revocations" && method === "POST") {
    if (!consumeIpRouteLimit("compliance-revoke", clientIp, 120, 15 * 60 * 1000, nowSec)) {
      return jsonReply(429, { error: "Rate limit exceeded for compliance revocation ingestion." });
    }
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const depId = typeof parsed.body.deploymentId === "string" ? parsed.body.deploymentId.trim() : "";
    const isOwnerOrOperator = Boolean(
      isNodeOperator ||
      (depId && (session || (agentKey && hasAgentScope(agentKey, "write:signals"))) && canAccessComplianceDeployment(depId, "write:signals").ok)
    );
    const writeAuth = verifyComplianceWriteAuth({
      store,
      deploymentId: depId,
      headers,
      hasValidApiKey,
      isOwnerOrOperator,
    });
    if (!writeAuth.ok) {
      return jsonReply(writeAuth.status, { error: writeAuth.error });
    }
    const res = await recordComplianceRevocationAsync({ store, rawBody: parsed.body, headers, nowSec });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    initRevocationChain({
      store,
      deploymentId: res.deploymentId,
      subjectHash: res.subjectHash,
      revocationProofHash: res.revocationProofHash,
      revokedTimestampIso: res.revokedTimestampIso,
      nowSec,
    });
    const { manifestHash } = buildDomainConsentManifest({
      store,
      deploymentId: res.deploymentId,
      apiBaseUrl,
    });
    const deliveries = await emitSignedWebhookEvent(
      store,
      "compliance.revoked",
      {
        deploymentId: res.deploymentId,
        subjectHash: res.subjectHash,
        revocationProofHash: res.revocationProofHash,
        manifestHash,
        revokedTimestampIso: res.revokedTimestampIso,
        action: "suppress_and_erase",
        piiFields: 0,
      },
      nowSec,
      ctx.outboundFetchOpts,
      piiCrypto
    );
    const ag = ensureAgenticState(store);
    for (const del of deliveries) {
      const whRec = Object.hasOwn(ag.webhooks, del.webhookId) ? ag.webhooks[del.webhookId] : undefined;
      // Record ONLY deployment-scoped webhooks on public Deletion Certificates (never leak global operator hostnames!)
      if (!whRec || whRec.deploymentId !== res.deploymentId) continue;
      recordProcessorRevocationAck({
        store,
        revocationProofHash: res.revocationProofHash,
        processorId: del.webhookId.toLowerCase().replace(/[^a-z0-9_-]/g, "_").slice(0, 32),
        processorName: (() => {
          try {
            return new URL(del.url).hostname;
          } catch {
            return del.webhookId;
          }
        })(),
        status: del.delivered ? "acked" : "failed",
        ackHash: del.delivered ? del.responseAckHash : undefined,
        nowSec,
        verifiedBy: "webhook_response",
      });
    }
    const postSslHeaders = buildPostSslHeaders({
      consentProofHash: res.revocationProofHash,
      manifestHash,
    });
    const cleanApi = apiBaseUrl.replace(/\/+$/, "");
    return jsonReply(res.status, {
      ...res,
      deletionCertificateUrl: `${cleanApi}/v1/compliance/revocations/${res.revocationProofHash}/certificate`,
      outboundHeaders: postSslHeaders,
    }, { "Cache-Control": "no-store", ...postSslHeaders });
  }

  // ==================== 12B. POST-SSL PROTOCOL (MANIFEST, TIERS, HEADERS & DELETION CERTS) ====================
  if (pathname === "/v1/compliance/legal-text" && method === "GET") {
    const rawJur = (url.searchParams.get("jurisdiction") || "AUTO").trim().toUpperCase();
    const channel = (url.searchParams.get("channel") || "").trim().toLowerCase();
    const purposes = (url.searchParams.get("purposes") || "")
      .split(",")
      .map((p) => p.trim().toLowerCase())
      .filter(Boolean);
    const detected = detectJurisdictionFromHeaders({ headers, channel, purposes });
    const activeJur =
      rawJur === "GDPR" || rawJur === "CCPA" || rawJur === "TCPA" || rawJur === "EU_AI_ACT" || rawJur === "GLOBAL"
        ? rawJur
        : detected.jurisdiction;
    return jsonReply(200, {
      detected,
      active: getRegionalLegalTemplate(activeJur),
      all: listAllRegionalLegalTemplates(),
    }, { "Cache-Control": "public, max-age=60" });
  }

  if (pathname === "/v1/compliance/tiers" && method === "GET") {
    const stripeEnabled = isStripeConfigured();
    const stripeWebhookConfigured = isStripeWebhookConfigured();
    return jsonReply(
      200,
      {
        ...getComplianceTiers(),
        checkoutEnabled: true,
        stripeEnabled,
        stripeWebhookConfigured,
        paymentRails: stripeEnabled && stripeWebhookConfigured ? ["stripe", "x402-usdc"] : ["x402-usdc"],
        paymentProtocol: "x402",
        network: "solana:mainnet-beta",
        treasuryRecipient: resolveComplianceTreasuryRecipient(store),
        relayProvider: detectConfiguredRelayProvider(),
        freeLifetimeRecords: FREE_LIFETIME_CONSENT_RECORDS,
        paygMaxMonthlyRecords: PAYG_MAX_MONTHLY_CONSENT_RECORDS,
        pricePerRecordUsd: PAYG_PRICE_PER_RECORD_USD,
        enterpriseContactEmail: ENTERPRISE_CONTACT_EMAIL,
        creditPacks: Object.values(COMPLIANCE_CREDIT_PACKS),
        plans: Object.values(COMPLIANCE_SAAS_PLANS),
      },
      { "Cache-Control": "public, max-age=60" }
    );
  }

  const cmpCreditsPurchaseMatch = pathname.match(/^\/v1\/compliance\/deployments\/([^/]+)\/credits\/purchase$/);
  if (cmpCreditsPurchaseMatch && method === "POST") {
    if (!consumeIpRouteLimit("compliance-billing", clientIp, 20, 15 * 60 * 1000, nowSec)) {
      return jsonReply(429, { error: "Rate limit exceeded for compliance billing requests." });
    }
    const depId = safeDecode(cmpCreditsPurchaseMatch[1]);
    const authz = canAccessComplianceDeployment(depId, "manage:union");
    if (!authz.ok) return jsonReply(authz.status, { error: authz.error });
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const subActorId = isNodeOperator ? "operator" : session ? session.subject : actorId;
    const subTenantId = agentKey?.tenantId || subActorId;
    const res = await mintOrChallengeComplianceCreditPack({
      store,
      deploymentId: depId,
      input: parsed.body,
      headers,
      actorId: subActorId,
      tenantId: subTenantId,
      nowSec,
      signingSecret,
      paymentVerifier: ctx.paymentVerifier,
      enforceAgentCeiling: Boolean(agentKey && !isNodeOperator && !session),
    });
    return jsonReply(res.status, res.body, res.extraHeaders);
  }

  const cmpStripeCreditCheckoutMatch = pathname.match(/^\/v1\/compliance\/deployments\/([^/]+)\/stripe\/credit-checkout$/);
  if (cmpStripeCreditCheckoutMatch && method === "POST") {
    if (!consumeIpRouteLimit("compliance-billing", clientIp, 20, 15 * 60 * 1000, nowSec)) {
      return jsonReply(429, { error: "Rate limit exceeded for compliance billing requests." });
    }
    const depId = safeDecode(cmpStripeCreditCheckoutMatch[1]);
    const authz = canAccessComplianceDeployment(depId, "manage:union");
    if (!authz.ok) return jsonReply(authz.status, { error: authz.error });
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const subActorId = isNodeOperator ? "operator" : session ? session.subject : actorId;
    const subTenantId = agentKey?.tenantId || subActorId;
    const depRecord = store.state.deployments[depId];
    const buyerEmail =
      (typeof parsed.body.email === "string" && parsed.body.email.trim()) ||
      (typeof depRecord?.ownerEmail === "string" ? depRecord.ownerEmail.trim() : "");
    const res = await createStripeCreditCheckoutSession({
      store,
      deploymentId: depId,
      input: parsed.body,
      headers,
      actorId: subActorId,
      tenantId: subTenantId,
      buyerEmail: buyerEmail || undefined,
      nowSec,
      fetchImpl: ctx.outboundFetchOpts?.fetchImpl,
    });
    return jsonReply(res.status, res.body);
  }

  const cmpStripeCreditConfirmMatch = pathname.match(/^\/v1\/compliance\/deployments\/([^/]+)\/stripe\/credit-confirm$/);
  if (cmpStripeCreditConfirmMatch && method === "POST") {
    if (!consumeIpRouteLimit("compliance-billing", clientIp, 20, 15 * 60 * 1000, nowSec)) {
      return jsonReply(429, { error: "Rate limit exceeded for compliance billing requests." });
    }
    const depId = safeDecode(cmpStripeCreditConfirmMatch[1]);
    const authz = canAccessComplianceDeployment(depId, "manage:union");
    if (!authz.ok) return jsonReply(authz.status, { error: authz.error });
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const subActorId = isNodeOperator ? "operator" : session ? session.subject : actorId;
    const res = await confirmStripeCreditCheckoutSession({
      store,
      deploymentId: depId,
      input: parsed.body,
      actorId: subActorId,
      nowSec,
      signingSecret,
      fetchImpl: ctx.outboundFetchOpts?.fetchImpl,
    });
    return jsonReply(res.status, res.body);
  }

  const cmpPlanStatusMatch = pathname.match(/^\/v1\/compliance\/deployments\/([^/]+)\/plan$/);
  if (cmpPlanStatusMatch && method === "GET") {
    const depId = safeDecode(cmpPlanStatusMatch[1]);
    const authz = canAccessComplianceDeployment(depId, "read:catalog");
    if (!authz.ok) return jsonReply(authz.status, { error: authz.error });
    return jsonReply(200, getCompliancePlanStatus(store, depId, nowSec), { "Cache-Control": "no-store" });
  }

  const cmpSubscribeMatch = pathname.match(/^\/v1\/compliance\/deployments\/([^/]+)\/subscribe$/);
  if (cmpSubscribeMatch && method === "POST") {
    if (!consumeIpRouteLimit("compliance-billing", clientIp, 20, 15 * 60 * 1000, nowSec)) {
      return jsonReply(429, { error: "Rate limit exceeded for compliance billing requests." });
    }
    const depId = safeDecode(cmpSubscribeMatch[1]);
    const authz = canAccessComplianceDeployment(depId, "manage:union");
    if (!authz.ok) return jsonReply(authz.status, { error: authz.error });
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const subActorId = isNodeOperator ? "operator" : session ? session.subject : actorId;
    const subTenantId = agentKey?.tenantId || subActorId;
    const res = await mintOrChallengeCompliancePlan({
      store,
      deploymentId: depId,
      input: parsed.body,
      headers,
      actorId: subActorId,
      tenantId: subTenantId,
      nowSec,
      signingSecret,
      paymentVerifier: ctx.paymentVerifier,
      enforceAgentCeiling: Boolean(agentKey && !isNodeOperator && !session),
    });
    return jsonReply(res.status, res.body, res.extraHeaders);
  }

  const cmpStripeCheckoutMatch = pathname.match(/^\/v1\/compliance\/deployments\/([^/]+)\/stripe\/checkout$/);
  if (cmpStripeCheckoutMatch && method === "POST") {
    if (!consumeIpRouteLimit("compliance-billing", clientIp, 20, 15 * 60 * 1000, nowSec)) {
      return jsonReply(429, { error: "Rate limit exceeded for compliance billing requests." });
    }
    const depId = safeDecode(cmpStripeCheckoutMatch[1]);
    const authz = canAccessComplianceDeployment(depId, "manage:union");
    if (!authz.ok) return jsonReply(authz.status, { error: authz.error });
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const subActorId = isNodeOperator ? "operator" : session ? session.subject : actorId;
    const subTenantId = agentKey?.tenantId || subActorId;
    const depRecord = store.state.deployments[depId];
    const buyerEmail =
      (typeof parsed.body.email === "string" && parsed.body.email.trim()) ||
      (typeof depRecord?.ownerEmail === "string" ? depRecord.ownerEmail.trim() : "");
    const res = await createStripeCheckoutSession({
      store,
      deploymentId: depId,
      input: parsed.body,
      headers,
      actorId: subActorId,
      tenantId: subTenantId,
      buyerEmail: buyerEmail || undefined,
      fetchImpl: ctx.outboundFetchOpts?.fetchImpl,
    });
    return jsonReply(res.status, res.body);
  }

  const cmpStripeConfirmMatch = pathname.match(/^\/v1\/compliance\/deployments\/([^/]+)\/stripe\/confirm$/);
  if (cmpStripeConfirmMatch && method === "POST") {
    if (!consumeIpRouteLimit("compliance-billing", clientIp, 20, 15 * 60 * 1000, nowSec)) {
      return jsonReply(429, { error: "Rate limit exceeded for compliance billing requests." });
    }
    const depId = safeDecode(cmpStripeConfirmMatch[1]);
    const authz = canAccessComplianceDeployment(depId, "manage:union");
    if (!authz.ok) return jsonReply(authz.status, { error: authz.error });
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const subActorId = isNodeOperator ? "operator" : session ? session.subject : actorId;
    const subTenantId = agentKey?.tenantId || subActorId;
    const res = await confirmStripeCheckoutSession({
      store,
      deploymentId: depId,
      input: parsed.body,
      actorId: subActorId,
      tenantId: subTenantId,
      nowSec,
      signingSecret,
      fetchImpl: ctx.outboundFetchOpts?.fetchImpl,
    });
    return jsonReply(res.status, res.body);
  }

  const cmpStripePortalMatch = pathname.match(/^\/v1\/compliance\/deployments\/([^/]+)\/stripe\/portal$/);
  if (cmpStripePortalMatch && method === "POST") {
    if (!consumeIpRouteLimit("compliance-billing", clientIp, 20, 15 * 60 * 1000, nowSec)) {
      return jsonReply(429, { error: "Rate limit exceeded for compliance billing requests." });
    }
    const depId = safeDecode(cmpStripePortalMatch[1]);
    const authz = canAccessComplianceDeployment(depId, "manage:union");
    if (!authz.ok) return jsonReply(authz.status, { error: authz.error });
    const res = await createStripeBillingPortalSession({
      store,
      deploymentId: depId,
      headers,
      nowSec,
      fetchImpl: ctx.outboundFetchOpts?.fetchImpl,
    });
    return jsonReply(res.status, res.body);
  }

  if (pathname === "/v1/compliance/stripe/webhook" && method === "POST") {
    const res = handleStripeWebhookEvent({
      store,
      rawBody: typeof rawBody === "string" ? rawBody : "",
      headers,
      nowSec,
      signingSecret,
    });
    return jsonReply(res.status, res.body);
  }

  if (pathname === "/v1/compliance/subscriptions" && method === "GET") {
    if (!isNodeOperator && !session && !agentKey) {
      return jsonReply(401, { error: "Unauthorized" });
    }
    const ag = ensureAgenticState(store);
    const callerActor = isNodeOperator ? "operator" : session ? session.subject : actorId;
    const subs = Object.values(ag.complianceSubscriptions || {})
      .filter((s) => isNodeOperator || s.buyerActorId === callerActor)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 50);
    return jsonReply(200, { subscriptions: subs }, { "Cache-Control": "no-store" });
  }

  if (pathname === "/v1/compliance/manifest/verify" && method === "POST") {
    if (!consumeIpRouteLimit("compliance-manifest-verify", clientIp, 120, 15 * 60 * 1000, nowSec)) {
      return jsonReply(429, { error: "Rate limit exceeded for manifest verification." });
    }
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const result = await verifyRemoteOrInlineManifest(parsed.body, ctx.outboundFetchOpts);
    return jsonReply(200, result, { "Cache-Control": "no-store" });
  }

  if (pathname === "/v1/compliance/headers/verify" && method === "GET") {
    const proofHeader =
      (typeof headers["x-ftdp-consent-proof"] === "string" ? headers["x-ftdp-consent-proof"].trim() : "") ||
      (url.searchParams.get("consentProofHash") || "").trim();
    if (!proofHeader) {
      return jsonReply(400, { error: "Provide X-FTDP-Consent-Proof header or ?consentProofHash=0x..." });
    }
    const checked = await verifyConsentProofPublicAsync(store, proofHeader);
    if (!checked.ok) return jsonReply(checked.status, { error: checked.error });
    return jsonReply(200, { headerVerified: true, ...checked.result }, {
      "Cache-Control": "public, max-age=30",
      ...buildPostSslHeaders({ consentProofHash: checked.result.consentProofHash, receiptId: checked.result.consentId }),
    });
  }

  const cmpManifestMatch = pathname.match(/^\/v1\/compliance\/deployments\/([^/]+)\/manifest$/);
  if (cmpManifestMatch && method === "GET") {
    const depId = safeDecode(cmpManifestMatch[1]);
    if (!Object.hasOwn(store.state.deployments, depId)) {
      return jsonReply(404, { error: "Deployment not found" });
    }
    const built = buildDomainConsentManifest({ store, deploymentId: depId, apiBaseUrl });
    return jsonReply(200, built, {
      "Cache-Control": "public, max-age=60",
      ...buildPostSslHeaders({ manifestHash: built.manifestHash }),
    });
  }
  if (cmpManifestMatch && method === "PUT") {
    const depId = safeDecode(cmpManifestMatch[1]);
    const authz = canAccessComplianceDeployment(depId, "manage:union");
    if (!authz.ok) return jsonReply(authz.status, { error: authz.error });
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const res = upsertDomainConsentManifest({
      store,
      deploymentId: depId,
      rawBody: parsed.body,
      nowSec,
      apiBaseUrl,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, res, { "Cache-Control": "no-store" });
  }

  const cmpRevAckMatch = pathname.match(/^\/v1\/compliance\/revocations\/([^/]+)\/ack$/);
  if (cmpRevAckMatch && method === "POST") {
    const revHash = safeDecode(cmpRevAckMatch[1]).toLowerCase();
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const ag = ensureAgenticState(store);
    const chain =
      ag.revocationChains && Object.hasOwn(ag.revocationChains, revHash)
        ? ag.revocationChains[revHash]
        : undefined;
    if (!chain) return jsonReply(404, { error: "Revocation proof hash not found" });
    const isOwnerOrOperator = Boolean(
      isNodeOperator ||
      ((session || (agentKey && hasAgentScope(agentKey, "write:signals"))) &&
        canAccessComplianceDeployment(chain.deploymentId, "write:signals").ok)
    );
    const writeAuth = verifyComplianceWriteAuth({
      store,
      deploymentId: chain.deploymentId,
      headers,
      hasValidApiKey,
      isOwnerOrOperator,
    });
    if (!writeAuth.ok) return jsonReply(writeAuth.status, { error: writeAuth.error });
    const processorId = typeof parsed.body.processorId === "string" ? parsed.body.processorId : "";
    const res = recordProcessorRevocationAck({
      store,
      revocationProofHash: revHash,
      processorId,
      processorName: typeof parsed.body.processorName === "string" ? parsed.body.processorName : undefined,
      status: parsed.body.status === "failed" ? "failed" : "acked",
      ackHash: typeof parsed.body.ackHash === "string" ? parsed.body.ackHash : undefined,
      nowSec,
      verifiedBy: isNodeOperator ? "operator" : "owner_self_attested",
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, { ok: true, ack: res.ack, certificateStatus: res.chain.certificateStatus }, { "Cache-Control": "no-store" });
  }

  const cmpRevCertMatch = pathname.match(/^\/v1\/compliance\/revocations\/([^/]+)\/certificate$/);
  if (cmpRevCertMatch && method === "GET") {
    const revHash = safeDecode(cmpRevCertMatch[1]);
    const res = buildDeletionCertificate(store, revHash);
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, res.certificate, { "Cache-Control": "public, max-age=30" });
  }

  const cmpRevListMatch = pathname.match(/^\/v1\/compliance\/deployments\/([^/]+)\/revocations$/);
  if (cmpRevListMatch && method === "GET") {
    const depId = safeDecode(cmpRevListMatch[1]);
    const authz = canAccessComplianceDeployment(depId, "read:catalog");
    if (!authz.ok) return jsonReply(authz.status, { error: authz.error });
    const ag = ensureAgenticState(store);
    const chains = Object.values(ag.revocationChains || {})
      .filter((c) => c.deploymentId === depId)
      .sort((a, b) => b.revokedAtSec - a.revokedAtSec)
      .slice(0, 50)
      .map((c) => {
        const built = buildDeletionCertificate(store, c.revocationProofHash);
        return built.ok ? built.certificate : null;
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
    return jsonReply(200, { deploymentId: depId, certificates: chains }, { "Cache-Control": "no-store" });
  }

  const cmpWebhooksMatch = pathname.match(/^\/v1\/compliance\/deployments\/([^/]+)\/webhooks$/);
  if (cmpWebhooksMatch && method === "GET") {
    const depId = safeDecode(cmpWebhooksMatch[1]);
    const authz = canAccessComplianceDeployment(depId, "read:catalog");
    if (!authz.ok) return jsonReply(authz.status, { error: authz.error });
    const ag = ensureAgenticState(store);
    const list = Object.values(ag.webhooks)
      .filter((w) => w.deploymentId === depId)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(({ secret: _s, encryptedSecret: _enc, kmsKeyVersion: _kv, secretPrefix, ...pub }) => ({
        ...pub,
        secretPrefix: maskWebhookSecret(_s, secretPrefix),
      }));
    return jsonReply(200, { deploymentId: depId, data: list }, { "Cache-Control": "no-store" });
  }
  if (cmpWebhooksMatch && method === "POST") {
    if (!consumeIpRouteLimit("compliance-webhook-create", clientIp, 20, 15 * 60 * 1000, nowSec)) {
      return jsonReply(429, { error: "Rate limit exceeded for creating compliance webhooks." });
    }
    const depId = safeDecode(cmpWebhooksMatch[1]);
    const authz = canAccessComplianceDeployment(depId, "manage:union");
    if (!authz.ok) return jsonReply(authz.status, { error: authz.error });
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const targetUrl = typeof parsed.body.url === "string" ? parsed.body.url.trim() : "";
    if (!targetUrl) return jsonReply(400, { error: "url is required" });
    try {
      await assertSafeExternalUrl(targetUrl, ctx.outboundFetchOpts?.lookupAll);
    } catch (err) {
      return jsonReply(400, { error: err instanceof Error ? err.message : "Unsafe webhook URL" });
    }
    const allowedCmpEvents = new Set<WebhookEventName>([
      "compliance.opt_in_recorded",
      "compliance.revoked",
      "compliance.blind_campaign_sent",
    ]);
    const rawEvents = Array.isArray(parsed.body.events)
      ? parsed.body.events
      : ["compliance.opt_in_recorded", "compliance.revoked"];
    const events = Array.from(
      new Set(
        rawEvents.filter((e): e is WebhookEventName => typeof e === "string" && allowedCmpEvents.has(e as WebhookEventName))
      )
    );
    if (events.length === 0) {
      return jsonReply(400, { error: "Select at least one compliance webhook event" });
    }
    const ag = ensureAgenticState(store);
    const existingCount = Object.values(ag.webhooks).filter((w) => w.deploymentId === depId).length;
    if (existingCount >= 20) {
      return jsonReply(400, { error: "Maximum 20 webhooks per site deployment" });
    }
    const id = `wh_${crypto.randomBytes(8).toString("hex")}`;
    const secret =
      typeof parsed.body.secret === "string" && parsed.body.secret.trim().length >= 16
        ? parsed.body.secret.trim()
        : `whsec_${crypto.randomBytes(24).toString("hex")}`;
    const enc = piiCrypto.encrypt(`webhook:${id}`, { secret });
    ag.webhooks[id] = {
      id,
      deploymentId: depId,
      url: targetUrl,
      events,
      encryptedSecret: enc.piiCiphertext,
      kmsKeyVersion: enc.kmsKeyVersion,
      secretPrefix: maskWebhookSecret(secret),
      active: true,
      createdAt: nowSec,
    };
    store.persist();
    return jsonReply(201, {
      data: {
        id,
        deploymentId: depId,
        url: targetUrl,
        events,
        secret,
        secretPrefix: maskWebhookSecret(secret),
        active: true,
        createdAt: nowSec,
      },
    });
  }

  const cmpWebhookItemMatch = pathname.match(/^\/v1\/compliance\/deployments\/([^/]+)\/webhooks\/([^/]+)(\/test)?$/);
  if (cmpWebhookItemMatch) {
    const depId = safeDecode(cmpWebhookItemMatch[1]);
    const whId = safeDecode(cmpWebhookItemMatch[2]);
    const isTest = Boolean(cmpWebhookItemMatch[3]);
    const authz = canAccessComplianceDeployment(depId, "manage:union");
    if (!authz.ok) return jsonReply(authz.status, { error: authz.error });
    const ag = ensureAgenticState(store);
    const wh = Object.hasOwn(ag.webhooks, whId) ? ag.webhooks[whId] : undefined;
    if (!wh || wh.deploymentId !== depId) {
      return jsonReply(404, { error: "Webhook not found for this deployment" });
    }
    if (!isTest && method === "DELETE") {
      delete ag.webhooks[whId];
      store.persist();
      return jsonReply(200, { deleted: true, id: whId });
    }
    if (isTest && method === "POST") {
      if (!consumeIpRouteLimit("compliance-webhook-test", clientIp, 10, 60 * 1000, nowSec)) {
        return jsonReply(429, { error: "Rate limit exceeded for webhook test pings." });
      }
      const deliveries = await emitSignedWebhookEvent(
        store,
        wh.events[0] || "compliance.opt_in_recorded",
        {
          test: true,
          deploymentId: depId,
          message: "FTDP Compliance Suite webhook verification ping",
          piiFields: 0,
        },
        nowSec,
        ctx.outboundFetchOpts,
        piiCrypto,
        { onlyWebhookId: whId }
      );
      const delivery = deliveries[0] || { webhookId: whId, url: wh.url, delivered: false, error: "Not dispatched" };
      return jsonReply(200, { ok: delivery.delivered, delivery }, { "Cache-Control": "no-store" });
    }
  }

  if (pathname === "/v1/compliance/check" && method === "POST") {
    if (!consumeIpRouteLimit("compliance-check", clientIp, 300, 15 * 60 * 1000, nowSec)) {
      return jsonReply(429, { error: "Rate limit exceeded for compliance send-gate checks." });
    }
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const depId = typeof parsed.body.deploymentId === "string" ? parsed.body.deploymentId.trim() : "";
    const isOwnerOrOperator = Boolean(
      isNodeOperator ||
      (depId &&
        (session || (agentKey && (hasAgentScope(agentKey, "read:catalog") || hasAgentScope(agentKey, "write:signals")))) &&
        (canAccessComplianceDeployment(depId, "read:catalog").ok || canAccessComplianceDeployment(depId, "write:signals").ok))
    );
    const writeAuth = verifyComplianceWriteAuth({
      store,
      deploymentId: depId,
      headers,
      hasValidApiKey,
      isOwnerOrOperator,
    });
    if (!writeAuth.ok) {
      return jsonReply(writeAuth.status, { error: writeAuth.error });
    }
    const res = await checkSendGateAsync({ store, rawBody: parsed.body, nowSec, apiBaseUrl });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(res.status, res, { "Cache-Control": "no-store" });
  }

  const cmpOverviewMatch = pathname.match(/^\/v1\/compliance\/deployments\/([^/]+)\/overview$/);
  if (cmpOverviewMatch && method === "GET") {
    const depId = safeDecode(cmpOverviewMatch[1]);
    const authz = canAccessComplianceDeployment(depId, "read:catalog");
    if (!authz.ok) return jsonReply(authz.status, { error: authz.error });
    return jsonReply(200, await getComplianceDeploymentOverviewAsync(store, depId, apiBaseUrl), { "Cache-Control": "no-store" });
  }

  const cmpPluginsMatch = pathname.match(/^\/v1\/compliance\/deployments\/([^/]+)\/plugins$/);
  if (cmpPluginsMatch && method === "GET") {
    const depId = safeDecode(cmpPluginsMatch[1]);
    const authz = canAccessComplianceDeployment(depId, "read:catalog");
    if (!authz.ok) return jsonReply(authz.status, { error: authz.error });
    return jsonReply(200, buildCompliancePluginTemplates(depId, apiBaseUrl), { "Cache-Control": "no-store" });
  }

  const cmpContactsMatch = pathname.match(/^\/v1\/compliance\/deployments\/([^/]+)\/smart-contacts$/);
  if (cmpContactsMatch && method === "GET") {
    const depId = safeDecode(cmpContactsMatch[1]);
    const rawFmt = (url.searchParams.get("format") || "json").trim().toLowerCase();
    const fmt: SmartContactExportFormat =
      rawFmt === "csv" ||
      rawFmt === "hubspot" ||
      rawFmt === "klaviyo" ||
      rawFmt === "mailchimp" ||
      rawFmt === "zapier" ||
      rawFmt === "suppression"
        ? rawFmt
        : "json";
    // Require elevated scope (`export:contacts` or `manage:union`) for PII-bearing export formats;
    // `read:catalog` is restricted strictly to zero-PII `suppression`.
    if (fmt === "suppression") {
      const authz = canAccessComplianceDeployment(depId, "read:catalog");
      if (!authz.ok) return jsonReply(authz.status, { error: authz.error });
    } else {
      let requiredExportScope: AgentKeyScope = "manage:union";
      if (agentKey && !isNodeOperator && !session) {
        const hasDedicatedExportScope = hasAgentScope(agentKey, "export:contacts");
        const hasManageScope = hasAgentScope(agentKey, "manage:union");
        if (!hasDedicatedExportScope && !hasManageScope) {
          return jsonReply(403, {
            error: "Forbidden: export:contacts or manage:union scope required for PII-bearing Smart Contact export formats (use format=suppression for zero-PII read:catalog access)",
          });
        }
        if (hasDedicatedExportScope) requiredExportScope = "export:contacts";
      }
      const authz = canAccessComplianceDeployment(depId, requiredExportScope);
      if (!authz.ok) return jsonReply(authz.status, { error: authz.error });
    }
    const exported = await exportSmartContactListAsync({
      store,
      piiCrypto,
      deploymentId: depId,
      listSlug: url.searchParams.get("listSlug") || undefined,
      purpose: url.searchParams.get("purpose") || undefined,
      jurisdiction: url.searchParams.get("jurisdiction") || undefined,
      format: fmt,
      apiBaseUrl,
    });
    if (exported.format === "csv") {
      return {
        status: 200,
        headers: {
          ...baseHeaders,
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="ftdp-smart-contacts-${depId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24)}.csv"`,
          "Cache-Control": "no-store",
        },
        body: exported.body,
      };
    }
    return jsonReply(200, exported, { "Cache-Control": "no-store" });
  }

  if (pathname === "/v1/compliance/blind-campaigns" && method === "POST") {
    if (!consumeIpRouteLimit("compliance-blind-campaign", clientIp, 30, 15 * 60 * 1000, nowSec)) {
      return jsonReply(429, { error: "Rate limit exceeded for blind email/OfferBox campaigns." });
    }
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const depId = typeof parsed.body.deploymentId === "string" ? parsed.body.deploymentId.trim() : "";
    const authz = canAccessComplianceDeployment(depId, "manage:union");
    if (!authz.ok) return jsonReply(authz.status, { error: authz.error });
    const res = await createBlindCampaign({
      store,
      piiCrypto,
      deploymentId: depId,
      rawBody: parsed.body,
      nowSec,
      outboundFetchOpts: ctx.outboundFetchOpts,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    await emitSignedWebhookEvent(
      store,
      "compliance.blind_campaign_sent",
      {
        deploymentId: res.campaign.deploymentId,
        campaignId: res.campaign.campaignId,
        listSlug: res.campaign.listSlug || null,
        purpose: res.campaign.purpose,
        kind: res.campaign.kind,
        recipientCount: res.campaign.recipientCount,
        deliveredViaRelay: res.campaign.deliveredViaRelay,
        emailsExposedToSender: 0,
      },
      nowSec,
      ctx.outboundFetchOpts,
      piiCrypto
    );
    return jsonReply(res.status, { created: true, campaign: res.campaign }, { "Cache-Control": "no-store" });
  }

  const cmpBlindListMatch = pathname.match(/^\/v1\/compliance\/deployments\/([^/]+)\/blind-campaigns$/);
  if (cmpBlindListMatch && method === "GET") {
    const depId = safeDecode(cmpBlindListMatch[1]);
    const authz = canAccessComplianceDeployment(depId, "read:catalog");
    if (!authz.ok) return jsonReply(authz.status, { error: authz.error });
    return jsonReply(
      200,
      { deploymentId: depId, emailsExposedToSender: 0, campaigns: listBlindCampaignsForDeployment(store, depId) },
      { "Cache-Control": "no-store" }
    );
  }

  const isCallerAuthorizedForSubjectHash = async (subjectHashRaw: string): Promise<boolean> => {
    const sh = subjectHashRaw.trim().toLowerCase();
    if (!/^0x[0-9a-f]{64}$/.test(sh)) return false;
    if (isNodeOperator) return true;
    const ag = ensureAgenticState(store);
    const callerEmail =
      session?.raw && session.raw.email_verified === true && typeof session.raw.email === "string"
        ? session.raw.email.trim().toLowerCase()
        : "";
    const callerWallet = typeof session?.verifiedWallet === "string" ? session.verifiedWallet.trim().toLowerCase() : "";
    // Check ownership of any matching compliance consent deployment OR hash matching caller's verified identity
    const matchingConsents = await store.listComplianceConsentsBySubjectHashesAsync([sh]);
    for (const rec of matchingConsents) {
      if (rec.subjectHash.toLowerCase() !== sh) continue;
      if (canAccessComplianceDeployment(rec.deploymentId, "manage:union").ok) return true;
      if (callerEmail) {
        const expectedEmailHash = `0x${crypto.createHash("sha256").update(`${rec.deploymentId}:contact:${callerEmail}`, "utf8").digest("hex")}`;
        if (expectedEmailHash === sh) return true;
      }
      if (callerWallet) {
        const expectedWalletHash = `0x${crypto.createHash("sha256").update(`${rec.deploymentId}:contact:${callerWallet}`, "utf8").digest("hex")}`;
        if (expectedWalletHash === sh) return true;
      }
    }
    for (const cmp of Object.values(ag.blindCampaigns || {})) {
      if (!cmp.recipientSubjectHashes.some((h) => h.toLowerCase() === sh)) continue;
      if (canAccessComplianceDeployment(cmp.deploymentId, "manage:union").ok) return true;
    }
    return false;
  };

  if (pathname === "/v1/compliance/my-opt-ins" && method === "GET") {
    const allowedCaller = Boolean(
      isNodeOperator ||
      session ||
      (agentKey && hasAgentScope(agentKey, "manage:union"))
    );
    if (!allowedCaller) {
      return jsonReply(401, {
        error: "Unauthorized: sign in or provide operator/manage:union auth to view opt-in history (sync keys and read:catalog keys cannot query subjectHashes)",
      });
    }
    const rawHashes = (url.searchParams.get("subjectHashes") || "").split(",").slice(0, 50);
    const authorizedHashes: string[] = [];
    for (const h of rawHashes) {
      if (await isCallerAuthorizedForSubjectHash(h)) authorizedHashes.push(h);
    }
    if (rawHashes.some((h) => h.trim()) && authorizedHashes.length === 0 && !isNodeOperator) {
      return jsonReply(403, { error: "Forbidden: caller is not authorized for the requested subjectHashes" });
    }
    const items = await lookupCrossSiteOptInsAsync({ store, subjectHashes: authorizedHashes, apiBaseUrl });
    return jsonReply(200, { count: items.length, piiFields: 0, items }, { "Cache-Control": "no-store" });
  }

  if (pathname === "/v1/compliance/offerbox" && method === "GET") {
    const allowedCaller = Boolean(
      isNodeOperator ||
      session ||
      (agentKey && hasAgentScope(agentKey, "manage:union"))
    );
    if (!allowedCaller) {
      return jsonReply(401, {
        error: "Unauthorized: sign in or provide operator/manage:union auth to view OfferBox (sync keys and read:catalog keys cannot query subjectHashes)",
      });
    }
    const rawHashes = (url.searchParams.get("subjectHashes") || "").split(",").slice(0, 50);
    const authorizedHashes: string[] = [];
    for (const h of rawHashes) {
      if (await isCallerAuthorizedForSubjectHash(h)) authorizedHashes.push(h);
    }
    if (rawHashes.some((h) => h.trim()) && authorizedHashes.length === 0 && !isNodeOperator) {
      return jsonReply(403, { error: "Forbidden: caller is not authorized for the requested subjectHashes" });
    }
    const offers = await listOfferBoxForSubjectHashesAsync(store, authorizedHashes);
    return jsonReply(200, { count: offers.length, senderSawYourEmail: false, offers }, { "Cache-Control": "no-store" });
  }

  const offerDismissMatch = pathname.match(/^\/v1\/compliance\/offerbox\/([^/]+)\/dismiss$/);
  if (offerDismissMatch && method === "POST") {
    const allowedCaller = Boolean(
      isNodeOperator ||
      session ||
      (agentKey && hasAgentScope(agentKey, "manage:union"))
    );
    if (!allowedCaller) {
      return jsonReply(401, { error: "Unauthorized: sign in or provide operator/manage:union auth" });
    }
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const subjectHash = typeof parsed.body.subjectHash === "string" ? parsed.body.subjectHash : "";
    if (!(await isCallerAuthorizedForSubjectHash(subjectHash))) {
      return jsonReply(403, { error: "Forbidden: caller is not authorized for this subjectHash" });
    }
    const res = dismissOfferBoxItem({
      store,
      campaignId: safeDecode(offerDismissMatch[1]),
      subjectHash,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, res, { "Cache-Control": "no-store" });
  }

  const cmpProveMatch = pathname.match(/^\/v1\/compliance\/deployments\/([^/]+)\/epochs\/prove$/);
  if (cmpProveMatch && method === "POST") {
    if (!consumeIpRouteLimit("compliance_prove_epoch_ip", clientIp, 5, 60 * 60 * 1000, nowSec)) {
      return jsonReply(429, { error: "rate_limited", message: "Too many epoch prove requests from this IP; retry later." });
    }
    const depId = safeDecode(cmpProveMatch[1]);
    const authz = canAccessComplianceDeployment(depId, "manage:union");
    if (!authz.ok) return jsonReply(authz.status, { error: authz.error });
    if (!consumeIpRouteLimit("compliance_prove_epoch_cooldown", depId, 1, 60_000, nowSec)) {
      return jsonReply(429, { error: "cooldown_active", message: "Please wait at least 60 seconds between forced epoch proofs." });
    }
    if (!consumeIpRouteLimit("compliance_prove_epoch_dep", depId, 5, 60 * 60 * 1000, nowSec)) {
      return jsonReply(429, { error: "rate_limited", message: "Hourly epoch prove limit reached for this deployment (5/hr)." });
    }
    const proved = await proveComplianceEpoch({
      store,
      deploymentId: depId,
      signingSecret,
      nowSec,
      apiBaseUrl,
      defraClient: ctx.defraClient,
      fetchImpl: ctx.outboundFetchOpts?.fetchImpl,
    });
    return jsonReply(201, proved, { "Cache-Control": "no-store" });
  }

  // ==================== 13. OCEAN-INSPIRED USDC-ONLY MARKETPLACE UPGRADES ====================
  // 13A. Fixed passes retired — Pay-Per-Query (x402 USDC) + Enterprise Invoice only
  if (pathname === "/v1/subscriptions/plans" && method === "GET") {
    const ag = ensureAgenticState(store);
    const plans = Object.values(ag.unionCatalog).map((u) => ({
      unionId: u.id,
      name: u.name,
      category: u.category,
      pricePerQueryUsdc: u.pricePerQueryUsdc,
      plans: buildSubscriptionPlansForUnion(u),
    }));
    return jsonReply(
      200,
      {
        currency: "USDC",
        zeroTokensRequired: true,
        pricingModel: "pay-per-query-and-enterprise",
        fixedPassesRetired: true,
        enterpriseContactEmail: ENTERPRISE_CONTACT_EMAIL,
        data: plans,
      },
      { "Cache-Control": "public, max-age=60" }
    );
  }

  if (pathname === "/v1/subscriptions/passes" && method === "GET") {
    if (!agentKey && !session && !isNodeOperator) {
      return jsonReply(401, { error: "Unauthorized: sign in or provide an agent key to list subscription passes" });
    }
    if (agentKey && !hasAgentScope(agentKey, "query:union") && !hasAgentScope(agentKey, "manage:union")) {
      return jsonReply(403, { error: "Forbidden: agent key lacks query:union scope" });
    }
    return jsonReply(200, { data: listSubscriptionPassesForCaller(store, actorId, isNodeOperator) }, { "Cache-Control": "no-store" });
  }

  if (pathname === "/v1/subscriptions/passes" && method === "POST") {
    if (!agentKey && !session && !isNodeOperator) {
      return jsonReply(401, { error: "Unauthorized: sign in or provide an agent key to mint a USDC subscription pass" });
    }
    if (agentKey && !hasAgentScope(agentKey, "query:union") && !hasAgentScope(agentKey, "manage:union")) {
      return jsonReply(403, { error: "Forbidden: agent key lacks query:union scope" });
    }
    const parsedBody = parsePlainObjectBody(parseBody);
    if (!parsedBody.ok) return jsonReply(400, { error: parsedBody.error });
    const res = await mintOrChallengeSubscriptionPass({
      store,
      input: parsedBody.body,
      headers,
      actorId,
      tenantId: agentKey?.tenantId || actorId,
      nowSec,
      signingSecret,
      paymentVerifier: ctx.paymentVerifier,
      lookupAll: ctx.outboundFetchOpts?.lookupAll,
    });
    return jsonReply(res.status, res.body, res.extraHeaders);
  }

  const subRevokeMatch = pathname.match(/^\/v1\/subscriptions\/passes\/([^/]+)$/);
  if (subRevokeMatch && method === "DELETE") {
    if (!agentKey && !session && !isNodeOperator) return jsonReply(401, { error: "Unauthorized" });
    if (agentKey && !hasAgentScope(agentKey, "manage:union")) {
      return jsonReply(403, { error: "Forbidden: agent key lacks manage:union scope" });
    }
    const passId = safeDecode(subRevokeMatch[1]);
    const res = revokeSubscriptionPass({ store, passId, actorId, isOperator: isNodeOperator, nowSec });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, { revoked: true, pass: res.pass });
  }

  const subFeedMatch = pathname.match(/^\/v1\/subscriptions\/passes\/([^/]+)\/feed$/);
  if (subFeedMatch && method === "GET") {
    const passId = safeDecode(subFeedMatch[1]);
    const ag = ensureAgenticState(store);
    const passToken =
      typeof headers["x-ftdp-subscription-pass"] === "string"
        ? headers["x-ftdp-subscription-pass"].trim()
        : "";
    let passRecord = passToken ? (() => {
      const check = authenticateSubscriptionPass(store, passToken, "", nowSec);
      return check.ok ? check.pass : null;
    })() : null;
    if (!passRecord) {
      if (passToken) return jsonReply(401, { error: "Invalid, revoked, expired, or exhausted subscription pass token" });
      if (!agentKey && !session && !isNodeOperator) {
        return jsonReply(401, { error: "Unauthorized: supply x-ftdp-subscription-pass header or owner Bearer JWT" });
      }
      if (agentKey && !hasAgentScope(agentKey, "query:union") && !hasAgentScope(agentKey, "manage:union")) {
        return jsonReply(403, { error: "Forbidden: agent key lacks query:union scope" });
      }
      const candidate =
        ag.subscriptionPasses && Object.hasOwn(ag.subscriptionPasses, passId)
          ? ag.subscriptionPasses[passId]
          : undefined;
      if (!candidate) return jsonReply(404, { error: "Subscription pass not found" });
      if (!isNodeOperator && candidate.buyerActorId !== actorId) {
        return jsonReply(403, { error: "Forbidden: caller does not own this subscription pass" });
      }
      if (candidate.status !== "active") return jsonReply(403, { error: "Subscription pass has been revoked" });
      if (nowSec > candidate.expiresAt) return jsonReply(403, { error: "Subscription pass has expired" });
      if (candidate.queriesUsed >= candidate.queryQuota) return jsonReply(429, { error: "Subscription pass query quota exhausted" });
      passRecord = candidate;
    } else if (passRecord.passId !== passId) {
      return jsonReply(403, { error: "Subscription pass token does not match passId" });
    }
    const topicFilter = url.searchParams.get("topic") || undefined;
    const regionFilter = url.searchParams.get("region") || undefined;
    if (regionFilter !== undefined && normalizeRegionCohort(regionFilter) === null) {
      return jsonReply(400, { error: "invalid_region_filter" });
    }
    // Enforce rolling 7-day cross-epoch DP budget keyed by pass owner (never rotatable capability aud)
    const passBudget = checkAndConsumeCrossEpochBudget(store, {
      unionId: passRecord.unionId,
      topicFilter,
      regionFilter,
      buyerKey: passRecord.buyerActorId || actorId,
      nowSec,
      strict: ctx.antiReconstructionStrict,
      dryRun: false,
    });
    if (!passBudget.allowed) {
      return jsonReply(429, {
        error: passBudget.error || "cross_epoch_privacy_budget_exhausted",
        retryAfterSec: passBudget.retryAfterSec,
      });
    }
    const feed = buildSubscriptionFeedPayload({
      store,
      pass: passRecord,
      topicFilter,
      regionFilter,
      nowSec,
      signingSecret,
      antiReconstructionStrict: ctx.antiReconstructionStrict,
    });
    if ((url.searchParams.get("format") || "").toLowerCase() === "sse") {
      return {
        status: 200,
        headers: {
          ...baseHeaders,
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-store",
        },
        body: formatSseFeedResponse(feed),
      };
    }
    return jsonReply(200, feed, { "Cache-Control": "no-store" });
  }

  // 13B. Compute-to-Data Algorithm Marketplace (pinned SHA-256 WASM/Docker)
  if (pathname === "/v1/compute/sandbox/status" && method === "GET") {
    return jsonReply(200, getWasmSandboxStatus(listBuiltinWasmModules().length), {
      "Cache-Control": "public, max-age=30",
    });
  }

  // RFC 9496 ristretto255 commutative DH-OPRF Private Set Intersection (zero plaintext IDs)
  if (pathname === "/v1/sentiment/analyze" && method === "POST") {
    if (!consumeIpRouteLimit("sentiment_analyze", clientIp, 60, 60_000, nowSec)) {
      return jsonReply(429, { error: "rate_limited" });
    }
    const parsedBody = parsePlainObjectBody(parseBody);
    if (!parsedBody.ok) return jsonReply(400, { error: parsedBody.error });
    const body = parsedBody.body;
    const rawItems = Array.isArray(body.items)
      ? body.items
      : typeof body.text === "string"
      ? [body.text]
      : [];
    const analyzed = analyzeSentimentBatchZeroPii(rawItems);
    if (!analyzed.ok) return jsonReply(400, { error: analyzed.error });
    return jsonReply(200, {
      mode: "ephemeral-zero-pii-sentiment",
      ...analyzed.result,
    });
  }

  if (pathname === "/v1/psi/evaluate" && method === "POST") {
    if (!agentKey && !session && !isNodeOperator) {
      return jsonReply(401, { error: "Unauthorized: sign in or provide an agent key for PSI evaluation" });
    }
    if (agentKey && !hasAgentScope(agentKey, "query:union")) {
      return jsonReply(403, { error: "Forbidden: agent key lacks query:union scope" });
    }
    if (!consumeIpRouteLimit("psi_evaluate", clientIp, 30, 60_000, nowSec)) {
      return jsonReply(429, { error: "rate_limited" });
    }
    const parsedBody = parsePlainObjectBody(parseBody);
    if (!parsedBody.ok) return jsonReply(400, { error: parsedBody.error });
    const body = parsedBody.body;
    const unionId = resolveCanonicalUnionId(
      typeof body.unionId === "string" && body.unionId.trim()
        ? body.unionId.trim()
        : "ftdp-panorama-behavioral-ad-union"
    );
    const union = store.state.unions[unionId];
    if (!union) return jsonReply(404, { error: "Data Union not found", unionId });
    const blindedHexes = Array.isArray(body.blindedHexes) ? (body.blindedHexes as string[]) : [];
    const serverItems: string[] = [];
    for (const did of union.deploymentIds) {
      const recent = await store.getRecentAnonRecordsAsync(did, { limit: 1_000 });
      for (const rec of recent) {
        const uidH = rec.meta.uidHash || "";
        if (!uidH || rec.anon.syntheticCohort === true) continue;
        if (isConsentRevoked(store, { unionId, uidHash: uidH })) continue;
        serverItems.push(uidH.toLowerCase());
      }
    }
    const noiseSecret = getOrInitEpochNoiseSecret(store);
    const epochId = Math.floor(nowSec / 3600) * 3600;
    const serverSecret = `${noiseSecret}:psi:${unionId}:${epochId}`;
    const epsRaw =
      typeof body.epsilon === "number" && Number.isFinite(body.epsilon)
        ? Math.max(0.1, Math.min(2.0, body.epsilon))
        : 1.0;
    const epsLock = lockEpochEpsilon(store, `psi:${unionId}`, epochId, epsRaw);
    if (!epsLock.ok) {
      return jsonReply(409, {
        error: "epsilon_locked_for_epoch",
        lockedEpsilon: epsLock.lockedEpsilon,
        message: `Epsilon is locked to ${epsLock.lockedEpsilon} for PSI on this union in the current hourly epoch.`,
      });
    }
    const psiBudget = checkAndConsumeCrossEpochBudget(store, {
      unionId,
      buyerKey: actorId,
      nowSec,
      strict: true,
      dryRun: false,
    });
    if (!psiBudget.allowed) {
      return jsonReply(429, {
        error: psiBudget.error || "cross_epoch_privacy_budget_exhausted",
        retryAfterSec: psiBudget.retryAfterSec,
      });
    }
    const res = evaluatePsiBlindSet({
      blindedHexes,
      serverItems,
      serverSecret,
      mode: body.mode === "full_set" && isNodeOperator ? "full_set" : "cardinality_only",
      kThreshold: 20,
      epsilon: epsLock.epsilon,
      noiseSecret,
      unionId,
      epochId,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, { unionId, epochId, ...res }, { "Cache-Control": "no-store" });
  }

  if (pathname === "/v1/compute/algorithms" && method === "GET") {
    return jsonReply(200, { data: listComputeAlgorithms(store) }, { "Cache-Control": "public, max-age=30" });
  }

  if (pathname === "/v1/compute/algorithms" && method === "POST") {
    if (!agentKey && !session && !isNodeOperator) {
      return jsonReply(401, { error: "Unauthorized: sign in or provide an agent key to publish an algorithm" });
    }
    if (agentKey && !hasAgentScope(agentKey, "manage:union")) {
      return jsonReply(403, { error: "Forbidden: agent key lacks manage:union scope" });
    }
    const parsedBody = parsePlainObjectBody(parseBody);
    if (!parsedBody.ok) return jsonReply(400, { error: parsedBody.error });
    const res = await publishComputeAlgorithm({
      store,
      authorActorId: actorId,
      input: parsedBody.body,
      nowSec,
      lookupAll: ctx.outboundFetchOpts?.lookupAll,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(201, { data: res.algorithm });
  }

  const algRunMatch = pathname.match(/^\/v1\/compute\/algorithms\/([^/]+)\/run$/);
  if (algRunMatch && method === "POST") {
    if (agentKey && !hasAgentScope(agentKey, "query:union")) {
      return jsonReply(403, { error: "Forbidden: agent key lacks query:union scope" });
    }
    const algorithmId = safeDecode(algRunMatch[1]);
    const parsedBody = parsePlainObjectBody(parseBody);
    if (!parsedBody.ok) return jsonReply(400, { error: parsedBody.error });
    const dryRun = Boolean(parsedBody.body.dryRun);
    if (!consumeIpRouteLimit(dryRun ? "alg_dry_run" : "alg_run", clientIp, 30, 60_000, nowSec)) {
      return jsonReply(429, { error: "rate_limited" });
    }
    const res = await executeComputeAlgorithm({
      store,
      algorithmId,
      input: parsedBody.body,
      headers,
      actorId,
      tenantId: agentKey?.tenantId || actorId,
      nowSec,
      signingSecret,
      paymentVerifier: ctx.paymentVerifier,
    });
    return jsonReply(res.status, res.body, res.extraHeaders);
  }

  const algDelMatch = pathname.match(/^\/v1\/compute\/algorithms\/([^/]+)$/);
  if (algDelMatch && method === "DELETE") {
    if (!agentKey && !session && !isNodeOperator) return jsonReply(401, { error: "Unauthorized" });
    if (agentKey && !hasAgentScope(agentKey, "manage:union")) {
      return jsonReply(403, { error: "Forbidden: agent key lacks manage:union scope" });
    }
    const algorithmId = safeDecode(algDelMatch[1]);
    const res = removeComputeAlgorithm({ store, algorithmId, actorId, isOperator: isNodeOperator });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, { paused: true, data: res.algorithm });
  }

  // 13C. Public Escrowed Data Bounties Board (over A2A RFDs)
  if (pathname === "/v1/bounties" && method === "GET") {
    const statusFilter = url.searchParams.get("status") || undefined;
    const bounties = listPublicBounties(store, statusFilter).map((b) =>
      isNodeOperator || b.buyerActorId === actorId
        ? b
        : {
            ...b,
            buyerActorId: pseudoPublicActor(b.buyerActorId),
            quotes: b.quotes.map((q) => ({
              ...q,
              stewardActorId: q.stewardActorId === actorId ? q.stewardActorId : pseudoPublicActor(q.stewardActorId),
            })),
          }
    );
    return jsonReply(200, { data: bounties });
  }

  if (pathname === "/v1/bounties" && method === "POST") {
    if (!agentKey && !session && !isNodeOperator) {
      return jsonReply(401, { error: "Unauthorized: sign in or provide an agent key to post a USDC data bounty" });
    }
    if (agentKey && !hasAgentScope(agentKey, "query:union") && !hasAgentScope(agentKey, "manage:union")) {
      return jsonReply(403, { error: "Forbidden: agent key lacks query:union scope" });
    }
    const parsedBody = parsePlainObjectBody(parseBody);
    if (!parsedBody.ok) return jsonReply(400, { error: parsedBody.error });
    const res = await createPublicBounty({
      store,
      buyerActorId: actorId,
      input: parsedBody.body,
      headers,
      nowSec,
      signingSecret,
      paymentVerifier: ctx.paymentVerifier,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(res.status, {
      data: res.bounty,
      ...(res.escrowChallenge ? { escrowChallenge: res.escrowChallenge } : {}),
    });
  }

  const bountyClaimMatch = pathname.match(/^\/v1\/bounties\/([^/]+)\/claim$/);
  if (bountyClaimMatch && method === "POST") {
    const canClaim = Boolean(
      isNodeOperator || (agentKey && hasAgentScope(agentKey, "write:pricing"))
    );
    if (!canClaim) {
      return operatorDenied("Forbidden: Steward pricing authority (write:pricing or operator auth) required to claim a bounty");
    }
    const bountyId = safeDecode(bountyClaimMatch[1]);
    const parsedBody = parsePlainObjectBody(parseBody);
    if (!parsedBody.ok) return jsonReply(400, { error: parsedBody.error });
    const res = claimPublicBounty({
      store,
      bountyId,
      stewardActorId: actorId,
      input: parsedBody.body,
      nowSec,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(201, { data: res.quote });
  }

  const bountyAwardMatch = pathname.match(/^\/v1\/bounties\/([^/]+)\/award$/);
  if (bountyAwardMatch && method === "POST") {
    if (!agentKey && !session && !isNodeOperator) {
      return jsonReply(401, { error: "Unauthorized: bounty creator or operator auth required" });
    }
    if (agentKey && !hasAgentScope(agentKey, "manage:union")) {
      return jsonReply(403, { error: "Forbidden: agent key lacks manage:union scope" });
    }
    const bountyId = safeDecode(bountyAwardMatch[1]);
    const ag = ensureAgenticState(store);
    const existing = Object.hasOwn(ag.rfds, bountyId) ? ag.rfds[bountyId] : undefined;
    if (!existing) return jsonReply(404, { error: "Bounty not found" });
    if (!isNodeOperator && existing.buyerActorId !== actorId) {
      return jsonReply(403, { error: "Forbidden: only the bounty creator or operator can award this bounty" });
    }
    const parsedBody = parsePlainObjectBody(parseBody);
    if (!parsedBody.ok) return jsonReply(400, { error: parsedBody.error });
    const quoteId = typeof parsedBody.body.quoteId === "string" ? parsedBody.body.quoteId.trim() : "";
    if (!quoteId) return jsonReply(400, { error: "quoteId is required" });
    const res = await awardPublicBounty({
      store,
      piiCrypto,
      bountyId,
      quoteId,
      actorId,
      tenantId: agentKey?.tenantId || actorId,
      nowSec,
      signingSecret,
      webhookFetchOpts: ctx.outboundFetchOpts,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, { awarded: true, data: res.rfd, receipt: res.receipt });
  }

  // 13D. Free Public-Goods Datasets ($0.00) & EU AI Act Article 53 Training Lineage
  if (pathname === "/v1/public-goods/datasets" && method === "GET") {
    return jsonReply(200, { priceUsdc: 0, data: listPublicGoodDatasets(store) }, { "Cache-Control": "public, max-age=60" });
  }

  if (pathname === "/v1/public-goods/datasets" && method === "POST") {
    if (!agentKey && !session && !isNodeOperator) {
      return jsonReply(401, { error: "Unauthorized: sign in to publish a free public-goods dataset" });
    }
    if (agentKey && !hasAgentScope(agentKey, "manage:union")) {
      return jsonReply(403, { error: "Forbidden: agent key lacks manage:union scope" });
    }
    const parsedBody = parsePlainObjectBody(parseBody);
    if (!parsedBody.ok) return jsonReply(400, { error: parsedBody.error });
    const res = publishPublicGoodDataset({
      store,
      publisherActorId: actorId,
      input: parsedBody.body,
      nowSec,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(201, { data: res.dataset });
  }

  const pgQueryMatch = pathname.match(/^\/v1\/public-goods\/datasets\/([^/]+)\/query$/);
  if (pgQueryMatch && method === "GET") {
    if (!consumeIpRouteLimit("pg_query", clientIp, 60, 60_000, nowSec)) {
      return jsonReply(429, { error: "rate_limited" });
    }
    const datasetId = safeDecode(pgQueryMatch[1]);
    const topicFilter = url.searchParams.get("topic") || undefined;
    const regionFilter = url.searchParams.get("region") || undefined;
    const res = queryPublicGoodDataset({
      store,
      datasetId,
      topicFilter,
      regionFilter,
      buyerKey: agentKey?.tenantId || session?.privyUserId || session?.verifiedWallet || `ip:${anonIpHash}`,
      nowSec,
      signingSecret,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, res.result, { "Cache-Control": "public, max-age=30" });
  }

  if (pathname === "/v1/lineage/manifests" && method === "GET") {
    return jsonReply(200, { data: listModelLineageManifests(store) }, { "Cache-Control": "public, max-age=30" });
  }

  if (pathname === "/v1/lineage/manifests" && method === "POST") {
    if (!consumeIpRouteLimit("lineage_manifest_create", clientIp, 10, 60_000, nowSec)) {
      return jsonReply(429, { error: "rate_limit_exceeded", message: "Too many lineage manifest proving requests; retry shortly" });
    }
    if (!agentKey && !session && !isNodeOperator) {
      return jsonReply(401, { error: "Unauthorized: sign in to register an EU AI Act training lineage manifest" });
    }
    if (agentKey && !hasAgentScope(agentKey, "manage:union")) {
      return jsonReply(403, { error: "Forbidden: agent key lacks manage:union scope" });
    }
    const parsedBody = parsePlainObjectBody(parseBody);
    if (!parsedBody.ok) return jsonReply(400, { error: parsedBody.error });
    const res = createModelLineageManifest({
      store,
      ownerActorId: actorId,
      isOperator: isNodeOperator,
      signingSecret,
      input: parsedBody.body,
      nowSec,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(201, { data: res.manifest });
  }

  const lineageVerifyMatch = pathname.match(/^\/v1\/lineage\/manifests\/([^/]+)\/verify$/);
  if (lineageVerifyMatch && method === "GET") {
    const manifestId = safeDecode(lineageVerifyMatch[1]);
    const res = verifyModelLineageManifestPublic(store, manifestId);
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, res.result, { "Cache-Control": "public, max-age=60" });
  }

  // ==================== 14. DECENTRALIZED ACCESS CONTROL (/v1/access/*) ====================
  if (pathname === "/v1/access/issuer" && method === "GET") {
    const issuer = getNodeCapabilityIssuer(signingSecret);
    return jsonReply(
      200,
      {
        issuerPublicKeyBase58: issuer.publicKeyBase58,
        trustedRootIssuers: getTrustedCapabilityRootIssuers(signingSecret),
        format: "ftdp_cap_v1",
        header: "x-ftdp-capability",
        sealedEnvelopeVersion: "ftdp-sealed-v1",
        zeroUtilityTokens: true,
      },
      { "Cache-Control": "public, max-age=60" }
    );
  }

  if (pathname === "/v1/access/capabilities" && method === "GET") {
    if (!agentKey && !session && !isNodeOperator) {
      return jsonReply(401, { error: "Unauthorized: sign in to list capability keycards" });
    }
    if (agentKey && !hasAgentScope(agentKey, "query:union") && !hasAgentScope(agentKey, "manage:union")) {
      return jsonReply(403, { error: "Forbidden: agent key lacks query:union scope" });
    }
    return jsonReply(200, { data: listCapabilitiesForCaller(store, actorId, isNodeOperator) });
  }

  if (pathname === "/v1/access/capabilities/issue" && method === "POST") {
    if (!agentKey && !session && !isNodeOperator) {
      return jsonReply(401, { error: "Unauthorized: sign in to issue a portable capability keycard" });
    }
    if (agentKey && !hasAgentScope(agentKey, "manage:union")) {
      return jsonReply(403, { error: "Forbidden: agent key lacks manage:union scope" });
    }
    const parsedBody = parsePlainObjectBody(parseBody);
    if (!parsedBody.ok) return jsonReply(400, { error: parsedBody.error });
    const callerIds = new Set(enterpriseCaller.ids);
    if (actorId) callerIds.add(actorId.toLowerCase());
    const res = issueCapabilityFromApi({
      store,
      signingSecret,
      actorId,
      callerIdentities: callerIds,
      isOperator: isNodeOperator,
      input: parsedBody.body,
      nowSec,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(
      201,
      {
        token: res.token,
        payload: res.payload,
        record: res.record,
        warning: "Store this capability token securely — only its SHA-256 hash is saved.",
      },
      { "Cache-Control": "no-store" }
    );
  }

  if (pathname === "/v1/access/capabilities/delegate" && method === "POST") {
    if (!agentKey && !session && !isNodeOperator) {
      return jsonReply(401, { error: "Unauthorized: sign in to register a delegated capability" });
    }
    if (agentKey && !hasAgentScope(agentKey, "manage:union")) {
      return jsonReply(403, { error: "Forbidden: agent key lacks manage:union scope" });
    }
    const parsedBody = parsePlainObjectBody(parseBody);
    if (!parsedBody.ok) return jsonReply(400, { error: parsedBody.error });
    const res = delegateCapabilityFromApi({
      store,
      signingSecret,
      actorId,
      input: parsedBody.body,
      nowSec,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(
      201,
      { token: res.token, payload: res.payload, record: res.record },
      { "Cache-Control": "no-store" }
    );
  }

  if (pathname === "/v1/access/capabilities/verify" && method === "POST") {
    if (!consumeIpRouteLimit("cap_verify", clientIp, 120, 60_000, nowSec)) {
      return jsonReply(429, { error: "rate_limited" });
    }
    const parsedBody = parsePlainObjectBody(parseBody);
    if (!parsedBody.ok) return jsonReply(400, { error: parsedBody.error });
    const token = typeof parsedBody.body.token === "string" ? parsedBody.body.token.trim() : "";
    if (!token) return jsonReply(400, { error: "token is required" });
    const expectedResource =
      typeof parsedBody.body.expectedResource === "string" ? parsedBody.body.expectedResource.trim() : undefined;
    const requiredAction =
      typeof parsedBody.body.requiredAction === "string"
        ? (parsedBody.body.requiredAction.trim() as CapabilityAction)
        : undefined;
    const requestedTopic =
      typeof parsedBody.body.requestedTopic === "string" ? parsedBody.body.requestedTopic.trim() : undefined;
    const result = verifyCapabilityFromApi({
      store,
      signingSecret,
      token,
      expectedResource,
      requiredAction,
      requestedTopic,
      nowSec,
    });
    return jsonReply(200, result, { "Cache-Control": "no-store" });
  }

  const capRevokeMatch = pathname.match(/^\/v1\/access\/capabilities\/([^/]+)\/revoke$/);
  if (capRevokeMatch && method === "POST") {
    if (!agentKey && !session && !isNodeOperator) {
      return jsonReply(401, { error: "Unauthorized: sign in to revoke a capability" });
    }
    if (agentKey && !hasAgentScope(agentKey, "manage:union")) {
      return jsonReply(403, { error: "Forbidden: agent key lacks manage:union scope" });
    }
    const capId = safeDecode(capRevokeMatch[1]);
    const parsedBody = parsePlainObjectBody(parseBody);
    const solPub = parsedBody.ok && typeof parsedBody.body.userSolanaPubkey === "string"
      ? parsedBody.body.userSolanaPubkey.trim()
      : undefined;
    const res = revokeCapabilityFromApi({
      store,
      actorId,
      isOperator: isNodeOperator,
      capId,
      userSolanaPubkey: solPub,
      nowSec,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, { revoked: true, ...res });
  }

  // Zero-Operator X25519 Sealed Envelopes
  if (pathname === "/v1/access/envelopes" && method === "GET") {
    if (!agentKey && !session && !isNodeOperator) {
      return jsonReply(401, { error: "Unauthorized: sign in to list sealed envelopes" });
    }
    if (agentKey && !hasAgentScope(agentKey, "manage:union")) {
      return jsonReply(403, { error: "Forbidden: agent key lacks manage:union scope" });
    }
    return jsonReply(200, { data: listSealedEnvelopesForCaller(store, actorId, isNodeOperator) });
  }

  if (pathname === "/v1/access/envelopes" && method === "POST") {
    if (!agentKey && !session && !isNodeOperator) {
      return jsonReply(401, { error: "Unauthorized: sign in to store a sealed envelope" });
    }
    if (agentKey && !hasAgentScope(agentKey, "manage:union")) {
      return jsonReply(403, { error: "Forbidden: agent key lacks manage:union scope" });
    }
    const parsedBody = parsePlainObjectBody(parseBody);
    if (!parsedBody.ok) return jsonReply(400, { error: parsedBody.error });
    const callerIds = new Set(enterpriseCaller.ids);
    if (actorId) callerIds.add(actorId.toLowerCase());
    const res = storeSealedEnvelopeFromApi({
      store,
      actorId,
      callerIdentities: callerIds,
      isOperator: isNodeOperator,
      input: parsedBody.body,
      nowSec,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(201, { data: res.record });
  }

  const envGrantMatch = pathname.match(/^\/v1\/access\/envelopes\/([^/]+)\/grant$/);
  if (envGrantMatch && method === "POST") {
    if (!agentKey && !session && !isNodeOperator) {
      return jsonReply(401, { error: "Unauthorized: owner auth required to grant recipient access" });
    }
    if (agentKey && !hasAgentScope(agentKey, "manage:union")) {
      return jsonReply(403, { error: "Forbidden: agent key lacks manage:union scope" });
    }
    const envelopeId = safeDecode(envGrantMatch[1]);
    const parsedBody = parsePlainObjectBody(parseBody);
    if (!parsedBody.ok) return jsonReply(400, { error: parsedBody.error });
    const recipientId = typeof parsedBody.body.recipientId === "string" ? parsedBody.body.recipientId : "";
    const res = grantEnvelopeRecipientFromApi({
      store,
      envelopeId,
      actorId,
      isOperator: isNodeOperator,
      recipientId,
      wrappedKey: parsedBody.body.wrappedKey,
      nowSec,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, res);
  }

  const envRevokeMatch = pathname.match(/^\/v1\/access\/envelopes\/([^/]+)\/recipients\/([^/]+)$/);
  if (envRevokeMatch && method === "DELETE") {
    if (!agentKey && !session && !isNodeOperator) {
      return jsonReply(401, { error: "Unauthorized: owner auth required to revoke recipient access" });
    }
    if (agentKey && !hasAgentScope(agentKey, "manage:union")) {
      return jsonReply(403, { error: "Forbidden: agent key lacks manage:union scope" });
    }
    const envelopeId = safeDecode(envRevokeMatch[1]);
    const recipientId = safeDecode(envRevokeMatch[2]);
    const res = revokeEnvelopeRecipientFromApi({
      store,
      envelopeId,
      actorId,
      isOperator: isNodeOperator,
      recipientId,
      nowSec,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, res);
  }

  const envGetMatch = pathname.match(/^\/v1\/access\/envelopes\/([^/]+)$/);
  if (envGetMatch && method === "GET") {
    const envelopeId = safeDecode(envGetMatch[1]);
    const capHeader = typeof headers["x-ftdp-capability"] === "string" ? headers["x-ftdp-capability"].trim() : undefined;
    if (!agentKey && !session && !isNodeOperator && !capHeader) {
      return jsonReply(401, { error: "Unauthorized: sign in or provide x-ftdp-capability" });
    }
    if (!capHeader && agentKey && !hasAgentScope(agentKey, "manage:union")) {
      return jsonReply(403, { error: "Forbidden: agent key lacks manage:union scope" });
    }
    const recipientId = url.searchParams.get("recipientId") || undefined;
    const res = getSealedEnvelopeForCaller({
      store,
      signingSecret,
      envelopeId,
      actorId,
      recipientId,
      isOperator: isNodeOperator,
      capabilityToken: capHeader,
      nowSec,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, { data: res.data }, { "Cache-Control": "no-store" });
  }

  // Solana On-Chain AccessGrant Companion PDA Lookup & Optional RPC Verify
  const solGrantMatch = pathname.match(/^\/v1\/access\/solana-grant\/([^/]+)\/([^/]+)$/);
  if (solGrantMatch && method === "GET") {
    if (!consumeIpRouteLimit("sol_grant_lookup", clientIp, 60, 60_000, nowSec)) {
      return jsonReply(429, { error: "rate_limited" });
    }
    const unionId = safeDecode(solGrantMatch[1]);
    const buyerPubkey = safeDecode(solGrantMatch[2]);
    const verifyOnChain = url.searchParams.get("verifyOnChain") === "true";
    const res = await lookupSolanaAccessGrant({
      store,
      unionId,
      buyerPubkey,
      verifyOnChain,
      nowSec,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, { data: res.data }, { "Cache-Control": "public, max-age=30" });
  }

  // ==================== 15. PRIVACY-PRESERVING WEB3 RETARGETING ====================
  if (pathname === "/v1/retargeting/config" && method === "GET") {
    return jsonReply(
      200,
      {
        catalogPubkeyHex: getRetargetingCatalogPublicKey(store),
        signingAlgorithm: "Ed25519",
        cohortKThreshold: RETARGETING_COHORT_K_THRESHOLD,
        nullifierAlgorithm: "HMAC-SHA256",
        followAlgorithm: "SHA-256",
        zeroPii: true,
        zeroCookies: true,
        zeroPixels: true,
      },
      { "Cache-Control": "public, max-age=300" }
    );
  }

  if (pathname === "/v1/retargeting/offers" && method === "GET") {
    const unionId = url.searchParams.get("unionId") || undefined;
    const topic = url.searchParams.get("topic") || undefined;
    const region = url.searchParams.get("region") || undefined;
    if (region !== undefined && normalizeRegionCohort(region) === null) {
      return jsonReply(400, { error: "invalid_region_filter", message: "Expected ISO-2 country or country-subregion (e.g. US, US-CA)" });
    }
    const res = listActiveRetargetingOffers({ store, nowSec, unionId, topic, region });
    return jsonReply(200, res, { "Cache-Control": "public, max-age=60" });
  }

  if (pathname === "/v1/retargeting/offers" && method === "POST") {
    const jwtOwner = resolveLivingHistoryOwnerKey(session);
    const callerKey = isNodeOperator
      ? "operator"
      : jwtOwner
        ? jwtOwner
        : agentKey && hasAgentScope(agentKey, "manage:union")
          ? `tenant:${agentKey.tenantId.trim().toLowerCase()}`
          : "";
    if (!callerKey) {
      return jsonReply(401, { error: "Unauthorized: sign in or provide operator/agent key with manage:union" });
    }
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const res = createSignedRetargetingOffer({
      store,
      ownerKey: callerKey,
      isNodeOperator,
      rawBody: parsed.body,
      nowSec,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    const { ownerKey: _omitted, ...publicOffer } = res.offer;
    return jsonReply(201, { offer: publicOffer }, { "Cache-Control": "no-store" });
  }

  const rtOfferMetricsMatch = pathname.match(/^\/v1\/retargeting\/offers\/([^/]+)\/metrics$/);
  if (rtOfferMetricsMatch && method === "GET") {
    const offerId = safeDecode(rtOfferMetricsMatch[1]);
    const ag = ensureAgenticState(store);
    const offer =
      ag.retargetingOffers && Object.hasOwn(ag.retargetingOffers, offerId)
        ? ag.retargetingOffers[offerId]
        : undefined;
    const jwtOwner = resolveLivingHistoryOwnerKey(session);
    const agentOwner = agentKey ? `tenant:${agentKey.tenantId.trim().toLowerCase()}` : "";
    const isAuthorizedOwnerOrOperator = Boolean(
      isNodeOperator ||
        (offer && jwtOwner && offer.ownerKey === jwtOwner) ||
        (offer && agentKey && hasAgentScope(agentKey, "manage:union") && offer.ownerKey === agentOwner)
    );
    const res = getRetargetingOfferMetrics({ store, offerId, isAuthorizedOwnerOrOperator, nowSec });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, res.data, { "Cache-Control": "no-store" });
  }

  const rtOfferDeleteMatch = pathname.match(/^\/v1\/retargeting\/offers\/([^/]+)$/);
  if (rtOfferDeleteMatch && method === "DELETE") {
    if (agentKey && !isNodeOperator && !session && !hasAgentScope(agentKey, "manage:union")) {
      return jsonReply(403, { error: "Forbidden: agent key lacks manage:union scope" });
    }
    const jwtOwner = resolveLivingHistoryOwnerKey(session);
    const callerKey = isNodeOperator
      ? "operator"
      : jwtOwner || (agentKey && hasAgentScope(agentKey, "manage:union") ? `tenant:${agentKey.tenantId.trim().toLowerCase()}` : "");
    if (!callerKey) return jsonReply(401, { error: "Unauthorized" });
    const offerId = safeDecode(rtOfferDeleteMatch[1]);
    const res = revokeRetargetingOffer({ store, offerId, ownerKey: callerKey, isNodeOperator });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, res, { "Cache-Control": "no-store" });
  }

  if (pathname === "/v1/retargeting/cohorts" && method === "GET") {
    if (!consumeIpRouteLimit("retargeting_cohorts", clientIp, 60, 60_000, nowSec)) {
      return jsonReply(429, { error: "rate_limited" });
    }
    const unionId = url.searchParams.get("unionId") || undefined;
    const region = url.searchParams.get("region") || undefined;
    if (region !== undefined && normalizeRegionCohort(region) === null) {
      return jsonReply(400, { error: "invalid_region_filter", message: "Expected ISO-2 country or country-subregion (e.g. US, US-CA)" });
    }
    const buyerKey = agentKey?.tenantId || session?.privyUserId || session?.verifiedWallet || `ip:${anonIpHash}`;
    const res = listKAnonymousRetargetingCohorts({ store, nowSec, unionId, region, buyerKey });
    if (res.rateLimited) {
      return jsonReply(429, { error: "cross_epoch_privacy_budget_exhausted" });
    }
    return jsonReply(200, res, { "Cache-Control": "public, max-age=60" });
  }

  if (pathname === "/v1/retargeting/nullifiers" && method === "POST") {
    if (!consumeIpRouteLimit("retargeting_nullifier", clientIp, 60, 60_000, nowSec)) {
      return jsonReply(429, { error: "rate_limited" });
    }
    const jwtOwner = resolveLivingHistoryOwnerKey(session);
    const callerKey = isNodeOperator
      ? "operator"
      : jwtOwner
        ? jwtOwner
        : agentKey && (hasAgentScope(agentKey, "write:signals") || hasAgentScope(agentKey, "manage:union"))
          ? `tenant:${agentKey.tenantId.trim().toLowerCase()}`
          : "";
    if (!callerKey) {
      return jsonReply(401, { error: "Unauthorized: authenticated caller with write:signals scope required" });
    }
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const res = recordRetargetingNullifier({
      store,
      callerKey,
      isNodeOperator,
      rawBody: parsed.body,
      nowSec,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error, ...(res.retryAfterWeek ? { retryAfterWeek: res.retryAfterWeek } : {}) });
    return jsonReply(200, res, { "Cache-Control": "no-store" });
  }

  if (pathname === "/v1/retargeting/follows" && method === "POST") {
    if (!consumeIpRouteLimit("retargeting_follow", clientIp, 30, 60_000, nowSec)) {
      return jsonReply(429, { error: "rate_limited" });
    }
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const res = createBlindDomainFollow({ store, rawBody: parsed.body, nowSec });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(201, res, { "Cache-Control": "no-store" });
  }

  const rtFollowDeleteMatch = pathname.match(/^\/v1\/retargeting\/follows\/([^/]+)$/);
  if (rtFollowDeleteMatch && method === "DELETE") {
    const followId = safeDecode(rtFollowDeleteMatch[1]);
    const headerSecret = typeof headers["x-ftdp-revoke-secret"] === "string" ? headers["x-ftdp-revoke-secret"] : "";
    let bodySecret = "";
    try {
      const b = parseBody();
      if (b && typeof b === "object" && !Array.isArray(b) && typeof (b as { revokeSecret?: unknown }).revokeSecret === "string") {
        bodySecret = (b as { revokeSecret: string }).revokeSecret;
      }
    } catch {
      bodySecret = "";
    }
    const res = revokeBlindDomainFollow({
      store,
      followId,
      revokeSecret: headerSecret || bodySecret,
      nowSec,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, res, { "Cache-Control": "no-store" });
  }

  if (pathname === "/v1/retargeting/drops" && method === "POST") {
    const jwtOwner = resolveLivingHistoryOwnerKey(session);
    const callerKey = isNodeOperator
      ? "operator"
      : jwtOwner
        ? jwtOwner
        : agentKey && hasAgentScope(agentKey, "manage:union")
          ? `tenant:${agentKey.tenantId.trim().toLowerCase()}`
          : "";
    if (!callerKey) {
      return jsonReply(401, { error: "Unauthorized: sign in or provide operator/agent key with manage:union" });
    }
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const res = publishBlindMerchantDrop({
      store,
      ownerKey: callerKey,
      isNodeOperator,
      rawBody: parsed.body,
      nowSec,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(201, res, { "Cache-Control": "no-store" });
  }

  if (pathname === "/v1/retargeting/drops" && method === "GET") {
    if (!consumeIpRouteLimit("retargeting_drops_read", clientIp, 60, 60_000, nowSec)) {
      return jsonReply(429, { error: "rate_limited" });
    }
    const followHashes = (url.searchParams.get("followHashes") || "").split(",").slice(0, 30);
    const drops = listBlindDropsForFollowHashes({ store, followHashes, nowSec });
    return jsonReply(200, { count: drops.length, emailsExposed: 0, drops }, { "Cache-Control": "no-store" });
  }

  // 15B. Lookalike Cohort Seed Exchange (Clean Room -> Panorama, zero raw buyer emails)
  if (pathname === "/v1/retargeting/lookalikes" && method === "POST") {
    if (!consumeIpRouteLimit("retargeting_lookalike", clientIp, 30, 60_000, nowSec)) {
      return jsonReply(429, { error: "rate_limited" });
    }
    const jwtOwner = resolveLivingHistoryOwnerKey(session);
    const callerKey = isNodeOperator
      ? "operator"
      : jwtOwner
        ? jwtOwner
        : agentKey && hasAgentScope(agentKey, "manage:union")
          ? `tenant:${agentKey.tenantId.trim().toLowerCase()}`
          : "";
    if (!callerKey) {
      return jsonReply(401, { error: "Unauthorized: sign in or provide operator/agent key with manage:union" });
    }
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const res = generateLookalikeCohorts({ store, ownerKey: callerKey, rawBody: parsed.body, nowSec });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, res.data, { "Cache-Control": "no-store" });
  }

  // 15C. Suppression-Only "Already Bought" Blind Filter
  if (pathname === "/v1/retargeting/suppressions" && method === "POST") {
    if (!consumeIpRouteLimit("retargeting_suppressions", clientIp, 30, 60_000, nowSec)) {
      return jsonReply(429, { error: "rate_limited" });
    }
    const jwtOwner = resolveLivingHistoryOwnerKey(session);
    const callerKey = isNodeOperator
      ? "operator"
      : jwtOwner
        ? jwtOwner
        : agentKey && hasAgentScope(agentKey, "manage:union")
          ? `tenant:${agentKey.tenantId.trim().toLowerCase()}`
          : "";
    if (!callerKey) {
      return jsonReply(401, { error: "Unauthorized: sign in or provide operator/agent key with manage:union" });
    }
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const res = publishBlindSuppressions({
      store,
      ownerKey: callerKey,
      isNodeOperator,
      rawBody: parsed.body,
      nowSec,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(201, res, { "Cache-Control": "no-store" });
  }

  if (pathname === "/v1/retargeting/suppressions" && method === "GET") {
    const jwtOwner = resolveLivingHistoryOwnerKey(session);
    const callerKey = isNodeOperator
      ? "operator"
      : jwtOwner
        ? jwtOwner
        : agentKey && hasAgentScope(agentKey, "manage:union")
          ? `tenant:${agentKey.tenantId.trim().toLowerCase()}`
          : "";
    if (!callerKey) {
      return jsonReply(401, { error: "Unauthorized: sign in or provide operator/agent key with manage:union" });
    }
    const offerId = url.searchParams.get("offerId")?.trim() || undefined;
    const domain = url.searchParams.get("domain")?.trim() || undefined;
    if (!offerId && !domain) {
      return jsonReply(400, { error: "Provide mandatory offerId or domain query parameter" });
    }
    const ag = ensureAgenticState(store);
    if (offerId) {
      const offer =
        ag.retargetingOffers && Object.hasOwn(ag.retargetingOffers, offerId)
          ? ag.retargetingOffers[offerId]
          : undefined;
      if (!offer) return jsonReply(404, { error: "Offer not found" });
      if (!isNodeOperator && offer.ownerKey !== callerKey) {
        return jsonReply(403, { error: "Forbidden: only the offer owner or operator can read suppressions" });
      }
    }
    if (domain && !isDomainOwnedByCaller(store, domain, callerKey, isNodeOperator)) {
      return jsonReply(403, { error: "Forbidden: verify DNS ownership of this domain to read its suppressions" });
    }
    const res = listBlindSuppressions({ store, nowSec, offerId, domain });
    return jsonReply(200, res, { "Cache-Control": "no-store" });
  }

  // 15D. Cross-Merchant "Warm Category" Abandonment Pools (`category:cart:YYYY-MM-DD`)
  if (pathname === "/v1/retargeting/abandonments" && method === "POST") {
    if (!consumeIpRouteLimit("retargeting_abandonment", clientIp, 60, 60_000, nowSec)) {
      return jsonReply(429, { error: "rate_limited" });
    }
    const jwtOwner = resolveLivingHistoryOwnerKey(session);
    const callerKey = isNodeOperator
      ? "operator"
      : jwtOwner
        ? jwtOwner
        : agentKey && (hasAgentScope(agentKey, "write:signals") || hasAgentScope(agentKey, "manage:union"))
          ? `tenant:${agentKey.tenantId.trim().toLowerCase()}`
          : "";
    if (!callerKey) {
      return jsonReply(401, { error: "Unauthorized: merchant auth (operator, session, or write:signals key) required" });
    }
    const sybilCap = sybilLimiter.consume("warm-abandonments", callerKey, nowSec * 1000);
    if (!sybilCap.allowed) {
      return jsonReply(429, { error: "sybil_rate_cap_exceeded" });
    }
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const res = recordWarmCategoryAbandonment({
      store,
      ownerKey: callerKey,
      isNodeOperator,
      rawBody: parsed.body,
      nowSec,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(201, res, { "Cache-Control": "no-store" });
  }

  if (pathname === "/v1/retargeting/abandonments" && method === "GET") {
    const category = url.searchParams.get("category") || undefined;
    const unionId = url.searchParams.get("unionId") || undefined;
    const res = listWarmCategoryPools({ store, nowSec, category, unionId });
    return jsonReply(200, res, { "Cache-Control": "public, max-age=60" });
  }

  // 15E. Panorama First-Party Context-Slot Auctions + Verified Human Attention Tiers
  if (pathname === "/v1/retargeting/context-slot" && method === "GET") {
    if (!consumeIpRouteLimit("retargeting_context_slot", clientIp, 60, 60_000, nowSec)) {
      return jsonReply(429, { error: "rate_limited" });
    }
    const topic = url.searchParams.get("topic") || "general-web";
    const unionId = url.searchParams.get("unionId") || undefined;
    const cohortPass = url.searchParams.get("cohortPass") || undefined;
    const avgDwellSeconds = Number(url.searchParams.get("dwellSeconds") || "0");
    const maxScrollPct = Number(url.searchParams.get("scrollPct") || "0");
    const interactionSignals = Number(url.searchParams.get("interactions") || "0");
    const res = evaluateContextSlotAuction({
      store,
      topic,
      unionId,
      cohortPass,
      avgDwellSeconds: Number.isFinite(avgDwellSeconds) ? avgDwellSeconds : 0,
      maxScrollPct: Number.isFinite(maxScrollPct) ? maxScrollPct : 0,
      interactionSignals: Number.isFinite(interactionSignals) ? interactionSignals : 0,
      nowSec,
    });
    return jsonReply(200, res, { "Cache-Control": "public, max-age=30" });
  }

  // 15F. Encrypted Homomorphic Ad-Auction Matching (Paillier PHE — zero plaintext interests seen)
  if (pathname === "/v1/retargeting/he-match" && method === "POST") {
    if (!consumeIpRouteLimit("retargeting_he_match", clientIp, 15, 60_000, nowSec)) {
      return jsonReply(429, { error: "rate_limited" });
    }
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const unionIdFilter = url.searchParams.get("unionId") || undefined;
    const res = evaluateEncryptedHeAuction({
      store,
      rawBody: parsed.body,
      nowSec,
      unionIdFilter,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, res.data, { "Cache-Control": "no-store" });
  }

  // 15G. Automated Union -> Panorama k>=20 Audience-Brief Sync (zero PII, zCDP noise, HMAC-signed webhooks)
  if (pathname === "/v1/retargeting/audience-brief" && method === "GET") {
    if (!consumeIpRouteLimit("retargeting_audience_brief", clientIp, 60, 60_000, nowSec)) {
      return jsonReply(429, { error: "rate_limited" });
    }
    const unionId = (url.searchParams.get("unionId") || "ftdp-panorama-behavioral-ad-union").trim();
    const region = url.searchParams.get("region") || undefined;
    if (region !== undefined && normalizeRegionCohort(region) === null) {
      return jsonReply(400, {
        error: "invalid_region_filter",
        message: "Expected ISO-2 country or country-subregion (e.g. US, US-CA)",
      });
    }
    const res = buildUnionAudienceBrief({ store, unionId, region, nowSec });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, res.brief, { "Cache-Control": "public, max-age=60" });
  }

  if (pathname === "/v1/retargeting/audience-brief/sync" && method === "POST") {
    if (!requireNodeOperator()) return operatorDenied();
    const parsed = parsePlainObjectBody(parseBody);
    const body = parsed.ok ? (parsed.body as Record<string, unknown>) : {};
    const unionId = typeof body.unionId === "string" && body.unionId.trim() ? body.unionId.trim() : undefined;
    const region = typeof body.region === "string" && body.region.trim() ? body.region.trim() : undefined;
    if (region !== undefined && normalizeRegionCohort(region) === null) {
      return jsonReply(400, {
        error: "invalid_region_filter",
        message: "Expected ISO-2 country or country-subregion (e.g. US, US-CA)",
      });
    }
    const force = body.force === true;
    const out = await syncAudienceBriefsToWebhooks({
      store,
      ...(unionId ? { unionIds: [unionId] } : {}),
      region,
      force,
      nowSec,
      piiCrypto,
      fetchOpts: ctx.outboundFetchOpts,
      directWebhookUrl: process.env.FTDP_PANORAMA_BRIEF_WEBHOOK_URL || undefined,
      directWebhookSecret: process.env.FTDP_PANORAMA_BRIEF_WEBHOOK_SECRET || undefined,
    });
    return jsonReply(200, { ok: true, ...out }, { "Cache-Control": "no-store" });
  }

  // ==================== 16. WAREHOUSE EXPORTS (SNOWFLAKE / BIGQUERY / DATABRICKS) ====================
  const exportMatch = pathname.match(/^\/v1\/exports\/unions\/([^/]+)\/(manifest\.json|data\.ndjson|data\.csv|push)$/);
  if (exportMatch) {
    const unionId = safeDecode(exportMatch[1]);
    const action = exportMatch[2];
    const isPush = action === "push";
    if ((isPush && method !== "POST") || (!isPush && method !== "GET")) {
      return jsonReply(405, { error: "method_not_allowed" });
    }
    if (!consumeIpRouteLimit("warehouse_exports", clientIp, isPush ? 20 : 60, 60_000, nowSec)) {
      return jsonReply(429, { error: "rate_limited", message: "Too many export requests; retry shortly." });
    }
    const auth = authenticateWarehouseExport({
      store,
      unionId,
      headers,
      isNodeOperator,
      agentKey,
      session,
      actorId,
      nowSec,
    });
    if (!auth.ok) {
      return jsonReply(auth.status, { error: auth.error, message: auth.message });
    }
    const ag = ensureAgenticState(store);
    if (ag.killSwitch.active && action !== "manifest.json") {
      return jsonReply(503, { error: "agentic_kill_switch_active", message: "Warehouse exports paused by operator kill switch" });
    }

    if (action === "manifest.json") {
      const res = buildWarehouseExportManifest({
        store,
        unionId,
        apiBaseUrl,
        nowSec,
        regionFilter: url.searchParams.get("region") || undefined,
        antiReconstructionStrict: ctx.antiReconstructionStrict ?? true,
      });
      if (!res.ok) return jsonReply(res.status, { error: res.error, message: res.message });
      return jsonReply(200, res.manifest, { "Cache-Control": "no-store" });
    }

    if (action === "data.ndjson" || action === "data.csv") {
      const res = buildWarehouseExportFile({
        store,
        unionId,
        format: action === "data.csv" ? "csv" : "ndjson",
        sinceEpochParam: url.searchParams.get("sinceEpoch"),
        regionParam: url.searchParams.get("region"),
        limitParam: url.searchParams.get("limit"),
        buyerKey: auth.buyerKey,
        nowSec,
        pass: auth.pass,
        antiReconstructionStrict: ctx.antiReconstructionStrict ?? true,
      });
      if (!res.ok) {
        return jsonReply(res.status, {
          error: res.error,
          message: res.message,
          ...(res.retryAfterSec !== undefined ? { retryAfterSec: res.retryAfterSec } : {}),
        });
      }
      return {
        status: 200,
        headers: { ...baseHeaders, ...res.headers },
        body: res.body,
      };
    }

    // POST /v1/exports/unions/:id/push
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const res = await pushWarehouseExport({
      store,
      unionId,
      body: parsed.body,
      buyerKey: auth.buyerKey,
      signingSecret,
      nowSec,
      pass: auth.pass,
      outboundFetchOpts: ctx.outboundFetchOpts,
      antiReconstructionStrict: ctx.antiReconstructionStrict ?? true,
    });
    return jsonReply(res.status, res.body, { "Cache-Control": "no-store" });
  }

  // ==================== 17. STRIPE DATA UNION CARD / INVOICE BILLING ====================
  if (pathname === "/v1/billing/stripe/status" && method === "GET") {
    const unionId = url.searchParams.get("unionId") || undefined;
    return jsonReply(200, getUnionStripeStatus(store, unionId), {
      "Cache-Control": "public, max-age=60",
    });
  }

  if (pathname === "/v1/billing/stripe/checkout" && method === "POST") {
    if (!consumeIpRouteLimit("union_stripe_checkout", clientIp, 20, 15 * 60 * 1000, nowSec)) {
      return jsonReply(429, { error: "rate_limited", message: "Too many checkout requests; retry shortly." });
    }
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const isAuthenticatedUser = Boolean(isNodeOperator || session || agentKey);
    const res = await createUnionStripeCheckout({
      store,
      input: parsed.body,
      headers,
      actorId,
      tenantId: agentKey?.tenantId || actorId,
      isAuthenticatedUser,
      nowSec,
      fetchImpl: ctx.outboundFetchOpts?.fetchImpl,
    });
    return jsonReply(res.status, res.body, { "Cache-Control": "no-store" });
  }

  if (pathname === "/v1/billing/stripe/webhook" && method === "POST") {
    const res = handleUnionStripeWebhookEvent({
      store,
      rawBody: typeof rawBody === "string" ? rawBody : "",
      headers,
      nowSec,
      signingSecret,
    });
    return jsonReply(res.status, res.body, { "Cache-Control": "no-store" });
  }

  // ==================== 18. PILOT ATTRIBUTION & TELEMETRY ====================
  if (pathname === "/v1/pilots/attribution" && method === "GET") {
    const unionId = url.searchParams.get("unionId") || undefined;
    const res = buildPilotAttributionSummary({ store, unionId, nowSec });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(200, res.summary, { "Cache-Control": "public, max-age=60" });
  }

  if (pathname === "/v1/admin/pilots/observations" && method === "POST") {
    if (!requireNodeOperator()) return operatorDenied();
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const res = recordPilotObservation({
      store,
      rawBody: parsed.body,
      nowSec,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error, message: res.message });
    return jsonReply(res.status, { accepted: true, observation: res.observation }, { "Cache-Control": "no-store" });
  }

  // ==================== 19. ADMIN SIGNAL QUALITY & METERING ANOMALIES ====================
  if (pathname === "/v1/admin/metering/anomalies" && method === "GET") {
    if (!requireNodeOperator()) return operatorDenied();
    const unionId = url.searchParams.get("unionId") || undefined;
    const report = detectMeteringAnomalies(store, { unionId, nowSec });
    return jsonReply(200, report, { "Cache-Control": "no-store" });
  }

  // ==================== 20. HOSTED ONE-CLICK INTEGRATIONS GATEWAY ====================
  if (pathname === "/v1/integrations/catalog" && method === "GET") {
    return jsonReply(200, buildIntegrationsCatalog(apiBaseUrl), { "Cache-Control": "public, max-age=60" });
  }

  if (pathname === "/v1/integrations/zapier/manifest.json" && method === "GET") {
    return jsonReply(200, buildZapierManifest(apiBaseUrl), { "Cache-Control": "public, max-age=300" });
  }

  if (pathname === "/v1/integrations/shopify/install" && method === "GET") {
    if (!consumeIpRouteLimit("shopify-install", clientIp, 30, 60 * 1000, nowSec)) {
      return jsonReply(429, { error: "Rate limit exceeded for Shopify install starter." });
    }
    const shop = url.searchParams.get("shop") || "";
    const depId = url.searchParams.get("deploymentId") || "";
    const res = buildShopifyInstallRedirect({
      store,
      shop,
      deploymentId: depId,
      apiBaseUrl,
      signingSecret,
    });
    if (!res.ok) {
      return jsonReply(res.status, {
        error: res.error,
        ...(res.requiredEnvVars ? { requiredEnvVars: res.requiredEnvVars } : {}),
      });
    }
    return jsonReply(200, res, { "Cache-Control": "no-store" });
  }

  const shopifyWebhookMatch = pathname.match(/^\/v1\/integrations\/shopify\/webhooks\/([^/]+)$/);
  if (shopifyWebhookMatch && method === "POST") {
    if (!consumeIpRouteLimit("shopify-webhook", clientIp, 240, 60 * 1000, nowSec)) {
      return jsonReply(429, { error: "Rate limit exceeded for Shopify webhooks." });
    }
    const depId = safeDecode(shopifyWebhookMatch[1]);
    const res = await handleHostedShopifyWebhook({
      store,
      piiCrypto,
      defraClient: ctx.defraClient,
      deploymentId: depId,
      rawBody: typeof rawBody === "string" ? rawBody : "",
      headers,
      nowSec,
      apiBaseUrl,
    });
    return jsonReply(res.status, res.body, { "Cache-Control": "no-store" });
  }

  const shopifyProxyOptInMatch = pathname.match(/^\/v1\/integrations\/shopify\/proxy\/([^/]+)\/opt-in$/);
  if (shopifyProxyOptInMatch && method === "POST") {
    if (!consumeIpRouteLimit("shopify-proxy", clientIp, 120, 60 * 1000, nowSec)) {
      return jsonReply(429, { error: "Rate limit exceeded for Shopify App Proxy." });
    }
    const depId = safeDecode(shopifyProxyOptInMatch[1]);
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const res = await handleHostedShopifyProxyOptIn({
      store,
      piiCrypto,
      defraClient: ctx.defraClient,
      deploymentId: depId,
      search: url.search,
      rawBody: parsed.body,
      headers,
      nowSec,
      apiBaseUrl,
    });
    return jsonReply(res.status, res.body, { "Cache-Control": "no-store" });
  }

  if (pathname === "/v1/integrations/wordpress/pair-code" && method === "POST") {
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const depId = typeof parsed.body.deploymentId === "string" ? parsed.body.deploymentId.trim() : "";
    const siteUrl = typeof parsed.body.siteUrl === "string" ? parsed.body.siteUrl.trim() : "";
    const authz = canAccessComplianceDeployment(depId, "manage:union");
    if (!authz.ok) return jsonReply(authz.status, { error: authz.error });
    const res = createWordPressPairCode({ store, deploymentId: depId, siteUrl, nowSec });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(res.status, res, { "Cache-Control": "no-store" });
  }

  if (pathname === "/v1/integrations/wordpress/exchange" && method === "POST") {
    if (!consumeIpRouteLimit("wp-pair-exchange", clientIp, 30, 5 * 60 * 1000, nowSec)) {
      return jsonReply(429, { error: "Rate limit exceeded for WordPress pairing exchange." });
    }
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const res = exchangeWordPressPairCode({
      store,
      pairCode: typeof parsed.body.pairCode === "string" ? parsed.body.pairCode : "",
      siteUrl: typeof parsed.body.siteUrl === "string" ? parsed.body.siteUrl : "",
      apiBaseUrl,
      nowSec,
    });
    if (!res.ok) return jsonReply(res.status, { error: res.error });
    return jsonReply(res.status, res, { "Cache-Control": "no-store" });
  }

  const intConnsMatch = pathname.match(/^\/v1\/integrations\/deployments\/([^/]+)\/connections$/);
  if (intConnsMatch) {
    const depId = safeDecode(intConnsMatch[1]);
    if (method === "GET") {
      const authz = canAccessComplianceDeployment(depId, "read:catalog");
      if (!authz.ok) return jsonReply(authz.status, { error: authz.error });
      return jsonReply(200, { deploymentId: depId, connections: listDeploymentConnections(store, depId) }, { "Cache-Control": "no-store" });
    }
    if (method === "POST") {
      const authz = canAccessComplianceDeployment(depId, "manage:union");
      if (!authz.ok) return jsonReply(authz.status, { error: authz.error });
      const parsed = parsePlainObjectBody(parseBody);
      if (!parsed.ok) return jsonReply(400, { error: parsed.error });
      const res = upsertDeploymentConnection({ store, piiCrypto, deploymentId: depId, rawBody: parsed.body, nowSec });
      if (!res.ok) return jsonReply(res.status, { error: res.error });
      return jsonReply(res.status, res, { "Cache-Control": "no-store" });
    }
  }

  const intConnDelMatch = pathname.match(/^\/v1\/integrations\/deployments\/([^/]+)\/connections\/([^/]+)$/);
  if (intConnDelMatch && method === "DELETE") {
    const depId = safeDecode(intConnDelMatch[1]);
    const provider = safeDecode(intConnDelMatch[2]);
    const authz = canAccessComplianceDeployment(depId, "manage:union");
    if (!authz.ok) return jsonReply(authz.status, { error: authz.error });
    const deleted = deleteDeploymentConnection(store, depId, provider);
    if (!deleted) return jsonReply(404, { error: "Integration connection not found." });
    return jsonReply(200, { deleted: true, deploymentId: depId, provider }, { "Cache-Control": "no-store" });
  }

  const intSyncMatch = pathname.match(/^\/v1\/integrations\/deployments\/([^/]+)\/sync\/([^/]+)$/);
  if (intSyncMatch && method === "POST") {
    const depId = safeDecode(intSyncMatch[1]);
    const provider = safeDecode(intSyncMatch[2]);
    const authz = canAccessComplianceDeployment(depId, "export:contacts");
    if (!authz.ok) return jsonReply(authz.status, { error: authz.error });
    const res = await runManagedProviderSync({
      store,
      piiCrypto,
      deploymentId: depId,
      provider,
      apiBaseUrl,
      nowSec,
      fetchOpts: ctx.outboundFetchOpts,
    });
    return jsonReply(res.status, res.body, { "Cache-Control": "no-store" });
  }

  const intSendGateMatch = pathname.match(/^\/v1\/integrations\/deployments\/([^/]+)\/send-gate\/([^/]+)$/);
  if (intSendGateMatch && method === "POST") {
    const depId = safeDecode(intSendGateMatch[1]);
    const provider = safeDecode(intSendGateMatch[2]);
    const authz = canAccessComplianceDeployment(depId, "manage:union");
    if (!authz.ok) return jsonReply(authz.status, { error: authz.error });
    const parsed = parsePlainObjectBody(parseBody);
    if (!parsed.ok) return jsonReply(400, { error: parsed.error });
    const res = await runHostedSendGateDispatch({
      store,
      piiCrypto,
      deploymentId: depId,
      provider,
      rawBody: parsed.body,
      apiBaseUrl,
      nowSec,
      fetchOpts: ctx.outboundFetchOpts,
    });
    return jsonReply(res.status, res.body, { "Cache-Control": "no-store" });
  }

  return null;
}
