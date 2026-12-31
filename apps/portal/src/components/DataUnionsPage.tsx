import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { canAttachBearerToNode, cleanBaseUrl, safeNodeFetch } from "../lib/api";
import {
  DEFAULT_NODE_URL,
  LIVE_ZK_VALIDIUM_PROOFS,
  SOLANA_MAINNET_PROGRAMS,
  SOLANA_MAINNET_USDC_MINT,
} from "../lib/constants";
import { truncateAddress } from "../lib/format";
import { fetchWithTimeout, isSafeArweaveUrl, isSafeSolscanUrl } from "../lib/safeUrls";
import { DataUnionChatHub } from "./DataUnionChatHub";
import { PixelImportCard } from "./PixelImportCard";
import { SiteOwnerGuideBar } from "./SiteOwnerGuideBar";

interface DataUnionsPageProps {
  nodeUrl?: string;
  allowCustomOriginJwt?: boolean;
  isSignedIn: boolean;
  authJwt?: string;
  initialSection?: DataUnionsSection;
  onSignIn: () => void;
  onOpenCheckout?: (unionId: string, tier: "24h" | "30d" | "annual") => void;
  onOpenOnboard: () => void;
  onOpenDashboard: () => void;
  onOpenPrivateUnions: () => void;
  onOpenCleanRooms: () => void;
  onOpenLivingHistory: () => void;
  onOpenComplianceProofs?: () => void;
  onOpenDevelopers: () => void;
  copyText?: (label: string, text: string) => void;
  notify?: (text: string, isError?: boolean) => void;
}

interface QualitySla {
  unionId: string;
  score: number;
  maxScore: number;
  grade: string;
  freshnessSecondsAgo: number | null;
  breakdown: {
    zeroPiiIntegrity: number;
    zkProofHealth: number;
    freshnessSla: number;
    contributorDiversity: number;
    sybilConsentHygiene: number;
  };
  flags: {
    groth16Verified: boolean;
    onChainAnchored: boolean;
    piiFields: number;
    flaggedSybilCount: number;
  };
}

export interface SubscriptionPlan {
  tier: "24h" | "30d" | "annual";
  label: string;
  durationSec: number;
  priceUsdc: number;
  queryQuota: number;
  currency: "USDC";
  zeroTokensRequired: boolean;
  splitBps: { publishers: number; protocol: number };
}

export interface LiveUnionItem {
  id: string;
  name: string;
  category: string;
  description: string;
  pricePerQueryUsdc: number;
  splitBps: { publishers: number; protocol: number };
  zeroPiiGuaranteed?: boolean;
  piiFields?: number;
  contributorCount: number;
  freshnessTimestamp?: number;
  schema: Record<string, string>;
  schemaHash?: string;
  sampleUrl?: string;
  qualitySla?: QualitySla;
  subscriptionPlans?: SubscriptionPlan[];
  stats?: {
    queriesCount: number;
    totalUsdc: number;
    publisherShareUsdc: number;
    protocolFeeUsdc: number;
    signalCount: number;
    lastSignalAt: number;
  };
}

interface ZkReceiptItem {
  unionId: string;
  consentRoot?: string;
  signalCount?: number;
  zkClaim?: {
    groth16Verified?: boolean;
    claimDigest?: string;
  } | null;
  arweaveUrl?: string | null;
  solanaExplorerUrl?: string | null;
}

interface ZkSummaryResponse {
  proofModel?: string;
  revokedCount?: number;
  arweaveUrl?: string | null;
  solanaAnchor?: { latestEpochAnchor?: { explorerUrl?: string | null; arweaveUrl?: string | null } | null } | null;
  receipts?: ZkReceiptItem[];
}

interface DailyEpochScheduleResponse {
  schedule?: { scheduleLabel?: string; nextRunIso?: string };
}

interface ContextPackResponse {
  union?: {
    totalConsentedSignals: number;
    avgActiveReadSeconds: number;
    schemaHash: string;
    consentRoot: string;
    topCategories: Array<{ category: string; count: number; pct: number }>;
  };
  formats?: { markdown: string; compactJson: string; mcpConfig: string };
}

interface SubscriptionPassItem {
  passId: string;
  tokenPrefix: string;
  unionId: string;
  tier: string;
  priceUsdc: number;
  queryQuota: number;
  queriesUsed: number;
  remainingQueries: number;
  status: string;
  createdAt: number;
  expiresAt: number;
}

interface ComputeAlgorithmItem {
  id: string;
  slug: string;
  name: string;
  description: string;
  runtime: "wasm" | "docker";
  artifactUri: string;
  artifactSha256: string;
  baseComputeKind: string;
  pricePerRunUsdc: number;
  revenueSplitBps: { dataOwners: number; algorithmAuthor: number; protocol: number };
  minKFloor: number;
  runCount: number;
  totalUsdcEarned: number;
  status: string;
  curated?: boolean;
}

interface BountyItem {
  id: string;
  title: string;
  description: string;
  vertical: string;
  topic: string;
  budgetUsdc: number;
  minContributorSites: number;
  durationSec: number;
  status: string;
  escrowStatus: string;
  claimsCount: number;
  quotes: Array<{
    quoteId: string;
    unionId: string;
    priceUsdc: number;
    contributorCount: number;
    notes?: string;
  }>;
  buyerActorId: string;
  createdAt: number;
}

interface PublicGoodItem {
  id: string;
  name: string;
  category: string;
  description: string;
  licenseSpdx: string;
  linkedUnionId: string;
  priceUsdc: 0;
  queryCount: number;
}

interface LineageManifestSummary {
  manifestId: string;
  modelName: string;
  modelVersion: string;
  modelArtifactSha256: string;
  organizationName: string;
  trainingPurpose: string;
  unionIds: string[];
  publicGoodIds: string[];
  verifiedReceiptsCount: number;
  verifiedComplianceEpochsCount: number;
  euAiActArticle53Ready: boolean;
  manifestHash: string;
  claimDigest: string;
  proofByteLength: number;
  groth16Verified: boolean;
  createdAt: number;
}

export type DataUnionsSection = "unions" | "passes" | "algorithms" | "bounties" | "public-goods";
type WorkbenchTab = "live-sample" | "x402" | "subscribe" | "warehouse" | "compute" | "chat";
type WarehouseTool = "snowflake" | "bigquery" | "databricks" | "pandas";

interface PilotTelemetry {
  freshnessLagSec: number | null;
  totalSignals: number;
  activeContributors: number;
  kClearedUnions: number;
  totalUnionsEvaluated?: number;
  piiRejections: number;
  botOrRateLimitRejections: number;
}

interface PilotMetricBucket {
  ctr?: number | null;
  cvr?: number | null;
  cpaUsd?: number | null;
}

interface PilotObservationRow {
  campaignLabel: string;
  unionId: string;
  cohortSize: number | null;
  ftdpIntent?: PilotMetricBucket;
  baselineContextual?: PilotMetricBucket;
  lift?: {
    ctrDeltaPct?: number | null;
    cvrDeltaPct?: number | null;
    cpaDeltaPct?: number | null;
  };
}

interface PilotAttributionSummary {
  dataStatus: "live_pilot_data" | "awaiting_pilot_data";
  kThreshold: number;
  telemetry: PilotTelemetry;
  livePilotRows: PilotObservationRow[];
}

function asFiniteNumber(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function parsePilotAttribution(raw: unknown): PilotAttributionSummary | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const telRaw = obj.telemetry;
  if (!telRaw || typeof telRaw !== "object" || Array.isArray(telRaw)) return null;
  const t = telRaw as Record<string, unknown>;
  const totalSignals = asFiniteNumber(t.totalSignals);
  const activeContributors = asFiniteNumber(t.activeContributors);
  const kClearedUnions = asFiniteNumber(t.kClearedUnions);
  const piiRejections = asFiniteNumber(t.piiRejections);
  const botOrRateLimitRejections = asFiniteNumber(t.botOrRateLimitRejections);
  if (
    totalSignals === null ||
    activeContributors === null ||
    kClearedUnions === null ||
    piiRejections === null ||
    botOrRateLimitRejections === null
  ) {
    return null;
  }
  const rowsRaw = Array.isArray(obj.livePilotRows) ? obj.livePilotRows : [];
  const livePilotRows: PilotObservationRow[] = [];
  for (const item of rowsRaw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const r = item as Record<string, unknown>;
    const ftdp = r.ftdpIntent && typeof r.ftdpIntent === "object" ? (r.ftdpIntent as Record<string, unknown>) : undefined;
    const base = r.baselineContextual && typeof r.baselineContextual === "object" ? (r.baselineContextual as Record<string, unknown>) : undefined;
    const lift = r.lift && typeof r.lift === "object" ? (r.lift as Record<string, unknown>) : undefined;
    livePilotRows.push({
      campaignLabel: typeof r.campaignLabel === "string" ? r.campaignLabel : "Verified Pilot",
      unionId: typeof r.unionId === "string" ? r.unionId : "network",
      cohortSize: asFiniteNumber(r.cohortSize),
      ftdpIntent: ftdp ? { ctr: asFiniteNumber(ftdp.ctr), cvr: asFiniteNumber(ftdp.cvr), cpaUsd: asFiniteNumber(ftdp.cpaUsd) } : undefined,
      baselineContextual: base ? { ctr: asFiniteNumber(base.ctr), cvr: asFiniteNumber(base.cvr), cpaUsd: asFiniteNumber(base.cpaUsd) } : undefined,
      lift: lift
        ? {
            ctrDeltaPct: asFiniteNumber(lift.ctrDeltaPct),
            cvrDeltaPct: asFiniteNumber(lift.cvrDeltaPct),
            cpaDeltaPct: asFiniteNumber(lift.cpaDeltaPct),
          }
        : undefined,
    });
  }
  const dataStatus =
    obj.dataStatus === "live_pilot_data" && livePilotRows.length > 0
      ? "live_pilot_data"
      : "awaiting_pilot_data";
  return {
    dataStatus,
    kThreshold: asFiniteNumber(obj.kThreshold) ?? 20,
    telemetry: {
      freshnessLagSec: asFiniteNumber(t.freshnessLagSec),
      totalSignals,
      activeContributors,
      kClearedUnions,
      totalUnionsEvaluated: asFiniteNumber(t.totalUnionsEvaluated) ?? undefined,
      piiRejections,
      botOrRateLimitRejections,
    },
    livePilotRows,
  };
}

function formatLag(lagSec: number | null): string {
  if (lagSec === null || !Number.isFinite(lagSec) || lagSec < 0) return "Awaiting";
  if (lagSec < 60) return `${Math.round(lagSec)}s`;
  if (lagSec < 3600) return `${Math.floor(lagSec / 60)}m ${Math.round(lagSec % 60)}s`;
  if (lagSec < 86400) return `${Math.floor(lagSec / 3600)}h ${Math.floor((lagSec % 3600) / 60)}m`;
  return `${Math.floor(lagSec / 86400)}d`;
}

export const FALLBACK_UNIONS: LiveUnionItem[] = [
  {
    id: "ftdp-panorama-behavioral-ad-union",
    name: "Panorama Behavioral & Shopping Intent",
    category: "behavioral-ads",
    description:
      "Flagship zero-PII B2B Data Union pooling open-web shopping intent, product research, browsing cohorts, and CTR/engagement benchmarks settled 96.5% to verified websites in USDC.",
    pricePerQueryUsdc: 0.25,
    splitBps: { publishers: 9650, protocol: 350 },
    zeroPiiGuaranteed: true,
    piiFields: 0,
    contributorCount: 0,
    schema: {
      topic: "string",
      eventCount: "integer",
      engagementBuckets: "map<string, integer>",
      trafficChannels: "map<string, integer>",
      deviceClasses: "map<desktop|mobile|tablet, integer>",
      regionCohorts: "map<regionCohort, integer> (country/state/tz, k>=20 rollup)",
      piiFields: "0 (enforced fail-closed)",
    },
  },
  {
    id: "du_ecommerce_shopping_intent",
    name: "E-Commerce & Shopping Intent",
    category: "ecommerce-shopping",
    description:
      "Pure retail & D2C shopping intent co-op pooling zero-PII product research, comparison stages, category-level cart abandonment velocity, device mix, and coarse regional demand — settled 96.5% to verified merchants & sites in USDC.",
    pricePerQueryUsdc: 0.35,
    splitBps: { publishers: 9650, protocol: 350 },
    zeroPiiGuaranteed: true,
    piiFields: 0,
    contributorCount: 0,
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
  },
  {
    id: "du_ai_training_verified",
    name: "Verified AI Training & RAG",
    category: "ai-training-rag",
    description:
      "Ethically consented, zero-PII human reading-depth, scroll completion, topic taxonomy, and curated open-web signals licensed for LLM training, RLHF quality weighting, and real-time RAG grounding — backed by FTDP_CONSENT_V1 receipts.",
    pricePerQueryUsdc: 0.5,
    splitBps: { publishers: 9650, protocol: 350 },
    zeroPiiGuaranteed: true,
    piiFields: 0,
    contributorCount: 0,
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
  },
  {
    id: "du_topnews_crypto_pulse",
    name: "News, Media & Crypto Pulse",
    category: "crypto-news",
    description:
      "Local Journalism & Independent Publisher Syndication Co-op — hundreds of local newsrooms, niche blogs & Top News-style aggregators pooling zero-PII breaking news velocity, editorial dwell time & curation signals for 1-click national ad buys, proved daily at 3 AM ET with RISC Zero and settled dynamically via Solana MultiSplitter USDC without 40–60% ad-tech cuts.",
    pricePerQueryUsdc: 0.15,
    splitBps: { publishers: 9650, protocol: 350 },
    zeroPiiGuaranteed: true,
    piiFields: 0,
    contributorCount: 0,
    schema: {
      topic: "string (normalized editorial category slug)",
      eventCount: "integer (consented aggregate count)",
      avgActiveReadSeconds: "number (tab-visible dwell time)",
      engagementBuckets: "map<string, integer>",
      regionCohorts: "map<regionCohort, integer> (locale/timezone-derived, zero IP, k>=20 rollup)",
      piiFields: "0 (enforced fail-closed)",
    },
  },
  {
    id: "du_ugc_creator_trends",
    name: "Creator & Community Trends",
    category: "ugc-creator",
    description:
      "Aggregated video engagement, forum discussion velocity, category ratings, and portable non-PII creator/community momentum cohorts.",
    pricePerQueryUsdc: 0.2,
    splitBps: { publishers: 9650, protocol: 350 },
    zeroPiiGuaranteed: true,
    piiFields: 0,
    contributorCount: 0,
    schema: {
      category: "string",
      engagementBuckets: "map<string, integer>",
      contributorCount: "integer",
      piiFields: "0 (enforced fail-closed)",
    },
  },
];

const CATEGORY_LABELS: Record<string, string> = {
  all: "All Unions",
  "behavioral-ads": "Shopping & Ads",
  "ecommerce-shopping": "E-Commerce & Retail",
  "ai-training-rag": "AI Training & RAG",
  "crypto-news": "News & Crypto",
  "ugc-creator": "Creators & UGC",
};

export function defaultPlans(basePrice: number): SubscriptionPlan[] {
  return [
    {
      tier: "24h",
      label: "24-Hour Day Pass",
      durationSec: 86_400,
      priceUsdc: Math.max(5, Math.round(basePrice * 80)),
      queryQuota: 100,
      currency: "USDC",
      zeroTokensRequired: true,
      splitBps: { publishers: 9650, protocol: 350 },
    },
    {
      tier: "30d",
      label: "30-Day Pro Pass",
      durationSec: 86_400 * 30,
      priceUsdc: Math.max(49, Math.round(basePrice * 900)),
      queryQuota: 1_500,
      currency: "USDC",
      zeroTokensRequired: true,
      splitBps: { publishers: 9650, protocol: 350 },
    },
    {
      tier: "annual",
      label: "Annual Enterprise Pass",
      durationSec: 86_400 * 365,
      priceUsdc: Math.max(490, Math.round(basePrice * 9_000)),
      queryQuota: 25_000,
      currency: "USDC",
      zeroTokensRequired: true,
      splitBps: { publishers: 9650, protocol: 350 },
    },
  ];
}

function formatUsdc(val: number | undefined): string {
  if (typeof val !== "number" || !Number.isFinite(val)) return "$0.00";
  if (val > 0 && val < 0.01) return `$${val.toFixed(4)}`;
  return `$${val.toFixed(2)}`;
}

function formatWholeOrCents(val: number | undefined): string {
  if (typeof val !== "number" || !Number.isFinite(val)) return "$0";
  if (Number.isInteger(val)) return `$${val.toLocaleString("en-US")}`;
  return `$${val.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatRelativeTs(tsSec?: number): string {
  if (!tsSec || !Number.isFinite(tsSec) || tsSec <= 0) return "Awaiting signals";
  const diffSec = Math.max(0, Math.floor(Date.now() / 1000) - Math.floor(tsSec));
  if (diffSec < 60) return "Just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

function CodeCard({
  title,
  badge,
  code,
  copyLabel,
  onCopy,
}: {
  title: string;
  badge?: string;
  code: string;
  copyLabel: string;
  onCopy: (label: string, text: string) => void;
}) {
  return (
    <div className="v2-code-card" style={{ margin: 0 }}>
      <div className="v2-code-header" style={{ gap: 10, flexWrap: "wrap" }}>
        <span>{title}</span>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {badge && (
            <span style={{ color: "#8ee0d6", fontSize: "0.68rem", textTransform: "uppercase" }}>
              {badge}
            </span>
          )}
          <button
            type="button"
            className="v2-btn v2-btn-glass v2-btn-sm"
            style={{ padding: "3px 9px", fontSize: "0.72rem" }}
            onClick={() => onCopy(copyLabel, code)}
          >
            Copy
          </button>
        </div>
      </div>
      <pre className="v2-code-pre">{code}</pre>
    </div>
  );
}

export function DataUnionsPage({
  nodeUrl = DEFAULT_NODE_URL,
  allowCustomOriginJwt = false,
  isSignedIn,
  authJwt = "",
  initialSection = "unions",
  onSignIn,
  onOpenCheckout,
  onOpenOnboard,
  onOpenDashboard,
  onOpenPrivateUnions,
  onOpenCleanRooms,
  onOpenLivingHistory,
  onOpenComplianceProofs: _onOpenComplianceProofs,
  onOpenDevelopers,
  copyText,
  notify,
}: DataUnionsPageProps) {
  const baseUrl = cleanBaseUrl(nodeUrl || DEFAULT_NODE_URL);

  const [activeSection, setActiveSection] = useState<DataUnionsSection>(initialSection);

  useEffect(() => {
    setActiveSection(initialSection);
  }, [initialSection]);
  const [unions, setUnions] = useState<LiveUnionItem[]>(FALLBACK_UNIONS);
  const [liveSource, setLiveSource] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [autoRefresh, setAutoRefresh] = useState<boolean>(true);
  const [lastSyncedAt, setLastSyncedAt] = useState<string>("");
  const pollInFlightRef = useRef<boolean>(false);

  const [zkMap, setZkMap] = useState<Record<string, ZkReceiptItem>>({});
  const [globalArweaveUrl, setGlobalArweaveUrl] = useState<string>("");
  const [globalSolanaUrl, setGlobalSolanaUrl] = useState<string>("");
  const [zkMeta, setZkMeta] = useState<{ proofModel?: string; revokedCount?: number }>({});
  const [dailyScheduleLabel, setDailyScheduleLabel] = useState<string>("Daily 03:00 AM ET (RISC Zero)");

  const [searchQuery, setSearchQuery] = useState<string>("");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [selectedUnionId, setSelectedUnionId] = useState<string>(FALLBACK_UNIONS[0].id);
  const [workbenchTab, setWorkbenchTab] = useState<WorkbenchTab>("live-sample");
  const [warehouseTool, setWarehouseTool] = useState<WarehouseTool>("snowflake");
  const [pilotAttribution, setPilotAttribution] = useState<PilotAttributionSummary | null>(null);
  const [pilotAttrLoaded, setPilotAttrLoaded] = useState<boolean>(false);

  const [contextPack, setContextPack] = useState<ContextPackResponse | null>(null);
  const [loadingPack, setLoadingPack] = useState<boolean>(false);
  const [contextFormat, setContextFormat] = useState<"markdown" | "compactJson" | "mcpConfig">("markdown");

  // (5) Free k>=20 Sample & Quality SLA state
  const [sampleResult, setSampleResult] = useState<Record<string, unknown> | null>(null);
  const [sampleLoading, setSampleLoading] = useState<boolean>(false);

  // x402 Invoice tester state
  const [invoiceTopic, setInvoiceTopic] = useState<string>("");
  const [testingInvoice, setTestingInvoice] = useState<boolean>(false);
  const [invoiceResult, setInvoiceResult] = useState<{
    status: number;
    amountUsdc?: number;
    amountBaseUnits?: string;
    memo?: string;
    network?: string;
    rawBody: Record<string, unknown>;
  } | null>(null);
  const [invoiceError, setInvoiceError] = useState<string>("");

  // (1) USDC Subscription Passes state
  const [myPasses, setMyPasses] = useState<SubscriptionPassItem[]>([]);
  const [passInvoice, setPassInvoice] = useState<Record<string, unknown> | null>(null);
  const [passBusy, setPassBusy] = useState<boolean>(false);

  // (2) Compute-to-Data Algorithms state
  const [algorithms, setAlgorithms] = useState<ComputeAlgorithmItem[]>([]);
  const [algRunOutput, setAlgRunOutput] = useState<Record<string, unknown> | null>(null);
  const [algBusyId, setAlgBusyId] = useState<string>("");
  const [newAlgName, setNewAlgName] = useState<string>("");
  const [newAlgDesc, setNewAlgDesc] = useState<string>("");
  const [newAlgRuntime, setNewAlgRuntime] = useState<"wasm" | "docker">("wasm");
  const [newAlgUri, setNewAlgUri] = useState<string>("oci://ghcr.io/your-org/ftdp-alg:1.0.0");
  const [newAlgSha, setNewAlgSha] = useState<string>("");
  const [newAlgPrice, setNewAlgPrice] = useState<string>("2.50");
  const [newAlgWallet, setNewAlgWallet] = useState<string>("");

  // Live Zero-PII Sentiment Lab state
  const [sentimentInput, setSentimentInput] = useState<string>(
    [
      "Love the fast checkout and fair, transparent pricing! ⭐",
      "Super confusing interface and slow loading on mobile.",
      "Package arrived on Tuesday as scheduled.",
      "Trustworthy privacy shield — contact test@example.com or 555-867-5309!",
    ].join("\n")
  );
  const [sentimentBusy, setSentimentBusy] = useState<boolean>(false);
  const [sentimentError, setSentimentError] = useState<string>("");
  const [sentimentResult, setSentimentResult] = useState<{
    itemCount: number;
    polarityCounts: { positive: number; neutral: number; negative: number };
    polaritySharesPct: { positive: number; neutral: number; negative: number };
    meanSentiment: number;
    netSentimentScore: number;
    aspectBreakdown: Record<string, { total: number; positive: number; neutral: number; negative: number; meanScore: number }>;
    emotionCounts: Record<string, number>;
    items: Array<{ index: number; score: number; polarity: string; aspects: string[]; emotions: string[]; piiDetectedAndDiscarded: boolean }>;
  } | null>(null);

  // (3) Escrowed Data Bounties state
  const [bounties, setBounties] = useState<BountyItem[]>([]);
  const [bountyTitle, setBountyTitle] = useState<string>("");
  const [bountyTopic, setBountyTopic] = useState<string>("trail-running-gear");
  const [bountyDesc, setBountyDesc] = useState<string>("");
  const [bountyBudget, setBountyBudget] = useState<string>("250");
  const [bountyBusy, setBountyBusy] = useState<boolean>(false);
  const [bountyEscrowResult, setBountyEscrowResult] = useState<Record<string, unknown> | null>(null);

  // (4) Free Public-Goods Datasets & EU AI Act Lineage state
  const [publicGoods, setPublicGoods] = useState<PublicGoodItem[]>([]);
  const [pgResult, setPgResult] = useState<Record<string, unknown> | null>(null);
  const [manifests, setManifests] = useState<LineageManifestSummary[]>([]);
  const [linModelName, setLinModelName] = useState<string>("");
  const [linModelVersion, setLinModelVersion] = useState<string>("1.0.0");
  const [linOrgName, setLinOrgName] = useState<string>("");
  const [linModelSha, setLinModelSha] = useState<string>("");
  const [linPurpose, setLinPurpose] = useState<"pretraining" | "fine_tuning" | "rag_grounding" | "rlhf_evaluation">("rag_grounding");
  const [linBusy, setLinBusy] = useState<boolean>(false);
  const [verifyManifestId, setVerifyManifestId] = useState<string>("");
  const [verifyResult, setVerifyResult] = useState<Record<string, unknown> | null>(null);

  const effectiveAuthJwt = useMemo(
    () => (canAttachBearerToNode(baseUrl, allowCustomOriginJwt) ? authJwt : ""),
    [baseUrl, allowCustomOriginJwt, authJwt]
  );

  const handleCopy = useCallback(
    (label: string, text: string) => {
      if (copyText) {
        copyText(label, text);
      } else if (navigator.clipboard) {
        void navigator.clipboard.writeText(text).catch(() => {});
        notify?.(`Copied ${label}`);
      }
    },
    [copyText, notify]
  );

  const formatSyncClock = () =>
    new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

  const refreshUnionMetricsOnly = useCallback(async () => {
    if (pollInFlightRef.current) return;
    pollInFlightRef.current = true;
    try {
      const unionsRes = await fetchWithTimeout(`${baseUrl}/v1/x402/unions`);
      if (unionsRes.ok) {
        const json = (await unionsRes.json()) as { data?: LiveUnionItem[]; unions?: LiveUnionItem[] };
        const liveList = Array.isArray(json.data) ? json.data : Array.isArray(json.unions) ? json.unions : [];
        if (liveList.length > 0) {
          setUnions(liveList);
          setLiveSource(true);
          setLastSyncedAt(formatSyncClock());
          setSelectedUnionId((prev) => (liveList.some((u) => u.id === prev) ? prev : liveList[0].id));
        }
      }
    } catch {
      // Keep last known live data on transient polling glitches
    } finally {
      pollInFlightRef.current = false;
    }
  }, [baseUrl]);

  const loadLiveUnions = useCallback(async (opts?: { silent?: boolean }) => {
    if (opts?.silent && pollInFlightRef.current) return;
    pollInFlightRef.current = true;
    if (!opts?.silent) setLoading(true);
    try {
      const [unionsRes, zkRes, dailyRes, algRes, bountyRes, pgRes, linRes, pilotRes] = await Promise.allSettled([
        fetchWithTimeout(`${baseUrl}/v1/x402/unions`),
        fetchWithTimeout(`${baseUrl}/v1/zk/receipts`),
        fetchWithTimeout(`${baseUrl}/v1/epochs/daily?limit=1`),
        fetchWithTimeout(`${baseUrl}/v1/compute/algorithms`),
        fetchWithTimeout(`${baseUrl}/v1/bounties`),
        fetchWithTimeout(`${baseUrl}/v1/public-goods/datasets`),
        fetchWithTimeout(`${baseUrl}/v1/lineage/manifests`),
        safeNodeFetch(baseUrl, "/v1/pilots/attribution", { timeoutMs: 8_000 }),
      ]);

      if (unionsRes.status === "fulfilled" && unionsRes.value.ok) {
        const json = (await unionsRes.value.json()) as { data?: LiveUnionItem[]; unions?: LiveUnionItem[] };
        const liveList = Array.isArray(json.data) ? json.data : Array.isArray(json.unions) ? json.unions : [];
        if (liveList.length > 0) {
          setUnions(liveList);
          setLiveSource(true);
          setLastSyncedAt(formatSyncClock());
          setSelectedUnionId((prev) => (liveList.some((u) => u.id === prev) ? prev : liveList[0].id));
        } else if (!opts?.silent) {
          setLiveSource(false);
        }
      } else if (!opts?.silent) {
        setLiveSource(false);
      }

      if (zkRes.status === "fulfilled" && zkRes.value.ok) {
        const zkJson = (await zkRes.value.json()) as ZkSummaryResponse;
        const map: Record<string, ZkReceiptItem> = {};
        for (const r of zkJson.receipts || []) {
          if (r?.unionId) map[r.unionId] = r;
        }
        setZkMap(map);
        setZkMeta({
          proofModel: zkJson.proofModel,
          revokedCount: typeof zkJson.revokedCount === "number" ? zkJson.revokedCount : undefined,
        });
        const arCandidate = zkJson.arweaveUrl || zkJson.solanaAnchor?.latestEpochAnchor?.arweaveUrl;
        const solCandidate = zkJson.solanaAnchor?.latestEpochAnchor?.explorerUrl;
        setGlobalArweaveUrl(isSafeArweaveUrl(arCandidate) ? arCandidate : "");
        setGlobalSolanaUrl(isSafeSolscanUrl(solCandidate) ? solCandidate : "");
      }

      if (dailyRes.status === "fulfilled" && dailyRes.value.ok) {
        const dailyJson = (await dailyRes.value.json()) as DailyEpochScheduleResponse;
        if (dailyJson.schedule?.scheduleLabel) setDailyScheduleLabel(dailyJson.schedule.scheduleLabel);
      }

      if (algRes.status === "fulfilled" && algRes.value.ok) {
        const j = (await algRes.value.json()) as { data?: ComputeAlgorithmItem[] };
        if (Array.isArray(j.data)) setAlgorithms(j.data);
      }
      if (bountyRes.status === "fulfilled" && bountyRes.value.ok) {
        const j = (await bountyRes.value.json()) as { data?: BountyItem[] };
        if (Array.isArray(j.data)) setBounties(j.data);
      }
      if (pgRes.status === "fulfilled" && pgRes.value.ok) {
        const j = (await pgRes.value.json()) as { data?: PublicGoodItem[] };
        if (Array.isArray(j.data)) setPublicGoods(j.data);
      }
      if (linRes.status === "fulfilled" && linRes.value.ok) {
        const j = (await linRes.value.json()) as { data?: LineageManifestSummary[] };
        if (Array.isArray(j.data)) setManifests(j.data);
      }
      if (pilotRes.status === "fulfilled" && pilotRes.value.ok) {
        const rawPilot = (await pilotRes.value.json().catch(() => null)) as unknown;
        const parsedPilot = parsePilotAttribution(rawPilot);
        if (parsedPilot) setPilotAttribution(parsedPilot);
      }
      if (!opts?.silent) setPilotAttrLoaded(true);
    } catch {
      if (!opts?.silent) setLiveSource(false);
    } finally {
      pollInFlightRef.current = false;
      if (!opts?.silent) setLoading(false);
    }
  }, [baseUrl]);

  const loadMyPasses = useCallback(async () => {
    if (!effectiveAuthJwt) {
      setMyPasses([]);
      return;
    }
    try {
      const res = await safeNodeFetch(baseUrl, "/v1/subscriptions/passes", {
        bearerToken: effectiveAuthJwt,
        allowCustomOriginJwt,
        timeoutMs: 8_000,
      });
      if (res.ok) {
        const j = (await res.json()) as { data?: SubscriptionPassItem[] };
        if (Array.isArray(j.data)) setMyPasses(j.data);
      }
    } catch {
      // ignore offline
    }
  }, [effectiveAuthJwt, allowCustomOriginJwt, baseUrl]);

  useEffect(() => {
    void loadLiveUnions();
  }, [loadLiveUnions]);

  // Real-time auto-polling: refresh union metrics every 15s (4 req/min) + full quiet sync on tab focus
  useEffect(() => {
    if (!autoRefresh) return;
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void refreshUnionMetricsOnly();
      }
    }, 15_000);
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void loadLiveUnions({ silent: true });
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [autoRefresh, refreshUnionMetricsOnly, loadLiveUnions]);

  useEffect(() => {
    void loadMyPasses();
  }, [loadMyPasses]);

  const selectedUnion = useMemo(
    () => unions.find((u) => u.id === selectedUnionId) || unions[0] || FALLBACK_UNIONS[0],
    [unions, selectedUnionId]
  );
  const selectedZk = zkMap[selectedUnion.id] || null;
  const selectedPlans = selectedUnion.subscriptionPlans || defaultPlans(selectedUnion.pricePerQueryUsdc);

  useEffect(() => {
    let cancelled = false;
    setLoadingPack(true);
    setInvoiceResult(null);
    setInvoiceError("");
    setSampleResult(null);
    (async () => {
      try {
        const res = await fetchWithTimeout(`${baseUrl}/v1/unions/${encodeURIComponent(selectedUnion.id)}/context-pack`);
        if (!res.ok) {
          if (!cancelled) setContextPack(null);
          return;
        }
        const json = (await res.json()) as ContextPackResponse;
        if (!cancelled) setContextPack(json);
      } catch {
        if (!cancelled) setContextPack(null);
      } finally {
        if (!cancelled) setLoadingPack(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [baseUrl, selectedUnion.id]);

  const categories = useMemo(() => ["all", ...Array.from(new Set(unions.map((u) => u.category)))], [unions]);

  const filteredUnions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return unions.filter((u) => {
      if (categoryFilter !== "all" && u.category !== categoryFilter) return false;
      if (!q) return true;
      const schemaText = Object.entries(u.schema || {}).map(([k, v]) => `${k} ${v}`).join(" ").toLowerCase();
      return (
        u.name.toLowerCase().includes(q) ||
        u.id.toLowerCase().includes(q) ||
        u.category.toLowerCase().includes(q) ||
        u.description.toLowerCase().includes(q) ||
        schemaText.includes(q)
      );
    });
  }, [unions, searchQuery, categoryFilter]);

  const totalContributors = useMemo(() => unions.reduce((acc, u) => acc + (u.contributorCount || 0), 0), [unions]);
  const totalSignals = useMemo(
    () => unions.reduce((acc, u) => acc + Math.max(zkMap[u.id]?.signalCount || 0, u.stats?.signalCount || 0), 0),
    [unions, zkMap]
  );

  const verifiedArweaveHref = globalArweaveUrl || LIVE_ZK_VALIDIUM_PROOFS.arweaveReceiptUrl;
  const verifiedSolanaHref = globalSolanaUrl || LIVE_ZK_VALIDIUM_PROOFS.solanaDualAnchorUrl;
  const hasLiveProofLinks = Boolean(globalArweaveUrl || globalSolanaUrl);

  function selectAndScroll(unionId: string, tab: WorkbenchTab) {
    setActiveSection("unions");
    setSelectedUnionId(unionId);
    setWorkbenchTab(tab);
    window.setTimeout(() => {
      document.getElementById("union-workbench")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 40);
  }

  async function fetchFreeSample() {
    setSampleLoading(true);
    try {
      const qs = invoiceTopic.trim() ? `?topic=${encodeURIComponent(invoiceTopic.trim().toLowerCase())}` : "";
      const res = await fetchWithTimeout(`${baseUrl}/v1/x402/unions/${encodeURIComponent(selectedUnion.id)}/sample${qs}`);
      const json = (await res.json()) as Record<string, unknown>;
      setSampleResult(json);
      if (res.ok) notify?.("Loaded free k>=20 zero-PII sample preview!");
      else notify?.(String(json.error || `Could not load sample (HTTP ${res.status})`), true);
    } catch {
      notify?.("Could not fetch free sample from ftdp-node", true);
    } finally {
      setSampleLoading(false);
    }
  }

  async function runLiveX402InvoiceTest() {
    setTestingInvoice(true);
    setInvoiceError("");
    setInvoiceResult(null);
    try {
      const cleanTopic = invoiceTopic.trim().toLowerCase();
      const qs = cleanTopic ? `?topic=${encodeURIComponent(cleanTopic)}` : "";
      const res = await fetchWithTimeout(`${baseUrl}/v1/x402/unions/${encodeURIComponent(selectedUnion.id)}/query${qs}`);
      const body = (await res.json()) as Record<string, unknown>;
      const req = body.paymentRequirements as { amountUsdc?: number; amountBaseUnits?: string; memo?: string; network?: string } | undefined;
      setInvoiceResult({
        status: res.status,
        amountUsdc: req?.amountUsdc,
        amountBaseUnits: req?.amountBaseUnits,
        memo: req?.memo,
        network: req?.network,
        rawBody: body,
      });
    } catch (err) {
      setInvoiceError(err instanceof Error ? err.message : "Could not reach ftdp-node for live x402 invoice.");
    } finally {
      setTestingInvoice(false);
    }
  }

  function goToCheckout(unionId: string, tier: "24h" | "30d" | "annual") {
    if (onOpenCheckout) {
      onOpenCheckout(unionId, tier);
      return;
    }
    void requestSubscriptionPassInvoice(unionId, tier);
  }

  async function requestSubscriptionPassInvoice(unionId: string, tier: "24h" | "30d" | "annual") {
    if (!authJwt) {
      onSignIn();
      return;
    }
    setPassBusy(true);
    setPassInvoice(null);
    try {
      const res = await safeNodeFetch(baseUrl, "/v1/subscriptions/passes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        bearerToken: effectiveAuthJwt,
        allowCustomOriginJwt,
        timeoutMs: 8_000,
        body: JSON.stringify({ unionId, tier }),
      });
      const json = (await res.json()) as Record<string, unknown>;
      setPassInvoice({ httpStatus: res.status, ...json });
      if (res.status === 402) notify?.(`Generated ${tier} USDC Subscription Pass invoice!`);
      else if (!res.ok) notify?.(String(json.error || "Could not create pass invoice"), true);
    } catch {
      notify?.("Could not reach ftdp-node", true);
    } finally {
      setPassBusy(false);
    }
  }

  async function revokePass(passId: string) {
    if (!authJwt) return;
    try {
      const res = await safeNodeFetch(baseUrl, `/v1/subscriptions/passes/${encodeURIComponent(passId)}`, {
        method: "DELETE",
        bearerToken: effectiveAuthJwt,
        allowCustomOriginJwt,
        timeoutMs: 8_000,
      });
      if (res.ok) {
        notify?.("Subscription pass revoked.");
        void loadMyPasses();
      } else {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        notify?.(body.error || `Failed to revoke pass (HTTP ${res.status})`, true);
      }
    } catch {
      notify?.("Failed to revoke pass", true);
    }
  }

  async function runAlgorithmDryRun(algorithmId: string) {
    setAlgBusyId(algorithmId);
    setAlgRunOutput(null);
    try {
      const res = await safeNodeFetch(
        baseUrl,
        `/v1/compute/algorithms/${encodeURIComponent(algorithmId)}/run`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          bearerToken: effectiveAuthJwt,
          allowCustomOriginJwt,
          timeoutMs: 8_000,
          body: JSON.stringify({ unionId: selectedUnion.id, dryRun: true }),
        }
      );
      const json = (await res.json()) as Record<string, unknown>;
      setAlgRunOutput(json);
      if (res.ok) notify?.("Dry-run Compute-to-Data algorithm executed (0 raw rows exposed)!");
      else notify?.(String(json.error || `Algorithm dry-run failed (HTTP ${res.status})`), true);
    } catch {
      notify?.("Algorithm dry-run failed", true);
    } finally {
      setAlgBusyId("");
    }
  }

  async function runLiveSentimentLab() {
    const items = sentimentInput
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 100);
    if (items.length === 0) {
      setSentimentError("Enter at least one comment or review line.");
      return;
    }
    setSentimentBusy(true);
    setSentimentError("");
    try {
      const res = await safeNodeFetch(baseUrl, "/v1/sentiment/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        timeoutMs: 8_000,
        body: JSON.stringify({ items }),
      });
      const json = (await res.json()) as Record<string, unknown>;
      if (!res.ok) {
        setSentimentError(String(json.error || `Request failed (HTTP ${res.status})`));
        return;
      }
      const counts = json.polarityCounts as Record<string, unknown> | undefined;
      const shares = json.polaritySharesPct as Record<string, unknown> | undefined;
      const isFiniteNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
      const isRecord = (v: unknown): v is Record<string, unknown> =>
        Boolean(v) && typeof v === "object" && !Array.isArray(v);
      if (
        !isFiniteNum(json.itemCount) ||
        !isFiniteNum(json.meanSentiment) ||
        !isFiniteNum(json.netSentimentScore) ||
        !isRecord(counts) ||
        !isFiniteNum(counts.positive) ||
        !isFiniteNum(counts.neutral) ||
        !isFiniteNum(counts.negative) ||
        !isRecord(shares) ||
        !isFiniteNum(shares.positive) ||
        !isFiniteNum(shares.neutral) ||
        !isFiniteNum(shares.negative) ||
        !isRecord(json.aspectBreakdown) ||
        !isRecord(json.emotionCounts) ||
        !Array.isArray(json.items)
      ) {
        setSentimentError("Sentiment analyzer returned an unexpected response payload.");
        return;
      }
      const safeAspects: Record<string, { total: number; positive: number; neutral: number; negative: number; meanScore: number }> = {};
      for (const [k, v] of Object.entries(json.aspectBreakdown)) {
        if (isRecord(v) && isFiniteNum(v.total) && isFiniteNum(v.meanScore)) {
          safeAspects[k] = {
            total: v.total,
            positive: isFiniteNum(v.positive) ? v.positive : 0,
            neutral: isFiniteNum(v.neutral) ? v.neutral : 0,
            negative: isFiniteNum(v.negative) ? v.negative : 0,
            meanScore: v.meanScore,
          };
        }
      }
      const safeEmotions: Record<string, number> = {};
      for (const [k, v] of Object.entries(json.emotionCounts)) {
        if (isFiniteNum(v)) safeEmotions[k] = v;
      }
      const safeItems = json.items
        .filter((it): it is Record<string, unknown> => isRecord(it))
        .map((it, idx) => ({
          index: isFiniteNum(it.index) ? it.index : idx,
          score: isFiniteNum(it.score) ? it.score : 0,
          polarity: typeof it.polarity === "string" ? it.polarity : "neutral",
          aspects: Array.isArray(it.aspects) ? it.aspects.filter((a): a is string => typeof a === "string") : [],
          emotions: Array.isArray(it.emotions) ? it.emotions.filter((e): e is string => typeof e === "string") : [],
          piiDetectedAndDiscarded: Boolean(it.piiDetectedAndDiscarded),
        }));
      setSentimentResult({
        itemCount: json.itemCount,
        polarityCounts: { positive: counts.positive, neutral: counts.neutral, negative: counts.negative },
        polaritySharesPct: { positive: shares.positive, neutral: shares.neutral, negative: shares.negative },
        meanSentiment: json.meanSentiment,
        netSentimentScore: json.netSentimentScore,
        aspectBreakdown: safeAspects,
        emotionCounts: safeEmotions,
        items: safeItems,
      });
      notify?.("Zero-PII sentiment analyzed ephemerally (0 raw text stored or returned).");
    } catch {
      setSentimentError("Could not reach the sentiment analyzer endpoint.");
    } finally {
      setSentimentBusy(false);
    }
  }

  async function handlePublishAlgorithm(e: React.FormEvent) {
    e.preventDefault();
    if (!authJwt) {
      onSignIn();
      return;
    }
    setAlgBusyId("publish");
    try {
      const res = await safeNodeFetch(baseUrl, "/v1/compute/algorithms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        bearerToken: effectiveAuthJwt,
        allowCustomOriginJwt,
        timeoutMs: 8_000,
        body: JSON.stringify({
          name: newAlgName,
          description: newAlgDesc,
          runtime: newAlgRuntime,
          artifactUri: newAlgUri,
          artifactSha256: newAlgSha,
          pricePerRunUsdc: Number(newAlgPrice) || 0,
          authorPayoutWallet: newAlgWallet,
          payoutRail: newAlgWallet.startsWith("0x") ? "ethereum-usdc" : "solana-usdc",
        }),
      });
      const json = (await res.json()) as { data?: ComputeAlgorithmItem; error?: string };
      if (!res.ok) {
        notify?.(json.error || "Could not publish algorithm", true);
      } else {
        notify?.("Published verified algorithm to Data Unions!");
        setNewAlgName("");
        setNewAlgDesc("");
        setNewAlgSha("");
        void loadLiveUnions();
      }
    } catch {
      notify?.("Failed to publish algorithm", true);
    } finally {
      setAlgBusyId("");
    }
  }

  async function handlePostBounty(e: React.FormEvent) {
    e.preventDefault();
    if (!authJwt) {
      onSignIn();
      return;
    }
    setBountyBusy(true);
    setBountyEscrowResult(null);
    try {
      const res = await safeNodeFetch(baseUrl, "/v1/bounties", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        bearerToken: effectiveAuthJwt,
        allowCustomOriginJwt,
        timeoutMs: 8_000,
        body: JSON.stringify({
          title: bountyTitle,
          topic: bountyTopic,
          description: bountyDesc,
          budgetUsdc: Number(bountyBudget) || 100,
          minContributorSites: 1,
        }),
      });
      const json = (await res.json()) as Record<string, unknown>;
      if (!res.ok) {
        notify?.(String(json.error || "Could not post bounty"), true);
      } else {
        setBountyEscrowResult(json);
        notify?.("Data Bounty posted with Solana USDC escrow invoice!");
        setBountyTitle("");
        setBountyDesc("");
        void loadLiveUnions();
      }
    } catch {
      notify?.("Could not post bounty", true);
    } finally {
      setBountyBusy(false);
    }
  }

  async function queryPublicGood(id: string) {
    setPgResult(null);
    try {
      const res = await fetchWithTimeout(`${baseUrl}/v1/public-goods/datasets/${encodeURIComponent(id)}/query`);
      const json = (await res.json()) as Record<string, unknown>;
      setPgResult(json);
      if (res.ok) notify?.("Queried $0.00 public-goods dataset with k>=20 privacy receipt!");
      else notify?.(String(json.error || `Public-goods query failed (HTTP ${res.status})`), true);
    } catch {
      notify?.("Could not query public-goods dataset", true);
    }
  }

  async function handleCreateLineage(e: React.FormEvent) {
    e.preventDefault();
    if (!authJwt) {
      onSignIn();
      return;
    }
    setLinBusy(true);
    try {
      const res = await safeNodeFetch(baseUrl, "/v1/lineage/manifests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        bearerToken: effectiveAuthJwt,
        allowCustomOriginJwt,
        timeoutMs: 8_000,
        body: JSON.stringify({
          modelName: linModelName,
          modelVersion: linModelVersion,
          organizationName: linOrgName,
          modelArtifactSha256: linModelSha,
          trainingPurpose: linPurpose,
          unionIds: [selectedUnion.id],
          publicGoodIds: publicGoods[0] ? [publicGoods[0].id] : [],
        }),
      });
      const json = (await res.json()) as { data?: LineageManifestSummary; error?: string };
      if (!res.ok) {
        notify?.(json.error || "Could not sign lineage manifest", true);
      } else {
        notify?.("Created & Groth16-signed EU AI Act Article 53 lineage manifest!");
        setLinModelName("");
        setLinModelSha("");
        if (json.data?.manifestId) setVerifyManifestId(json.data.manifestId);
        void loadLiveUnions();
      }
    } catch {
      notify?.("Failed to create lineage manifest", true);
    } finally {
      setLinBusy(false);
    }
  }

  async function handleVerifyLineage(idToCheck?: string) {
    const id = (idToCheck ?? verifyManifestId).trim();
    if (!id) return;
    setVerifyResult(null);
    try {
      const res = await fetchWithTimeout(`${baseUrl}/v1/lineage/manifests/${encodeURIComponent(id)}/verify`);
      const json = (await res.json()) as Record<string, unknown>;
      setVerifyResult(json);
    } catch {
      notify?.("Could not verify lineage manifest", true);
    }
  }

  function downloadContextPack() {
    const content = contextPack?.formats?.[contextFormat];
    if (!content) return;
    const isJson = contextFormat !== "markdown";
    const blob = new Blob([content], { type: isJson ? "application/json;charset=utf-8" : "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `ftdp-${selectedUnion.id}-${contextFormat}.${isJson ? "json" : "md"}`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const x402CurlSnippet = `# 1. Free k>=20 sample preview + Quality SLA score (no payment! Optional ?region=US-ET)
curl -s "${baseUrl}/v1/x402/unions/${selectedUnion.id}/sample"

# 2. Request a zero-PII cohort (returns HTTP 402 + Solana USDC invoice)
curl -i "${baseUrl}/v1/x402/unions/${selectedUnion.id}/query"

# 3. Retry with Solana USDC txSignature (or use prepaid x-ftdp-subscription-pass)
curl -s "${baseUrl}/v1/x402/unions/${selectedUnion.id}/query" \\
  -H 'X-Payment: {"nonce":"<NONCE_FROM_402>","txSignature":"<SOLANA_TX_SIG>"}'

# Or query with a 1-click USDC Subscription Pass (24h / 30d / Annual):
curl -s "${baseUrl}/v1/x402/unions/${selectedUnion.id}/query" \\
  -H "x-ftdp-subscription-pass: ftdp_sub_<YOUR_PASS_TOKEN>"`;

  const agentSdkSnippet = `import { FtdpAgentClient, createVercelAiTools } from "@ftdp/agent-sdk";

const client = new FtdpAgentClient({
  baseUrl: "${baseUrl}",
  agentKey: process.env.FTDP_AGENT_KEY,
  maxPriceUsdc: ${Math.max(1.0, Number((selectedUnion.pricePerQueryUsdc * 2).toFixed(2)))},
  x402Pay: async (req) => ({
    txSignature: await paySolanaUsdc(req.recipient, req.amountBaseUnits, req.memo),
    nonce: req.nonce,
  }),
});

const { data, receipt } = await client.queryUnion("${selectedUnion.id}");
const tools = createVercelAiTools(client);`;

  const mcpConfigSnippet = `{
  "mcpServers": {
    "ftdp-data-unions": {
      "url": "${baseUrl}/mcp",
      "headers": { "x-ftdp-agent-key": "ftdp_agt_YOUR_SCOPED_KEY" }
    }
  }
}
// 13 Scoped Tools incl. ftdp_get_union_sample, ftdp_verify_model_lineage & ftdp_verify_capability`;

  const rfdSubscribeSnippet = `curl -s -X POST "${baseUrl}/v1/a2a/rfds" \\
  -H "Authorization: Bearer <FTDP_JWT_OR_AGENT_KEY>" \\
  -H "Content-Type: application/json" \\
  -d '{"topic":"${selectedUnion.category}","minContributorSites":1,"budgetUsdc":25,"durationSec":2592000}'`;

  const webhookSubscribeSnippet = `curl -s -X POST "${baseUrl}/v1/webhooks" \\
  -H "x-ftdp-api-key: <OPERATOR_API_KEY>" \\
  -H "Content-Type: application/json" \\
  -d '{"url":"https://your-app.example/webhooks/ftdp","events":["union.query_settled","union.epoch_distributed","rfd.cleared"]}'`;

  const computeSnippet = `# Execute aggregate Compute-to-Data on a consented deployment (zero raw rows leave the vault)
# algorithms: "topic_counts" | "avg_rating" | "engagement_summary"
curl -s -X POST "${baseUrl}/v1/compute/jobs" \\
  -H "Authorization: Bearer <FTDP_JWT_OR_AGENT_KEY>" \\
  -H "Content-Type: application/json" \\
  -d '{"deploymentId":"<YOUR_DEPLOYMENT_ID>","granteeAddress":"0x<BUYER_EVM_ADDRESS>","requiredFlags":"8","algorithm":"engagement_summary"}'`;

  const warehouseSnippets: Record<WarehouseTool, { title: string; badge: string; code: string }> = {
    snowflake: {
      title: "Snowflake · Stage, File Format & COPY INTO (NDJSON / CSV / Manifest)",
      badge: "k>=20 · piiFields: 0",
      code: `-- Stage manifest.json, data.ndjson, or data.csv from:
--   GET ${baseUrl}/v1/exports/unions/${selectedUnion.id}/manifest.json
--   GET ${baseUrl}/v1/exports/unions/${selectedUnion.id}/data.ndjson
--   GET ${baseUrl}/v1/exports/unions/${selectedUnion.id}/data.csv
-- Or push directly via POST ${baseUrl}/v1/exports/unions/${selectedUnion.id}/push

CREATE OR REPLACE FILE FORMAT ftdp_ndjson_fmt TYPE = JSON;
CREATE OR REPLACE FILE FORMAT ftdp_csv_fmt
  TYPE = CSV SKIP_HEADER = 1 FIELD_OPTIONALLY_ENCLOSED_BY = '"';

CREATE OR REPLACE STAGE ftdp_union_stage
  URL = 's3://your-bucket/ftdp/${selectedUnion.id}/'
  STORAGE_INTEGRATION = your_s3_integration;

CREATE TABLE IF NOT EXISTS ftdp_union_manifest (raw VARIANT);
COPY INTO ftdp_union_manifest
  FROM @ftdp_union_stage/manifest.json
  FILE_FORMAT = (FORMAT_NAME = ftdp_ndjson_fmt);

COPY INTO ftdp_union_cohorts
  FROM @ftdp_union_stage/data.ndjson
  FILE_FORMAT = (FORMAT_NAME = ftdp_ndjson_fmt)
  MATCH_BY_COLUMN_NAME = CASE_INSENSITIVE;

-- Alternative CSV load:
-- COPY INTO ftdp_union_cohorts FROM @ftdp_union_stage/data.csv FILE_FORMAT = (FORMAT_NAME = ftdp_csv_fmt);`,
    },
    bigquery: {
      title: "BigQuery · LOAD DATA INTO & External Manifest Table",
      badge: "k>=20 · zCDP DP",
      code: `-- Load k>=20 DP-noised cohorts (pii_fields = 0) staged from /data.ndjson or POST /push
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
  uris = ['gs://your-bucket/ftdp/${selectedUnion.id}/data.ndjson']
);

CREATE OR REPLACE EXTERNAL TABLE analytics.ftdp_union_manifest_ext (
  schemaVersion STRING, unionId STRING, consentRoot STRING,
  schemaHash STRING, epochId INT64, kThreshold INT64, piiFields INT64
)
OPTIONS (
  format = 'JSON',
  uris = ['gs://your-bucket/ftdp/${selectedUnion.id}/manifest.json']
);`,
    },
    databricks: {
      title: "Databricks · PySpark & Auto Loader Streaming",
      badge: "Delta Lake",
      code: `base_uri = "s3://your-bucket/ftdp/${selectedUnion.id}"
# Verify manifest from ${baseUrl}/v1/exports/unions/${selectedUnion.id}/manifest.json
manifest = spark.read.option("multiline", "true").json(f"{base_uri}/manifest.json").first()
assert manifest["piiFields"] == 0 and manifest["kThreshold"] >= 20

# Batch load NDJSON into Delta Lake
df = spark.read.json(f"{base_uri}/data.ndjson")
df.write.format("delta").mode("append").saveAsTable("analytics.ftdp_union_cohorts")

# Auto Loader hourly epoch stream
(
    spark.readStream.format("cloudFiles")
    .option("cloudFiles.format", "json")
    .option("cloudFiles.schemaLocation", "s3://your-bucket/ftdp/_schemas/${selectedUnion.id}")
    .load(f"{base_uri}/epochs/")
    .writeStream
    .option("checkpointLocation", "s3://your-bucket/ftdp/_checkpoints/${selectedUnion.id}")
    .trigger(availableNow=True)
    .toTable("analytics.ftdp_union_cohorts_stream")
)`,
    },
    pandas: {
      title: "Python pandas · Manifest Verification + NDJSON / CSV + Optional Push",
      badge: "requests + pandas",
      code: `import io, os, pandas as pd, requests

BASE = "${baseUrl}"
UNION_ID = "${selectedUnion.id}"
HEADERS = {"x-ftdp-subscription-pass": os.environ["FTDP_PASS_TOKEN"]}

manifest = requests.get(f"{BASE}/v1/exports/unions/{UNION_ID}/manifest.json", headers=HEADERS, timeout=30).json()
assert manifest["piiFields"] == 0 and manifest["kThreshold"] >= 20

ndjson = requests.get(f"{BASE}/v1/exports/unions/{UNION_ID}/data.ndjson", headers=HEADERS, timeout=30)
ndjson.raise_for_status()
df_ndjson = pd.read_json(io.StringIO(ndjson.text), lines=True)

csv = requests.get(f"{BASE}/v1/exports/unions/{UNION_ID}/data.csv", headers=HEADERS, timeout=30)
csv.raise_for_status()
df_csv = pd.read_csv(io.StringIO(csv.text))

# Optional signed HTTPS webhook / presigned S3 push:
# requests.post(f"{BASE}/v1/exports/unions/{UNION_ID}/push", headers=HEADERS, json={"destinationUrl": "https://...", "format": "ndjson"})`,
    },
  };

  const maxCategoryCount = Math.max(...(contextPack?.union?.topCategories?.map((c) => c.count) || [1]), 1);
  const schemaEntries = Object.entries(selectedUnion.schema || {});

  return (
    <main>
      {/* ==================== HERO ==================== */}
      <section className="v2-docs-banner">
        <div className="v2-container">
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 14 }}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 8, fontFamily: "var(--v2-mono)", fontSize: "0.75rem", fontWeight: 600, letterSpacing: "0.04em", textTransform: "uppercase", color: "#cde6ef" }}>
              <span
                className="v2-live-dot"
                style={{
                  background: !liveSource ? "#fbbf24" : autoRefresh ? "#4ade80" : "#94a3b8",
                  animation: liveSource && autoRefresh ? undefined : "none",
                }}
              />
              {liveSource
                ? `${autoRefresh ? "Live · Updates every 15s" : "Live (paused)"}${lastSyncedAt ? ` · ${lastSyncedAt}` : ""}`
                : loading
                ? "Syncing Live Data Unions..."
                : "Cached Catalog (node unreachable)"}
            </span>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              <button
                type="button"
                className="v2-btn v2-btn-glass v2-btn-sm"
                aria-pressed={autoRefresh}
                onClick={() => setAutoRefresh((prev) => !prev)}
                title={autoRefresh ? "Pause 15-second auto-refresh" : "Resume 15-second auto-refresh"}
              >
                {autoRefresh ? "⏸ Pause Live" : "▶ Resume Live"}
              </button>
              <button type="button" className="v2-btn v2-btn-glass v2-btn-sm" onClick={() => void loadLiveUnions()} disabled={loading}>
                {loading ? "Refreshing..." : "↻ Refresh Live Data"}
              </button>
              <a className="v2-btn v2-btn-glass v2-btn-sm" href={verifiedArweaveHref} target="_blank" rel="noopener noreferrer">
                {hasLiveProofLinks ? "Live Arweave Proof ↗" : "Latest Arweave Proof ↗"}
              </a>
              <a className="v2-btn v2-btn-glass v2-btn-sm" href={verifiedSolanaHref} target="_blank" rel="noopener noreferrer">
                {hasLiveProofLinks ? "Live Solscan Memo ↗" : "Solscan Anchor Memo ↗"}
              </a>
            </div>
          </div>

          <h1 className="v2-hero-title" style={{ fontSize: "clamp(1.95rem, 3.6vw, 2.85rem)", marginBottom: 12 }}>
            Live Fair Trade Data Unions
          </h1>
          <p className="v2-hero-sub" style={{ maxWidth: 820, marginBottom: 20 }}>
            Browse live co-ops of anonymous, privacy-safe web trends. Everything settles in{" "}
            <strong>digital US Dollars (USDC)</strong> or free open access —{" "}
            <strong>no special tokens or staking</strong>. Preview a free anonymous sample first, grab a 1-click pass,
            run privacy-safe analytics right where the data lives, post a data bounty, or verify AI training compliance.
          </p>

          <div className="v2-grid-4" style={{ marginBottom: 18 }}>
            <div className="v2-card-dark" style={{ padding: 14 }}>
              <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.68rem", textTransform: "uppercase", color: "#8ee0d6" }}>Live Data Unions</div>
              <div style={{ fontSize: "1.55rem", fontWeight: 800, color: "#ffffff" }}>{unions.length}</div>
              <div style={{ fontSize: "0.74rem", color: "rgba(220,238,248,0.72)" }}>+ {publicGoods.length || 2} free public-goods pools</div>
            </div>
            <div className="v2-card-dark" style={{ padding: 14 }}>
              <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.68rem", textTransform: "uppercase", color: "#8ee0d6" }}>Contributor Seats</div>
              <div style={{ fontSize: "1.55rem", fontWeight: 800, color: "#ffffff" }}>{liveSource ? totalContributors.toLocaleString() : "—"}</div>
              <div style={{ fontSize: "0.74rem", color: "rgba(220,238,248,0.72)" }}>Summed across {unions.length} pools</div>
            </div>
            <div className="v2-card-dark" style={{ padding: 14 }}>
              <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.68rem", textTransform: "uppercase", color: "#8ee0d6" }}>Consented Zero-PII Signals</div>
              <div style={{ fontSize: "1.55rem", fontWeight: 800, color: "#fde09b" }}>{liveSource ? totalSignals.toLocaleString() : "—"}</div>
              <div style={{ fontSize: "0.74rem", color: "rgba(220,238,248,0.72)" }}>{zkMeta.proofModel || "RISC Zero + BLS12-381 Groth16"}</div>
            </div>
            <div className="v2-card-dark" style={{ padding: 14 }}>
              <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.68rem", textTransform: "uppercase", color: "#8ee0d6" }}>
                {bounties.length > 0 ? "Analytics Algos & Bounties" : "Verified WASM Algos"}
              </div>
              <div style={{ fontSize: "1.55rem", fontWeight: 800, color: "#ffffff" }}>
                {liveSource
                  ? bounties.length > 0
                    ? `${algorithms.length} · ${bounties.length}`
                    : `${algorithms.length} Verified`
                  : "—"}
              </div>
              <div style={{ fontSize: "0.74rem", color: "rgba(220,238,248,0.72)" }}>{dailyScheduleLabel}</div>
            </div>
          </div>

          {/* 5-Mode Data Unions Switcher */}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }} role="tablist" aria-label="Data Unions sections">
            {(
              [
                { id: "unions", label: "Live Data Unions" },
                { id: "passes", label: "USDC Passes (24h / 30d / Annual)" },
                { id: "algorithms", label: "Run Algorithms on Data" },
                { id: "bounties", label: "Data Bounties" },
                { id: "public-goods", label: "Free Open Data & AI Lineage" },
              ] as const
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                role="tab"
                aria-selected={activeSection === m.id}
                className={`v2-btn v2-btn-sm ${activeSection === m.id ? "v2-btn-gold" : "v2-btn-glass"}`}
                onClick={() => setActiveSection(m.id)}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      <SiteOwnerGuideBar />

      {/* ==================== SECTION 1: LIVE DATA UNIONS ==================== */}
      {activeSection === "unions" && (
        <>
          <section className="v2-band v2-band-cream">
            <div className="v2-container">
              <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "flex-end", gap: 14, marginBottom: 18 }}>
                <div>
                  <h2 className="v2-section-h2" style={{ marginBottom: 6 }}>Browse &amp; Filter Live Data Unions</h2>
                  <p style={{ color: "var(--v2-slate)", marginBottom: 0, maxWidth: 680, fontSize: "0.93rem" }}>
                    Every card shows a live <strong>Quality &amp; Freshness score (0–100)</strong>, what safe fields are
                    included, and a <strong>free anonymous sample preview</strong> (grouped at 10+ records so no
                    individual can ever be singled out) before you spend a cent.
                  </p>
                </div>
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search name, ID, topic, or schema..."
                  aria-label="Search live Data Unions"
                  style={{ minWidth: 240, flex: "0 1 300px", padding: "10px 14px", borderRadius: 10, border: "1px solid var(--v2-border)", background: "#ffffff", color: "var(--v2-navy)", fontSize: "0.9rem" }}
                />
              </div>

              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 20 }}>
                {categories.map((cat) => (
                  <button key={cat} type="button" className={`v2-btn v2-btn-sm ${categoryFilter === cat ? "v2-btn-primary" : "v2-btn-outline"}`} onClick={() => setCategoryFilter(cat)}>
                    {CATEGORY_LABELS[cat] || cat}
                  </button>
                ))}
              </div>

              <div className="v2-grid-2" style={{ gap: 18 }}>
                {filteredUnions.map((u) => {
                  const zk = zkMap[u.id];
                  const isSelected = u.id === selectedUnion.id;
                  const signalCount = Math.max(zk?.signalCount || 0, u.stats?.signalCount || 0);
                  const queriesCount = u.stats?.queriesCount || 0;
                  const sla = u.qualitySla;
                  const arUrl = isSafeArweaveUrl(zk?.arweaveUrl) ? zk!.arweaveUrl! : "";
                  const solUrl = isSafeSolscanUrl(zk?.solanaExplorerUrl) ? zk!.solanaExplorerUrl! : "";

                  return (
                    <article
                      key={u.id}
                      className="v2-card"
                      style={{
                        padding: 22,
                        display: "flex",
                        flexDirection: "column",
                        gap: 12,
                        borderColor: isSelected ? "rgba(31,138,126,0.72)" : undefined,
                      }}
                    >
                      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                          <span className="v2-pill aqua">{CATEGORY_LABELS[u.category] || u.category}</span>
                          <span className="v2-pill live">0 Raw PII</span>
                          {sla && (
                            <span
                              className="v2-pill gold"
                              title={`Zero-PII ${sla.breakdown.zeroPiiIntegrity}/25 · ZK ${sla.breakdown.zkProofHealth}/25 · Freshness ${sla.breakdown.freshnessSla}/20 · Diversity ${sla.breakdown.contributorDiversity}/15 · Sybil ${sla.breakdown.sybilConsentHygiene}/15`}
                            >
                              SLA {sla.score}/100 ({sla.grade})
                            </span>
                          )}
                          {zk?.zkClaim?.groth16Verified && <span className="v2-pill live">Groth16 Verified</span>}
                        </div>
                        <span style={{ fontFamily: "var(--v2-mono)", fontSize: "0.72rem", color: "var(--v2-slate)" }}>
                          {formatRelativeTs(u.freshnessTimestamp || u.stats?.lastSignalAt)}
                        </span>
                      </div>

                      <div>
                        <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1.18rem", fontWeight: 700, color: "var(--v2-navy)", margin: "0 0 4px" }}>{u.name}</h3>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <code style={{ fontFamily: "var(--v2-mono)", fontSize: "0.73rem", color: "var(--v2-slate)", background: "var(--v2-sand)", padding: "2px 7px", borderRadius: 6 }}>{u.id}</code>
                          <button type="button" onClick={() => handleCopy("Union ID", u.id)} style={{ background: "none", border: "none", padding: 0, cursor: "pointer", fontSize: "0.73rem", fontWeight: 700, color: "#156d65" }}>Copy ID</button>
                        </div>
                      </div>

                      <p style={{ fontSize: "0.88rem", color: "var(--v2-slate)", lineHeight: 1.54, margin: 0 }}>{u.description}</p>

                      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 8, padding: "10px 12px", borderRadius: 10, background: "var(--v2-sand)", border: "1px solid var(--v2-border)" }}>
                        <div>
                          <div style={{ fontSize: "0.62rem", fontFamily: "var(--v2-mono)", textTransform: "uppercase", color: "var(--v2-slate)" }}>Price / Query</div>
                          <div style={{ fontSize: "0.93rem", fontWeight: 800, color: "var(--v2-navy)" }}>{formatUsdc(u.pricePerQueryUsdc)}</div>
                        </div>
                        <div>
                          <div style={{ fontSize: "0.62rem", fontFamily: "var(--v2-mono)", textTransform: "uppercase", color: "var(--v2-slate)" }}>Contributors</div>
                          <div style={{ fontSize: "0.93rem", fontWeight: 800, color: "var(--v2-navy)" }}>{liveSource ? u.contributorCount.toLocaleString() : "—"}</div>
                        </div>
                        <div>
                          <div style={{ fontSize: "0.62rem", fontFamily: "var(--v2-mono)", textTransform: "uppercase", color: "var(--v2-slate)" }}>Signals</div>
                          <div style={{ fontSize: "0.93rem", fontWeight: 800, color: "var(--v2-navy)" }}>{liveSource ? signalCount.toLocaleString() : "—"}</div>
                        </div>
                        <div>
                          <div style={{ fontSize: "0.62rem", fontFamily: "var(--v2-mono)", textTransform: "uppercase", color: "var(--v2-slate)" }}>
                            {queriesCount > 0 ? "Queries" : "Quality SLA"}
                          </div>
                          <div style={{ fontSize: "0.93rem", fontWeight: 800, color: "var(--v2-navy)" }}>
                            {!liveSource
                              ? "—"
                              : queriesCount > 0
                              ? queriesCount.toLocaleString()
                              : sla
                              ? `${sla.grade} · ${sla.score}/100`
                              : "—"}
                          </div>
                        </div>
                      </div>

                      {(arUrl || solUrl) && (
                        <div style={{ display: "flex", gap: 12, fontSize: "0.75rem", fontWeight: 600 }}>
                          {arUrl && <a href={arUrl} target="_blank" rel="noopener noreferrer" style={{ color: "#156d65" }}>Arweave Proof ↗</a>}
                          {solUrl && <a href={solUrl} target="_blank" rel="noopener noreferrer" style={{ color: "#156d65" }}>Solscan Memo ↗</a>}
                        </div>
                      )}

                      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: "auto", paddingTop: 4 }}>
                        <button type="button" className="v2-btn v2-btn-primary v2-btn-sm" style={{ flex: "1 1 130px" }} onClick={() => goToCheckout(u.id, "30d")}>
                          Subscribe →
                        </button>
                        <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={() => selectAndScroll(u.id, "live-sample")}>Free Sample</button>
                        <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={() => selectAndScroll(u.id, "chat")}>Chat</button>
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          </section>

          {/* WORKBENCH */}
          <section id="union-workbench" className="v2-band v2-band-sand">
            <div className="v2-container">
              <div className="v2-card" style={{ padding: 24 }}>
                <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "flex-start", gap: 14, marginBottom: 14 }}>
                  <div>
                    <h2 className="v2-section-h2" style={{ fontSize: "clamp(1.35rem, 2.4vw, 1.85rem)", marginBottom: 4 }}>{selectedUnion.name}</h2>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", fontSize: "0.82rem", color: "var(--v2-slate)" }}>
                      <code style={{ fontFamily: "var(--v2-mono)", background: "var(--v2-sand)", padding: "2px 7px", borderRadius: 6 }}>{selectedUnion.id}</code>
                      <strong style={{ color: "var(--v2-navy)" }}>{formatUsdc(selectedUnion.pricePerQueryUsdc)} USDC / query</strong>
                      {selectedUnion.qualitySla && <span className="v2-pill gold">Quality SLA {selectedUnion.qualitySla.score}/100 ({selectedUnion.qualitySla.grade})</span>}
                    </div>
                  </div>
                  <select
                    aria-label="Active Data Union"
                    value={selectedUnion.id}
                    onChange={(e) => setSelectedUnionId(e.target.value)}
                    style={{ padding: "8px 10px", borderRadius: 8, border: "1px solid var(--v2-border)", background: "#ffffff", color: "var(--v2-navy)", fontSize: "0.84rem" }}
                  >
                    {unions.map((u) => <option key={u.id} value={u.id}>{u.name} ({formatUsdc(u.pricePerQueryUsdc)})</option>)}
                  </select>
                </div>

                {(selectedZk?.consentRoot || contextPack?.union?.consentRoot || selectedUnion.schemaHash) && (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 14, fontSize: "0.75rem", fontFamily: "var(--v2-mono)", padding: "10px 12px", borderRadius: 9, background: "#f4f8fa", border: "1px solid rgba(13,37,54,0.1)", marginBottom: 16 }}>
                    {(selectedZk?.consentRoot || contextPack?.union?.consentRoot) && (
                      <span><strong>Consent Root:</strong> {truncateAddress(selectedZk?.consentRoot || contextPack?.union?.consentRoot || "", 12, 8)}</span>
                    )}
                    {(selectedUnion.schemaHash || contextPack?.union?.schemaHash) && (
                      <span><strong>Schema Hash:</strong> {truncateAddress(selectedUnion.schemaHash || contextPack?.union?.schemaHash || "", 12, 8)}</span>
                    )}
                  </div>
                )}

                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 20, borderBottom: "1px solid var(--v2-border)", paddingBottom: 12 }} role="tablist">
                  {(
                    [
                      { id: "live-sample", label: "Free k>=20 Sample & Test 402" },
                      { id: "x402", label: "Pay-Per-Query (x402 USDC)" },
                      { id: "subscribe", label: "1-Click USDC Passes & Subscribe" },
                      { id: "warehouse", label: "Load Into Your Warehouse" },
                      { id: "compute", label: "Compute-to-Data" },
                      { id: "chat", label: "Chat With This Union" },
                    ] as const
                  ).map((tab) => (
                    <button key={tab.id} type="button" role="tab" aria-selected={workbenchTab === tab.id} className={`v2-btn v2-btn-sm ${workbenchTab === tab.id ? "v2-btn-primary" : "v2-btn-outline"}`} onClick={() => setWorkbenchTab(tab.id)}>
                      {tab.label}
                    </button>
                  ))}
                </div>

                {workbenchTab === "live-sample" && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
                    <div className="v2-grid-2" style={{ gap: 18, alignItems: "start" }}>
                      <div>
                        <h3 style={{ fontSize: "1rem", fontWeight: 700, color: "var(--v2-navy)", margin: "0 0 10px" }}>Zero-PII Schema ({schemaEntries.length} Fields)</h3>
                        <div style={{ overflowX: "auto", border: "1px solid var(--v2-border)", borderRadius: 10 }}>
                          <table className="v2-table" style={{ margin: 0 }}>
                            <thead><tr><th>Field</th><th>Type &amp; Guarantee</th></tr></thead>
                            <tbody>
                              {schemaEntries.map(([field, desc]) => (
                                <tr key={field}>
                                  <td className="mono" style={{ fontWeight: 700, fontSize: "0.78rem" }}>{field}</td>
                                  <td style={{ fontSize: "0.81rem", color: "var(--v2-slate)" }}>{desc}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>

                      <div>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
                          <h3 style={{ fontSize: "1rem", fontWeight: 700, color: "var(--v2-navy)", margin: 0 }}>Live Topic Snapshot</h3>
                          {loadingPack && <span style={{ fontSize: "0.74rem", color: "var(--v2-slate)" }}>Loading...</span>}
                        </div>
                        <div style={{ padding: 16, borderRadius: 10, background: "var(--v2-sand)", border: "1px solid var(--v2-border)", marginBottom: 12 }}>
                          {contextPack?.union?.topCategories && contextPack.union.topCategories.length > 0 ? (
                            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                              {contextPack.union.topCategories.slice(0, 5).map((cat) => (
                                <div key={cat.category}>
                                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.8rem", marginBottom: 3 }}>
                                    <strong>{cat.category}</strong>
                                    <span className="mono">{cat.count} ({cat.pct}%)</span>
                                  </div>
                                  <div style={{ height: 7, borderRadius: 999, background: "rgba(13,37,54,0.09)" }}>
                                    <div style={{ width: `${Math.max(4, Math.round((cat.count / maxCategoryCount) * 100))}%`, height: "100%", background: "linear-gradient(90deg, #156d65, #3db6a9)", borderRadius: 999 }} />
                                  </div>
                                </div>
                              ))}
                            </div>
                          ) : (
                            <span style={{ fontSize: "0.84rem", color: "var(--v2-slate)" }}>
                              No topic cohorts surfaced yet under strict <code>k&gt;=20</code> anti-reconstruction mode.
                            </span>
                          )}
                        </div>

                        <button type="button" className="v2-btn v2-btn-primary v2-btn-sm" onClick={() => void fetchFreeSample()} disabled={sampleLoading}>
                          {sampleLoading ? "Loading Free Sample..." : "Fetch Free k>=20 Sample ($0.00) →"}
                        </button>
                      </div>
                    </div>

                    {sampleResult && (
                      <>
                        <div style={{ fontSize: "0.79rem", color: "var(--v2-slate)", background: "#f2f7f8", border: "1px solid var(--v2-border)", borderRadius: 10, padding: "10px 12px" }}>
                          <strong>Why preview counts are smaller than total union signals:</strong> The free{" "}
                          <code>k &gt;= 20</code> DP preview clamps each user to at most <strong>3 events per epoch</strong>,
                          excludes imported <code>syntheticCohort</code> backfill rows from privacy counts, and rolls
                          sparse topics below <code>k = 20</code> distinct actors into <code>other_suppressed</code>.
                          Labeled <code>syntheticPreview.rows</code> demonstrate the full schema cleanly without mixing fake data into live totals.
                        </div>
                        <CodeCard
                          title={`Free Sample Response ($0.00 USDC) · GET /v1/x402/unions/${selectedUnion.id}/sample`}
                          badge="k>=20 zCDP Preview"
                          code={JSON.stringify(sampleResult, null, 2)}
                          copyLabel="Free Sample JSON"
                          onCopy={handleCopy}
                        />
                      </>
                    )}

                    <div style={{ padding: 18, borderRadius: 12, background: "#0b2232", color: "#e6f2f8", border: "1px solid rgba(104,199,189,0.28)" }}>
                      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: 10, marginBottom: 10 }}>
                        <div>
                          <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.68rem", textTransform: "uppercase", color: "#8ee0d6" }}>Interactive Dry-Run · Zero Funds Charged</div>
                          <h3 style={{ margin: "2px 0 0", color: "#ffffff", fontSize: "1.05rem" }}>Test Live HTTP 402 (x402) USDC Invoice</h3>
                        </div>
                        <span className="v2-pill dark-live">GET /v1/x402/unions/{selectedUnion.id}/query</span>
                      </div>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginBottom: 10 }}>
                        <input
                          type="text"
                          value={invoiceTopic}
                          onChange={(e) => setInvoiceTopic(e.target.value)}
                          placeholder="Optional topic slug (e.g. artificial-intelligence)"
                          style={{ flex: "1 1 240px", padding: "9px 12px", borderRadius: 8, border: "1px solid rgba(142,224,214,0.3)", background: "rgba(255,255,255,0.08)", color: "#ffffff" }}
                        />
                        <button type="button" className="v2-btn v2-btn-gold v2-btn-sm" onClick={() => void runLiveX402InvoiceTest()} disabled={testingInvoice}>
                          {testingInvoice ? "Requesting..." : "Request Live 402 Invoice →"}
                        </button>
                      </div>
                      {invoiceError && <div style={{ color: "#fecaca", fontSize: "0.82rem" }}>{invoiceError}</div>}
                      {invoiceResult && (
                        <CodeCard
                          title={`Live HTTP ${invoiceResult.status} · ${invoiceResult.memo || "x402"}`}
                          badge={invoiceResult.network || "solana:mainnet-beta"}
                          code={JSON.stringify(invoiceResult.rawBody, null, 2)}
                          copyLabel="Live 402 Invoice JSON"
                          onCopy={handleCopy}
                        />
                      )}
                    </div>
                  </div>
                )}

                {workbenchTab === "x402" && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                    <CodeCard title="Pay-Per-Query or Prepaid Pass cURL" badge="HTTP 402 / USDC" code={x402CurlSnippet} copyLabel="x402 cURL" onCopy={handleCopy} />
                    <CodeCard title="TypeScript @ftdp/agent-sdk Auto-Pay" badge="Vercel AI / OpenAI / LangGraph" code={agentSdkSnippet} copyLabel="@ftdp/agent-sdk" onCopy={handleCopy} />
                  </div>
                )}

                {workbenchTab === "subscribe" && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                    <div className="v2-grid-3" style={{ gap: 12 }}>
                      {selectedPlans.map((plan) => (
                        <div key={plan.tier} style={{ padding: 16, borderRadius: 12, background: "#ffffff", border: "1px solid var(--v2-border)", display: "flex", flexDirection: "column", gap: 8 }}>
                          <span className="v2-pill aqua" style={{ width: "fit-content" }}>{plan.tier.toUpperCase()} · USDC ONLY</span>
                          <strong style={{ color: "var(--v2-navy)", fontSize: "1rem" }}>{plan.label}</strong>
                          <div style={{ fontSize: "1.45rem", fontWeight: 800, color: "var(--v2-navy)" }}>
                            ${plan.priceUsdc} <span style={{ fontSize: "0.78rem", color: "var(--v2-slate)", fontWeight: 600 }}>USDC</span>
                          </div>
                          <div style={{ fontSize: "0.8rem", color: "var(--v2-slate)" }}>
                            {plan.queryQuota.toLocaleString()} queries · 96.5% sites / 3.5% FTDF · Zero tokens
                          </div>
                          <button type="button" className="v2-btn v2-btn-primary v2-btn-sm" disabled={passBusy} onClick={() => goToCheckout(selectedUnion.id, plan.tier)}>
                            {`Subscribe (${plan.tier.toUpperCase()}) →`}
                          </button>
                        </div>
                      ))}
                    </div>
                    {passInvoice && (
                      <CodeCard title="Subscription Pass USDC Invoice (x402)" badge="ftdp:sub:" code={JSON.stringify(passInvoice, null, 2)} copyLabel="Subscription Pass Invoice" onCopy={handleCopy} />
                    )}
                    <div className="v2-grid-2" style={{ gap: 14 }}>
                      <CodeCard title="Remote MCP Config (13 Scoped Tools)" badge="/mcp" code={mcpConfigSnippet} copyLabel="MCP Config" onCopy={handleCopy} />
                      <CodeCard title="30-Day A2A RFD Recurring Grant" badge="POST /v1/a2a/rfds" code={rfdSubscribeSnippet} copyLabel="A2A RFD Snippet" onCopy={handleCopy} />
                    </div>
                    <div className="v2-grid-2" style={{ gap: 14 }}>
                      <CodeCard title="Signed HMAC Push Webhooks" badge="POST /v1/webhooks" code={webhookSubscribeSnippet} copyLabel="Webhook Snippet" onCopy={handleCopy} />
                      <div style={{ padding: 14, borderRadius: 10, background: "var(--v2-sand)", border: "1px solid var(--v2-border)", display: "flex", flexDirection: "column", gap: 10 }}>
                        <strong style={{ color: "var(--v2-navy)" }}>Instant Context Pack (Claude / ChatGPT / Cursor)</strong>
                        <div style={{ display: "flex", gap: 6 }}>
                          {(["markdown", "compactJson", "mcpConfig"] as const).map((fmt) => (
                            <button key={fmt} type="button" className={`v2-btn v2-btn-sm ${contextFormat === fmt ? "v2-btn-primary" : "v2-btn-outline"}`} onClick={() => setContextFormat(fmt)}>{fmt === "markdown" ? "MD" : fmt === "compactJson" ? "JSON" : "MCP"}</button>
                          ))}
                        </div>
                        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                          <button type="button" className="v2-btn v2-btn-primary v2-btn-sm" disabled={!contextPack?.formats?.[contextFormat]} onClick={() => { const t = contextPack?.formats?.[contextFormat]; if (t) handleCopy("Context Pack", t); }}>Copy Pack</button>
                          <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" disabled={!contextPack?.formats?.[contextFormat]} onClick={downloadContextPack}>Download</button>
                          <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={onOpenDevelopers}>Docs</button>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {workbenchTab === "warehouse" && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                    <div style={{ padding: "12px 14px", borderRadius: 10, background: "#f0fdf4", border: "1px solid #bbf7d0", color: "#065f46", fontSize: "0.85rem", lineHeight: 1.5 }}>
                      <strong>Warehouse-Ready Zero-PII Exports:</strong> Every snapshot enforces{" "}
                      <code>k &gt;= 20</code>, <strong>Discrete Gaussian zCDP</strong> DP noise, and{" "}
                      <code>piiFields === 0</code> across{" "}
                      <code>/manifest.json</code>, <code>/data.ndjson</code>, <code>/data.csv</code>, and
                      optional signed webhook/S3 <code>POST /push</code>.
                    </div>
                    <div className="v2-tab-strip" role="tablist" aria-label="Warehouse snippet platforms" style={{ margin: 0 }}>
                      {(
                        [
                          { id: "snowflake", label: "Snowflake" },
                          { id: "bigquery", label: "BigQuery" },
                          { id: "databricks", label: "Databricks" },
                          { id: "pandas", label: "Python pandas" },
                        ] as const
                      ).map((tool) => (
                        <button
                          key={tool.id}
                          type="button"
                          role="tab"
                          aria-selected={warehouseTool === tool.id}
                          className={`v2-tab-pill ${warehouseTool === tool.id ? "active" : ""}`}
                          onClick={() => setWarehouseTool(tool.id)}
                        >
                          {tool.label}
                        </button>
                      ))}
                    </div>
                    <CodeCard
                      title={warehouseSnippets[warehouseTool].title}
                      badge={warehouseSnippets[warehouseTool].badge}
                      code={warehouseSnippets[warehouseTool].code}
                      copyLabel={`${warehouseTool} warehouse snippet`}
                      onCopy={handleCopy}
                    />
                  </div>
                )}

                {workbenchTab === "compute" && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                    <CodeCard title="Aggregate Compute-to-Data Job" badge="0 Raw Rows" code={computeSnippet} copyLabel="C2D Snippet" onCopy={handleCopy} />
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                      <button type="button" className="v2-btn v2-btn-gold v2-btn-sm" onClick={() => setActiveSection("algorithms")}>Browse Analytics Algorithms →</button>
                      <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={onOpenCleanRooms}>Enterprise Clean Rooms</button>
                      <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={onOpenPrivateUnions}>Private Unions</button>
                    </div>
                  </div>
                )}

                {workbenchTab === "chat" && <DataUnionChatHub nodeUrl={baseUrl} initialUnionId={selectedUnion.id} compact copyText={copyText} />}
              </div>
            </div>

            <div className="v2-container" style={{ marginTop: 22 }}>
              <div className="v2-card" style={{ padding: 22, border: "1px solid rgba(15, 54, 77, 0.2)", background: "#ffffff" }}>
                <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "flex-start", gap: 14, marginBottom: 14 }}>
                  <div>
                    <h3 style={{ margin: "0 0 6px", color: "var(--v2-navy)", fontSize: "1.2rem" }}>
                      Pilot Attribution &amp; Proof-of-ROI
                    </h3>
                    <p style={{ margin: 0, color: "var(--v2-slate)", fontSize: "0.86rem", maxWidth: 740, lineHeight: 1.5 }}>
                      Live measured network telemetry from <code>GET /v1/pilots/attribution</code>. We
                      report only verified node measurements and <code>k &gt;= 20</code> pilot rows —
                      never fabricated CTR, CVR, or CPA projections.
                    </p>
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                    <a
                      href={`/checkout?union=${encodeURIComponent(selectedUnion.id)}&tier=30d`}
                      className="v2-btn v2-btn-gold v2-btn-sm"
                      onClick={(e) => {
                        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                        e.preventDefault();
                        goToCheckout(selectedUnion.id, "30d");
                      }}
                    >
                      Request a 30-Day Pilot →
                    </a>
                    <a
                      href="https://github.com/COMMENTZRUS/fair-trade-data-protocol/issues/new?title=FTDP%2030-Day%20Enterprise%20Pilot%20Request"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="v2-btn v2-btn-outline v2-btn-sm"
                    >
                      Pilot Inquiry ↗
                    </a>
                  </div>
                </div>

                <div className="v2-grid-3" style={{ gap: 10, marginBottom: 16 }}>
                  {[
                    {
                      label: "Freshness Lag",
                      value: pilotAttribution ? formatLag(pilotAttribution.telemetry.freshnessLagSec) : "—",
                      hint: "Seconds since latest signal",
                    },
                    {
                      label: "Total Signals",
                      value: pilotAttribution ? pilotAttribution.telemetry.totalSignals.toLocaleString() : "—",
                      hint: "Consented zero-PII events",
                    },
                    {
                      label: "Active Contributors",
                      value: pilotAttribution ? pilotAttribution.telemetry.activeContributors.toLocaleString() : "—",
                      hint: "Deployments & publisher seats",
                    },
                    {
                      label: "k-Cleared Unions",
                      value: pilotAttribution
                        ? pilotAttribution.telemetry.totalUnionsEvaluated !== undefined
                          ? `${pilotAttribution.telemetry.kClearedUnions} / ${pilotAttribution.telemetry.totalUnionsEvaluated}`
                          : String(pilotAttribution.telemetry.kClearedUnions)
                        : "—",
                      hint: `Meets k >= ${pilotAttribution?.kThreshold ?? 20} distinct actors`,
                    },
                    {
                      label: "PII Rejections",
                      value: pilotAttribution ? pilotAttribution.telemetry.piiRejections.toLocaleString() : "—",
                      hint: "Blocked fail-closed at ingest",
                    },
                    {
                      label: "Bot / Rate-Limit Rejections",
                      value: pilotAttribution ? pilotAttribution.telemetry.botOrRateLimitRejections.toLocaleString() : "—",
                      hint: "Anti-Sybil & throttle guards",
                    },
                  ].map((stat) => (
                    <div
                      key={stat.label}
                      style={{
                        padding: "12px 14px",
                        borderRadius: 10,
                        background: "var(--v2-sand)",
                        border: "1px solid var(--v2-border)",
                      }}
                    >
                      <div style={{ fontSize: "0.7rem", fontFamily: "var(--v2-mono)", textTransform: "uppercase", color: "var(--v2-slate)" }}>
                        {stat.label}
                      </div>
                      <div style={{ fontSize: "1.35rem", fontWeight: 800, color: "var(--v2-navy)", marginTop: 2 }}>
                        {stat.value}
                      </div>
                      <div style={{ fontSize: "0.72rem", color: "var(--v2-slate)" }}>{stat.hint}</div>
                    </div>
                  ))}
                </div>

                {pilotAttribution && pilotAttribution.livePilotRows.length > 0 && pilotAttribution.dataStatus === "live_pilot_data" ? (
                  <div style={{ overflowX: "auto", border: "1px solid var(--v2-border)", borderRadius: 10 }}>
                    <table className="v2-table" style={{ margin: 0 }}>
                      <thead>
                        <tr>
                          <th>Campaign</th>
                          <th>Union</th>
                          <th>Cohort Size</th>
                          <th>CTR Δ</th>
                          <th>CVR Δ</th>
                          <th>CPA Δ</th>
                        </tr>
                      </thead>
                      <tbody>
                        {pilotAttribution.livePilotRows.map((row, idx) => (
                          <tr key={`${row.unionId}-${idx}`}>
                            <td><strong>{row.campaignLabel}</strong></td>
                            <td className="mono" style={{ fontSize: "0.76rem" }}>{row.unionId}</td>
                            <td>{row.cohortSize !== null ? row.cohortSize.toLocaleString() : "—"}</td>
                            <td>{row.lift?.ctrDeltaPct !== null && row.lift?.ctrDeltaPct !== undefined ? `${row.lift.ctrDeltaPct}%` : "—"}</td>
                            <td>{row.lift?.cvrDeltaPct !== null && row.lift?.cvrDeltaPct !== undefined ? `${row.lift.cvrDeltaPct}%` : "—"}</td>
                            <td>{row.lift?.cpaDeltaPct !== null && row.lift?.cpaDeltaPct !== undefined ? `${row.lift.cpaDeltaPct}%` : "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div
                    style={{
                      padding: "14px 16px",
                      borderRadius: 10,
                      background: "#f8fafc",
                      border: "1px dashed #94a3b8",
                      color: "var(--v2-navy)",
                      fontSize: "0.86rem",
                      lineHeight: 1.5,
                    }}
                  >
                    <strong>Awaiting First Live Pilot Observations</strong> —{" "}
                    <span style={{ color: "var(--v2-slate)" }}>
                      {pilotAttrLoaded
                        ? "Live CTR, CVR, and CPA comparison rows will appear here automatically once operator-verified k >= 20 pilot observations are recorded. No synthetic benchmarks are shown."
                        : "Checking live pilot telemetry..."}
                    </span>
                  </div>
                )}
              </div>
            </div>

            <div className="v2-container" style={{ marginTop: 22 }}>
              <div className="v2-card" style={{ padding: 20, border: "1px solid rgba(13, 148, 136, 0.28)", background: "linear-gradient(135deg, #f0fdfa 0%, #ffffff 100%)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 14, flexWrap: "wrap", marginBottom: 14 }}>
                  <div>
                    <span className="v2-pill aqua" style={{ marginBottom: 6 }}>NEW IN v3.13.0 · ZERO COOKIES / ZERO IP</span>
                    <h3 style={{ margin: "4px 0 4px", color: "var(--v2-navy)", fontSize: "1.15rem" }}>
                      Privacy-Preserving Retargeting, Attention Tiers &amp; Regional Cohorts
                    </h3>
                    <p style={{ margin: 0, color: "var(--v2-slate)", fontSize: "0.86rem", maxWidth: 760 }}>
                      Query any Data Union with <code>?region=US-ET</code> (or <code>US</code>, <code>CA-ON</code>, <code>GB</code>).
                      Subregions under <code>k = 20</code> automatically roll up to their parent country (then <code>GLOBAL</code>), while
                      Quiet OfferBox matches signed deals, blind suppressions, and region cohorts 100% locally.
                    </p>
                  </div>
                  <button type="button" className="v2-btn v2-btn-primary v2-btn-sm" onClick={onOpenDevelopers}>
                    Retargeting API Docs →
                  </button>
                </div>
                <div className="v2-grid-3" style={{ gap: 10 }}>
                  {[
                    { title: "Lookalikes & Warm Pools", desc: "POST /v1/retargeting/lookalikes & /abandonments surface DP-noised k ≥ 20 cohorts with zero emails or SKUs." },
                    { title: "Blind Suppression & Caps", desc: "Unlinkable HMAC nullifiers cap frequency weekly, and /suppressions stops ads after conversion (“Already bought”)." },
                    { title: "Context-Slot & Attention", desc: "window.FTDP.getContextSlot() prices cookie-free slots with deep (1.85×), engaged (1.35×), casual (1.0×), and bot-discounted (0.5×) multipliers." },
                  ].map((item) => (
                    <div key={item.title} style={{ padding: 12, borderRadius: 10, background: "#ffffff", border: "1px solid var(--v2-border)" }}>
                      <strong style={{ display: "block", fontSize: "0.86rem", color: "var(--v2-navy)", marginBottom: 4 }}>{item.title}</strong>
                      <span style={{ fontSize: "0.78rem", color: "var(--v2-slate)", lineHeight: 1.45 }}>{item.desc}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </section>
        </>
      )}

      {/* ==================== SECTION 2: USDC SUBSCRIPTION PASSES ==================== */}
      {activeSection === "passes" && (
        <section className="v2-band v2-band-cream">
          <div className="v2-container" style={{ display: "flex", flexDirection: "column", gap: 20 }}>
            <div>
              <h2 className="v2-section-h2" style={{ marginBottom: 6 }}>1-Click USDC Passes (24h, 30d &amp; Annual)</h2>
              <p style={{ color: "var(--v2-slate)", maxWidth: 740, margin: 0 }}>
                Skip monthly contract back-and-forth with simple prepaid passes paid in US Dollars (USDC) — no special tokens
                or staking. Pull fresh anonymous trends on demand or stream snapshots automatically (canonical mint{" "}
                <code>{truncateAddress(SOLANA_MAINNET_USDC_MINT, 6, 4)}</code> · header <code>x-ftdp-subscription-pass</code> ·{" "}
                <code>?format=sse</code>).
              </p>
            </div>

            <div className="v2-grid-2" style={{ gap: 16 }}>
              {unions.map((u) => {
                const plans = u.subscriptionPlans || defaultPlans(u.pricePerQueryUsdc);
                return (
                  <div key={u.id} className="v2-card" style={{ padding: 20 }}>
                    <h3 style={{ margin: "0 0 4px", color: "var(--v2-navy)", fontSize: "1.1rem" }}>{u.name}</h3>
                    <div style={{ fontSize: "0.75rem", fontFamily: "var(--v2-mono)", color: "var(--v2-slate)", marginBottom: 12 }}>{u.id}</div>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8 }}>
                      {plans.map((p) => {
                        const savingsHint = p.tier === "24h" ? "Save 20% vs PAYG" : p.tier === "30d" ? "Save 40% vs PAYG" : "2 mos free · ~64% off";
                        return (
                          <div key={p.tier} style={{ padding: 10, borderRadius: 9, background: "var(--v2-sand)", border: "1px solid var(--v2-border)", display: "flex", flexDirection: "column", gap: 6 }}>
                            <span style={{ fontSize: "0.68rem", fontWeight: 700, color: "#156d65", textTransform: "uppercase" }}>{p.tier}</span>
                            <strong style={{ fontSize: "1.05rem", color: "var(--v2-navy)" }}>{formatWholeOrCents(p.priceUsdc)}</strong>
                            <span style={{ fontSize: "0.68rem", color: "var(--v2-slate)" }}>{p.queryQuota.toLocaleString()} queries</span>
                            <span style={{ fontSize: "0.64rem", color: "#156d65", fontWeight: 600 }}>{savingsHint}</span>
                            <button type="button" className="v2-btn v2-btn-primary v2-btn-sm" style={{ padding: "4px 6px", fontSize: "0.7rem", marginTop: "auto" }} disabled={passBusy} onClick={() => goToCheckout(u.id, p.tier)}>
                              Checkout →
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>

            {passInvoice && (
              <CodeCard title="Generated 1-Click USDC Pass Invoice" badge="HTTP 402" code={JSON.stringify(passInvoice, null, 2)} copyLabel="Pass Invoice JSON" onCopy={handleCopy} />
            )}

            <div className="v2-card" style={{ padding: 20 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, marginBottom: 10 }}>
                <h3 style={{ margin: 0, color: "var(--v2-navy)", fontSize: "1.08rem" }}>My Active Subscription Passes</h3>
                {!isSignedIn && <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={onSignIn}>Sign In to View Passes</button>}
              </div>
              {myPasses.length === 0 ? (
                <p style={{ fontSize: "0.86rem", color: "var(--v2-slate)", margin: 0 }}>No minted passes yet for this account. Select any tier above to generate a live Solana USDC invoice.</p>
              ) : (
                <div style={{ overflowX: "auto" }}>
                  <table className="v2-table" style={{ margin: 0 }}>
                    <thead><tr><th>Pass ID</th><th>Union</th><th>Tier</th><th>Quota Remaining</th><th>Status</th><th /></tr></thead>
                    <tbody>
                      {myPasses.map((p) => (
                        <tr key={p.passId}>
                          <td className="mono">{p.passId}</td>
                          <td className="mono" style={{ fontSize: "0.76rem" }}>{p.unionId}</td>
                          <td>{p.tier.toUpperCase()}</td>
                          <td>{p.remainingQueries.toLocaleString()} / {p.queryQuota.toLocaleString()}</td>
                          <td><span className={`v2-pill ${p.status === "active" ? "live" : ""}`}>{p.status}</span></td>
                          <td>{p.status === "active" && <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={() => void revokePass(p.passId)}>Revoke</button>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* ==================== SECTION 3: COMPUTE-TO-DATA ALGORITHMS ==================== */}
      {activeSection === "algorithms" && (
        <section className="v2-band v2-band-cream">
          <div className="v2-container" style={{ display: "flex", flexDirection: "column", gap: 20 }}>
            <div>
              <h2 className="v2-section-h2" style={{ marginBottom: 6 }}>Compute-to-Data Algorithms</h2>
              <p style={{ color: "var(--v2-slate)", maxWidth: 760, margin: 0 }}>
                Instead of downloading raw data, bring verified analytics programs directly to the data. Every run stays
                strictly anonymous (10+ person groups) and automatically splits each US Dollar payment:{" "}
                <strong>85% to participating websites, 11.5% to the algorithm creator, and 3.5% to the Fair Trade Data Foundation</strong>.
              </p>
            </div>

            <div className="v2-grid-3" style={{ gap: 16 }}>
              {algorithms.map((alg) => (
                <div key={alg.id} className="v2-card" style={{ padding: 20, display: "flex", flexDirection: "column", gap: 10 }}>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                    <span className="v2-pill aqua">{alg.runtime.toUpperCase()}</span>
                    <span className="v2-pill live">k&gt;={alg.minKFloor}</span>
                    {alg.curated && <span className="v2-pill gold">Curated MIT</span>}
                  </div>
                  <h3 style={{ margin: 0, color: "var(--v2-navy)", fontSize: "1.06rem" }}>{alg.name}</h3>
                  <p style={{ margin: 0, fontSize: "0.85rem", color: "var(--v2-slate)", lineHeight: 1.5 }}>{alg.description}</p>
                  <code style={{ fontSize: "0.7rem", background: "var(--v2-sand)", padding: "3px 6px", borderRadius: 6, color: "var(--v2-slate)" }}>
                    sha256: {truncateAddress(alg.artifactSha256, 12, 8)}
                  </code>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.84rem", fontWeight: 700, color: "var(--v2-navy)" }}>
                    <span>{alg.pricePerRunUsdc === 0 ? "FREE ($0.00)" : `${formatUsdc(alg.pricePerRunUsdc)} USDC / run`}</span>
                    <span style={{ color: "var(--v2-slate)", fontWeight: 500 }}>{alg.runCount} runs</span>
                  </div>
                  <button type="button" className="v2-btn v2-btn-primary v2-btn-sm" style={{ marginTop: "auto" }} disabled={algBusyId === alg.id} onClick={() => void runAlgorithmDryRun(alg.id)}>
                    {algBusyId === alg.id ? "Running..." : `Run Free Dry-Run on ${selectedUnion.name.split(" ")[0]} →`}
                  </button>
                </div>
              ))}
            </div>

            {algRunOutput && (
              <CodeCard title="Compute-to-Data Execution Output (Dry-Run · 0 Raw Rows)" badge="piiFields: 0" code={JSON.stringify(algRunOutput, null, 2)} copyLabel="C2D Run Output" onCopy={handleCopy} />
            )}

            {/* Interactive Zero-PII Sentiment Lab */}
            <div className="v2-card" style={{ padding: 22, display: "flex", flexDirection: "column", gap: 14 }}>
              <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "flex-start", gap: 10 }}>
                <div>
                  <h3 style={{ margin: "0 0 4px", color: "var(--v2-navy)", fontSize: "1.12rem" }}>
                    Live Zero-PII Sentiment Lab
                  </h3>
                  <p style={{ margin: 0, fontSize: "0.86rem", color: "var(--v2-slate)", maxWidth: 720, lineHeight: 1.55 }}>
                    Paste sample comments, reviews, or survey lines (one per line) to test{" "}
                    <code>POST /v1/sentiment/analyze</code>. Scoring runs ephemerally — emails, phone numbers, and raw text are{" "}
                    <strong>never stored or echoed back</strong>. On live Data Unions, run{" "}
                    <code>alg_ftdp_sentiment_pulse_v1</code> for user-level differentially private rollups (<code>k&gt;=20</code>).
                  </p>
                </div>
                <span className="v2-pill live">piiFields: 0 · Ephemeral</span>
              </div>

              <textarea
                aria-label="Sample comments or reviews for zero-PII sentiment analysis"
                rows={4}
                value={sentimentInput}
                onChange={(e) => setSentimentInput(e.target.value)}
                style={{
                  width: "100%",
                  padding: "10px 12px",
                  borderRadius: 10,
                  border: "1px solid var(--v2-border-strong)",
                  fontFamily: "var(--ftd-font-body)",
                  fontSize: "0.88rem",
                  lineHeight: 1.5,
                  resize: "vertical",
                }}
              />
              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
                <button
                  type="button"
                  className="v2-btn v2-btn-primary v2-btn-sm"
                  disabled={sentimentBusy}
                  onClick={() => void runLiveSentimentLab()}
                >
                  {sentimentBusy ? "Analyzing..." : "Analyze Sentiment (Zero-PII) →"}
                </button>
                <span style={{ fontSize: "0.78rem", color: "var(--v2-slate)" }}>
                  Detects polarity, negation, intensifiers, emojis, 8 aspects &amp; 6 emotions
                </span>
              </div>

              {sentimentError && (
                <div style={{ color: "#991b1b", fontSize: "0.84rem", fontWeight: 600 }}>{sentimentError}</div>
              )}

              {sentimentResult && (
                <div style={{ display: "flex", flexDirection: "column", gap: 14, borderTop: "1px solid var(--v2-border)", paddingTop: 14 }}>
                  <div className="v2-grid-4" style={{ gap: 10 }}>
                    <div style={{ background: "var(--v2-sand)", borderRadius: 10, padding: "10px 12px" }}>
                      <div style={{ fontSize: "0.72rem", fontWeight: 700, color: "var(--v2-slate)", textTransform: "uppercase" }}>Net Sentiment</div>
                      <div style={{ fontSize: "1.25rem", fontWeight: 800, color: sentimentResult.netSentimentScore >= 0 ? "#065f46" : "#991b1b" }}>
                        {sentimentResult.netSentimentScore >= 0 ? "+" : ""}{sentimentResult.netSentimentScore}
                      </div>
                    </div>
                    <div style={{ background: "#ecfdf5", borderRadius: 10, padding: "10px 12px" }}>
                      <div style={{ fontSize: "0.72rem", fontWeight: 700, color: "#065f46", textTransform: "uppercase" }}>Positive</div>
                      <div style={{ fontSize: "1.25rem", fontWeight: 800, color: "#065f46" }}>
                        {sentimentResult.polaritySharesPct.positive}% <span style={{ fontSize: "0.78rem", fontWeight: 600 }}>({sentimentResult.polarityCounts.positive})</span>
                      </div>
                    </div>
                    <div style={{ background: "#f1f5f9", borderRadius: 10, padding: "10px 12px" }}>
                      <div style={{ fontSize: "0.72rem", fontWeight: 700, color: "#334155", textTransform: "uppercase" }}>Neutral</div>
                      <div style={{ fontSize: "1.25rem", fontWeight: 800, color: "#334155" }}>
                        {sentimentResult.polaritySharesPct.neutral}% <span style={{ fontSize: "0.78rem", fontWeight: 600 }}>({sentimentResult.polarityCounts.neutral})</span>
                      </div>
                    </div>
                    <div style={{ background: "#fef2f2", borderRadius: 10, padding: "10px 12px" }}>
                      <div style={{ fontSize: "0.72rem", fontWeight: 700, color: "#991b1b", textTransform: "uppercase" }}>Negative</div>
                      <div style={{ fontSize: "1.25rem", fontWeight: 800, color: "#991b1b" }}>
                        {sentimentResult.polaritySharesPct.negative}% <span style={{ fontSize: "0.78rem", fontWeight: 600 }}>({sentimentResult.polarityCounts.negative})</span>
                      </div>
                    </div>
                  </div>

                  <div style={{ height: 10, borderRadius: 999, overflow: "hidden", display: "flex", background: "#e2e8f0" }} aria-hidden="true">
                    <div style={{ width: `${sentimentResult.polaritySharesPct.positive}%`, background: "#10b981" }} />
                    <div style={{ width: `${sentimentResult.polaritySharesPct.neutral}%`, background: "#94a3b8" }} />
                    <div style={{ width: `${sentimentResult.polaritySharesPct.negative}%`, background: "#ef4444" }} />
                  </div>

                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                    {Object.entries(sentimentResult.aspectBreakdown).map(([asp, stats]) => (
                      <span key={asp} className="v2-pill aqua">
                        {asp}: {stats.meanScore >= 0 ? "+" : ""}{stats.meanScore} ({stats.total})
                      </span>
                    ))}
                    {Object.entries(sentimentResult.emotionCounts).map(([em, count]) => (
                      <span key={em} className="v2-pill gold">
                        {em}: {count}
                      </span>
                    ))}
                    {sentimentResult.items.some((it) => it.piiDetectedAndDiscarded) && (
                      <span className="v2-pill live">
                        PII hints detected &amp; discarded (0 returned)
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>

            <form className="v2-card" style={{ padding: 22 }} onSubmit={(e) => void handlePublishAlgorithm(e)}>
              <h3 style={{ margin: "0 0 12px", color: "var(--v2-navy)" }}>Publish Your Pinned-SHA-256 Algorithm (Earn 11.5% USDC Per Run)</h3>
              <div className="v2-grid-2" style={{ gap: 12, marginBottom: 12 }}>
                <input required placeholder="Algorithm Name" value={newAlgName} onChange={(e) => setNewAlgName(e.target.value)} style={{ padding: "9px 12px", borderRadius: 8, border: "1px solid var(--v2-border)" }} />
                <select value={newAlgRuntime} onChange={(e) => setNewAlgRuntime(e.target.value as "wasm" | "docker")} style={{ padding: "9px 12px", borderRadius: 8, border: "1px solid var(--v2-border)" }}>
                  <option value="wasm">WebAssembly (wasm)</option>
                  <option value="docker">Container (docker / OCI)</option>
                </select>
                <input required placeholder="Artifact URI (oci://, https://, ipfs://, ar://)" value={newAlgUri} onChange={(e) => setNewAlgUri(e.target.value)} style={{ padding: "9px 12px", borderRadius: 8, border: "1px solid var(--v2-border)" }} />
                <input required placeholder="Pinned SHA-256 (0x + 64 hex chars)" value={newAlgSha} onChange={(e) => setNewAlgSha(e.target.value)} style={{ padding: "9px 12px", borderRadius: 8, border: "1px solid var(--v2-border)" }} />
                <input required placeholder="Price per run (USDC, e.g. 2.50)" value={newAlgPrice} onChange={(e) => setNewAlgPrice(e.target.value)} style={{ padding: "9px 12px", borderRadius: 8, border: "1px solid var(--v2-border)" }} />
                <input required placeholder="Payout Wallet (Solana base58 or ETH 0x)" value={newAlgWallet} onChange={(e) => setNewAlgWallet(e.target.value)} style={{ padding: "9px 12px", borderRadius: 8, border: "1px solid var(--v2-border)" }} />
              </div>
              <input required placeholder="Short description (zero raw PII)" value={newAlgDesc} onChange={(e) => setNewAlgDesc(e.target.value)} style={{ width: "100%", padding: "9px 12px", borderRadius: 8, border: "1px solid var(--v2-border)", marginBottom: 12 }} />
              <button type="submit" className="v2-btn v2-btn-primary v2-btn-sm" disabled={algBusyId === "publish"}>
                {isSignedIn ? (algBusyId === "publish" ? "Publishing..." : "Publish Algorithm →") : "Sign In to Publish"}
              </button>
            </form>
          </div>
        </section>
      )}

      {/* ==================== SECTION 4: ESCROWED DATA BOUNTIES ==================== */}
      {activeSection === "bounties" && (
        <section className="v2-band v2-band-cream">
          <div className="v2-container" style={{ display: "flex", flexDirection: "column", gap: 20 }}>
            <div>
              <h2 className="v2-section-h2" style={{ marginBottom: 6 }}>Public Data Bounties Board</h2>
              <p style={{ color: "var(--v2-slate)", maxWidth: 740, margin: 0 }}>
                Brands and AI teams can post upfront US Dollar bounties for specific anonymous topic trends — giving
                websites a clear, guaranteed reason to join and contribute safe signals.
              </p>
            </div>

            {bounties.length === 0 ? (
              <div className="v2-card" style={{ padding: 24, color: "var(--v2-slate)" }}>
                No public bounties posted yet. Post the first USDC demand signal below!
              </div>
            ) : (
              <div className="v2-grid-2" style={{ gap: 16 }}>
                {bounties.map((b) => (
                  <div key={b.id} className="v2-card" style={{ padding: 20 }}>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
                      <span className="v2-pill gold">{formatWholeOrCents(b.budgetUsdc)} USDC</span>
                      <span className={`v2-pill ${b.status === "open" ? "live" : ""}`}>{b.status}</span>
                      <span className="v2-pill aqua">escrow: {b.escrowStatus}</span>
                    </div>
                    <h3 style={{ margin: "0 0 6px", color: "var(--v2-navy)", fontSize: "1.06rem" }}>{b.title}</h3>
                    <p style={{ margin: "0 0 8px", fontSize: "0.85rem", color: "var(--v2-slate)" }}>{b.description}</p>
                    <div style={{ fontSize: "0.75rem", fontFamily: "var(--v2-mono)", color: "var(--v2-slate)" }}>
                      topic: {b.topic} · min sites: {b.minContributorSites} · claims: {b.claimsCount}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <form className="v2-card" style={{ padding: 22 }} onSubmit={(e) => void handlePostBounty(e)}>
              <h3 style={{ margin: "0 0 12px", color: "var(--v2-navy)" }}>Post a USDC Data Bounty (Generates Solana Escrow Invoice)</h3>
              <div className="v2-grid-3" style={{ gap: 12, marginBottom: 12 }}>
                <input required placeholder="Bounty Title" value={bountyTitle} onChange={(e) => setBountyTitle(e.target.value)} style={{ padding: "9px 12px", borderRadius: 8, border: "1px solid var(--v2-border)" }} />
                <input required placeholder="Topic Slug (e.g. home-solar)" value={bountyTopic} onChange={(e) => setBountyTopic(e.target.value)} style={{ padding: "9px 12px", borderRadius: 8, border: "1px solid var(--v2-border)" }} />
                <input required placeholder="Budget (USDC)" value={bountyBudget} onChange={(e) => setBountyBudget(e.target.value)} style={{ padding: "9px 12px", borderRadius: 8, border: "1px solid var(--v2-border)" }} />
              </div>
              <input required placeholder="Describe the zero-PII cohort you want sites to contribute" value={bountyDesc} onChange={(e) => setBountyDesc(e.target.value)} style={{ width: "100%", padding: "9px 12px", borderRadius: 8, border: "1px solid var(--v2-border)", marginBottom: 12 }} />
              <button type="submit" className="v2-btn v2-btn-gold v2-btn-sm" disabled={bountyBusy}>
                {isSignedIn ? (bountyBusy ? "Posting..." : "Post Data Bounty & Get Escrow Invoice →") : "Sign In to Post Bounty"}
              </button>
            </form>

            {bountyEscrowResult && (
              <CodeCard title="Created Data Bounty & x402 Escrow Challenge" badge="ftdp:bounty:" code={JSON.stringify(bountyEscrowResult, null, 2)} copyLabel="Bounty Escrow JSON" onCopy={handleCopy} />
            )}
          </div>
        </section>
      )}

      {/* ==================== SECTION 5: PUBLIC GOODS & EU AI ACT LINEAGE ==================== */}
      {activeSection === "public-goods" && (
        <section className="v2-band v2-band-cream">
          <div className="v2-container" style={{ display: "flex", flexDirection: "column", gap: 20 }}>
            <div>
              <h2 className="v2-section-h2" style={{ marginBottom: 6 }}>Free Public-Goods Data &amp; AI Training Lineage</h2>
              <p style={{ color: "var(--v2-slate)", maxWidth: 780, margin: 0 }}>
                Researchers and public-interest teams can query free (<code>$0.00</code>) anonymous datasets anytime
                (grouped at 10+ records). AI builders can also create a tamper-proof training receipt linking their model
                directly to verified consented data for EU AI Act and copyright audits.
              </p>
            </div>

            <div className="v2-grid-2" style={{ gap: 16 }}>
              {publicGoods.map((pg) => (
                <div key={pg.id} className="v2-card" style={{ padding: 20, display: "flex", flexDirection: "column", gap: 8 }}>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    <span className="v2-pill live">FREE ($0.00)</span>
                    <span className="v2-pill aqua">{pg.licenseSpdx}</span>
                    <span className="v2-pill">0 Raw PII</span>
                  </div>
                  <h3 style={{ margin: 0, color: "var(--v2-navy)", fontSize: "1.08rem" }}>{pg.name}</h3>
                  <p style={{ margin: 0, fontSize: "0.85rem", color: "var(--v2-slate)" }}>{pg.description}</p>
                  <button type="button" className="v2-btn v2-btn-primary v2-btn-sm" style={{ marginTop: "auto", width: "fit-content" }} onClick={() => void queryPublicGood(pg.id)}>
                    Query Free Public-Goods Dataset →
                  </button>
                </div>
              ))}
            </div>

            {pgResult && (
              <CodeCard title="Free Public-Goods Query Result + FTDP_CONSENT_V1 Receipt" badge="$0.00" code={JSON.stringify(pgResult, null, 2)} copyLabel="Public-Goods Result" onCopy={handleCopy} />
            )}

            <div className="v2-grid-2" style={{ gap: 18 }}>
              <form className="v2-card" style={{ padding: 20 }} onSubmit={(e) => void handleCreateLineage(e)}>
                <h3 style={{ margin: "0 0 12px", color: "var(--v2-navy)" }}>Sign EU AI Act Art. 53 Lineage Manifest</h3>
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <input required placeholder="Model Name (e.g. Acme-RAG-7B)" value={linModelName} onChange={(e) => setLinModelName(e.target.value)} style={{ padding: "9px 12px", borderRadius: 8, border: "1px solid var(--v2-border)" }} />
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                    <input required placeholder="Version (1.0.0)" value={linModelVersion} onChange={(e) => setLinModelVersion(e.target.value)} style={{ padding: "9px 12px", borderRadius: 8, border: "1px solid var(--v2-border)" }} />
                    <select value={linPurpose} onChange={(e) => setLinPurpose(e.target.value as typeof linPurpose)} style={{ padding: "9px 12px", borderRadius: 8, border: "1px solid var(--v2-border)" }}>
                      <option value="rag_grounding">RAG Grounding</option>
                      <option value="fine_tuning">Fine-Tuning</option>
                      <option value="pretraining">Pretraining</option>
                      <option value="rlhf_evaluation">RLHF Evaluation</option>
                    </select>
                  </div>
                  <input required placeholder="Organization Name" value={linOrgName} onChange={(e) => setLinOrgName(e.target.value)} style={{ padding: "9px 12px", borderRadius: 8, border: "1px solid var(--v2-border)" }} />
                  <input required placeholder="Model Weights SHA-256 (0x + 64 hex)" value={linModelSha} onChange={(e) => setLinModelSha(e.target.value)} style={{ padding: "9px 12px", borderRadius: 8, border: "1px solid var(--v2-border)" }} />
                  <button type="submit" className="v2-btn v2-btn-primary v2-btn-sm" disabled={linBusy}>
                    {isSignedIn ? (linBusy ? "Proving..." : "Sign & Generate 196B Groth16 Manifest →") : "Sign In to Sign Manifest"}
                  </button>
                </div>
              </form>

              <div className="v2-card" style={{ padding: 20, display: "flex", flexDirection: "column", gap: 10 }}>
                <h3 style={{ margin: 0, color: "var(--v2-navy)" }}>Public Regulator Lineage Verifier (No Login)</h3>
                <div style={{ display: "flex", gap: 8 }}>
                  <input placeholder="Manifest ID (lin_...)" value={verifyManifestId} onChange={(e) => setVerifyManifestId(e.target.value)} style={{ flex: 1, padding: "9px 12px", borderRadius: 8, border: "1px solid var(--v2-border)" }} />
                  <button type="button" className="v2-btn v2-btn-gold v2-btn-sm" onClick={() => void handleVerifyLineage()}>Verify</button>
                </div>
                {manifests.length > 0 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 170, overflowY: "auto" }}>
                    {manifests.slice(0, 6).map((m) => (
                      <div key={m.manifestId} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: "0.8rem", padding: "6px 10px", borderRadius: 8, background: "var(--v2-sand)" }}>
                        <span><strong>{m.modelName}</strong> v{m.modelVersion} ({m.manifestId})</span>
                        <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" style={{ padding: "2px 8px", fontSize: "0.7rem" }} onClick={() => { setVerifyManifestId(m.manifestId); void handleVerifyLineage(m.manifestId); }}>Check</button>
                      </div>
                    ))}
                  </div>
                )}
                {verifyResult && (
                  <CodeCard title="EU AI Act Lineage Verification Result" badge="BLS12-381 Groth16" code={JSON.stringify(verifyResult, null, 2)} copyLabel="Lineage Verification" onCopy={handleCopy} />
                )}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* ==================== BOTTOM CONTRIBUTE & COMPARISON STRIP ==================== */}
      <section className="v2-band v2-band-sand">
        <div className="v2-container">
          <div className="v2-grid-3" style={{ gap: 18, marginBottom: 18 }}>
            <div className="v2-card" style={{ padding: 22 }}>
              <span className="v2-pill live" style={{ marginBottom: 10 }}>For Websites &amp; Publishers</span>
              <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1.14rem", fontWeight: 700, color: "var(--v2-navy)", margin: "0 0 6px" }}>Pool Safe Trends &amp; Keep 96.5% in US Dollars</h3>
              <p style={{ fontSize: "0.88rem", color: "var(--v2-slate)", lineHeight: 1.5, marginBottom: 12 }}>
                Add one lightweight tag to your site. Every day at <strong>3:00 AM ET</strong>, shares update automatically
                to match your contribution — paid directly in digital US Dollars (USDC).
              </p>
              <button type="button" className="v2-btn v2-btn-primary v2-btn-sm" onClick={onOpenOnboard}>Connect Your Website →</button>
            </div>
            <div className="v2-card" style={{ padding: 22 }}>
              <span className="v2-pill gold" style={{ marginBottom: 10 }}>Compliance Suite SaaS · Free Tier</span>
              <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1.14rem", fontWeight: 700, color: "var(--v2-navy)", margin: "0 0 6px" }}>Auto-Compliant Contact Lists &amp; Audits</h3>
              <p style={{ fontSize: "0.88rem", color: "var(--v2-slate)", lineHeight: 1.5, marginBottom: 12 }}>
                Free up to <strong>10,000 consent records/year</strong> with HubSpot, Klaviyo, Mailchimp, Zapier &amp; live Deletion Certificates. Growth $99/mo · Enterprise $599/mo (15% off annual).
              </p>
              <button type="button" className="v2-btn v2-btn-gold v2-btn-sm" onClick={onOpenOnboard}>Free Compliance Suite →</button>
            </div>
            <div className="v2-card" style={{ padding: 22 }}>
              <span className="v2-pill aqua" style={{ marginBottom: 10 }}>For Everyday Internet Users</span>
              <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1.14rem", fontWeight: 700, color: "var(--v2-navy)", margin: "0 0 6px" }}>Own Your History With Living History App</h3>
              <p style={{ fontSize: "0.88rem", color: "var(--v2-slate)", lineHeight: 1.5, marginBottom: 12 }}>
                Free Chrome, Brave, and Firefox sidebar that organizes your browsing history into private AI-searchable
                memory and quietly double-checks privacy math on your own computer.
              </p>
              <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={onOpenLivingHistory}>Explore Living History App →</button>
            </div>
          </div>

          <div className="v2-grid-4">
            {[
              { title: "100% Digital US Dollars", sub: `No special tokens or staking required (${SOLANA_MAINNET_PROGRAMS.adminUnion.programId.slice(0, 6)}...${SOLANA_MAINNET_PROGRAMS.adminUnion.programId.slice(-4)}).` },
              { title: "AI-Agent Ready", sub: "Pay-per-query USDC billing plus 13 ready-made MCP tools." },
              { title: "Verifiable Receipts", sub: "Permanent zero-PII proof receipts & EU AI Act training lineage." },
              { title: "Bring-Your-Code Analytics", sub: "85% websites / 11.5% algorithm creator / 3.5% Foundation." },
            ].map((item) => (
              <div key={item.title} className="v2-card" style={{ padding: 14, background: "#ffffff" }}>
                <div style={{ fontWeight: 700, fontSize: "0.85rem", color: "var(--v2-navy)", marginBottom: 4 }}>✓ {item.title}</div>
                <div style={{ fontSize: "0.78rem", color: "var(--v2-slate)", lineHeight: 1.45 }}>{item.sub}</div>
              </div>
            ))}
          </div>

          <PixelImportCard
            nodeUrl={nodeUrl}
            allowCustomOriginJwt={allowCustomOriginJwt}
            isSignedIn={isSignedIn}
            authJwt={authJwt}
            onSignIn={onSignIn}
            copyText={copyText}
            notify={notify}
          />
        </div>
      </section>
    </main>
  );
}
