import crypto from "crypto";
import { SOLANA_MAINNET_PROGRAMS, SOLANA_MAINNET_USDC_MINT } from "@ftdp/sdk";
import { FtdpStore } from "../store";
import { FtdpConsentReceipt } from "./receipts";
import { ZeroPiiSignalInput } from "./piiGuard";
import { StoredRisc0Receipt } from "./risc0Verifier";
import {
  StoredLivingHistorySessionEnvelope,
  StoredLivingHistorySyncKey,
} from "./livingHistory";

export type AgentKeyScope =
  | "read:catalog"
  | "query:union"
  | "write:pricing"
  | "write:signals"
  | "manage:union"
  | "export:contacts";

export const ALL_AGENT_SCOPES: readonly AgentKeyScope[] = [
  "read:catalog",
  "query:union",
  "write:pricing",
  "write:signals",
  "manage:union",
  "export:contacts",
] as const;

export interface StoredAgentKey {
  id: string;
  name: string;
  keyPrefix: string; // e.g. "ftdp_agt_a1b2c3d4"
  keyHash: string; // SHA-256 hex of full token (plaintext NEVER persisted)
  scopes: AgentKeyScope[];
  tenantId: string;
  ownerAddress: string;
  dailySpendCeilingUsdc: number;
  dailyQueryCeiling: number;
  createdAt: number;
  revokedAt?: number;
  lastUsedAt?: number;
}

export interface X402ChallengeRecord {
  nonce: string;
  unionId: string;
  recipient: string;
  mint: string;
  amountUsdc: number;
  amountBaseUnits: string;
  memo: string;
  expiresAtMs: number;
  createdAtMs: number;
  buyerActorId?: string;
  resourceKind?: "x402_query" | "subscription_pass" | "compute_algorithm" | "bounty" | "compliance_plan";
  resourceId?: string;
  consumedAtMs?: number;
  txSignature?: string;
}

export interface UnionCatalogProfile {
  id: string;
  name: string;
  category: string;
  description: string;
  pricePerQueryUsdc: number;
  minPriceUsdc: number;
  maxPriceUsdc: number;
  splitBps: { publishers: number; protocol: number };
  zeroPiiGuaranteed: true;
  schema: Record<string, string>;
  stats: {
    queriesCount: number;
    totalUsdc: number;
    publisherShareUsdc: number;
    protocolFeeUsdc: number;
    algorithmAuthorShareUsdc?: number;
    signalCount: number;
    lastSignalAt: number;
  };
}

export interface StoredAggregateSignal extends ZeroPiiSignalInput {
  signalId: string;
  receivedAt: number;
}

export interface StewardAgentConfig {
  unionId: string;
  enabled: boolean;
  mode: "quant_rules" | "byo_llm";
  minPriceUsdc: number;
  maxPriceUsdc: number;
  targetQueriesPerHour: number;
  sybilShareCapPct: number;
  provider?: string;
  model?: string;
  baseUrl?: string;
  /** AES-256-GCM encrypted envelope; automatically cleared if provider or baseUrl changes */
  encryptedApiKey?: string;
  kmsKeyVersion?: string;
  hasApiKey: boolean;
  updatedAt: number;
  lastRunAt?: number;
  lastEpochReport?: {
    epochId: string;
    timestamp: number;
    previousPriceUsdc: number;
    newPriceUsdc: number;
    reason: string;
    flaggedSybilPublishers: string[];
    totalRevenueUsdc: number;
    publisherShareUsdc: number;
    protocolFeeUsdc: number;
  };
}

export interface TenantCeilingRecord {
  tenantId: string;
  dailySpendCeilingUsdc: number;
  dailyQueryCeiling: number;
  /** YYYY-MM-DD => usage */
  dailyUsage: Record<string, { spendUsdc: number; queries: number }>;
  updatedAt: number;
}

export interface AgentLedgerEntry {
  id: string;
  timestamp: number;
  kind:
    | "x402_query"
    | "rfd_cleared"
    | "steward_reprice"
    | "epoch_distributed"
    | "kill_switch_toggled"
    | "subscription_pass_minted"
    | "compute_algorithm_run"
    | "bounty_escrowed"
    | "compliance_plan_activated";
  unionId?: string;
  actorId?: string;
  amountUsdc?: number;
  publisherShareUsdc?: number;
  protocolFeeUsdc?: number;
  receiptId?: string;
  txSignature?: string;
  summary: string;
}

export interface KyaActorMetrics {
  actorId: string;
  settledQueries: number;
  settledUsdc: number;
  rateLimitHits: number;
  policyViolations: number;
  firstSeenAt: number;
  lastSeenAt: number;
}

export type KyaTier = "blocked" | "unverified" | "standard" | "trusted" | "verified_partner";

export interface KyaReputationProfile {
  actorId: string;
  score: number;
  tier: KyaTier;
  discountPct: number;
  rateLimitPerMinute: number;
  metrics: KyaActorMetrics;
  evaluatedAt: number;
}

export interface RfdQuote {
  quoteId: string;
  rfdId: string;
  unionId: string;
  stewardActorId: string;
  priceUsdc: number;
  contributorCount: number;
  expiresAt: number;
  notes?: string;
  createdAt: number;
}

export interface A2aRfdRecord {
  id: string;
  buyerActorId: string;
  topic: string;
  minContributorSites: number;
  schema: Record<string, string>;
  budgetUsdc: number;
  durationSec: number;
  piiFields: 0;
  status: "open" | "cleared" | "expired" | "cancelled";
  quotes: RfdQuote[];
  title?: string;
  description?: string;
  vertical?: string;
  isPublicBounty?: boolean;
  escrowStatus?: "unfunded" | "escrowed_usdc" | "released" | "refunded";
  escrowTxSignature?: string;
  escrowRecipient?: string;
  escrowMint?: string;
  escrowAmountUsdc?: number;
  cleared?: {
    quoteId: string;
    unionId: string;
    priceUsdc: number;
    publisherShareUsdc: number;
    protocolFeeUsdc: number;
    marketOfferId: string;
    accessPermissionGrantId: string;
    receiptId: string;
    clearedAt: number;
  };
  createdAt: number;
}

export type WebhookEventName =
  | "union.query_settled"
  | "union.epoch_distributed"
  | "union.audience_brief_updated"
  | "rfd.cleared"
  | "compliance.opt_in_recorded"
  | "compliance.revoked"
  | "compliance.blind_campaign_sent";

export interface WebhookSubscription {
  id: string;
  /** Optional deployment scope for site-owner Compliance Suite webhooks */
  deploymentId?: string;
  url: string;
  events: WebhookEventName[];
  /** Legacy plaintext secret (migrated/avoided for new registrations) */
  secret?: string;
  /** AES-256-GCM encrypted webhook HMAC secret bound to `webhook:<id>` */
  encryptedSecret?: string;
  kmsKeyVersion?: string;
  secretPrefix?: string;
  active: boolean;
  createdAt: number;
  lastDeliveryAt?: number;
  lastStatusCode?: number;
}

export interface PassportContributorRecord {
  payoutWallet: string;
  payoutRail: "solana-usdc" | "ethereum-usdc";
  contributorIdHash: string;
  signalsContributed: number;
  shareUnits: number;
  witnessAttestations?: number;
  witnessBonusShares?: number;
  lastAttestedAt?: number;
  topics: Record<string, number>;
  unionIds: string[];
  firstSeenAt: number;
  lastSignalAt: number;
}

export interface LightNodeNetworkState {
  totalAttestations: number;
  groth16PairingVerifiedAttestations?: number;
  solanaRpcVerifiedAttestations?: number;
  arweaveReceiptVerifiedAttestations?: number;
  edgeDpProtectedBatches?: number;
  totalBatchUploads?: number;
  totalUniqueLightNodesEver?: number;
  /** Aggregate ping/batch count by validated extension semver (zero PII) */
  extensionVersions?: Record<string, number>;
  /** contributorIdHash => lastAttestedAt unix seconds */
  witnessLastSeen: Record<string, number>;
  latestNetworkDigest?: string;
  lastAttestedAt?: number;
}

export interface IndividualKeyPrivacyEntry {
  rhoSpent: number;
  epsilonSpent: number;
  maxEpsilon: number;
  dpRequired: boolean;
  updatedAt: number;
}

export interface FrozenUnionEpochSnapshot {
  key: string;
  unionId: string;
  epochId: number;
  topicFilter: string;
  regionFilter?: string;
  createdAt: number;
  payload: {
    unionId: string;
    piiFields: 0;
    contributorCount: number;
    totalConsentedSignals: number;
    freshnessTimestamp: number;
    topCategories: Array<{ category: string; count: number; pct: number }>;
    engagementBuckets: Record<string, number>;
    trafficChannels: Record<string, number>;
    deviceClasses: Record<string, number>;
    regionCohorts: Record<string, number>;
    regionFilter?: {
      requestedRegion: string;
      resolvedRegion: string;
      regionRolledUp: boolean;
      regionRollupReason?: "subregion_below_k_threshold" | "country_below_k_threshold";
    };
    avgActiveReadSeconds: number;
    privacyGuarantees: {
      antiReconstructionMode: "strict" | "standard";
      mechanism: "discrete-gaussian-zcdp" | "none";
      epochId: number;
      epochDurationSec: number;
      kThreshold: number;
      maxUserEventsPerEpoch: number;
      epsilon: number;
      delta: number;
      rhoSpent: number;
      suppressedBuckets: number;
    };
  };
}

export interface DailyEpochUnionSnapshot {
  unionId: string;
  name: string;
  totalConsentedRecords: number;
  contributorCount: number;
  totalShares: string;
  shareWeightsRoot: string;
  consentRoot: string;
  consentRevocationRoot: string;
  zkClaimDigest: string | null;
  groth16Verified: boolean;
  piiFields: 0;
  shareTable: Array<{
    shareholder: string;
    rail: "solana-usdc" | "ethereum-usdc";
    recordsContributed: number;
    shares: string;
    shareBps: number;
    sharePct: number;
  }>;
  solanaSplitterSync?: {
    status: "broadcasted" | "planned" | "owner-mismatch" | "unchanged" | "skipped";
    changedCount: number;
    totalContributors: number;
    chunkCount: number;
    txSignatures: string[];
    reason?: string;
  };
  evmSplitterSync?: {
    status: "relayed" | "skipped";
    updatedCount: number;
    txHash?: string;
  };
}

export interface DailyEpochSnapshotRecord {
  snapshotId: string;
  dayKey: string; // YYYY-MM-DD in Eastern Time (America/New_York)
  timeZone: string;
  scheduledHour: number;
  scheduledMinute: number;
  executedAt: number;
  trigger: "scheduled" | "manual";
  networkDigest: string;
  unionCount: number;
  provedCount: number;
  solanaAnchorTx?: string | null;
  solanaExplorerUrl?: string | null;
  arweaveTxId?: string | null;
  arweaveUrl?: string | null;
  anchorStatus?: "anchored" | "failed" | "unconfigured";
  anchorError?: string | null;
  unions: DailyEpochUnionSnapshot[];
}

export interface DailySnapshotScheduleState {
  timeZone: string;
  hour: number;
  minute: number;
  lastCompletedDayKey?: string;
  lastRunAt?: number;
  lastFailureDayKey?: string;
  lastFailureAt?: number;
  retryCount?: number;
  nextRetryAt?: number;
}

export interface AgenticState {
  agentKeys: Record<string, StoredAgentKey>;
  x402Challenges: Record<string, X402ChallengeRecord>;
  x402ConsumedTxs: Record<string, number>;
  unionCatalog: Record<string, UnionCatalogProfile>;
  signals: Record<string, StoredAggregateSignal[]>;
  publisherSignalCounts: Record<string, Record<string, number>>;
  receipts: Record<string, FtdpConsentReceipt>;
  stewards: Record<string, StewardAgentConfig>;
  killSwitch: {
    active: boolean;
    reason?: string;
    activatedAt?: number;
    activatedBy?: string;
  };
  tenantCeilings: Record<string, TenantCeilingRecord>;
  ledger: AgentLedgerEntry[];
  kya: Record<string, KyaActorMetrics>;
  rfds: Record<string, A2aRfdRecord>;
  webhooks: Record<string, WebhookSubscription>;
  passportContributors?: Record<string, PassportContributorRecord>;
  lightNodeNetwork?: LightNodeNetworkState;
  zkReceipts?: Record<string, StoredRisc0Receipt>;
  solanaEpochAnchor?: import("./solanaAnchor").SolanaEpochAnchorRecord;
  solanaAnchorBudget?: { dayKey: string; count: number; lastBroadcastMs: number };
  forcedRevocations?: import("./forceRevoke").StoredForceRevocation[];
  forceRevokeInboxCursor?: { inboxAddress: string; lastProcessedSignature: string; lastScannedAt: number };
  /** ownerKey => AES-256-GCM encrypted Living History session envelopes */
  livingHistorySessions?: Record<string, StoredLivingHistorySessionEnvelope[]>;
  /** keyHash => owner-scoped revocable extension sync keys */
  livingHistorySyncKeys?: Record<string, StoredLivingHistorySyncKey>;
  /** Latest 60 daily 3:00 AM ET snapshot & RISC Zero settlement records */
  dailyEpochSnapshots?: DailyEpochSnapshotRecord[];
  dailySnapshotSchedule?: DailySnapshotScheduleState;
  /** unionId => shareholderPubkey => last applied share count string on Solana */
  lastAppliedSolanaShares?: Record<string, Record<string, string>>;
  /** Unbilled private_union_query receipts kept separate from paid x402 receipts */
  privateUnionReceipts?: Record<string, FtdpConsentReceipt>;
  /** Frozen hourly Private Data Union epoch snapshots (prevents DP noise cancellation) */
  privateUnionEpochSnapshots?: Record<
    string,
    { key: string; unionId: string; epochId: number; createdAt: number; payload: Record<string, unknown> }
  >;
  /** Per-(unionId, epochId) cumulative zCDP budget tracker across distinct ?topic= filters */
  unionEpochTopicBudgets?: Record<
    string,
    { unionId: string; epochId: number; topics: string[]; rhoSpent: number; maxRho: number }
  >;
  /** Permissioned / invite-only Private Data Unions */
  privateUnions?: Record<string, import("./enterpriseRooms").PrivateDataUnionRecord>;
  /** Enterprise Data Clean Rooms (multi-party PSI + k-anonymity + DP compute) */
  cleanRooms?: Record<string, import("./enterpriseRooms").DataCleanRoomRecord>;
  /** Cumulative differential-privacy epsilon spent per underlying dataset/deployment epoch */
  datasetEpsilonUsage?: Record<string, number | DatasetPrivacyLedgerEntry>;
  /** Server-local HMAC secret used for deterministic epoch noise & salted privacy odometers */
  epochNoiseSecret?: string;
  /** Frozen hourly zero-PII epoch cohort snapshots preventing averaging / differencing attacks */
  unionEpochSnapshots?: Record<string, FrozenUnionEpochSnapshot>;
  /** Salted per-individual key privacy odometer across all Clean Rooms */
  keyPrivacyOdometer?: Record<string, IndividualKeyPrivacyEntry>;
  /** Per-deployment hourly zCDP rho budget ledger for /v1/compute/jobs */
  computeEpochBudgets?: Record<string, { rhoSpent: number; maxRho: number; updatedAt: number }>;
  /** Rolling 7-day cross-epoch zCDP budget per (unionId, topic, buyerKey) to stop hour-over-hour averaging */
  crossEpochTopicBudgets?: Record<
    string,
    { rhoSpent: number; epochIds: number[]; maxRho: number; windowStartSec: number; updatedAt: number }
  >;
  /** Portable BYOC AI Memory Vault scoped read grants (DefraDB ACP + Solana kill switch) */
  contextGrants?: Record<string, import("./contextVault").StoredContextGrant>;
  /** Zero-knowledge coarse trait proofs bound to Living History Memory Vaults */
  contextTraitProofs?: Record<string, import("./contextVault").StoredTraitProof>;
  /** Compliance Proof-as-a-Service timestamped opt-ins & revocations (GDPR, CCPA, EU AI Act) */
  complianceConsents?: Record<string, import("./complianceProofs").StoredComplianceConsent>;
  /** Verifiable BLS12-381 Groth16 regulatory exclusion audit epochs */
  complianceEpochs?: Record<string, import("./complianceProofs").StoredComplianceEpoch>;
  /** Zero-PII Blind Email Relay campaigns & quiet OfferBox entries */
  blindCampaigns?: Record<string, import("./blindRelay").StoredBlindCampaign>;
  /** subjectHash => dismissed blind campaign IDs */
  offerBoxDismissals?: Record<string, string[]>;
  /** deploymentId => Post-SSL /.well-known/ftdp-consent.json manifest config */
  complianceManifests?: Record<string, import("./postSsl").StoredManifestConfig>;
  /** revocationProofHash => Cascading sub-processor deletion certificate */
  revocationChains?: Record<string, import("./postSsl").StoredRevocationChain>;
  /** Existing pre-retirement prepaid USDC subscription passes (new fixed passes retired; pay-per-query x402 + Enterprise Invoice only) */
  subscriptionPasses?: Record<string, import("./marketplace").SubscriptionPassRecord>;
  /** Compute-to-Data pinned-SHA-256 WASM/Docker algorithm marketplace */
  computeAlgorithms?: Record<string, import("./marketplace").ComputeAlgorithmRecord>;
  /** Free $0.00 public-goods open datasets linked to zero-PII cohorts */
  publicGoodDatasets?: Record<string, import("./marketplace").PublicGoodDatasetRecord>;
  /** EU AI Act Article 53 signed training lineage manifests */
  modelLineageManifests?: Record<string, import("./marketplace").ModelLineageManifestRecord>;
  /** Portable Ed25519 capability / UCAN metadata (never stores plaintext tokens) */
  capabilityRecords?: Record<string, import("./accessControl").StoredCapabilityRecord>;
  /** Canonical revocation hashes for revoked capability tokens */
  revokedCapabilityHashes?: Record<string, number>;
  /** Zero-operator X25519 multi-recipient sealed envelopes (ciphertext + wrapped DEKs only) */
  sealedEnvelopes?: Record<string, import("./accessControl").StoredSealedEnvelope>;
  /** Privacy-preserving Web3 retargeting signed Offer Catalog */
  retargetingOffers?: Record<string, import("./retargeting").StoredRetargetingOffer>;
  /** Blinded per-campaign/week nullifier frequency cap & attribution buckets */
  retargetingNullifiers?: Record<string, import("./retargeting").StoredRetargetingNullifierBucket>;
  /** Blind domain follow subscriptions (zero email/phone/cookies) */
  blindFollows?: Record<string, import("./retargeting").StoredBlindFollow>;
  /** Merchant restock / price-drop / offer alerts delivered to blind followers */
  blindDrops?: Record<string, import("./retargeting").StoredBlindMerchantDrop>;
  /** Suppression-only "Already Bought" blind hash lists (zero emails/identities) */
  retargetingSuppressions?: Record<string, import("./retargeting").StoredSuppressionEntry>;
  /** Cross-merchant warm category abandonment pools (`category:stage:YYYY-MM-DD`) */
  warmCategoryPools?: Record<string, import("./retargeting").StoredWarmCategoryPool>;
  /** Aggregate lookalike cohort receipt logs (never stores raw seed buyer hashes) */
  retargetingLookalikes?: Array<import("./retargeting").StoredLookalikeReceipt>;
  /** unionId:region => last delivered k>=20 audience brief hash (dedupes unchanged webhook syncs) */
  lastAudienceBriefHashes?: Record<string, string>;
  /** Paid Compliance SaaS subscriptions (USDC x402 or Stripe) */
  complianceSubscriptions?: Record<string, import("./complianceBilling").ComplianceSubscriptionRecord>;
  /** Per-deployment monthly/annual compliance receipt & managed blind email usage counters */
  complianceUsage?: Record<string, import("./complianceBilling").ComplianceUsageBucket>;
  /** Per-deployment lifetime consent records issued (tracks one-time 50,000 free starter records) */
  complianceLifetimeUsage?: Record<string, number>;
  /** Per-deployment prepaid compliance record credit balance (1 credit = 1 record after first 50,000 free, never expires) */
  complianceCreditBalances?: Record<string, number>;
  /** Audit log of prepaid compliance credit pack purchases (capped) */
  complianceCreditLedger?: Array<import("./complianceBilling").ComplianceCreditLedgerEntry>;
  /** Deployment ID -> Stripe Customer ID mapping for recurring billing & Billing Portal */
  stripeCustomerIds?: Record<string, string>;
  /** Processed Stripe webhook event IDs for replay protection */
  stripeProcessedEvents?: Record<string, number>;
  /** Processed Stripe checkout/invoice references for idempotent activation */
  stripeProcessedRefs?: Record<string, number>;
  /** Hosted multi-tenant integration connections (AES-256-GCM encrypted provider credentials) */
  integrationConnections?: Record<string, import("./integrationsGateway").StoredIntegrationConnection>;
  /** Single-use short-lived WordPress 1-click pairing codes (SHA-256 hashed) */
  wpPairCodes?: Record<string, import("./integrationsGateway").StoredWpPairCode>;
}

export interface DatasetPrivacyLedgerEntry {
  spent: number;
  maxBudget: number;
  dpRequired: boolean;
  nonDpJobsRun?: number;
  updatedAt: number;
}

export const CANONICAL_DATA_UNION_IDS = [
  "ftdp-panorama-behavioral-ad-union",
  "du_ecommerce_shopping_intent",
  "du_ai_training_verified",
  "du_topnews_crypto_pulse",
  "du_ugc_creator_trends",
] as const;

export const LEGACY_UNION_ALIASES: Record<string, string> = {
  split_du_verified_viewers: "ftdp-panorama-behavioral-ad-union",
  du_web3_ctr_benchmarks: "ftdp-panorama-behavioral-ad-union",
  "panorama-pool": "ftdp-panorama-behavioral-ad-union",
  "topnews-pool": "du_topnews_crypto_pulse",
  "news-curation-root": "du_topnews_crypto_pulse",
};

export const HIDDEN_INTERNAL_UNION_IDS = new Set<string>([
  "ftdp-spl-transfer-hook-union-mainnet",
]);

export function resolveCanonicalUnionId(rawId: string): string {
  const trimmed = String(rawId || "").trim();
  if (!trimmed) return trimmed;
  return Object.hasOwn(LEGACY_UNION_ALIASES, trimmed) ? LEGACY_UNION_ALIASES[trimmed] : trimmed;
}

const DEFAULT_UNION_PROFILES: UnionCatalogProfile[] = [
  {
    id: "ftdp-panorama-behavioral-ad-union",
    name: "Panorama Behavioral & Shopping Intent",
    category: "behavioral-ads",
    description:
      "Flagship zero-PII B2B Data Union pooling open-web shopping intent, product research, browsing cohorts, and CTR/engagement benchmarks settled 95% to verified websites in USDC.",
    pricePerQueryUsdc: 0.25,
    minPriceUsdc: 0.05,
    maxPriceUsdc: 10.0,
    splitBps: { publishers: 9500, protocol: 500 },
    zeroPiiGuaranteed: true,
    schema: {
      topic: "string",
      eventCount: "integer",
      engagementBuckets: "map<string, integer>",
      trafficChannels: "map<string, integer>",
      deviceClasses: "map<desktop|mobile|tablet, integer>",
      regionCohorts: "map<iso2, integer>",
      piiFields: "0 (enforced fail-closed)",
    },
    stats: { queriesCount: 0, totalUsdc: 0, publisherShareUsdc: 0, protocolFeeUsdc: 0, signalCount: 0, lastSignalAt: 0 },
  },
  {
    id: "du_ecommerce_shopping_intent",
    name: "E-Commerce & Shopping Intent",
    category: "ecommerce-shopping",
    description:
      "Pure retail & D2C shopping intent co-op pooling zero-PII product research, price/spec comparison stages, category-level cart abandonment velocity, device mix, and coarse regional demand — settled 95% to verified merchants & sites in USDC.",
    pricePerQueryUsdc: 0.35,
    minPriceUsdc: 0.1,
    maxPriceUsdc: 15.0,
    splitBps: { publishers: 9500, protocol: 500 },
    zeroPiiGuaranteed: true,
    schema: {
      topic: "string (product category / vertical slug — zero SKUs, zero order IDs)",
      intentStage: "string (discovery | comparison | cart | research)",
      eventCount: "integer (consented aggregate count)",
      engagementBuckets: "map<string, integer>",
      trafficChannels: "map<string, integer>",
      deviceClasses: "map<desktop|mobile|tablet, integer>",
      regionCohorts: "map<regionCohort, integer> (locale/timezone-derived, zero IP, k>=20 rollup)",
      piiFields: "0 (enforced fail-closed)",
    },
    stats: { queriesCount: 0, totalUsdc: 0, publisherShareUsdc: 0, protocolFeeUsdc: 0, signalCount: 0, lastSignalAt: 0 },
  },
  {
    id: "du_ai_training_verified",
    name: "Verified AI Training & RAG",
    category: "ai-training-rag",
    description:
      "Ethically consented, zero-PII human reading-depth, scroll completion, topic taxonomy, and curated open-web signals licensed for LLM training, RLHF quality weighting, and real-time RAG grounding — backed by FTDP_CONSENT_V1 receipts.",
    pricePerQueryUsdc: 0.5,
    minPriceUsdc: 0.1,
    maxPriceUsdc: 20.0,
    splitBps: { publishers: 9500, protocol: 500 },
    zeroPiiGuaranteed: true,
    schema: {
      topic: "string (verified editorial / open-web taxonomy slug)",
      contentType: "string (article | documentation | discussion)",
      avgActiveReadSeconds: "number (verified human dwell time)",
      completedReadRatePct: "number (human attention quality weight)",
      searchIntentTerms: "array<string> (PII-redacted query cohorts)",
      engagementBuckets: "map<string, integer>",
      consentReceipt: "FTDP_CONSENT_V1 cryptographic provenance proof",
      piiFields: "0 (enforced fail-closed)",
    },
    stats: { queriesCount: 0, totalUsdc: 0, publisherShareUsdc: 0, protocolFeeUsdc: 0, signalCount: 0, lastSignalAt: 0 },
  },
  {
    id: "du_topnews_crypto_pulse",
    name: "News, Media & Crypto Pulse",
    category: "crypto-news",
    description:
      "Local Journalism & Independent Publisher Syndication Co-op — hundreds of local newsrooms, niche blogs & Top News-style aggregators pooling zero-PII breaking news velocity, editorial dwell time & curation signals for 1-click national ad buys, proved daily at 3 AM ET with RISC Zero and settled dynamically via Solana MultiSplitter USDC without 40–60% ad-tech cuts.",
    pricePerQueryUsdc: 0.15,
    minPriceUsdc: 0.05,
    maxPriceUsdc: 5.0,
    splitBps: { publishers: 9500, protocol: 500 },
    zeroPiiGuaranteed: true,
    schema: {
      topic: "string (normalized editorial category slug)",
      eventCount: "integer (consented aggregate count)",
      avgActiveReadSeconds: "number (tab-visible dwell time)",
      engagementBuckets: "map<string, integer>",
      regionCohorts: "map<iso2, integer> (locale-derived, zero IP)",
      piiFields: "0 (enforced fail-closed)",
    },
    stats: { queriesCount: 0, totalUsdc: 0, publisherShareUsdc: 0, protocolFeeUsdc: 0, signalCount: 0, lastSignalAt: 0 },
  },
  {
    id: "du_ugc_creator_trends",
    name: "Creator & Community Trends",
    category: "ugc-creator",
    description:
      "Aggregated video engagement, forum discussion velocity, category ratings, and portable non-PII creator/community momentum cohorts.",
    pricePerQueryUsdc: 0.2,
    minPriceUsdc: 0.05,
    maxPriceUsdc: 5.0,
    splitBps: { publishers: 9500, protocol: 500 },
    zeroPiiGuaranteed: true,
    schema: {
      category: "string",
      engagementBuckets: "map<string, integer>",
      contributorCount: "integer",
      piiFields: "0 (enforced fail-closed)",
    },
    stats: { queriesCount: 0, totalUsdc: 0, publisherShareUsdc: 0, protocolFeeUsdc: 0, signalCount: 0, lastSignalAt: 0 },
  },
];

const LEGACY_DEFAULT_UNION_PRICES: Record<string, number> = {
  "ftdp-panorama-behavioral-ad-union": 0.02,
  du_ai_training_verified: 0.05,
  du_topnews_crypto_pulse: 0.01,
  du_ugc_creator_trends: 0.015,
};

export function createEmptyAgenticState(): AgenticState {
  const unionCatalog: Record<string, UnionCatalogProfile> = {};
  for (const p of DEFAULT_UNION_PROFILES) {
    unionCatalog[p.id] = {
      ...p,
      splitBps: { ...p.splitBps },
      schema: { ...p.schema },
      stats: { ...p.stats },
    };
  }
  return {
    agentKeys: {},
    x402Challenges: {},
    x402ConsumedTxs: {},
    unionCatalog,
    signals: {},
    publisherSignalCounts: {},
    receipts: {},
    privateUnionReceipts: {},
    stewards: {},
    killSwitch: { active: false },
    tenantCeilings: {},
    ledger: [],
    kya: {},
    rfds: {},
    webhooks: {},
    epochNoiseSecret: crypto.randomBytes(32).toString("hex"),
    unionEpochSnapshots: {},
    keyPrivacyOdometer: {},
    computeEpochBudgets: {},
    crossEpochTopicBudgets: {},
    contextGrants: {},
    contextTraitProofs: {},
    complianceConsents: {},
    complianceEpochs: {},
    subscriptionPasses: {},
    computeAlgorithms: {},
    publicGoodDatasets: {},
    modelLineageManifests: {},
    capabilityRecords: {},
    revokedCapabilityHashes: {},
    sealedEnvelopes: {},
    retargetingOffers: {},
    retargetingNullifiers: {},
    blindFollows: {},
    blindDrops: {},
    retargetingSuppressions: {},
    warmCategoryPools: {},
    retargetingLookalikes: [],
  };
}

/**
 * Ensures `store.state.agentic` is initialized and synchronized with any unions in `store.state.unions`.
 */
export function ensureAgenticState(store: FtdpStore): AgenticState {
  const stateAny = store.state as unknown as { agentic?: AgenticState };
  if (!stateAny.agentic) {
    stateAny.agentic = createEmptyAgenticState();
  }
  const ag = stateAny.agentic;
  if (!ag.agentKeys) ag.agentKeys = {};
  if (!ag.x402Challenges) ag.x402Challenges = {};
  if (!ag.x402ConsumedTxs) ag.x402ConsumedTxs = {};
  if (!ag.unionCatalog) ag.unionCatalog = createEmptyAgenticState().unionCatalog;
  if (!ag.signals) ag.signals = {};
  if (!ag.publisherSignalCounts) ag.publisherSignalCounts = {};
  if (!ag.receipts) ag.receipts = {};
  if (!ag.privateUnionReceipts) ag.privateUnionReceipts = {};
  if (!ag.stewards) ag.stewards = {};
  if (!ag.killSwitch) ag.killSwitch = { active: false };
  if (!ag.tenantCeilings) ag.tenantCeilings = {};
  if (!ag.ledger) ag.ledger = [];
  if (!ag.kya) ag.kya = {};
  if (!ag.rfds) ag.rfds = {};
  if (!ag.webhooks) ag.webhooks = {};
  if (!ag.complianceConsents) ag.complianceConsents = {};
  if (!ag.complianceEpochs) ag.complianceEpochs = {};
  if (!ag.subscriptionPasses) ag.subscriptionPasses = {};
  if (!ag.computeAlgorithms) ag.computeAlgorithms = {};
  if (!ag.publicGoodDatasets) ag.publicGoodDatasets = {};
  if (!ag.modelLineageManifests) ag.modelLineageManifests = {};
  if (!ag.capabilityRecords) ag.capabilityRecords = {};
  if (!ag.revokedCapabilityHashes) ag.revokedCapabilityHashes = {};
  if (!ag.sealedEnvelopes) ag.sealedEnvelopes = {};
  if (!ag.retargetingOffers) ag.retargetingOffers = {};
  if (!ag.retargetingNullifiers) ag.retargetingNullifiers = {};
  if (!ag.blindFollows) ag.blindFollows = {};
  if (!ag.blindDrops) ag.blindDrops = {};
  if (!ag.retargetingSuppressions) ag.retargetingSuppressions = {};
  if (!ag.warmCategoryPools) ag.warmCategoryPools = {};
  if (!ag.retargetingLookalikes) ag.retargetingLookalikes = [];

  for (const def of DEFAULT_UNION_PROFILES) {
    if (!ag.unionCatalog[def.id]) {
      ag.unionCatalog[def.id] = {
        ...def,
        splitBps: { ...def.splitBps },
        schema: { ...def.schema },
        stats: { ...def.stats },
      };
    } else {
      // Keep canonical display metadata fresh without overwriting live stats/pricing overrides
      ag.unionCatalog[def.id].name = def.name;
      ag.unionCatalog[def.id].category = def.category;
      ag.unionCatalog[def.id].description = def.description;
      ag.unionCatalog[def.id].schema = { ...def.schema };
      if (
        LEGACY_DEFAULT_UNION_PRICES[def.id] !== undefined &&
        ag.unionCatalog[def.id].pricePerQueryUsdc === LEGACY_DEFAULT_UNION_PRICES[def.id]
      ) {
        ag.unionCatalog[def.id].pricePerQueryUsdc = def.pricePerQueryUsdc;
        ag.unionCatalog[def.id].minPriceUsdc = def.minPriceUsdc;
        ag.unionCatalog[def.id].maxPriceUsdc = def.maxPriceUsdc;
      }
      if (
        ag.unionCatalog[def.id].splitBps?.publishers === 9650 &&
        ag.unionCatalog[def.id].splitBps?.protocol === 350
      ) {
        ag.unionCatalog[def.id].splitBps = { publishers: 9500, protocol: 500 };
      }
    }
  }
  // Migrate any other persisted union carrying the legacy 96.5% / 3.5% default split
  for (const profile of Object.values(ag.unionCatalog)) {
    if (profile.splitBps?.publishers === 9650 && profile.splitBps?.protocol === 350) {
      profile.splitBps = { publishers: 9500, protocol: 500 };
    }
    if (typeof profile.description === "string" && profile.description.includes("96.5%")) {
      profile.description = profile.description.replaceAll("96.5%", "95%");
    }
  }

  // Idempotent 10 -> 4 legacy Data Union consolidation (zero signal, stat, or deployment loss)
  for (const [legacyId, targetId] of Object.entries(LEGACY_UNION_ALIASES)) {
    const targetProfile = ag.unionCatalog[targetId];
    const legacyProfile = ag.unionCatalog[legacyId];

    // 1. Fold signals
    if (Array.isArray(ag.signals[legacyId]) && ag.signals[legacyId].length > 0) {
      if (!ag.signals[targetId]) ag.signals[targetId] = [];
      for (const sig of ag.signals[legacyId]) {
        ag.signals[targetId].push({ ...sig, unionId: targetId });
      }
      if (ag.signals[targetId].length > 5000) {
        ag.signals[targetId] = ag.signals[targetId].slice(-5000);
      }
      delete ag.signals[legacyId];
    }

    // 2. Fold publisherSignalCounts
    if (ag.publisherSignalCounts[legacyId]) {
      if (!ag.publisherSignalCounts[targetId]) ag.publisherSignalCounts[targetId] = {};
      for (const [pubId, cnt] of Object.entries(ag.publisherSignalCounts[legacyId])) {
        ag.publisherSignalCounts[targetId][pubId] =
          (ag.publisherSignalCounts[targetId][pubId] || 0) + (Number(cnt) || 0);
      }
      delete ag.publisherSignalCounts[legacyId];
    }

    // 3. Fold catalog stats & remove legacy entry
    if (legacyProfile && targetProfile) {
      if (!targetProfile.stats) {
        targetProfile.stats = {
          queriesCount: 0,
          totalUsdc: 0,
          publisherShareUsdc: 0,
          protocolFeeUsdc: 0,
          signalCount: 0,
          lastSignalAt: 0,
        };
      }
      const ls = legacyProfile.stats;
      if (ls) {
        targetProfile.stats.queriesCount += ls.queriesCount || 0;
        targetProfile.stats.totalUsdc = Number((targetProfile.stats.totalUsdc + (ls.totalUsdc || 0)).toFixed(6));
        targetProfile.stats.publisherShareUsdc = Number(
          (targetProfile.stats.publisherShareUsdc + (ls.publisherShareUsdc || 0)).toFixed(6)
        );
        targetProfile.stats.protocolFeeUsdc = Number(
          (targetProfile.stats.protocolFeeUsdc + (ls.protocolFeeUsdc || 0)).toFixed(6)
        );
        targetProfile.stats.signalCount += ls.signalCount || 0;
        targetProfile.stats.lastSignalAt = Math.max(
          targetProfile.stats.lastSignalAt || 0,
          ls.lastSignalAt || 0
        );
      }
    }
    delete ag.unionCatalog[legacyId];
    if (ag.zkReceipts) delete ag.zkReceipts[legacyId];

    // 4. Fold enrolled deployments from store.state.unions[legacyId] -> target
    const legacyUnion = store.state.unions[legacyId];
    const targetUnion = store.state.unions[targetId];
    if (legacyUnion && targetUnion) {
      if (!Array.isArray(targetUnion.deploymentIds)) targetUnion.deploymentIds = [];
      for (const did of legacyUnion.deploymentIds || []) {
        if (!targetUnion.deploymentIds.includes(did)) {
          targetUnion.deploymentIds.push(did);
        }
      }
    }
  }

  for (const hiddenId of HIDDEN_INTERNAL_UNION_IDS) {
    if (process.env.FTDP_ENABLE_SPL_HOOK_UNION !== "true") {
      delete ag.unionCatalog[hiddenId];
      if (ag.zkReceipts) delete ag.zkReceipts[hiddenId];
    }
  }

  for (const union of Object.values(store.state.unions)) {
    if (Object.hasOwn(LEGACY_UNION_ALIASES, union.id)) continue;
    if (HIDDEN_INTERNAL_UNION_IDS.has(union.id) && process.env.FTDP_ENABLE_SPL_HOOK_UNION !== "true") continue;
    if (!ag.unionCatalog[union.id]) {
      ag.unionCatalog[union.id] = {
        id: union.id,
        name: union.name,
        category: "data-union",
        description: `Zero-PII Fair Trade Data Union (${union.id}) settling 95% to contributing websites in USDC.`,
        pricePerQueryUsdc: 0.25,
        minPriceUsdc: 0.05,
        maxPriceUsdc: 10.0,
        splitBps: { publishers: 9500, protocol: 500 },
        zeroPiiGuaranteed: true,
        schema: {
          topic: "string",
          eventCount: "integer",
          engagementBuckets: "map<string, integer>",
          piiFields: "0 (enforced fail-closed)",
        },
        stats: {
          queriesCount: 0,
          totalUsdc: 0,
          publisherShareUsdc: 0,
          protocolFeeUsdc: 0,
          signalCount: 0,
          lastSignalAt: 0,
        },
      };
    }
  }
  if (!ag.privateUnions) ag.privateUnions = {};
  if (!ag.cleanRooms) ag.cleanRooms = {};
  if (!ag.datasetEpsilonUsage) ag.datasetEpsilonUsage = {};
  if (!ag.epochNoiseSecret) ag.epochNoiseSecret = crypto.randomBytes(32).toString("hex");
  if (!ag.unionEpochSnapshots) ag.unionEpochSnapshots = {};
  if (!ag.keyPrivacyOdometer) ag.keyPrivacyOdometer = {};
  if (!ag.computeEpochBudgets) ag.computeEpochBudgets = {};
  if (!ag.crossEpochTopicBudgets) ag.crossEpochTopicBudgets = {};
  if (!ag.contextGrants) ag.contextGrants = {};
  if (!ag.contextTraitProofs) ag.contextTraitProofs = {};
  return ag;
}

export function getOrInitEpochNoiseSecret(store: FtdpStore): string {
  const ag = ensureAgenticState(store);
  if (!ag.epochNoiseSecret || ag.epochNoiseSecret.length < 32) {
    ag.epochNoiseSecret = crypto.randomBytes(32).toString("hex");
    store.persist();
  }
  return ag.epochNoiseSecret;
}

const MAX_AGENT_KEYS = 500;
const MAX_DAILY_SPEND_CEILING_USDC = 1_000_000;
const MAX_DAILY_QUERY_CEILING = 1_000_000;

export function pruneAgenticMap<T>(map: Record<string, T>, maxEntries: number, scoreFn?: (v: T) => number): void {
  const keys = Object.keys(map);
  if (keys.length <= maxEntries) return;
  const sorted = scoreFn
    ? keys.sort((a, b) => scoreFn(map[a]) - scoreFn(map[b]))
    : keys;
  const removeCount = keys.length - maxEntries;
  for (let i = 0; i < removeCount; i++) {
    delete map[sorted[i]];
  }
}

export function hashAgentKey(rawKey: string): string {
  return crypto.createHash("sha256").update(rawKey, "utf8").digest("hex");
}

export function issueScopedAgentKey(
  store: FtdpStore,
  params: {
    name: string;
    scopes: AgentKeyScope[];
    tenantId: string;
    ownerAddress: string;
    dailySpendCeilingUsdc?: number;
    dailyQueryCeiling?: number;
    nowSec: number;
  }
): { rawKey: string; record: StoredAgentKey } {
  const ag = ensureAgenticState(store);
  const rawToken = `ftdp_agt_${crypto.randomBytes(24).toString("base64url")}`;
  const id = `agt_${crypto.randomBytes(8).toString("hex")}`;
  const spendRaw = params.dailySpendCeilingUsdc;
  const queryRaw = params.dailyQueryCeiling;
  const record: StoredAgentKey = {
    id,
    name: params.name.trim().slice(0, 80) || "FTDP Agent Key",
    keyPrefix: rawToken.slice(0, 17),
    keyHash: hashAgentKey(rawToken),
    scopes: Array.from(new Set(params.scopes)),
    tenantId: params.tenantId.trim() || "default",
    ownerAddress: params.ownerAddress.trim() || "operator",
    dailySpendCeilingUsdc:
      typeof spendRaw === "number" && Number.isFinite(spendRaw) && spendRaw > 0
        ? Math.min(MAX_DAILY_SPEND_CEILING_USDC, spendRaw)
        : 50,
    dailyQueryCeiling:
      typeof queryRaw === "number" && Number.isFinite(queryRaw) && queryRaw > 0
        ? Math.min(MAX_DAILY_QUERY_CEILING, Math.floor(queryRaw))
        : 5000,
    createdAt: params.nowSec,
  };
  ag.agentKeys[id] = record;
  pruneAgenticMap(ag.agentKeys, MAX_AGENT_KEYS, (k) => k.lastUsedAt || k.createdAt);
  store.persist();
  return { rawKey: rawToken, record };
}

export function authenticateAgentKey(
  store: FtdpStore,
  headers: Record<string, string | string[] | undefined>,
  nowSec: number
): StoredAgentKey | null {
  const ag = ensureAgenticState(store);
  let candidate = "";
  const direct = headers["x-ftdp-agent-key"];
  if (typeof direct === "string" && direct.trim().startsWith("ftdp_agt_")) {
    candidate = direct.trim();
  } else {
    const auth = headers.authorization;
    if (typeof auth === "string" && auth.startsWith("Bearer ")) {
      const tok = auth.slice(7).trim();
      if (tok.startsWith("ftdp_agt_")) candidate = tok;
    }
  }
  if (!candidate) return null;
  const h = hashAgentKey(candidate);
  const hBuf = Buffer.from(h, "hex");
  for (const keyRec of Object.values(ag.agentKeys)) {
    if (keyRec.revokedAt) continue;
    const recBuf = Buffer.from(keyRec.keyHash, "hex");
    if (recBuf.length === hBuf.length && crypto.timingSafeEqual(recBuf, hBuf)) {
      keyRec.lastUsedAt = nowSec;
      return keyRec;
    }
  }
  return null;
}

export function hasAgentScope(key: StoredAgentKey, scope: AgentKeyScope): boolean {
  return key.scopes.includes(scope) || key.scopes.includes("manage:union");
}

export function utcDayKey(nowSec: number): string {
  return new Date(nowSec * 1000).toISOString().slice(0, 10);
}

export function checkAndConsumeTenantCeiling(
  store: FtdpStore,
  params: {
    tenantId: string;
    spendUsdc: number;
    queriesDelta?: number;
    fallbackSpendCeiling?: number;
    fallbackQueryCeiling?: number;
    nowSec: number;
    dryRun?: boolean;
  }
): { allowed: boolean; reason?: string; remainingSpendUsdc: number; remainingQueries: number } {
  const ag = ensureAgenticState(store);
  const tid = params.tenantId || "default";
  if (!ag.tenantCeilings[tid]) {
    ag.tenantCeilings[tid] = {
      tenantId: tid,
      dailySpendCeilingUsdc: params.fallbackSpendCeiling ?? 50,
      dailyQueryCeiling: params.fallbackQueryCeiling ?? 5000,
      dailyUsage: {},
      updatedAt: params.nowSec,
    };
  }
  const rec = ag.tenantCeilings[tid];
  const spendCap =
    params.fallbackSpendCeiling !== undefined
      ? Math.min(rec.dailySpendCeilingUsdc, params.fallbackSpendCeiling)
      : rec.dailySpendCeilingUsdc;
  const queryCap =
    params.fallbackQueryCeiling !== undefined
      ? Math.min(rec.dailyQueryCeiling, params.fallbackQueryCeiling)
      : rec.dailyQueryCeiling;

  const day = utcDayKey(params.nowSec);
  const usage = rec.dailyUsage[day] || { spendUsdc: 0, queries: 0 };
  const qDelta = params.queriesDelta ?? 1;

  if (usage.queries + qDelta > queryCap) {
    return {
      allowed: false,
      reason: `Daily query ceiling exceeded (${usage.queries}/${queryCap} queries today)`,
      remainingSpendUsdc: Math.max(0, Number((spendCap - usage.spendUsdc).toFixed(6))),
      remainingQueries: Math.max(0, queryCap - usage.queries),
    };
  }
  if (usage.spendUsdc + params.spendUsdc > spendCap + 1e-9) {
    return {
      allowed: false,
      reason: `Daily spend ceiling exceeded ($${usage.spendUsdc.toFixed(4)} / $${spendCap.toFixed(2)} USDC today)`,
      remainingSpendUsdc: Math.max(0, Number((spendCap - usage.spendUsdc).toFixed(6))),
      remainingQueries: Math.max(0, queryCap - usage.queries),
    };
  }

  if (!params.dryRun) {
    rec.dailyUsage[day] = {
      spendUsdc: Number((usage.spendUsdc + params.spendUsdc).toFixed(6)),
      queries: usage.queries + qDelta,
    };
    rec.updatedAt = params.nowSec;
  }

  const nextUsage = params.dryRun ? usage : rec.dailyUsage[day];
  return {
    allowed: true,
    remainingSpendUsdc: Math.max(0, Number((spendCap - nextUsage.spendUsdc).toFixed(6))),
    remainingQueries: Math.max(0, queryCap - nextUsage.queries),
  };
}

/**
 * Deterministic 0-100 Know Your Agent (KYA) trust score & tiering.
 */
export function evaluateKyaReputation(
  store: FtdpStore,
  actorId: string,
  nowSec: number
): KyaReputationProfile {
  const ag = ensureAgenticState(store);
  const key = actorId.trim().toLowerCase() || "anonymous-agent";
  const metrics: KyaActorMetrics = ag.kya[key] || {
    actorId: key,
    settledQueries: 0,
    settledUsdc: 0,
    rateLimitHits: 0,
    policyViolations: 0,
    firstSeenAt: nowSec,
    lastSeenAt: nowSec,
  };

  const settlementBonus = Math.min(30, metrics.settledQueries * 4);
  const volumeBonus = Math.min(15, Math.floor(metrics.settledUsdc * 5));
  const cleanBonus = metrics.settledQueries >= 1 && metrics.policyViolations === 0 && metrics.rateLimitHits === 0 ? 5 : 0;
  const ratePenalty = metrics.rateLimitHits * 8;
  const violationPenalty = metrics.policyViolations * 25;

  const score = Math.max(0, Math.min(100, 50 + settlementBonus + volumeBonus + cleanBonus - ratePenalty - violationPenalty));

  let tier: KyaTier;
  let discountPct: number;
  let rateLimitPerMinute: number;
  if (score < 25) {
    tier = "blocked";
    discountPct = 0;
    rateLimitPerMinute = 5;
  } else if (score < 50) {
    tier = "unverified";
    discountPct = 0;
    rateLimitPerMinute = 30;
  } else if (score < 70) {
    tier = "standard";
    discountPct = 0;
    rateLimitPerMinute = 120;
  } else if (score < 85) {
    tier = "trusted";
    discountPct = 5;
    rateLimitPerMinute = 300;
  } else {
    tier = "verified_partner";
    discountPct = 15;
    rateLimitPerMinute = 600;
  }

  return {
    actorId: key,
    score,
    tier,
    discountPct,
    rateLimitPerMinute,
    metrics,
    evaluatedAt: nowSec,
  };
}

export function recordKyaEvent(
  store: FtdpStore,
  actorId: string,
  delta: { settledQueries?: number; settledUsdc?: number; rateLimitHits?: number; policyViolations?: number },
  nowSec: number
): KyaReputationProfile {
  const ag = ensureAgenticState(store);
  const key = actorId.trim().toLowerCase() || "anonymous-agent";
  if (!ag.kya[key]) {
    ag.kya[key] = {
      actorId: key,
      settledQueries: 0,
      settledUsdc: 0,
      rateLimitHits: 0,
      policyViolations: 0,
      firstSeenAt: nowSec,
      lastSeenAt: nowSec,
    };
  }
  const m = ag.kya[key];
  m.settledQueries += delta.settledQueries ?? 0;
  m.settledUsdc = Number((m.settledUsdc + (delta.settledUsdc ?? 0)).toFixed(6));
  m.rateLimitHits += delta.rateLimitHits ?? 0;
  m.policyViolations += delta.policyViolations ?? 0;
  m.lastSeenAt = nowSec;
  return evaluateKyaReputation(store, key, nowSec);
}

export function appendLedger(store: FtdpStore, entry: Omit<AgentLedgerEntry, "id">): AgentLedgerEntry {
  const ag = ensureAgenticState(store);
  const full: AgentLedgerEntry = {
    id: `ldg_${crypto.randomBytes(8).toString("hex")}`,
    ...entry,
  };
  ag.ledger.push(full);
  if (ag.ledger.length > 500) {
    ag.ledger = ag.ledger.slice(-500);
  }
  return full;
}

function resolveNormalizedSolanaCluster(): string {
  let cluster = (process.env.FTDP_SOLANA_CLUSTER || "").trim().toLowerCase();
  if (cluster === "mainnet") cluster = "mainnet-beta";
  return cluster;
}

export function resolvePrimaryTreasuryRecipient(store: FtdpStore, unionId: string): string {
  const u = store.state.unions[unionId];
  if (u?.solana?.splitterPda) return u.solana.splitterPda;
  const canonical = store.state.unions["ftdp-panorama-behavioral-ad-union"];
  if (canonical?.solana?.splitterPda) return canonical.solana.splitterPda;
  const envPda = (process.env.FTDP_SOLANA_ADMIN_SPLITTER_PDA || "").trim();
  if (envPda) return envPda;
  const isProd =
    (process.env.NODE_ENV || "").toLowerCase() === "production" ||
    Boolean(process.env.RAILWAY_ENVIRONMENT);
  const cluster = resolveNormalizedSolanaCluster() || (isProd ? "mainnet-beta" : "");
  if (cluster === "mainnet-beta" || isProd) {
    throw new Error(
      "FTDP_SOLANA_ADMIN_SPLITTER_PDA is required on mainnet-beta / production (refusing hardcoded fallback PDA)"
    );
  }
  return "CRQJwDUwACWJLPNTn6aP14RyprA69jiEXUJuGxuUDQdH";
}

export function resolveUsdcMint(): string {
  return process.env.FTDP_SOLANA_USDC_MINT || SOLANA_MAINNET_USDC_MINT;
}

export function getMainnetProgramsMetadata() {
  const envPda = (process.env.FTDP_SOLANA_ADMIN_SPLITTER_PDA || "").trim();
  const isProd =
    (process.env.NODE_ENV || "").toLowerCase() === "production" ||
    Boolean(process.env.RAILWAY_ENVIRONMENT);
  const cluster = resolveNormalizedSolanaCluster() || (isProd ? "mainnet-beta" : "");
  return {
    adminUnionMainnet: SOLANA_MAINNET_PROGRAMS.adminUnion.programId,
    splUnionMainnet: SOLANA_MAINNET_PROGRAMS.splUnion.programId,
    usdcMintMainnet: SOLANA_MAINNET_USDC_MINT,
    panoramaSplitterPdaMainnet:
      envPda || (cluster === "mainnet-beta" ? "" : "CRQJwDUwACWJLPNTn6aP14RyprA69jiEXUJuGxuUDQdH"),
  };
}
