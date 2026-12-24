import React, { useCallback, useEffect, useMemo, useState } from "react";
import { cleanBaseUrl } from "../lib/api";
import {
  DEFAULT_NODE_URL,
  LIVE_ZK_VALIDIUM_PROOFS,
  SOLANA_MAINNET_PROGRAMS,
  SOLANA_MAINNET_USDC_MINT,
} from "../lib/constants";
import { truncateAddress } from "../lib/format";
import { fetchWithTimeout, isSafeArweaveUrl, isSafeSolscanUrl } from "../lib/safeUrls";
import { DataUnionChatHub } from "./DataUnionChatHub";

interface DataUnionsPageProps {
  nodeUrl?: string;
  isSignedIn: boolean;
  onSignIn: () => void;
  onOpenOnboard: () => void;
  onOpenDashboard: () => void;
  onOpenPrivateUnions: () => void;
  onOpenCleanRooms: () => void;
  onOpenLivingHistory: () => void;
  onOpenDevelopers: () => void;
  copyText?: (label: string, text: string) => void;
  notify?: (text: string, isError?: boolean) => void;
}

interface LiveUnionItem {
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
  name?: string;
  consentRoot?: string;
  schemaHash?: string;
  signalCount?: number;
  piiFields?: number;
  zkClaim?: {
    groth16Verified?: boolean;
    claimDigest?: string;
    proofByteLength?: number;
    proofHex?: string;
  } | null;
  arweaveTxId?: string | null;
  arweaveUrl?: string | null;
  solanaExplorerUrl?: string | null;
}

interface ZkSummaryResponse {
  proverMode?: string;
  srsMode?: string;
  proofModel?: string;
  revokedCount?: number;
  arweaveUrl?: string | null;
  solanaAnchor?: {
    latestEpochAnchor?: {
      explorerUrl?: string | null;
      arweaveUrl?: string | null;
    } | null;
  } | null;
  receipts?: ZkReceiptItem[];
}

interface DailyEpochScheduleResponse {
  schedule?: {
    timezone?: string;
    scheduleLabel?: string;
    nextRunIso?: string;
    lastRunIso?: string;
  };
  snapshots?: Array<{
    epochId?: string;
    timestamp?: number;
    createdAt?: number;
  }>;
}

interface ContextPackResponse {
  schemaVersion?: string;
  generatedAt?: string;
  piiFields?: number;
  union?: {
    id: string;
    name: string;
    category: string;
    description: string;
    pricePerQueryUsdc: number;
    minPriceUsdc?: number;
    maxPriceUsdc?: number;
    splitBps: { publishers: number; protocol: number };
    contributorCount: number;
    totalConsentedSignals: number;
    freshnessTimestamp: number;
    avgActiveReadSeconds: number;
    schemaHash: string;
    consentRoot: string;
    topCategories: Array<{ category: string; count: number; pct: number }>;
  };
  formats?: {
    markdown: string;
    compactJson: string;
    mcpConfig: string;
  };
}

interface X402InvoiceResponse {
  status: number;
  error?: string;
  message?: string;
  paymentRequirements?: {
    scheme?: string;
    network?: string;
    mint?: string;
    recipient?: string;
    amountUsdc?: number;
    amountBaseUnits?: string;
    nonce?: string;
    memo?: string;
    expiresAt?: string;
    revenueSplit?: { publishersPct: number; protocolPct: number };
    kyaDiscountPct?: number;
  };
  rawBody: Record<string, unknown>;
}

type WorkbenchTab = "live-sample" | "x402" | "subscribe" | "compute" | "chat";

const FALLBACK_UNIONS: LiveUnionItem[] = [
  {
    id: "ftdp-panorama-behavioral-ad-union",
    name: "Panorama Behavioral & Shopping Intent",
    category: "behavioral-ads",
    description:
      "Flagship zero-PII B2B Data Union pooling open-web shopping intent, product research, browsing cohorts, and CTR/engagement benchmarks settled 96.5% to verified websites in USDC.",
    pricePerQueryUsdc: 0.02,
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
      regionCohorts: "map<iso2, integer>",
      piiFields: "0 (enforced fail-closed)",
    },
  },
  {
    id: "du_ai_training_verified",
    name: "Verified AI Training & RAG",
    category: "ai-training-rag",
    description:
      "Ethically consented, zero-PII human reading-depth, scroll completion, topic taxonomy, and curated open-web signals licensed for LLM training, RLHF quality weighting, and real-time RAG grounding — backed by FTDP_CONSENT_V1 receipts.",
    pricePerQueryUsdc: 0.05,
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
    pricePerQueryUsdc: 0.01,
    splitBps: { publishers: 9650, protocol: 350 },
    zeroPiiGuaranteed: true,
    piiFields: 0,
    contributorCount: 0,
    schema: {
      topic: "string (normalized editorial category slug)",
      eventCount: "integer (consented aggregate count)",
      avgActiveReadSeconds: "number (tab-visible dwell time)",
      engagementBuckets: "map<string, integer>",
      regionCohorts: "map<iso2, integer> (locale-derived, zero IP)",
      piiFields: "0 (enforced fail-closed)",
    },
  },
  {
    id: "du_ugc_creator_trends",
    name: "Creator & Community Trends",
    category: "ugc-creator",
    description:
      "Aggregated video engagement, forum discussion velocity, category ratings, and portable non-PII creator/community momentum cohorts.",
    pricePerQueryUsdc: 0.015,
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
  "ai-training-rag": "AI Training & RAG",
  "crypto-news": "News & Crypto",
  "ugc-creator": "Creators & UGC",
};

function formatUsdc(val: number | undefined): string {
  if (typeof val !== "number" || !Number.isFinite(val)) return "$0.00";
  if (val > 0 && val < 0.01) return `$${val.toFixed(4)}`;
  return `$${val.toFixed(val < 1 ? 3 : 2)}`;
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
  isSignedIn,
  onSignIn,
  onOpenOnboard,
  onOpenDashboard,
  onOpenPrivateUnions,
  onOpenCleanRooms,
  onOpenLivingHistory,
  onOpenDevelopers,
  copyText,
  notify,
}: DataUnionsPageProps) {
  const baseUrl = cleanBaseUrl(nodeUrl || DEFAULT_NODE_URL);

  const [unions, setUnions] = useState<LiveUnionItem[]>(FALLBACK_UNIONS);
  const [liveSource, setLiveSource] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [lastSyncedAt, setLastSyncedAt] = useState<string>("");

  const [zkMap, setZkMap] = useState<Record<string, ZkReceiptItem>>({});
  const [globalArweaveUrl, setGlobalArweaveUrl] = useState<string>("");
  const [globalSolanaUrl, setGlobalSolanaUrl] = useState<string>("");
  const [zkMeta, setZkMeta] = useState<{ proofModel?: string; srsMode?: string; revokedCount?: number }>({});
  const [dailyScheduleLabel, setDailyScheduleLabel] = useState<string>("Daily 03:00 AM ET (RISC Zero)");
  const [nextRunIso, setNextRunIso] = useState<string>("");

  const [searchQuery, setSearchQuery] = useState<string>("");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [selectedUnionId, setSelectedUnionId] = useState<string>(FALLBACK_UNIONS[0].id);
  const [workbenchTab, setWorkbenchTab] = useState<WorkbenchTab>("live-sample");

  const [contextPack, setContextPack] = useState<ContextPackResponse | null>(null);
  const [loadingPack, setLoadingPack] = useState<boolean>(false);
  const [contextFormat, setContextFormat] = useState<"markdown" | "compactJson" | "mcpConfig">("markdown");

  const [invoiceTopic, setInvoiceTopic] = useState<string>("");
  const [testingInvoice, setTestingInvoice] = useState<boolean>(false);
  const [invoiceResult, setInvoiceResult] = useState<X402InvoiceResponse | null>(null);
  const [invoiceError, setInvoiceError] = useState<string>("");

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

  const loadLiveUnions = useCallback(async () => {
    setLoading(true);
    try {
      const [unionsRes, zkRes, dailyRes] = await Promise.allSettled([
        fetchWithTimeout(`${baseUrl}/v1/x402/unions`),
        fetchWithTimeout(`${baseUrl}/v1/zk/receipts`),
        fetchWithTimeout(`${baseUrl}/v1/epochs/daily?limit=1`),
      ]);

      if (unionsRes.status === "fulfilled" && unionsRes.value.ok) {
        const json = (await unionsRes.value.json()) as { unions?: LiveUnionItem[] };
        if (Array.isArray(json.unions) && json.unions.length > 0) {
          setUnions(json.unions);
          setLiveSource(true);
          setLastSyncedAt(new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
          setSelectedUnionId((prev) =>
            json.unions!.some((u) => u.id === prev) ? prev : json.unions![0].id
          );
        } else {
          setLiveSource(false);
        }
      } else {
        setLiveSource(false);
      }

      if (zkRes.status === "fulfilled" && zkRes.value.ok) {
        const zkJson = (await zkRes.value.json()) as ZkSummaryResponse;
        const map: Record<string, ZkReceiptItem> = {};
        if (Array.isArray(zkJson.receipts)) {
          for (const r of zkJson.receipts) {
            if (r?.unionId) map[r.unionId] = r;
          }
        }
        setZkMap(map);
        setZkMeta({
          proofModel: zkJson.proofModel,
          srsMode: zkJson.srsMode,
          revokedCount: typeof zkJson.revokedCount === "number" ? zkJson.revokedCount : undefined,
        });
        const arCandidate = zkJson.arweaveUrl || zkJson.solanaAnchor?.latestEpochAnchor?.arweaveUrl;
        const solCandidate = zkJson.solanaAnchor?.latestEpochAnchor?.explorerUrl;
        setGlobalArweaveUrl(isSafeArweaveUrl(arCandidate) ? arCandidate : "");
        setGlobalSolanaUrl(isSafeSolscanUrl(solCandidate) ? solCandidate : "");
      }

      if (dailyRes.status === "fulfilled" && dailyRes.value.ok) {
        const dailyJson = (await dailyRes.value.json()) as DailyEpochScheduleResponse;
        if (dailyJson.schedule?.scheduleLabel) {
          setDailyScheduleLabel(dailyJson.schedule.scheduleLabel);
        }
        if (dailyJson.schedule?.nextRunIso) {
          setNextRunIso(dailyJson.schedule.nextRunIso);
        }
      }
    } catch {
      setLiveSource(false);
    } finally {
      setLoading(false);
    }
  }, [baseUrl]);

  useEffect(() => {
    void loadLiveUnions();
  }, [loadLiveUnions]);

  const selectedUnion = useMemo(
    () => unions.find((u) => u.id === selectedUnionId) || unions[0] || FALLBACK_UNIONS[0],
    [unions, selectedUnionId]
  );

  const selectedZk = zkMap[selectedUnion.id] || null;

  useEffect(() => {
    let cancelled = false;
    setLoadingPack(true);
    setInvoiceResult(null);
    setInvoiceError("");
    (async () => {
      try {
        const res = await fetchWithTimeout(
          `${baseUrl}/v1/unions/${encodeURIComponent(selectedUnion.id)}/context-pack`
        );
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

  const categories = useMemo(() => {
    const set = new Set<string>(unions.map((u) => u.category));
    return ["all", ...Array.from(set)];
  }, [unions]);

  const filteredUnions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return unions.filter((u) => {
      if (categoryFilter !== "all" && u.category !== categoryFilter) return false;
      if (!q) return true;
      const schemaText = Object.entries(u.schema || {})
        .map(([k, v]) => `${k} ${v}`)
        .join(" ")
        .toLowerCase();
      return (
        u.name.toLowerCase().includes(q) ||
        u.id.toLowerCase().includes(q) ||
        u.category.toLowerCase().includes(q) ||
        u.description.toLowerCase().includes(q) ||
        schemaText.includes(q)
      );
    });
  }, [unions, searchQuery, categoryFilter]);

  const totalContributors = useMemo(
    () => unions.reduce((acc, u) => acc + (u.contributorCount || 0), 0),
    [unions]
  );

  const totalSignals = useMemo(
    () =>
      unions.reduce((acc, u) => {
        const zkCount = zkMap[u.id]?.signalCount;
        const statCount = u.stats?.signalCount || 0;
        return acc + Math.max(zkCount || 0, statCount);
      }, 0),
    [unions, zkMap]
  );

  const verifiedProofCount = useMemo(
    () =>
      unions.filter((u) => Boolean(zkMap[u.id]?.zkClaim?.groth16Verified || zkMap[u.id]?.consentRoot)).length,
    [unions, zkMap]
  );

  const verifiedArweaveHref = globalArweaveUrl || LIVE_ZK_VALIDIUM_PROOFS.arweaveReceiptUrl;
  const verifiedSolanaHref = globalSolanaUrl || LIVE_ZK_VALIDIUM_PROOFS.solanaDualAnchorUrl;
  const hasLiveProofLinks = Boolean(globalArweaveUrl || globalSolanaUrl);

  function selectAndScroll(unionId: string, tab: WorkbenchTab) {
    setSelectedUnionId(unionId);
    setWorkbenchTab(tab);
    window.setTimeout(() => {
      document.getElementById("union-workbench")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 40);
  }

  async function runLiveX402InvoiceTest() {
    setTestingInvoice(true);
    setInvoiceError("");
    setInvoiceResult(null);
    try {
      const cleanTopic = invoiceTopic.trim().toLowerCase();
      const qs = cleanTopic ? `?topic=${encodeURIComponent(cleanTopic)}` : "";
      const res = await fetchWithTimeout(
        `${baseUrl}/v1/x402/unions/${encodeURIComponent(selectedUnion.id)}/query${qs}`
      );
      const body = (await res.json()) as Record<string, unknown>;
      setInvoiceResult({
        status: res.status,
        error: typeof body.error === "string" ? body.error : undefined,
        message: typeof body.message === "string" ? body.message : undefined,
        paymentRequirements:
          body.paymentRequirements && typeof body.paymentRequirements === "object"
            ? (body.paymentRequirements as X402InvoiceResponse["paymentRequirements"])
            : undefined,
        rawBody: body,
      });
    } catch (err) {
      setInvoiceError(err instanceof Error ? err.message : "Could not reach ftdp-node for live x402 invoice.");
    } finally {
      setTestingInvoice(false);
    }
  }

  function downloadContextPack() {
    const content = contextPack?.formats?.[contextFormat];
    if (!content) return;
    const isJson = contextFormat !== "markdown";
    const blob = new Blob([content], {
      type: isJson ? "application/json;charset=utf-8" : "text/markdown;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `ftdp-${selectedUnion.id}-${contextFormat}.${isJson ? "json" : "md"}`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const x402CurlSnippet = `# 1. Request a zero-PII cohort (returns HTTP 402 + Solana USDC invoice)
curl -i "${baseUrl}/v1/x402/unions/${selectedUnion.id}/query"

# 2. Pay the exact amountBaseUnits of USDC (${SOLANA_MAINNET_USDC_MINT})
#    to paymentRequirements.recipient with SPL Memo: paymentRequirements.memo

# 3. Retry with your Solana transaction signature to receive the cohort + FTDP_CONSENT_V1 receipt
curl -s "${baseUrl}/v1/x402/unions/${selectedUnion.id}/query" \\
  -H 'X-Payment: {"nonce":"<NONCE_FROM_402>","txSignature":"<SOLANA_TX_SIG>"}'

# 4. Verify the returned provenance receipt publicly (no auth required)
curl -s "${baseUrl}/v1/receipts/<RECEIPT_ID>"`;

  const agentSdkSnippet = `import { FtdpAgentClient, createVercelAiTools } from "@ftdp/agent-sdk";

const client = new FtdpAgentClient({
  baseUrl: "${baseUrl}",
  agentKey: process.env.FTDP_AGENT_KEY, // ftdp_agt_... (issued in Dashboard → Agent Economy)
  maxPriceUsdc: ${Math.max(0.05, Number((selectedUnion.pricePerQueryUsdc * 2).toFixed(3)))}, // Hard spend guard
  // Drop-in compatible with @panorama-protocol/x402-client
  x402Pay: async (req) => ({
    txSignature: await paySolanaUsdc(req.recipient, req.amountBaseUnits, req.memo),
    nonce: req.nonce,
  }),
});

// Auto-pays HTTP 402 in Solana USDC & verifies FTDP_CONSENT_V1 receipt
const { data, receipt } = await client.queryUnion("${selectedUnion.id}");
console.log(receipt.format, receipt.piiFields); // "FTDP_CONSENT_V1", 0

// Optional: mount directly inside Vercel AI SDK / OpenAI Agents / LangGraph
const tools = createVercelAiTools(client);`;

  const mcpConfigSnippet = `{
  "mcpServers": {
    "ftdp-data-unions": {
      "url": "${baseUrl}/mcp",
      "headers": {
        "x-ftdp-agent-key": "ftdp_agt_YOUR_SCOPED_KEY"
      }
    }
  }
}

// Call tool: ftdp_query_union
// arguments: { "unionId": "${selectedUnion.id}" }`;

  const rfdSubscribeSnippet = `# Open a 30-day recurring access Request-for-Data (RFD) deal for "${selectedUnion.name}"
# Steward Agents respond with quotes; clearing locks an atomic SLS v2 AccessPermissions grant
curl -s -X POST "${baseUrl}/v1/a2a/rfds" \\
  -H "Authorization: Bearer <FTDP_JWT_OR_AGENT_KEY>" \\
  -H "Content-Type: application/json" \\
  -d '{
    "topic": "${selectedUnion.category}",
    "minContributorSites": 1,
    "budgetUsdc": 25,
    "durationSec": 2592000,
    "schema": { "topic": "string", "engagementBuckets": "map<string,integer>" }
  }'`;

  const webhookSubscribeSnippet = `# Subscribe to real-time signed HMAC-SHA256 updates (operator auth required)
curl -s -X POST "${baseUrl}/v1/webhooks" \\
  -H "x-ftdp-api-key: <OPERATOR_API_KEY>" \\
  -H "Content-Type: application/json" \\
  -d '{
    "url": "https://your-app.example/webhooks/ftdp",
    "events": ["union.query_settled", "union.epoch_distributed", "rfd.cleared"]
  }'`;

  const computeSnippet = `# Execute aggregate Compute-to-Data on a consented deployment (zero raw rows leave the vault)
# algorithms: "topic_counts" | "avg_rating" | "engagement_summary"
curl -s -X POST "${baseUrl}/v1/compute/jobs" \\
  -H "Authorization: Bearer <FTDP_JWT_OR_AGENT_KEY>" \\
  -H "Content-Type: application/json" \\
  -d '{
    "deploymentId": "<YOUR_DEPLOYMENT_ID>",
    "granteeAddress": "0x<BUYER_EVM_ADDRESS>",
    "requiredFlags": "8",
    "algorithm": "engagement_summary"
  }'`;

  const maxCategoryCount = Math.max(
    ...(contextPack?.union?.topCategories?.map((c) => c.count) || [1]),
    1
  );

  const schemaEntries = Object.entries(selectedUnion.schema || {});

  return (
    <main>
      {/* ==================== HERO & LIVE NETWORK STRIP ==================== */}
      <section className="v2-docs-banner">
        <div className="v2-container">
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 14 }}>
            <span className="v2-eyebrow dark" style={{ marginBottom: 0 }}>
              <span className="v2-live-dot" style={{ background: liveSource ? "#4ade80" : "#fbbf24" }} />
              {liveSource
                ? `Live from ftdp-node${lastSyncedAt ? ` · Synced ${lastSyncedAt}` : ""}`
                : loading
                ? "Syncing Live Data Unions..."
                : "Cached Catalog (node unreachable)"}
            </span>

            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
              <button
                type="button"
                className="v2-btn v2-btn-glass v2-btn-sm"
                onClick={() => void loadLiveUnions()}
                disabled={loading}
              >
                {loading ? "Refreshing..." : "↻ Refresh Live Data"}
              </button>
              <a
                className="v2-btn v2-btn-glass v2-btn-sm"
                href={verifiedArweaveHref}
                target="_blank"
                rel="noopener noreferrer"
              >
                {hasLiveProofLinks ? "Live Arweave Proof ↗" : "Latest Arweave Proof ↗"}
              </a>
              <a
                className="v2-btn v2-btn-glass v2-btn-sm"
                href={verifiedSolanaHref}
                target="_blank"
                rel="noopener noreferrer"
              >
                {hasLiveProofLinks ? "Live Solscan Memo ↗" : "Solscan Anchor Memo ↗"}
              </a>
            </div>
          </div>

          <h1 className="v2-hero-title" style={{ fontSize: "clamp(1.95rem, 3.6vw, 2.85rem)", marginBottom: 12 }}>
            Live Fair Trade Data Unions
          </h1>
          <p className="v2-hero-sub" style={{ maxWidth: 780, marginBottom: 22 }}>
            Browse every active zero-PII Data Union on Solana Mainnet-Beta. Test a live{" "}
            <strong style={{ color: "#ffffff" }}>HTTP 402 (x402) USDC</strong> invoice, subscribe via{" "}
            <strong style={{ color: "#ffffff" }}>Remote MCP, A2A RFD deals, or signed webhooks</strong>, and inspect{" "}
            <strong style={{ color: "#fde09b" }}>cryptographic proof receipts</strong> — with{" "}
            <strong style={{ color: "#fde09b" }}>96.5% paid straight to verified websites</strong> and{" "}
            <strong style={{ color: "#ffffff" }}>0 bytes of raw personal info</strong>.
          </p>

          <div className="v2-grid-4" style={{ marginBottom: 18 }}>
            <div className="v2-card-dark" style={{ padding: 14 }}>
              <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.68rem", textTransform: "uppercase", color: "#8ee0d6" }}>
                Live Data Unions
              </div>
              <div style={{ fontSize: "1.6rem", fontWeight: 800, color: "#ffffff", marginTop: 2 }}>
                {unions.length}
              </div>
              <div style={{ fontSize: "0.75rem", color: "rgba(220,238,248,0.72)" }}>
                Canonical USDC pools · 0 tokens
              </div>
            </div>
            <div className="v2-card-dark" style={{ padding: 14 }}>
              <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.68rem", textTransform: "uppercase", color: "#8ee0d6" }}>
                Active Contributors
              </div>
              <div style={{ fontSize: "1.6rem", fontWeight: 800, color: "#ffffff", marginTop: 2 }}>
                {liveSource ? totalContributors.toLocaleString() : "—"}
              </div>
              <div style={{ fontSize: "0.75rem", color: "rgba(220,238,248,0.72)" }}>
                {liveSource ? "Verified sites & opted-in streams" : "Connect node to load count"}
              </div>
            </div>
            <div className="v2-card-dark" style={{ padding: 14 }}>
              <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.68rem", textTransform: "uppercase", color: "#8ee0d6" }}>
                Consented Zero-PII Signals
              </div>
              <div style={{ fontSize: "1.6rem", fontWeight: 800, color: "#fde09b", marginTop: 2 }}>
                {liveSource ? totalSignals.toLocaleString() : "—"}
              </div>
              <div style={{ fontSize: "0.75rem", color: "rgba(220,238,248,0.72)" }}>
                {verifiedProofCount > 0 ? `${verifiedProofCount}/${unions.length} ZK roots live` : "piiFields == 0 enforced"}
              </div>
            </div>
            <div className="v2-card-dark" style={{ padding: 14 }}>
              <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.68rem", textTransform: "uppercase", color: "#8ee0d6" }}>
                Split &amp; Snapshot Cadence
              </div>
              <div style={{ fontSize: "1.6rem", fontWeight: 800, color: "#ffffff", marginTop: 2 }}>
                96.5% / 3.5%
              </div>
              <div style={{ fontSize: "0.75rem", color: "rgba(220,238,248,0.72)" }}>
                {dailyScheduleLabel}
              </div>
            </div>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
            <button type="button" className="v2-btn v2-btn-gold v2-btn-sm" onClick={onOpenOnboard}>
              Contribute Your Website (Earn 96.5% USDC) →
            </button>
            <button type="button" className="v2-btn v2-btn-glass v2-btn-sm" onClick={onOpenPrivateUnions}>
              Private Data Unions (Invite-Only)
            </button>
            <button type="button" className="v2-btn v2-btn-glass v2-btn-sm" onClick={onOpenCleanRooms}>
              Enterprise Data Clean Rooms
            </button>
            <span style={{ fontSize: "0.76rem", color: "rgba(215,235,245,0.74)", marginLeft: "auto" }}>
              {zkMeta.proofModel ? `Proof: ${zkMeta.proofModel}` : "RISC Zero + BLS12-381 Groth16"}
              {typeof zkMeta.revokedCount === "number" ? ` · ${zkMeta.revokedCount} revocations honored` : ""}
              {nextRunIso ? ` · Next snapshot: ${new Date(nextRunIso).toLocaleString()}` : ""}
            </span>
          </div>
        </div>
      </section>

      {/* ==================== SEARCH, FILTER & LIVE DATA UNION CARDS ==================== */}
      <section className="v2-band v2-band-cream">
        <div className="v2-container">
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "flex-end", gap: 14, marginBottom: 20 }}>
            <div>
              <span className="v2-eyebrow">Active Marketplace Catalog</span>
              <h2 className="v2-section-h2" style={{ marginBottom: 6 }}>
                Browse &amp; Filter Live Data Unions
              </h2>
              <p style={{ color: "var(--v2-slate)", marginBottom: 0, maxWidth: 650, fontSize: "0.94rem" }}>
                Every pool below settles directly in canonical Solana USDC using constant-time{" "}
                <code>O(1)</code> MultiSplitter payouts. Select any union to inspect its live schema, test a dry-run HTTP 402
                invoice, or copy query &amp; subscription code.
              </p>
            </div>
            <div style={{ minWidth: 240, flex: "0 1 300px" }}>
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search name, ID, topic, or schema field..."
                aria-label="Search live Data Unions"
                style={{
                  width: "100%",
                  padding: "10px 14px",
                  borderRadius: 10,
                  border: "1px solid var(--v2-border)",
                  background: "#ffffff",
                  color: "var(--v2-navy)",
                  fontSize: "0.9rem",
                }}
              />
            </div>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 20 }}>
            {categories.map((cat) => {
              const active = categoryFilter === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  className={`v2-btn v2-btn-sm ${active ? "v2-btn-primary" : "v2-btn-outline"}`}
                  onClick={() => setCategoryFilter(cat)}
                >
                  {CATEGORY_LABELS[cat] || cat}
                </button>
              );
            })}
          </div>

          {filteredUnions.length === 0 ? (
            <div className="v2-card" style={{ padding: 28, textAlign: "center" }}>
              <strong style={{ color: "var(--v2-navy)" }}>No Data Unions matched &ldquo;{searchQuery}&rdquo;</strong>
              <p style={{ color: "var(--v2-slate)", fontSize: "0.9rem", margin: "6px 0 12px" }}>
                Try clearing your search or switching back to All Unions.
              </p>
              <button
                type="button"
                className="v2-btn v2-btn-outline v2-btn-sm"
                onClick={() => {
                  setSearchQuery("");
                  setCategoryFilter("all");
                }}
              >
                Reset Filters
              </button>
            </div>
          ) : (
            <div className="v2-grid-2" style={{ gap: 18 }}>
              {filteredUnions.map((u) => {
                const zk = zkMap[u.id];
                const isSelected = u.id === selectedUnion.id;
                const signalCount = Math.max(zk?.signalCount || 0, u.stats?.signalCount || 0);
                const queriesCount = u.stats?.queriesCount || 0;
                const pubPct = (u.splitBps?.publishers ?? 9650) / 100;
                const schemaKeys = Object.keys(u.schema || {}).slice(0, 4);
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
                      borderColor: isSelected ? "rgba(31, 138, 126, 0.72)" : undefined,
                      boxShadow: isSelected ? "0 10px 28px rgba(13, 37, 54, 0.1)" : undefined,
                    }}
                  >
                    <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                        <span className="v2-pill aqua">{CATEGORY_LABELS[u.category] || u.category}</span>
                        <span className="v2-pill live">0 Raw PII</span>
                        {zk?.zkClaim?.groth16Verified && (
                          <span className="v2-pill gold">Groth16 ZK Verified</span>
                        )}
                      </div>
                      <span style={{ fontFamily: "var(--v2-mono)", fontSize: "0.74rem", color: "var(--v2-slate)" }}>
                        {formatRelativeTs(u.freshnessTimestamp || u.stats?.lastSignalAt)}
                      </span>
                    </div>

                    <div>
                      <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1.2rem", fontWeight: 700, color: "var(--v2-navy)", margin: "0 0 4px" }}>
                        {u.name}
                      </h3>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <code style={{ fontFamily: "var(--v2-mono)", fontSize: "0.74rem", color: "var(--v2-slate)", background: "var(--v2-sand)", padding: "2px 7px", borderRadius: 6 }}>
                          {u.id}
                        </code>
                        <button
                          type="button"
                          onClick={() => handleCopy("Union ID", u.id)}
                          style={{ background: "none", border: "none", padding: 0, cursor: "pointer", fontSize: "0.74rem", fontWeight: 700, color: "#156d65" }}
                        >
                          Copy ID
                        </button>
                      </div>
                    </div>

                    <p style={{ fontSize: "0.89rem", color: "var(--v2-slate)", lineHeight: 1.54, margin: 0 }}>
                      {u.description}
                    </p>

                    <div
                      style={{
                        display: "grid",
                        gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
                        gap: 8,
                        padding: "10px 12px",
                        borderRadius: 10,
                        background: "var(--v2-sand)",
                        border: "1px solid var(--v2-border)",
                      }}
                    >
                      <div>
                        <div style={{ fontSize: "0.64rem", fontFamily: "var(--v2-mono)", textTransform: "uppercase", color: "var(--v2-slate)", opacity: 0.78 }}>
                          Price / Query
                        </div>
                        <div style={{ fontSize: "0.94rem", fontWeight: 800, color: "var(--v2-navy)" }}>
                          {formatUsdc(u.pricePerQueryUsdc)}
                        </div>
                      </div>
                      <div>
                        <div style={{ fontSize: "0.64rem", fontFamily: "var(--v2-mono)", textTransform: "uppercase", color: "var(--v2-slate)", opacity: 0.78 }}>
                          Contributors
                        </div>
                        <div style={{ fontSize: "0.94rem", fontWeight: 800, color: "var(--v2-navy)" }}>
                          {liveSource ? u.contributorCount.toLocaleString() : "—"}
                        </div>
                      </div>
                      <div>
                        <div style={{ fontSize: "0.64rem", fontFamily: "var(--v2-mono)", textTransform: "uppercase", color: "var(--v2-slate)", opacity: 0.78 }}>
                          Signals
                        </div>
                        <div style={{ fontSize: "0.94rem", fontWeight: 800, color: "var(--v2-navy)" }}>
                          {liveSource ? signalCount.toLocaleString() : "—"}
                        </div>
                      </div>
                      <div>
                        <div style={{ fontSize: "0.64rem", fontFamily: "var(--v2-mono)", textTransform: "uppercase", color: "var(--v2-slate)", opacity: 0.78 }}>
                          Queries
                        </div>
                        <div style={{ fontSize: "0.94rem", fontWeight: 800, color: "var(--v2-navy)" }}>
                          {liveSource ? queriesCount.toLocaleString() : "—"}
                        </div>
                      </div>
                    </div>

                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                      {schemaKeys.map((key) => (
                        <span
                          key={key}
                          style={{
                            fontFamily: "var(--v2-mono)",
                            fontSize: "0.69rem",
                            padding: "2px 7px",
                            borderRadius: 6,
                            background: "#f1f6f8",
                            color: "var(--v2-navy)",
                            border: "1px solid rgba(13,37,54,0.1)",
                          }}
                        >
                          {key}
                        </span>
                      ))}
                      <span style={{ fontSize: "0.72rem", color: "#15803d", fontWeight: 700, marginLeft: "auto" }}>
                        {pubPct.toFixed(1)}% to sites
                      </span>
                    </div>

                    {(arUrl || solUrl) && (
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 12, fontSize: "0.76rem", fontWeight: 600 }}>
                        {arUrl && (
                          <a href={arUrl} target="_blank" rel="noopener noreferrer" style={{ color: "#156d65" }}>
                            Arweave Proof ↗
                          </a>
                        )}
                        {solUrl && (
                          <a href={solUrl} target="_blank" rel="noopener noreferrer" style={{ color: "#156d65" }}>
                            Solscan Memo ↗
                          </a>
                        )}
                      </div>
                    )}

                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: "auto", paddingTop: 4 }}>
                      <button
                        type="button"
                        className="v2-btn v2-btn-primary v2-btn-sm"
                        style={{ flex: "1 1 160px" }}
                        onClick={() => selectAndScroll(u.id, "live-sample")}
                      >
                        Query &amp; Subscribe →
                      </button>
                      <button
                        type="button"
                        className="v2-btn v2-btn-outline v2-btn-sm"
                        onClick={() => selectAndScroll(u.id, "chat")}
                      >
                        Live Chat
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* ==================== INTERACTIVE QUERY & SUBSCRIBE WORKBENCH ==================== */}
      <section id="union-workbench" className="v2-band v2-band-sand">
        <div className="v2-container">
          <div className="v2-card" style={{ padding: 24 }}>
            <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "flex-start", gap: 14, marginBottom: 16 }}>
              <div>
                <span className="v2-eyebrow">Query &amp; Subscribe Workbench</span>
                <h2 className="v2-section-h2" style={{ fontSize: "clamp(1.35rem, 2.4vw, 1.85rem)", marginBottom: 4 }}>
                  {selectedUnion.name}
                </h2>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", fontSize: "0.82rem", color: "var(--v2-slate)" }}>
                  <code style={{ fontFamily: "var(--v2-mono)", background: "var(--v2-sand)", padding: "2px 7px", borderRadius: 6 }}>
                    {selectedUnion.id}
                  </code>
                  <strong style={{ color: "var(--v2-navy)" }}>
                    {formatUsdc(selectedUnion.pricePerQueryUsdc)} USDC / query
                  </strong>
                  <span>
                    {(selectedUnion.splitBps?.publishers ?? 9650) / 100}% websites / {(selectedUnion.splitBps?.protocol ?? 350) / 100}% FTDF
                  </span>
                </div>
              </div>

              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                <label htmlFor="union-workbench-select" style={{ fontSize: "0.78rem", fontWeight: 700, color: "var(--v2-navy)" }}>
                  Active Pool:
                </label>
                <select
                  id="union-workbench-select"
                  value={selectedUnion.id}
                  onChange={(e) => setSelectedUnionId(e.target.value)}
                  style={{
                    padding: "7px 10px",
                    borderRadius: 8,
                    border: "1px solid var(--v2-border)",
                    background: "#ffffff",
                    color: "var(--v2-navy)",
                    fontSize: "0.84rem",
                    maxWidth: 280,
                  }}
                >
                  {unions.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} ({formatUsdc(u.pricePerQueryUsdc)})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {(selectedZk?.consentRoot || contextPack?.union?.consentRoot || selectedUnion.schemaHash) && (
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  gap: 14,
                  fontSize: "0.76rem",
                  fontFamily: "var(--v2-mono)",
                  padding: "10px 12px",
                  borderRadius: 9,
                  background: "#f4f8fa",
                  border: "1px solid rgba(13,37,54,0.1)",
                  marginBottom: 16,
                  color: "var(--v2-slate)",
                }}
              >
                {(selectedZk?.consentRoot || contextPack?.union?.consentRoot) && (
                  <span>
                    <strong style={{ color: "var(--v2-navy)" }}>Consent Root:</strong>{" "}
                    {truncateAddress(selectedZk?.consentRoot || contextPack?.union?.consentRoot || "", 12, 8)}
                  </span>
                )}
                {(selectedUnion.schemaHash || contextPack?.union?.schemaHash) && (
                  <span>
                    <strong style={{ color: "var(--v2-navy)" }}>Schema Hash:</strong>{" "}
                    {truncateAddress(selectedUnion.schemaHash || contextPack?.union?.schemaHash || "", 12, 8)}
                  </span>
                )}
                {selectedZk?.zkClaim?.claimDigest && (
                  <span>
                    <strong style={{ color: "#15803d" }}>Groth16 Digest:</strong>{" "}
                    {truncateAddress(selectedZk.zkClaim.claimDigest, 12, 8)}
                  </span>
                )}
              </div>
            )}

            {/* Workbench Tabs */}
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 20, borderBottom: "1px solid var(--v2-border)", paddingBottom: 12 }} role="tablist" aria-label="Query and subscribe methods">
              {(
                [
                  { id: "live-sample", label: "Live Preview & Test 402" },
                  { id: "x402", label: "Pay-Per-Query (x402 USDC)" },
                  { id: "subscribe", label: "How to Subscribe (MCP / RFD / Webhooks)" },
                  { id: "compute", label: "Compute-to-Data" },
                  { id: "chat", label: "Chat With This Union" },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={workbenchTab === tab.id}
                  className={`v2-btn v2-btn-sm ${workbenchTab === tab.id ? "v2-btn-primary" : "v2-btn-outline"}`}
                  onClick={() => setWorkbenchTab(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {/* TAB 1: LIVE PREVIEW & DRY-RUN X402 INVOICE */}
            {workbenchTab === "live-sample" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
                <div className="v2-grid-2" style={{ gap: 18, alignItems: "start" }}>
                  <div>
                    <h3 style={{ fontSize: "1rem", fontWeight: 700, color: "var(--v2-navy)", margin: "0 0 10px" }}>
                      Zero-PII Schema ({schemaEntries.length} Fields)
                    </h3>
                    <div style={{ overflowX: "auto", border: "1px solid var(--v2-border)", borderRadius: 10 }}>
                      <table className="v2-table" style={{ margin: 0 }}>
                        <thead>
                          <tr>
                            <th>Field</th>
                            <th>Type &amp; Privacy Guarantee</th>
                          </tr>
                        </thead>
                        <tbody>
                          {schemaEntries.map(([field, typeDesc]) => (
                            <tr key={field}>
                              <td className="mono" style={{ fontWeight: 700, fontSize: "0.8rem" }}>{field}</td>
                              <td style={{ fontSize: "0.82rem", color: "var(--v2-slate)" }}>{typeDesc}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <div>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
                      <h3 style={{ fontSize: "1rem", fontWeight: 700, color: "var(--v2-navy)", margin: 0 }}>
                        Live Topic Snapshot (from /context-pack)
                      </h3>
                      {loadingPack && <span style={{ fontSize: "0.74rem", color: "var(--v2-slate)" }}>Loading...</span>}
                    </div>
                    <div style={{ padding: 16, borderRadius: 10, background: "var(--v2-sand)", border: "1px solid var(--v2-border)" }}>
                      {contextPack?.union?.topCategories && contextPack.union.topCategories.length > 0 ? (
                        <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
                          {contextPack.union.topCategories.slice(0, 6).map((cat) => (
                            <div key={cat.category}>
                              <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.8rem", marginBottom: 3 }}>
                                <strong style={{ color: "var(--v2-navy)" }}>{cat.category}</strong>
                                <span style={{ color: "var(--v2-slate)", fontFamily: "var(--v2-mono)" }}>
                                  {cat.count} ({cat.pct}%)
                                </span>
                              </div>
                              <div style={{ height: 7, borderRadius: 999, background: "rgba(13,37,54,0.09)", overflow: "hidden" }}>
                                <div
                                  style={{
                                    width: `${Math.max(4, Math.round((cat.count / maxCategoryCount) * 100))}%`,
                                    height: "100%",
                                    background: "linear-gradient(90deg, #156d65, #3db6a9)",
                                    borderRadius: 999,
                                  }}
                                />
                              </div>
                            </div>
                          ))}
                          <div style={{ fontSize: "0.75rem", color: "var(--v2-slate)", marginTop: 6 }}>
                            Total consented signals: <strong>{contextPack.union.totalConsentedSignals}</strong> · Avg active read:{" "}
                            <strong>{contextPack.union.avgActiveReadSeconds}s</strong> · <code>piiFields: 0</code>
                          </div>
                        </div>
                      ) : (
                        <div style={{ fontSize: "0.85rem", color: "var(--v2-slate)", lineHeight: 1.5 }}>
                          {liveSource
                            ? "No topic cohorts surfaced yet in the current frozen snapshot (strict k >= 10 anti-reconstruction hides tiny buckets so no individual can ever be singled out)."
                            : "Live context snapshot unavailable while ftdp-node is unreachable. Refresh when online to inspect real topic bars."}
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Live HTTP 402 Invoice Dry-Run Tester */}
                <div style={{ padding: 18, borderRadius: 12, background: "#0b2232", color: "#e6f2f8", border: "1px solid rgba(104,199,189,0.28)" }}>
                  <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 10, marginBottom: 10 }}>
                    <div>
                      <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.68rem", textTransform: "uppercase", color: "#8ee0d6" }}>
                        Interactive Dry-Run · Zero Funds Charged
                      </div>
                      <h3 style={{ margin: "2px 0 0", color: "#ffffff", fontSize: "1.06rem", fontWeight: 700 }}>
                        Test Live HTTP 402 (x402) USDC Invoice
                      </h3>
                    </div>
                    <span className="v2-pill dark-live">GET /v1/x402/unions/{selectedUnion.id}/query</span>
                  </div>

                  <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", marginBottom: 12 }}>
                    <input
                      type="text"
                      value={invoiceTopic}
                      onChange={(e) => setInvoiceTopic(e.target.value)}
                      placeholder="Optional topic slug (e.g. artificial-intelligence)"
                      aria-label="Optional topic filter slug"
                      style={{
                        flex: "1 1 260px",
                        padding: "9px 12px",
                        borderRadius: 8,
                        border: "1px solid rgba(142,224,214,0.3)",
                        background: "rgba(255,255,255,0.08)",
                        color: "#ffffff",
                        fontSize: "0.86rem",
                      }}
                    />
                    <button
                      type="button"
                      className="v2-btn v2-btn-gold v2-btn-sm"
                      onClick={() => void runLiveX402InvoiceTest()}
                      disabled={testingInvoice}
                    >
                      {testingInvoice ? "Requesting Invoice..." : "Request Live 402 Invoice →"}
                    </button>
                  </div>

                  {invoiceError && (
                    <div style={{ padding: 10, borderRadius: 8, background: "rgba(220,38,38,0.18)", color: "#fecaca", fontSize: "0.83rem" }}>
                      {invoiceError}
                    </div>
                  )}

                  {invoiceResult && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", fontSize: "0.82rem" }}>
                        <span className="v2-pill gold">HTTP {invoiceResult.status}</span>
                        {invoiceResult.paymentRequirements && (
                          <>
                            <span>
                              Amount: <strong>{formatUsdc(invoiceResult.paymentRequirements.amountUsdc)} USDC</strong> (
                              {invoiceResult.paymentRequirements.amountBaseUnits} base units)
                            </span>
                            <span>
                              Memo: <code>{invoiceResult.paymentRequirements.memo}</code>
                            </span>
                          </>
                        )}
                      </div>
                      <CodeCard
                        title={`Live Response · HTTP ${invoiceResult.status}`}
                        badge={invoiceResult.paymentRequirements?.network || "x402"}
                        code={JSON.stringify(invoiceResult.rawBody, null, 2)}
                        copyLabel="Live x402 Invoice JSON"
                        onCopy={handleCopy}
                      />
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* TAB 2: PAY-PER-QUERY X402 */}
            {workbenchTab === "x402" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                <div className="v2-grid-3" style={{ gap: 12 }}>
                  {[
                    { step: "1. Request", text: "Hit the union query URL without payment. FTDP returns HTTP 402 plus a base64 X-Payment-Requirements Solana USDC invoice (15-min single-use nonce)." },
                    { step: "2. Pay in USDC", text: "Send the exact USDC base units on Solana Mainnet-Beta to recipient with SPL Memo ftdp:x402:<nonce>. Zero native utility tokens required." },
                    { step: "3. Receive & Verify", text: "Retry with X-Payment header containing nonce + txSignature. Get zero-PII cohorts plus a signed FTDP_CONSENT_V1 receipt." },
                  ].map((item) => (
                    <div key={item.step} style={{ padding: 14, borderRadius: 10, background: "var(--v2-sand)", border: "1px solid var(--v2-border)" }}>
                      <strong style={{ color: "var(--v2-navy)", display: "block", marginBottom: 4 }}>{item.step}</strong>
                      <span style={{ fontSize: "0.84rem", color: "var(--v2-slate)", lineHeight: 1.5 }}>{item.text}</span>
                    </div>
                  ))}
                </div>

                <CodeCard
                  title="Pay-Per-Query via cURL (HTTP 402 / x402)"
                  badge="Zero Subscriptions Needed"
                  code={x402CurlSnippet}
                  copyLabel="x402 cURL Snippet"
                  onCopy={handleCopy}
                />

                <CodeCard
                  title="Auto-Pay via TypeScript @ftdp/agent-sdk"
                  badge="Vercel AI / OpenAI / LangGraph"
                  code={agentSdkSnippet}
                  copyLabel="@ftdp/agent-sdk Snippet"
                  onCopy={handleCopy}
                />
              </div>
            )}

            {/* TAB 3: HOW TO SUBSCRIBE */}
            {workbenchTab === "subscribe" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                <div style={{ padding: 14, borderRadius: 10, background: "#f2fbf5", border: "1px solid rgba(22,163,74,0.28)", fontSize: "0.88rem", color: "var(--v2-navy)" }}>
                  <strong>4 Ways to Subscribe to &ldquo;{selectedUnion.name}&rdquo;:</strong> Connect an AI agent over hosted
                  Remote MCP (<code>/mcp</code>), lock a 30-day recurring access pass via the A2A RFD deal room, listen for
                  real-time signed HMAC webhooks, or drop a live Context Pack straight into Claude, ChatGPT, or Cursor.
                </div>

                <div className="v2-grid-2" style={{ gap: 14 }}>
                  <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                      <strong style={{ color: "var(--v2-navy)" }}>A. Remote MCP Live Agent Subscription</strong>
                      <button
                        type="button"
                        className="v2-btn v2-btn-outline v2-btn-sm"
                        onClick={isSignedIn ? onOpenDashboard : onSignIn}
                      >
                        {isSignedIn ? "Issue ftdp_agt_ Key →" : "Sign In for Key"}
                      </button>
                    </div>
                    <CodeCard
                      title="MCP Config (Streamable HTTP · 10 Scoped Tools)"
                      badge="/mcp"
                      code={mcpConfigSnippet}
                      copyLabel="MCP Config"
                      onCopy={handleCopy}
                    />
                  </div>

                  <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    <strong style={{ color: "var(--v2-navy)" }}>B. 30-Day Recurring Access Pass (A2A RFD Deal Room)</strong>
                    <CodeCard
                      title="Open Recurring Subscription RFD"
                      badge="SLS v2 Grant"
                      code={rfdSubscribeSnippet}
                      copyLabel="A2A RFD Subscription Snippet"
                      onCopy={handleCopy}
                    />
                  </div>
                </div>

                <div className="v2-grid-2" style={{ gap: 14 }}>
                  <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    <strong style={{ color: "var(--v2-navy)" }}>C. Real-Time Push Updates (Signed HMAC Webhooks)</strong>
                    <CodeCard
                      title="Register Push Webhook Subscription"
                      badge="POST /v1/webhooks"
                      code={webhookSubscribeSnippet}
                      copyLabel="Webhook Subscription Snippet"
                      onCopy={handleCopy}
                    />
                  </div>

                  <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <strong style={{ color: "var(--v2-navy)" }}>D. Instant Context Pack (Claude / ChatGPT / Cursor)</strong>
                      <div style={{ display: "flex", gap: 6 }}>
                        {(["markdown", "compactJson", "mcpConfig"] as const).map((fmt) => (
                          <button
                            key={fmt}
                            type="button"
                            className={`v2-btn v2-btn-sm ${contextFormat === fmt ? "v2-btn-primary" : "v2-btn-outline"}`}
                            style={{ padding: "3px 8px", fontSize: "0.7rem" }}
                            onClick={() => setContextFormat(fmt)}
                          >
                            {fmt === "markdown" ? "MD" : fmt === "compactJson" ? "JSON" : "MCP"}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div style={{ padding: 14, borderRadius: 10, background: "var(--v2-sand)", border: "1px solid var(--v2-border)", display: "flex", flexDirection: "column", gap: 10 }}>
                      <p style={{ fontSize: "0.84rem", color: "var(--v2-slate)", margin: 0, lineHeight: 1.5 }}>
                        Pull a ready-to-paste zero-PII briefing directly from{" "}
                        <code>GET /v1/unions/{selectedUnion.id}/context-pack</code>.
                      </p>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                        <button
                          type="button"
                          className="v2-btn v2-btn-primary v2-btn-sm"
                          disabled={!contextPack?.formats?.[contextFormat]}
                          onClick={() => {
                            const txt = contextPack?.formats?.[contextFormat];
                            if (txt) handleCopy("Context Pack", txt);
                          }}
                        >
                          Copy Context Pack
                        </button>
                        <button
                          type="button"
                          className="v2-btn v2-btn-outline v2-btn-sm"
                          disabled={!contextPack?.formats?.[contextFormat]}
                          onClick={downloadContextPack}
                        >
                          Download .{contextFormat === "markdown" ? "md" : "json"}
                        </button>
                        <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={onOpenDevelopers}>
                          Full API Docs
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* TAB 4: COMPUTE-TO-DATA */}
            {workbenchTab === "compute" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                <p style={{ fontSize: "0.91rem", color: "var(--v2-slate)", margin: 0, lineHeight: 1.56 }}>
                  Run privacy-safe aggregate queries directly against <strong>{selectedUnion.name}</strong> without raw rows
                  ever leaving encrypted storage. Every job enforces consent bitmasks, <code>k &gt;= 10</code> cohort
                  suppression, complementary suppression, and Discrete Gaussian (zCDP) differential privacy.
                </p>
                <CodeCard
                  title="Run Aggregate Compute-to-Data Job"
                  badge="0 Raw Rows Exported"
                  code={computeSnippet}
                  copyLabel="Compute-to-Data Snippet"
                  onCopy={handleCopy}
                />
                <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                  <button type="button" className="v2-btn v2-btn-gold v2-btn-sm" onClick={onOpenCleanRooms}>
                    Open Enterprise Data Clean Rooms →
                  </button>
                  <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={onOpenPrivateUnions}>
                    Launch Invite-Only Private Union
                  </button>
                </div>
              </div>
            )}

            {/* TAB 5: LIVE CHAT */}
            {workbenchTab === "chat" && (
              <DataUnionChatHub
                nodeUrl={baseUrl}
                initialUnionId={selectedUnion.id}
                compact
                copyText={copyText}
              />
            )}
          </div>
        </div>
      </section>

      {/* ==================== TWO-SIDED CONTRIBUTE STRIP ==================== */}
      <section className="v2-band v2-band-cream">
        <div className="v2-container">
          <div className="v2-grid-2" style={{ gap: 18, marginBottom: 20 }}>
            <div className="v2-card" style={{ padding: 22 }}>
              <span className="v2-pill live" style={{ marginBottom: 10 }}>For Websites &amp; Publishers</span>
              <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1.18rem", fontWeight: 700, color: "var(--v2-navy)", margin: "0 0 8px" }}>
                Stream Into a Union &amp; Earn 96.5% USDC
              </h3>
              <p style={{ fontSize: "0.9rem", color: "var(--v2-slate)", lineHeight: 1.55, marginBottom: 14 }}>
                Drop 1 lightweight <code>ftdp-snippet.js v1.5.0</code> tag into your site and verify 1 DNS TXT record.
                Every day at <strong>3:00 AM ET</strong>, RISC Zero proves each site&apos;s proportional share of total pool
                contributions and Solana MultiSplitter adjusts shares automatically.
              </p>
              <button type="button" className="v2-btn v2-btn-primary v2-btn-sm" onClick={onOpenOnboard}>
                Connect Your Website →
              </button>
            </div>

            <div className="v2-card" style={{ padding: 22 }}>
              <span className="v2-pill aqua" style={{ marginBottom: 10 }}>For Everyday Internet Users</span>
              <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1.18rem", fontWeight: 700, color: "var(--v2-navy)", margin: "0 0 8px" }}>
                Verify Proofs Locally With Living History v3.7.0
              </h3>
              <p style={{ fontSize: "0.9rem", color: "var(--v2-slate)", lineHeight: 1.55, marginBottom: 14 }}>
                Install the Chrome, Brave, or Firefox extension to turn your browser into a local-first AI memory
                notebook that mathematically verifies BLS12-381 Groth16 zero-PII proofs on-device and lets you opt into
                or out of all 4 Data Unions anytime.
              </p>
              <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={onOpenLivingHistory}>
                Explore Living History App →
              </button>
            </div>
          </div>

          <div className="v2-grid-4">
            {[
              { title: "100% Canonical USDC", sub: `No volatile datatokens or AMM pools (${SOLANA_MAINNET_PROGRAMS.adminUnion.programId.slice(0, 6)}...${SOLANA_MAINNET_PROGRAMS.adminUnion.programId.slice(-4)}).` },
              { title: "HTTP 402 + Remote MCP", sub: "Native pay-per-query USDC & 10 scoped AI agent tools." },
              { title: "RISC Zero + Arweave Proofs", sub: "Public zero-PII math receipts stamped permanently on-chain." },
              { title: "Multi-Party Clean Rooms", sub: "PSI overlap, attribution & k>=10 + zCDP privacy floors." },
            ].map((item) => (
              <div key={item.title} className="v2-card" style={{ padding: 14, background: "#ffffff" }}>
                <div style={{ fontWeight: 700, fontSize: "0.86rem", color: "var(--v2-navy)", marginBottom: 4 }}>
                  ✓ {item.title}
                </div>
                <div style={{ fontSize: "0.79rem", color: "var(--v2-slate)", lineHeight: 1.45 }}>{item.sub}</div>
              </div>
            ))}
          </div>
        </div>
      </section>
    </main>
  );
}
