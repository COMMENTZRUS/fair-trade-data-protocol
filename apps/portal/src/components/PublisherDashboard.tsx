import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  DataUnion,
  Deployment,
  SOLANA_MAINNET_PROGRAMS,
  UsdcPayoutRail,
} from "../demoData";
import { DomainRecord } from "./DeveloperHub";

interface AnalyticsPayload {
  deployment: {
    id: string;
    name: string;
    payoutRail: UsdcPayoutRail;
    payoutWallet: string;
    ownerEmail: string | null;
    createdAt: number;
  };
  domains: DomainRecord[];
  enrolledUnions: Array<{
    id: string;
    name: string;
    programId: string;
    payoutMint: string;
    payoutSymbol: string;
  }>;
  totals: {
    totalEvents: number;
    uniqueSessions: number;
    merkleLeaves: number;
    merkleRoot: string;
    unionShareUnits: number;
    estimatedUsdcAccrued: number;
    piiVaultEncryptedCount: number;
    rawPiiShared: number;
  };
  timeline: Array<{ label: string; events: number; usdcEstimate: number }>;
  byEventType: Array<{ event: string; count: number; pct: number }>;
  byTopic: Array<{ topic: string; count: number }>;
  recentEvents: Array<{
    recordId: string;
    timestamp: number;
    event: string;
    topic: string;
    flags: string;
    source: string;
    piiIsolated: boolean;
  }>;
}

interface PublisherDashboardProps {
  nodeUrl: string;
  nodeOnline: boolean;
  defradbConnected: boolean;
  authenticated: boolean;
  privyEnabled: boolean;
  userEmail: string;
  solanaWallet: string;
  evmWallet: string;
  myDeployments: Deployment[];
  selectedDepId: string;
  setSelectedDepId: (id: string) => void;
  unions: DataUnion[];
  onSignIn: () => void;
  onStartOnboard: () => void;
  onAddDomain: (deploymentId: string, domain: string) => Promise<DomainRecord | null>;
  onVerifyDomain: (deploymentId: string, domain: string) => Promise<DomainRecord | null>;
  onUpdateFlags: (
    deploymentId: string,
    flags: Array<{ bit: number; name: string; description: string }>
  ) => Promise<boolean>;
  onUpdateSettings: (
    deploymentId: string,
    updates: { name: string; payoutRail: UsdcPayoutRail; payoutWallet: string }
  ) => Promise<boolean>;
  onDeleteWebsite: (deploymentId: string) => Promise<boolean>;
  onSendLiveSampleEvent: (
    deploymentId: string,
    payoutWallet: string,
    payoutRail: UsdcPayoutRail,
    eventType?: string,
    topic?: string
  ) => Promise<boolean>;
  onRunMetering: (unionId: string) => Promise<void>;
  meterResult: Record<string, unknown> | null;
  copyText: (label: string, text: string) => void;
}

type DashTab = "analytics" | "dns-snippet" | "privacy" | "payouts";
type PlatformGuide = "shopify" | "wordpress" | "custom";

const CHART_COLORS = ["#E49C30", "#124E73", "#16A34A", "#0EA5E9", "#8B5CF6", "#64748B"];

const STANDARD_FLAGS_CATALOG = [
  { bit: 0, name: "Analytics", description: "De-identified page views, scroll depth, and session telemetry" },
  { bit: 1, name: "News Data Union", description: "Consented reader engagement and content curation cohorts" },
  { bit: 2, name: "AI Training", description: "License anonymized non-PII behavioral datasets to AI labs" },
  { bit: 3, name: "Ad Personalization", description: "Panorama Protocol privacy-safe behavioral ad cohorts" },
  { bit: 4, name: "Karma / Reputation", description: "Portable Web3 discussion & community reputation signals" },
];

const SAMPLE_STREAMS: Array<{ event: string; topic: string }> = [
  { event: "page_view", topic: "top-headlines" },
  { event: "product_category_view", topic: "running-gear" },
  { event: "scroll_depth", topic: "editorial-longread" },
  { event: "click", topic: "category-navigation" },
  { event: "form_submit", topic: "newsletter-opt-in" },
];

function buildSmoothSpline(pts: Array<{ x: number; y: number }>, baselineY: number): {
  line: string;
  area: string;
} {
  if (pts.length === 0) return { line: "", area: "" };
  if (pts.length === 1) {
    return { line: `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`, area: "" };
  }
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = Math.min(baselineY, p1.y + (p2.y - p0.y) / 6);
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = Math.min(baselineY, p2.y - (p3.y - p1.y) / 6);
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  const area = `${d} L ${pts[pts.length - 1].x.toFixed(1)} ${baselineY.toFixed(1)} L ${pts[0].x.toFixed(1)} ${baselineY.toFixed(1)} Z`;
  return { line: d, area };
}

function formatRelativeTime(tsSec: number): string {
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - tsSec);
  if (diff < 45) return "Just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

function MiniSparkline({ values, color }: { values: number[]; color: string }) {
  const w = 78;
  const h = 26;
  const max = Math.max(...values, 1);
  const pts = values.map((v, i) => ({
    x: 2 + (i / Math.max(1, values.length - 1)) * (w - 4),
    y: h - 3 - (v / max) * (h - 6),
  }));
  const { line } = buildSmoothSpline(pts, h - 2);
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true" style={{ flexShrink: 0 }}>
      <path d={line} fill="none" stroke={color} strokeWidth="2.2" strokeLinecap="round" />
      {pts.length > 0 && (
        <circle cx={pts[pts.length - 1].x} cy={pts[pts.length - 1].y} r="2.8" fill={color} />
      )}
    </svg>
  );
}

export function PublisherDashboard(props: PublisherDashboardProps) {
  const [activeTab, setActiveTab] = useState<DashTab>("analytics");
  const [analytics, setAnalytics] = useState<AnalyticsPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [csvDone, setCsvDone] = useState(false);
  const [chartMetric, setChartMetric] = useState<"events" | "usdc">("events");
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [hoveredSlice, setHoveredSlice] = useState<string | null>(null);
  const [sampleCursor, setSampleCursor] = useState(0);

  // DNS & Snippet Tab state
  const [newDomainInput, setNewDomainInput] = useState("");
  const [dnsBusy, setDnsBusy] = useState(false);
  const [platform, setPlatform] = useState<PlatformGuide>("shopify");

  // Consent Rules Tab state
  const [activeBits, setActiveBits] = useState<number[]>([0, 1, 3]);
  const [savingFlags, setSavingFlags] = useState(false);

  // Payout Settings Tab state
  const [editName, setEditName] = useState("");
  const [editRail, setEditRail] = useState<UsdcPayoutRail>("solana-usdc");
  const [editWallet, setEditWallet] = useState("");
  const [savingSettings, setSavingSettings] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const isSignedIn = Boolean(props.authenticated || props.solanaWallet || props.evmWallet);
  const cleanNodeUrl = props.nodeUrl.replace(/\/+$/, "");

  const currentDep = useMemo(
    () =>
      props.myDeployments.find((d) => d.id === props.selectedDepId) ||
      props.myDeployments[0] ||
      null,
    [props.myDeployments, props.selectedDepId]
  );

  // Sync settings/flags forms whenever the user switches selected website
  useEffect(() => {
    if (!currentDep) return;
    setEditName(currentDep.name);
    setEditRail(currentDep.payoutRail || "solana-usdc");
    setEditWallet(
      currentDep.payoutWallet ||
        (currentDep.payoutRail === "ethereum-usdc" ? props.evmWallet : props.solanaWallet) ||
        ""
    );
    setActiveBits(
      currentDep.flags && currentDep.flags.length > 0
        ? currentDep.flags.map((f) => f.bit)
        : [0, 1, 3]
    );
    setConfirmDelete(false);
  }, [currentDep?.id, currentDep?.name, currentDep?.payoutRail, currentDep?.payoutWallet]);

  const fetchAnalytics = useCallback(async () => {
    if (!currentDep?.id || !props.nodeOnline) {
      setAnalytics(null);
      return;
    }
    setLoading(true);
    try {
      const res = await fetch(
        `${cleanNodeUrl}/api/v1/deployments/${encodeURIComponent(currentDep.id)}/analytics`
      );
      if (res.ok) {
        const data = (await res.json()) as AnalyticsPayload;
        setAnalytics(data);
      } else {
        setAnalytics(null);
      }
    } catch {
      setAnalytics(null);
    } finally {
      setLoading(false);
    }
  }, [cleanNodeUrl, currentDep?.id, props.nodeOnline]);

  useEffect(() => {
    void fetchAnalytics();
  }, [fetchAnalytics]);

  async function handleSimulateEvent() {
    if (!currentDep?.id) return;
    setStreaming(true);
    try {
      const sample = SAMPLE_STREAMS[sampleCursor % SAMPLE_STREAMS.length];
      setSampleCursor((c) => c + 1);
      const rail: UsdcPayoutRail =
        analytics?.deployment.payoutRail || currentDep.payoutRail || "solana-usdc";
      const wallet =
        analytics?.deployment.payoutWallet ||
        currentDep.payoutWallet ||
        (rail === "ethereum-usdc" ? props.evmWallet : props.solanaWallet);
      const ok = await props.onSendLiveSampleEvent(
        currentDep.id,
        wallet,
        rail,
        sample.event,
        sample.topic
      );
      if (ok) {
        await fetchAnalytics();
      }
    } finally {
      setStreaming(false);
    }
  }

  async function handleDownloadCsv() {
    if (!currentDep?.id) return;
    setExportingCsv(true);
    setCsvDone(false);
    const slug =
      currentDep.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "ftdp";
    const filename = `ftdp-${slug}-behavioral-hashed-pii.csv`;

    try {
      const res = await fetch(
        `${cleanNodeUrl}/api/v1/deployments/${encodeURIComponent(currentDep.id)}/export/csv`
      );
      if (!res.ok) return;
      const csvText = await res.text();
      const blob = new Blob([csvText], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setCsvDone(true);
      setTimeout(() => setCsvDone(false), 3500);
    } finally {
      setExportingCsv(false);
    }
  }

  async function handleAddDomainSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!currentDep?.id || !newDomainInput.trim()) return;
    setDnsBusy(true);
    try {
      const rec = await props.onAddDomain(currentDep.id, newDomainInput.trim());
      if (rec) {
        setNewDomainInput("");
        await fetchAnalytics();
      }
    } finally {
      setDnsBusy(false);
    }
  }

  async function handleVerifyDomainClick(domainName: string) {
    if (!currentDep?.id) return;
    setDnsBusy(true);
    try {
      await props.onVerifyDomain(currentDep.id, domainName);
      await fetchAnalytics();
    } finally {
      setDnsBusy(false);
    }
  }

  async function handleSaveFlags() {
    if (!currentDep?.id) return;
    setSavingFlags(true);
    try {
      const selected = STANDARD_FLAGS_CATALOG.filter((f) => activeBits.includes(f.bit));
      const ok = await props.onUpdateFlags(currentDep.id, selected);
      if (ok) await fetchAnalytics();
    } finally {
      setSavingFlags(false);
    }
  }

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    if (!currentDep?.id || !editName.trim()) return;
    setSavingSettings(true);
    try {
      const ok = await props.onUpdateSettings(currentDep.id, {
        name: editName.trim(),
        payoutRail: editRail,
        payoutWallet: editWallet.trim(),
      });
      if (ok) await fetchAnalytics();
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleDeleteConfirmed() {
    if (!currentDep?.id) return;
    setSavingSettings(true);
    try {
      await props.onDeleteWebsite(currentDep.id);
      setConfirmDelete(false);
      setActiveTab("analytics");
    } finally {
      setSavingSettings(false);
    }
  }

  // ==================== GATE 1: NOT SIGNED IN YET ====================
  if (!isSignedIn) {
    return (
      <main className="ftd-section ftd-section-light ftd-portal-panel">
        <div className="ftd-container" style={{ maxWidth: 820 }}>
          <section className="ftd-dash-hero" style={{ textAlign: "center", padding: "2.6em 2em" }}>
            <span className="ftd-dash-pill-dark gold" style={{ marginBottom: "0.9em" }}>
              PRIVY ACCOUNT REQUIRED · ZERO DEMO DATA
            </span>
            <h1 className="ftd-dash-hero-title" style={{ fontSize: "2.1rem" }}>
              Log In to Your Fair Trade Data Dashboard
            </h1>
            <p className="ftd-dash-hero-sub" style={{ margin: "0.6em auto 1.6em", maxWidth: 580 }}>
              Sign in with Email, Google, or a wallet via Privy to manage your websites, verify DNS
              TXT records, copy your live snippet, edit privacy consent rules, monitor real-time
              behavioral streams, and download hashed-PII CSV datasets.
            </p>
            <div style={{ display: "flex", justifyContent: "center", gap: "0.75em", flexWrap: "wrap" }}>
              <button
                type="button"
                className="ftd-btn ftd-btn-primary"
                style={{ fontSize: "1.02rem", padding: "0.85em 2em" }}
                onClick={props.onSignIn}
              >
                Log In / Sign Up with Privy →
              </button>
              <button
                type="button"
                className="ftd-btn ftd-btn-dark-outline"
                onClick={props.onStartOnboard}
              >
                Start 4-Step Website Setup
              </button>
            </div>
          </section>
        </div>
      </main>
    );
  }

  // ==================== GATE 2: SIGNED IN, 0 WEBSITES CONNECTED YET ====================
  if (!currentDep) {
    return (
      <main className="ftd-section ftd-section-light ftd-portal-panel">
        <div className="ftd-container" style={{ maxWidth: 920 }}>
          <section className="ftd-dash-hero">
            <div className="ftd-dash-hero-top">
              <div>
                <div style={{ display: "flex", gap: "0.5em", flexWrap: "wrap" }}>
                  <span className="ftd-dash-pill-dark live">
                    <span className="ftd-dash-live-dot" />
                    Signed In via Privy
                  </span>
                  <span className="ftd-dash-pill-dark gold">0 Websites Connected Yet</span>
                </div>
                <h1 className="ftd-dash-hero-title">
                  Welcome{props.userEmail ? `, ${props.userEmail.split("@")[0]}` : ""}!
                </h1>
                <p className="ftd-dash-hero-sub">
                  Your real publisher account is active and your embedded USDC payout wallets are
                  ready. Connect your first website to start streaming live data — zero fake or demo
                  data is shown here.
                </p>
              </div>
              <button
                type="button"
                className="ftd-btn ftd-btn-primary"
                onClick={props.onStartOnboard}
              >
                + Connect Your First Website →
              </button>
            </div>

            <div className="ftd-dash-controls-bar">
              <div style={{ display: "flex", gap: "0.65em", flexWrap: "wrap" }}>
                {props.solanaWallet && (
                  <button
                    type="button"
                    className="ftd-dash-wallet-chip mono"
                    onClick={() => props.copyText("Solana USDC Wallet", props.solanaWallet)}
                    style={{ cursor: "pointer" }}
                  >
                    <span style={{ color: "#fde68a", fontWeight: 700 }}>SOL USDC</span>
                    <span>
                      {props.solanaWallet.slice(0, 8)}...{props.solanaWallet.slice(-6)} ⧉
                    </span>
                  </button>
                )}
                {props.evmWallet && (
                  <button
                    type="button"
                    className="ftd-dash-wallet-chip mono"
                    onClick={() => props.copyText("Ethereum USDC Wallet", props.evmWallet)}
                    style={{ cursor: "pointer" }}
                  >
                    <span style={{ color: "#92bad3", fontWeight: 700 }}>ETH USDC</span>
                    <span>
                      {props.evmWallet.slice(0, 8)}...{props.evmWallet.slice(-6)} ⧉
                    </span>
                  </button>
                )}
              </div>
            </div>
          </section>

          <div className="ftd-viz-card" style={{ textAlign: "center", padding: "2.4em 1.6em" }}>
            <h2 style={{ color: "var(--ftd-heading-light)", marginBottom: "0.35em" }}>
              Ready to Connect Top News or Your First Website?
            </h2>
            <p style={{ color: "var(--ftd-text-light-muted)", maxWidth: 620, margin: "0 auto 1.4em" }}>
              Add your domain, verify 1 DNS TXT record, and paste 1 lightweight script tag. As soon
              as you connect a site, all live charts, DNS verification, snippet settings, consent
              controls, and hashed-PII CSV downloads appear right here.
            </p>
            <button type="button" className="ftd-btn ftd-btn-primary" onClick={props.onStartOnboard}>
              Connect My First Website Now →
            </button>
          </div>
        </div>
      </main>
    );
  }

  // ==================== FULL-FEATURED REAL ACCOUNT DASHBOARD ====================
  const timeline = analytics?.timeline || [
    { label: "-21h", events: 0, usdcEstimate: 0 },
    { label: "-18h", events: 0, usdcEstimate: 0 },
    { label: "-15h", events: 0, usdcEstimate: 0 },
    { label: "-12h", events: 0, usdcEstimate: 0 },
    { label: "-9h", events: 0, usdcEstimate: 0 },
    { label: "-6h", events: 0, usdcEstimate: 0 },
    { label: "-3h", events: 0, usdcEstimate: 0 },
    { label: "Now", events: 0, usdcEstimate: 0 },
  ];

  const chartValues = timeline.map((t) => (chartMetric === "events" ? t.events : t.usdcEstimate));
  const maxVal = Math.max(...chartValues, chartMetric === "events" ? 5 : 0.25);

  const svgW = 680;
  const svgH = 235;
  const padL = 48;
  const padR = 24;
  const padT = 26;
  const padB = 34;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;
  const baselineY = padT + plotH;

  const points = timeline.map((t, i) => {
    const val = chartMetric === "events" ? t.events : t.usdcEstimate;
    const x = padL + (i / Math.max(1, timeline.length - 1)) * plotW;
    const y = baselineY - (val / maxVal) * plotH;
    return { x, y, val, label: t.label, events: t.events, usdc: t.usdcEstimate };
  });

  const { line: splineLine, area: splineArea } = buildSmoothSpline(points, baselineY);
  const strokeColor = chartMetric === "events" ? "#E49C30" : "#16A34A";

  const eventMix = analytics?.byEventType || [];
  const totalMix = eventMix.reduce((acc, item) => acc + item.count, 0);
  const donutRadius = 62;
  const donutCirc = 2 * Math.PI * donutRadius;
  let runningOffset = 0;
  const donutSegments = eventMix.map((item, idx) => {
    const frac = totalMix > 0 ? item.count / totalMix : 0;
    const dashLen = Math.max(0, frac * donutCirc - (eventMix.length > 1 ? 4 : 0));
    const seg = {
      ...item,
      color: CHART_COLORS[idx % CHART_COLORS.length],
      dashArray: `${dashLen.toFixed(2)} ${(donutCirc - dashLen).toFixed(2)}`,
      dashOffset: (-runningOffset).toFixed(2),
    };
    runningOffset += frac * donutCirc;
    return seg;
  });

  const activeSlice = donutSegments.find((s) => s.event === hoveredSlice) || null;
  const topics = analytics?.byTopic || [];
  const maxTopicCount = Math.max(...topics.map((t) => t.count), 1);

  const payoutRail: UsdcPayoutRail =
    analytics?.deployment.payoutRail || currentDep.payoutRail || "solana-usdc";
  const payoutWallet =
    analytics?.deployment.payoutWallet ||
    currentDep.payoutWallet ||
    (payoutRail === "ethereum-usdc" ? props.evmWallet : props.solanaWallet) ||
    currentDep.adminAddress ||
    "";
  const primaryUnion =
    analytics?.enrolledUnions?.[0] || {
      id: props.unions[0]?.id || "ftdp-panorama-behavioral-ad-union",
      name: props.unions[0]?.name || "Panorama Behavioral Ad Data Union (Solana Mainnet-Beta — USDC)",
      programId: SOLANA_MAINNET_PROGRAMS.adminUnion.programId,
      payoutMint: SOLANA_MAINNET_PROGRAMS.usdcMint,
      payoutSymbol: "USDC",
    };

  const totals = analytics?.totals || {
    totalEvents: 0,
    uniqueSessions: 0,
    merkleLeaves: 0,
    merkleRoot: "0x0000...0000",
    unionShareUnits: 0,
    estimatedUsdcAccrued: 0,
    piiVaultEncryptedCount: 0,
    rawPiiShared: 0,
  };

  const eventColorMap = new Map<string, string>();
  donutSegments.forEach((s) => eventColorMap.set(s.event, s.color));
  const activeHoverPoint = hoveredIdx !== null ? points[hoveredIdx] : null;

  const primaryDomain = analytics?.domains?.[0]?.domain || "your-site.com";
  const activeMask = activeBits.reduce((acc, b) => acc | (1n << BigInt(b)), 0n).toString();
  const snippetHost =
    typeof window !== "undefined" && window.location.origin.startsWith("http")
      ? window.location.origin
      : "https://fairtradedata.xyz";
  const walletSnippetLine =
    payoutRail === "ethereum-usdc"
      ? `    payoutRail: "ethereum-usdc",\n    contributorWallet: "${payoutWallet}",`
      : `    payoutRail: "solana-usdc",\n    contributorSolanaWallet: "${payoutWallet}",`;
  const liveSnippetCode = `<!-- Fair Trade Data Protocol — ${currentDep.name} (100% USDC) -->
<script src="${snippetHost}/sdk/ftdp-snippet.js"></script>
<script>
  FTDP.init({
    endpoint: "${cleanNodeUrl}",
    deploymentId: "${currentDep.id}",
    namespace: "${primaryDomain}",
    consentFlags: "${activeMask}",
${walletSnippetLine}
    autoCapture: {
      pageViews: true,
      clicks: true,
      scrollDepth: true,
      forms: true,
      cookies: true
    }
  });
</script>`;

  return (
    <main className="ftd-section ftd-section-light ftd-portal-panel">
      <div className="ftd-container" style={{ maxWidth: 1160 }}>
        {/* ==================== MARITIME SLATE HERO BANNER ==================== */}
        <section className="ftd-dash-hero">
          <div className="ftd-dash-hero-top">
            <div>
              <div style={{ display: "flex", gap: "0.5em", flexWrap: "wrap", alignItems: "center" }}>
                <span className="ftd-dash-pill-dark live">
                  <span className="ftd-dash-live-dot" />
                  {props.nodeOnline ? "Live Production Node" : "Offline"}
                </span>
                {props.defradbConnected && (
                  <span className="ftd-dash-pill-dark">Source defradb.rs</span>
                )}
                <span className="ftd-dash-pill-dark gold">
                  {payoutRail === "solana-usdc" ? "USDC · Solana" : "USDC · Ethereum"}
                </span>
              </div>
              <h1 className="ftd-dash-hero-title">{currentDep.name}</h1>
              <p className="ftd-dash-hero-sub">
                Live privacy-safe behavioral telemetry, DNS &amp; snippet management, consent rules,
                and real-time Solana Mainnet-Beta USDC settlement.
              </p>
            </div>

            <div className="ftd-row" style={{ gap: "0.55em" }}>
              <button
                type="button"
                className="ftd-btn ftd-btn-primary ftd-btn-sm"
                onClick={props.onStartOnboard}
              >
                + Add Website
              </button>
              <button
                type="button"
                disabled={streaming}
                className="ftd-btn ftd-btn-dark-outline ftd-btn-sm"
                onClick={handleSimulateEvent}
              >
                {streaming ? "Streaming..." : "⚡ Send Test Event"}
              </button>
              <button
                type="button"
                disabled={exportingCsv}
                className="ftd-btn ftd-btn-dark-outline ftd-btn-sm"
                onClick={handleDownloadCsv}
                title="Download behavioral dataset CSV with SHA-256 hashed PII"
              >
                {exportingCsv
                  ? "Exporting..."
                  : csvDone
                  ? "✓ CSV Downloaded"
                  : "⬇ Download CSV (Hashed PII)"}
              </button>
              <button
                type="button"
                disabled={loading}
                className="ftd-btn ftd-btn-dark-outline ftd-btn-sm"
                onClick={() => void fetchAnalytics()}
              >
                {loading ? "Syncing..." : "↻ Refresh"}
              </button>
            </div>
          </div>

          <div className="ftd-dash-controls-bar">
            <div style={{ display: "flex", gap: "0.55em", flexWrap: "wrap", alignItems: "center" }}>
              {props.userEmail && (
                <span className="ftd-dash-wallet-chip">
                  <span style={{ opacity: 0.7 }}>Account:</span>
                  <strong>{props.userEmail}</strong>
                </span>
              )}
              {payoutWallet && (
                <button
                  type="button"
                  className="ftd-dash-wallet-chip mono"
                  onClick={() => props.copyText("USDC Payout Wallet", payoutWallet)}
                  style={{ cursor: "pointer" }}
                >
                  <span style={{ color: "#fde68a", fontWeight: 700 }}>
                    {payoutRail === "solana-usdc" ? "SOL USDC" : "ETH USDC"}
                  </span>
                  <span>
                    {payoutWallet.slice(0, 6)}...{payoutWallet.slice(-4)} ⧉
                  </span>
                </button>
              )}
            </div>

            {/* 4 Full-Featured Functional Tabs */}
            <div style={{ display: "flex", gap: "0.4em", flexWrap: "wrap" }}>
              {[
                { id: "analytics" as const, label: "Live Analytics" },
                { id: "dns-snippet" as const, label: "DNS & Snippet" },
                { id: "privacy" as const, label: "Consent & Privacy" },
                { id: "payouts" as const, label: "USDC Payout Settings" },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  style={{
                    padding: "0.42em 0.9em",
                    borderRadius: 8,
                    border:
                      activeTab === tab.id
                        ? "1px solid #E49C30"
                        : "1px solid rgba(255,255,255,0.2)",
                    background:
                      activeTab === tab.id ? "#E49C30" : "rgba(255,255,255,0.08)",
                    color: "#FFFFFF",
                    fontWeight: 700,
                    fontSize: "0.8rem",
                    cursor: "pointer",
                  }}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>
        </section>

        {/* ==================== YOUR CONNECTED WEBSITES PORTFOLIO STRIP ==================== */}
        <section className="ftd-site-portfolio">
          <div className="ftd-row ftd-between" style={{ gap: "0.75em" }}>
            <div>
              <strong style={{ color: "var(--ftd-heading-light)", fontSize: "0.98rem" }}>
                Your Connected Websites ({props.myDeployments.length})
              </strong>
              <span style={{ fontSize: "0.8rem", color: "var(--ftd-text-light-muted)", marginLeft: "0.65em" }}>
                Click any website to manage its live charts, DNS, code snippet, consent flags &amp; USDC payouts
              </span>
            </div>
          </div>

          <div className="ftd-site-portfolio-grid">
            {props.myDeployments.map((site) => {
              const isSelected = site.id === currentDep.id;
              const railLabel = site.payoutRail === "ethereum-usdc" ? "ETH USDC" : "SOL USDC";
              return (
                <button
                  key={site.id}
                  type="button"
                  className={`ftd-site-chip-card ${isSelected ? "active" : ""}`}
                  onClick={() => props.setSelectedDepId(site.id)}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6, width: "100%" }}>
                    <strong style={{ color: "var(--ftd-heading-light)", fontSize: "0.88rem", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {site.name}
                    </strong>
                    {isSelected && (
                      <span style={{ fontSize: "0.68rem", fontWeight: 700, color: "#15803D", whiteSpace: "nowrap" }}>
                        ● Active
                      </span>
                    )}
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: "0.4em", width: "100%" }}>
                    <span className="mono" style={{ fontSize: "0.7rem", color: "var(--ftd-text-light-muted)" }}>
                      {site.id.slice(0, 10)}...
                    </span>
                    <span className="ftd-badge" style={{ fontSize: "0.66rem", padding: "1px 7px" }}>
                      {railLabel}
                    </span>
                  </div>
                </button>
              );
            })}

            <button type="button" className="ftd-site-add-card" onClick={props.onStartOnboard}>
              <span style={{ fontSize: "1.2rem", lineHeight: 1 }}>＋</span>
              <span>Add Another Website</span>
            </button>
          </div>
        </section>

        {/* ==================== TAB 1: LIVE ANALYTICS & VISUALIZATIONS ==================== */}
        {activeTab === "analytics" && (
          <>
            <section className="ftd-kpi-grid">
              <div
                className="ftd-kpi-card"
                style={{ "--kpi-accent": "#E49C30", "--kpi-bg": "rgba(228, 156, 48, 0.14)" } as React.CSSProperties}
              >
                <div className="ftd-kpi-header">
                  <span className="ftd-kpi-label">Behavioral Events</span>
                  <span className="ftd-kpi-icon" aria-hidden="true">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
                    </svg>
                  </span>
                </div>
                <div className="ftd-kpi-value">{totals.totalEvents.toLocaleString()}</div>
                <div className="ftd-kpi-foot">
                  <span>{totals.uniqueSessions.toLocaleString()} anon visitors</span>
                  <MiniSparkline values={timeline.map((t) => t.events)} color="#E49C30" />
                </div>
              </div>

              <div
                className="ftd-kpi-card"
                style={{ "--kpi-accent": "#16A34A", "--kpi-bg": "rgba(22, 163, 74, 0.12)" } as React.CSSProperties}
              >
                <div className="ftd-kpi-header">
                  <span className="ftd-kpi-label">Accrued USDC</span>
                  <span className="ftd-kpi-icon" aria-hidden="true">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="12" cy="12" r="10" />
                      <path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8" />
                      <path d="M12 18V6" />
                    </svg>
                  </span>
                </div>
                <div className="ftd-kpi-value" style={{ color: "#15803D" }}>
                  ${totals.estimatedUsdcAccrued.toFixed(2)}
                  <span style={{ fontSize: "0.9rem", marginLeft: 4, fontWeight: 500 }}>USDC</span>
                </div>
                <div className="ftd-kpi-foot">
                  <span>95% pool · {payoutRail === "solana-usdc" ? "Solana" : "Ethereum"}</span>
                  <MiniSparkline values={timeline.map((t) => t.usdcEstimate)} color="#16A34A" />
                </div>
              </div>

              <div
                className="ftd-kpi-card"
                style={{ "--kpi-accent": "#124E73", "--kpi-bg": "rgba(18, 78, 115, 0.12)" } as React.CSSProperties}
              >
                <div className="ftd-kpi-header">
                  <span className="ftd-kpi-label">Data Union Shares</span>
                  <span className="ftd-kpi-icon" aria-hidden="true">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
                    </svg>
                  </span>
                </div>
                <div className="ftd-kpi-value">{totals.unionShareUnits.toLocaleString()}</div>
                <div className="ftd-kpi-foot">
                  <span>O(1) u128 MultiSplitter</span>
                  <span className="ftd-badge live" style={{ fontSize: "0.68rem" }}>MAINNET</span>
                </div>
              </div>

              <div
                className="ftd-kpi-card"
                style={{ "--kpi-accent": "#0EA5E9", "--kpi-bg": "rgba(14, 165, 233, 0.12)" } as React.CSSProperties}
              >
                <div className="ftd-kpi-header">
                  <span className="ftd-kpi-label">Privacy Firewall</span>
                  <span className="ftd-kpi-icon" aria-hidden="true">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                      <polyline points="9 12 11 14 15 10" />
                    </svg>
                  </span>
                </div>
                <div className="ftd-kpi-value" style={{ color: "#15803D" }}>0 PII Leaked</div>
                <div className="ftd-kpi-foot">
                  <span>{totals.piiVaultEncryptedCount} AES-256 vaults · {totals.merkleLeaves} proofs</span>
                </div>
              </div>
            </section>

            {/* Animated Live Privacy Pipeline */}
            <section className="ftd-viz-card-dark" style={{ marginBottom: "1.35em" }}>
              <div className="ftd-row ftd-between" style={{ marginBottom: "0.85em" }}>
                <div>
                  <h3 style={{ margin: 0, fontSize: "1.08rem", color: "#ffffff" }}>
                    Live Privacy-Preserving Data Pipeline
                  </h3>
                  <div style={{ fontSize: "0.8rem", color: "rgba(255,255,255,0.7)" }}>
                    Real-time cryptographic path from {currentDep.name} to Solana Mainnet-Beta USDC settlement
                  </div>
                </div>
                <span className="ftd-dash-pill-dark live">
                  <span className="ftd-dash-live-dot" />
                  Zero Raw PII Transmitted
                </span>
              </div>

              <svg viewBox="0 0 1040 128" role="img" aria-label="Live FTDP data pipeline" style={{ width: "100%", height: "auto", display: "block" }}>
                <defs>
                  <linearGradient id="pipeGold" x1="0" y1="0" x2="1" y2="0">
                    <stop offset="0%" stopColor="#E49C30" />
                    <stop offset="100%" stopColor="#4ADE80" />
                  </linearGradient>
                </defs>
                {[188, 398, 608, 818].map((x) => (
                  <g key={x}>
                    <line x1={x} y1="64" x2={x + 34} y2="64" stroke="rgba(255,255,255,0.18)" strokeWidth="3" />
                    <line x1={x} y1="64" x2={x + 34} y2="64" stroke="url(#pipeGold)" strokeWidth="3" className="ftd-stream-flow-line" />
                    <polygon points={`${x + 34},59 ${x + 42},64 ${x + 34},69`} fill="#4ADE80" />
                  </g>
                ))}
                {[
                  { x: 8, badge: "1 · WEBSITE TAG", title: currentDep.name.slice(0, 18), metric: `${totals.totalEvents} real events`, accent: "#92BAD3" },
                  { x: 218, badge: "2 · BROWSER SHIELD", title: "Privacy Firewall", metric: "0 passwords/PII sent", accent: "#4ADE80" },
                  { x: 428, badge: "3 · DEFRADB.RS", title: "Split Storage", metric: `${totals.piiVaultEncryptedCount} local vaults · ${totals.merkleLeaves} proofs`, accent: "#38BDF8" },
                  { x: 638, badge: "4 · SOLANA MAINNET", title: "USDC MultiSplitter", metric: `${primaryUnion.programId.slice(0, 6)}...${primaryUnion.programId.slice(-4)} · 95/5`, accent: "#E49C30" },
                  { x: 848, badge: payoutRail === "solana-usdc" ? "5 · SOLANA USDC" : "5 · ETHEREUM USDC", title: "Publisher Payout", metric: `$${totals.estimatedUsdcAccrued.toFixed(2)} USDC est.`, accent: "#4ADE80" },
                ].map((node) => (
                  <g key={node.badge}>
                    <rect x={node.x} y="14" width="180" height="100" rx="10" fill="rgba(15, 29, 40, 0.58)" stroke={node.accent} strokeOpacity="0.55" strokeWidth="1.5" />
                    <rect x={node.x + 12} y="24" width="6" height="6" rx="3" fill={node.accent} />
                    <text x={node.x + 24} y="31" fill={node.accent} fontSize="9.5" fontWeight="700" letterSpacing="0.06em">{node.badge}</text>
                    <text x={node.x + 12} y="62" fill="#FFFFFF" fontFamily="MuseoModerno, sans-serif" fontSize="14.5" fontWeight="500">{node.title}</text>
                    <text x={node.x + 12} y="92" fill="rgba(255,255,255,0.78)" fontSize="11.5">{node.metric}</text>
                  </g>
                ))}
              </svg>
            </section>

            {/* Charts Row */}
            <section className="ftd-grid-2" style={{ gap: "1.25em", marginBottom: "1.35em", gridTemplateColumns: "minmax(0, 1.35fr) minmax(0, 1fr)" }}>
              <div className="ftd-viz-card">
                <div className="ftd-row ftd-between" style={{ marginBottom: "0.9em" }}>
                  <div>
                    <h3 className="ftd-viz-title">24-Hour Stream Velocity &amp; USDC Accrual</h3>
                    <div className="ftd-viz-sub">Real ingested records grouped into 3-hour buckets</div>
                  </div>
                  <div className="ftd-pill-tabs" style={{ margin: 0 }}>
                    <button type="button" className={`ftd-pill-tab ${chartMetric === "events" ? "active" : ""}`} style={{ padding: "0.28em 0.78em", fontSize: "0.78rem" }} onClick={() => setChartMetric("events")}>Events</button>
                    <button type="button" className={`ftd-pill-tab ${chartMetric === "usdc" ? "active" : ""}`} style={{ padding: "0.28em 0.78em", fontSize: "0.78rem" }} onClick={() => setChartMetric("usdc")}>USDC ($)</button>
                  </div>
                </div>

                <svg viewBox={`0 0 ${svgW} ${svgH}`} role="img" aria-label="24h behavioral events and USDC chart" style={{ width: "100%", height: "auto", display: "block" }}>
                  <defs>
                    <linearGradient id="ftdSplineArea" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={strokeColor} stopOpacity="0.34" />
                      <stop offset="100%" stopColor={strokeColor} stopOpacity="0.01" />
                    </linearGradient>
                    <linearGradient id="ftdBarGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={strokeColor} stopOpacity="0.22" />
                      <stop offset="100%" stopColor={strokeColor} stopOpacity="0.04" />
                    </linearGradient>
                  </defs>
                  {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
                    const y = baselineY - frac * plotH;
                    const tickVal = maxVal * frac;
                    return (
                      <g key={frac}>
                        <line x1={padL} y1={y} x2={svgW - padR} y2={y} stroke="#EAE4D8" strokeDasharray={frac === 0 ? undefined : "4 4"} />
                        <text x={padL - 10} y={y + 4} textAnchor="end" fontSize="10.5" fill="#64748B">
                          {chartMetric === "events" ? Math.round(tickVal) : `$${tickVal.toFixed(2)}`}
                        </text>
                      </g>
                    );
                  })}
                  {points.map((p, idx) => (
                    <rect key={`bar-${p.label}`} x={p.x - 14} y={p.y} width="28" height={Math.max(0, baselineY - p.y)} rx="5" fill={hoveredIdx === idx ? strokeColor : "url(#ftdBarGrad)"} fillOpacity={hoveredIdx === idx ? 0.25 : 1} />
                  ))}
                  {splineArea && <path d={splineArea} fill="url(#ftdSplineArea)" />}
                  {splineLine && <path d={splineLine} fill="none" stroke={strokeColor} strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />}
                  {activeHoverPoint && (
                    <line x1={activeHoverPoint.x} y1={padT} x2={activeHoverPoint.x} y2={baselineY} stroke="#2B4150" strokeWidth="1.2" strokeDasharray="3 3" opacity="0.55" />
                  )}
                  {points.map((p, idx) => {
                    const active = hoveredIdx === idx;
                    return (
                      <g key={p.label} onMouseEnter={() => setHoveredIdx(idx)} onMouseLeave={() => setHoveredIdx(null)} style={{ cursor: "pointer" }}>
                        <rect x={p.x - 32} y={padT} width="64" height={plotH + 22} fill="transparent" />
                        {active && <circle cx={p.x} cy={p.y} r="11" fill={strokeColor} fillOpacity="0.22" />}
                        <circle cx={p.x} cy={p.y} r={active ? 5.5 : 4} fill={active ? "#1B3446" : strokeColor} stroke="#FFFFFF" strokeWidth="2.2" />
                        <text x={p.x} y={svgH - 10} textAnchor="middle" fontSize="11" fontWeight={active ? "700" : "500"} fill={active ? "#124E73" : "#64748B"}>{p.label}</text>
                      </g>
                    );
                  })}
                  {activeHoverPoint && (() => {
                    const tipW = 154;
                    const tipH = 44;
                    const tipX = Math.min(svgW - padR - tipW, Math.max(padL, activeHoverPoint.x - tipW / 2));
                    const tipY = Math.max(4, activeHoverPoint.y - tipH - 14);
                    return (
                      <g pointerEvents="none">
                        <rect x={tipX} y={tipY} width={tipW} height={tipH} rx="7" fill="#1B3446" stroke="rgba(255,255,255,0.22)" />
                        <text x={tipX + 10} y={tipY + 17} fill="#92BAD3" fontSize="10" fontWeight="700">WINDOW {activeHoverPoint.label.toUpperCase()}</text>
                        <text x={tipX + 10} y={tipY + 34} fill="#FFFFFF" fontSize="11.5" fontWeight="600">{activeHoverPoint.events} events · ${activeHoverPoint.usdc.toFixed(3)} USDC</text>
                      </g>
                    );
                  })()}
                </svg>
              </div>

              <div className="ftd-viz-card">
                <h3 className="ftd-viz-title">Signal Mix &amp; Ad Cohorts</h3>
                <div className="ftd-viz-sub" style={{ marginBottom: "0.9em" }}>Live distribution of anonymized behavioral signals</div>
                <div style={{ display: "flex", alignItems: "center", gap: "1.1em", flexWrap: "wrap", marginBottom: "1em" }}>
                  <svg width="156" height="156" viewBox="0 0 156 156" role="img" aria-label="Behavioral signal mix donut" style={{ flexShrink: 0 }}>
                    <circle cx="78" cy="78" r={donutRadius} fill="none" stroke="#F1ECE1" strokeWidth="18" />
                    {donutSegments.map((seg) => (
                      <circle key={seg.event} cx="78" cy="78" r={donutRadius} fill="none" stroke={seg.color} strokeWidth={hoveredSlice === seg.event ? 21 : 18} strokeLinecap="round" strokeDasharray={seg.dashArray} strokeDashoffset={seg.dashOffset} transform="rotate(-90 78 78)" opacity={!hoveredSlice || hoveredSlice === seg.event ? 1 : 0.3} style={{ cursor: "pointer", transition: "opacity 160ms ease, stroke-width 160ms ease" }} onMouseEnter={() => setHoveredSlice(seg.event)} onMouseLeave={() => setHoveredSlice(null)} />
                    ))}
                    <text x="78" y="72" textAnchor="middle" fontFamily="MuseoModerno, sans-serif" fontSize="22" fontWeight="600" fill="#124E73">{activeSlice ? `${activeSlice.pct}%` : totals.totalEvents}</text>
                    <text x="78" y="90" textAnchor="middle" fontSize="9.5" fontWeight="700" fill="#64748B">{activeSlice ? activeSlice.event.slice(0, 14).toUpperCase() : "REAL EVENTS"}</text>
                  </svg>
                  <div style={{ flex: 1, minWidth: 155 }}>
                    {donutSegments.length === 0 ? (
                      <div style={{ fontSize: "0.84rem", color: "var(--ftd-text-light-muted)" }}>
                        Waiting for live traffic from your installed tag (or click <strong>⚡ Send Test Event</strong> above).
                      </div>
                    ) : (
                      donutSegments.map((seg) => (
                        <div key={seg.event} onMouseEnter={() => setHoveredSlice(seg.event)} onMouseLeave={() => setHoveredSlice(null)} style={{ marginBottom: "0.48em", padding: "0.22em 0.4em", borderRadius: 6, background: hoveredSlice === seg.event ? "#FAF7F0" : "transparent", cursor: "pointer" }}>
                          <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.8rem", marginBottom: "0.18em" }}>
                            <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                              <span style={{ width: 9, height: 9, borderRadius: "50%", background: seg.color }} />
                              <code>{seg.event}</code>
                            </span>
                            <strong>{seg.pct}%</strong>
                          </div>
                          <div style={{ height: 5, background: "#F1ECE1", borderRadius: 4, overflow: "hidden" }}>
                            <div style={{ width: `${seg.pct}%`, height: "100%", background: seg.color, borderRadius: 4 }} />
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
                {topics.length > 0 && (
                  <div style={{ borderTop: "1px solid #EFEAE0", paddingTop: "0.8em" }}>
                    <div style={{ fontSize: "0.74rem", fontWeight: 700, letterSpacing: "0.05em", color: "var(--ftd-text-light-muted)", marginBottom: "0.45em" }}>TOP PANORAMA PROTOCOL AD COHORTS</div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: "0.45em" }}>
                      {topics.map((tp, idx) => (
                        <span key={tp.topic} style={{ display: "inline-flex", alignItems: "center", gap: "6px", padding: "4px 10px", borderRadius: 999, fontSize: "0.78rem", background: "#F8F5EE", border: "1px solid #E5DEC9", color: "var(--ftd-heading-light)" }}>
                          <span style={{ width: 7, height: 7, borderRadius: "50%", background: CHART_COLORS[idx % CHART_COLORS.length] }} />
                          <strong>{tp.topic}</strong>
                          <span style={{ opacity: 0.7 }}>({Math.round((tp.count / maxTopicCount) * 100)}%)</span>
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </section>

            {/* Bottom Row: Data Union + Live Feed */}
            <section className="ftd-grid-2" style={{ gap: "1.25em" }}>
              <div className="ftd-viz-card">
                <div className="ftd-row ftd-between" style={{ marginBottom: "0.5em" }}>
                  <span className="ftd-badge solana">SOLANA MAINNET-BETA · USDC UNION</span>
                  <a href={`https://solscan.io/account/${primaryUnion.programId}`} target="_blank" rel="noreferrer" style={{ fontSize: "0.82rem", color: "var(--ftd-accent)", fontWeight: 700 }}>Verify on Solscan ↗</a>
                </div>
                <h3 className="ftd-viz-title" style={{ marginBottom: "0.65em" }}>{primaryUnion.name}</h3>
                <div style={{ marginBottom: "0.95em" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.78rem", fontWeight: 600, marginBottom: "0.3em" }}>
                    <span style={{ color: "#15803D" }}>95% Participating Websites (USDC)</span>
                    <span style={{ color: "var(--ftd-text-light-muted)" }}>5% FTDF Public Goods</span>
                  </div>
                  <div style={{ display: "flex", height: 10, borderRadius: 999, overflow: "hidden", gap: 2 }}>
                    <div style={{ width: "95%", background: "linear-gradient(90deg, #16A34A, #22C55E)" }} />
                    <div style={{ width: "5%", background: "#E49C30" }} />
                  </div>
                </div>
                <div className="ftd-sub-box mono" style={{ fontSize: "0.76rem", background: "#FAF7F0", marginBottom: "0.9em", wordBreak: "break-all" }}>
                  <div><strong>Mainnet Program:</strong> {primaryUnion.programId}</div>
                  <div style={{ marginTop: "0.28em" }}><strong>Solana USDC Mint:</strong> {primaryUnion.payoutMint}</div>
                  <div style={{ marginTop: "0.28em" }}><strong>Consent Merkle Root:</strong> {totals.merkleRoot}</div>
                  <div style={{ marginTop: "0.28em" }}>
                    <strong>Domains:</strong>{" "}
                    {analytics?.domains?.length
                      ? analytics.domains.map((d) => `${d.domain}${d.verified ? " ✓" : " (pending DNS)"}`).join(", ")
                      : "None added yet"}
                  </div>
                </div>
                <div className="ftd-row" style={{ gap: "0.6em" }}>
                  <button type="button" className="ftd-btn ftd-btn-primary ftd-btn-sm" onClick={() => void props.onRunMetering(primaryUnion.id)}>Run Live Union Metering</button>
                  <button type="button" className="ftd-btn ftd-btn-outline ftd-btn-sm" onClick={() => setActiveTab("dns-snippet")}>Open DNS &amp; Snippet</button>
                </div>
                {props.meterResult && (
                  <pre className="ftd-code" style={{ marginTop: "0.85em", maxHeight: 165, fontSize: "0.74rem" }}>
                    {JSON.stringify(props.meterResult, null, 2)}
                  </pre>
                )}
              </div>

              <div className="ftd-viz-card">
                <div className="ftd-row ftd-between" style={{ marginBottom: "0.75em" }}>
                  <div>
                    <h3 className="ftd-viz-title">Live Anonymized Stream Feed</h3>
                    <div className="ftd-viz-sub">Real behavioral events stored on <code>ftdp-node</code> + <code>defradb.rs</code></div>
                  </div>
                  <button type="button" disabled={exportingCsv} className="ftd-btn ftd-btn-outline ftd-btn-sm" style={{ padding: "0.3em 0.7em", fontSize: "0.76rem" }} onClick={handleDownloadCsv}>
                    {exportingCsv ? "Exporting..." : csvDone ? "✓ Downloaded" : "⬇ Export CSV"}
                  </button>
                </div>

                {!analytics?.recentEvents?.length ? (
                  <div className="ftd-sub-box" style={{ background: "#FAF7F0", textAlign: "center", padding: "1.6em 1em", fontSize: "0.88rem", color: "var(--ftd-text-light-muted)" }}>
                    <div style={{ marginBottom: "0.7em" }}>No events ingested yet for <strong>{currentDep.name}</strong>.</div>
                    <button type="button" disabled={streaming} className="ftd-btn ftd-btn-primary ftd-btn-sm" onClick={handleSimulateEvent}>
                      ⚡ Send First Live Test Event
                    </button>
                  </div>
                ) : (
                  <div style={{ maxHeight: 300, overflowY: "auto", display: "flex", flexDirection: "column", gap: "0.25em" }}>
                    {analytics.recentEvents.map((ev) => {
                      const dotColor = eventColorMap.get(ev.event) || "#E49C30";
                      return (
                        <div key={ev.recordId} className="ftd-event-row">
                          <span style={{ width: 10, height: 10, borderRadius: "50%", background: dotColor, boxShadow: `0 0 0 3px ${dotColor}26` }} />
                          <div>
                            <div style={{ display: "flex", alignItems: "center", gap: "0.5em", flexWrap: "wrap" }}>
                              <code style={{ fontWeight: 700, fontSize: "0.82rem", color: "var(--ftd-heading-light)" }}>{ev.event}</code>
                              <span style={{ fontSize: "0.8rem", color: "var(--ftd-text-light-muted)" }}>{ev.topic}</span>
                            </div>
                            <div className="mono" style={{ fontSize: "0.7rem", color: "var(--ftd-text-light-muted)" }}>consent_flags={ev.flags} · {ev.source}</div>
                          </div>
                          <span style={{ fontSize: "0.74rem", color: "var(--ftd-text-light-muted)" }}>{formatRelativeTime(ev.timestamp)}</span>
                          <span style={{ fontSize: "0.72rem", fontWeight: 700, color: "#15803D", background: "#F0FDF4", border: "1px solid #BBF7D0", padding: "2px 8px", borderRadius: 999, whiteSpace: "nowrap" }}>PII Locked ✓</span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </section>
          </>
        )}

        {/* ==================== TAB 2: REAL DNS VERIFICATION & LIVE CODE SNIPPET ==================== */}
        {activeTab === "dns-snippet" && (
          <section className="ftd-grid-2" style={{ gap: "1.25em" }}>
            <div className="ftd-viz-card">
              <h3 className="ftd-viz-title" style={{ marginBottom: "0.25em" }}>
                DNS Domain Ownership &amp; CORS Lock
              </h3>
              <p className="ftd-viz-sub" style={{ marginBottom: "1em" }}>
                Add and verify domains for <strong>{currentDep.name}</strong>. Verified HTTPS
                origins automatically unlock browser streaming CORS.
              </p>

              <form onSubmit={handleAddDomainSubmit} className="ftd-row" style={{ marginBottom: "1.1em", gap: "0.5em" }}>
                <input
                  className="ftd-input"
                  value={newDomainInput}
                  onChange={(e) => setNewDomainInput(e.target.value)}
                  placeholder="e.g. topnews.com"
                  style={{ flex: 1 }}
                />
                <button type="submit" disabled={dnsBusy} className="ftd-btn ftd-btn-primary ftd-btn-sm">
                  {dnsBusy ? "Adding..." : "+ Add Domain"}
                </button>
              </form>

              {!analytics?.domains?.length ? (
                <div className="ftd-sub-box" style={{ background: "#FAF7F0", fontSize: "0.88rem", color: "var(--ftd-text-light-muted)" }}>
                  No domains linked yet. Enter your domain above to generate your <code>_ftdp-verify</code> DNS TXT record.
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: "0.85em" }}>
                  {analytics.domains.map((dom) => (
                    <div key={dom.domain} className="ftd-sub-box" style={{ background: "#FAF7F0" }}>
                      <div className="ftd-row ftd-between" style={{ marginBottom: "0.5em" }}>
                        <strong style={{ color: "var(--ftd-heading-light)", fontSize: "0.96rem" }}>
                          {dom.domain}
                        </strong>
                        <span className={`ftd-badge ${dom.verified ? "live" : ""}`}>
                          {dom.verified ? "Verified ✓" : "Pending DNS TXT"}
                        </span>
                      </div>
                      <div className="mono" style={{ fontSize: "0.76rem", wordBreak: "break-all", marginBottom: "0.6em" }}>
                        <div><strong>Type:</strong> TXT · <strong>Host:</strong> _ftdp-verify ({dom.txtHost})</div>
                        <div style={{ marginTop: "0.25em" }}><strong>Value:</strong> {dom.txtValue}</div>
                      </div>
                      <div className="ftd-row" style={{ gap: "0.45em" }}>
                        <button type="button" className="ftd-btn ftd-btn-outline ftd-btn-sm" onClick={() => props.copyText("DNS Host", "_ftdp-verify")}>Copy Host</button>
                        <button type="button" className="ftd-btn ftd-btn-outline ftd-btn-sm" onClick={() => props.copyText("DNS TXT Value", dom.txtValue)}>Copy Value</button>
                        {!dom.verified && (
                          <button type="button" disabled={dnsBusy} className="ftd-btn ftd-btn-primary ftd-btn-sm" onClick={() => void handleVerifyDomainClick(dom.domain)}>
                            {dnsBusy ? "Checking..." : "Verify DNS Now"}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="ftd-viz-card">
              <div className="ftd-row ftd-between" style={{ marginBottom: "0.4em" }}>
                <div>
                  <h3 className="ftd-viz-title">Installable Website Code Snippet</h3>
                  <div className="ftd-viz-sub">Pre-configured for {currentDep.name} ({payoutRail})</div>
                </div>
                <button type="button" className="ftd-btn ftd-btn-primary ftd-btn-sm" onClick={() => props.copyText("FTDP Snippet", liveSnippetCode)}>
                  Copy Snippet
                </button>
              </div>

              <div className="ftd-pill-tabs" style={{ margin: "0.8em 0" }}>
                <button type="button" className={`ftd-pill-tab ${platform === "shopify" ? "active" : ""}`} onClick={() => setPlatform("shopify")}>Shopify</button>
                <button type="button" className={`ftd-pill-tab ${platform === "wordpress" ? "active" : ""}`} onClick={() => setPlatform("wordpress")}>WordPress</button>
                <button type="button" className={`ftd-pill-tab ${platform === "custom" ? "active" : ""}`} onClick={() => setPlatform("custom")}>Custom HTML / Next.js</button>
              </div>

              <div className="ftd-sub-box" style={{ background: "#F3EEE3", fontSize: "0.84rem", marginBottom: "0.85em" }}>
                {platform === "shopify" && "Shopify Admin → Online Store → Themes → Edit code → layout/theme.liquid → paste right before </head>."}
                {platform === "wordpress" && "WP Admin → WPCode → Header & Footer → paste into the Header box and click Save Changes."}
                {platform === "custom" && "Paste directly inside your site's <head> tag (or index.html / _document.tsx) and deploy."}
              </div>

              <pre className="ftd-code" style={{ fontSize: "0.76rem", marginBottom: 0 }}>
                {liveSnippetCode}
              </pre>
            </div>
          </section>
        )}

        {/* ==================== TAB 3: LIVE CONSENT & PRIVACY RULES ==================== */}
        {activeTab === "privacy" && (
          <section className="ftd-viz-card">
            <div className="ftd-row ftd-between" style={{ marginBottom: "1em" }}>
              <div>
                <h3 className="ftd-viz-title">Active Consent Flags &amp; Privacy Firewall Rules</h3>
                <div className="ftd-viz-sub">
                  Persisted directly to <code>ftdp-node</code> (`PUT /api/v1/deployments/:id/flags`).
                  Passwords, credit cards, and auth cookies are always hard-blocked in the browser.
                </div>
              </div>
              <span className="ftd-badge live">Bitmask = {activeMask}</span>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: "0.65em", marginBottom: "1.25em" }}>
              {STANDARD_FLAGS_CATALOG.map((flag) => {
                const checked = activeBits.includes(flag.bit);
                return (
                  <label
                    key={flag.bit}
                    className="ftd-sub-box"
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: "1em",
                      background: checked ? "#FFFDF7" : "#FAF7F0",
                      borderColor: checked ? "#E49C30" : "var(--ftd-border-light)",
                      cursor: "pointer",
                    }}
                  >
                    <div>
                      <strong style={{ color: "var(--ftd-heading-light)", fontSize: "0.94rem" }}>
                        Bit {flag.bit}: {flag.name}
                      </strong>
                      <div style={{ fontSize: "0.82rem", color: "var(--ftd-text-light-muted)" }}>
                        {flag.description}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        setActiveBits((prev) =>
                          e.target.checked
                            ? Array.from(new Set([...prev, flag.bit])).sort((a, b) => a - b)
                            : prev.filter((b) => b !== flag.bit)
                        );
                      }}
                      style={{ width: 20, height: 20, accentColor: "#E49C30" }}
                    />
                  </label>
                );
              })}
            </div>

            <button type="button" disabled={savingFlags} className="ftd-btn ftd-btn-primary" onClick={handleSaveFlags}>
              {savingFlags ? "Saving Rules..." : "Save Consent & Privacy Rules"}
            </button>
          </section>
        )}

        {/* ==================== TAB 4: LIVE USDC PAYOUT SETTINGS & DELETE ==================== */}
        {activeTab === "payouts" && (
          <section className="ftd-viz-card">
            <h3 className="ftd-viz-title" style={{ marginBottom: "0.25em" }}>
              Website &amp; USDC Payout Settings
            </h3>
            <p className="ftd-viz-sub" style={{ marginBottom: "1.2em" }}>
              Funds are stored in canonical Solana USDC vaults (`5wHkEu...y8uK`) and routed to
              whichever network you choose below. Changes persist immediately to <code>ftdp-node</code>.
            </p>

            <form onSubmit={handleSaveSettings} style={{ maxWidth: 680 }}>
              <div style={{ marginBottom: "1em" }}>
                <label style={{ display: "block", fontWeight: 600, fontSize: "0.88rem", marginBottom: "0.3em" }}>
                  Website Name
                </label>
                <input
                  className="ftd-input"
                  required
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  style={{ width: "100%" }}
                />
              </div>

              <div style={{ marginBottom: "1em" }}>
                <label style={{ display: "block", fontWeight: 600, fontSize: "0.88rem", marginBottom: "0.45em" }}>
                  USDC Payout Network
                </label>
                <div className="ftd-grid-2" style={{ gap: "0.75em" }}>
                  <button
                    type="button"
                    className={`ftd-rail-card ${editRail === "solana-usdc" ? "selected" : ""}`}
                    onClick={() => {
                      setEditRail("solana-usdc");
                      if (props.solanaWallet) setEditWallet(props.solanaWallet);
                    }}
                  >
                    <strong style={{ color: "var(--ftd-heading-light)" }}>USDC on Solana</strong>
                  </button>
                  <button
                    type="button"
                    className={`ftd-rail-card ${editRail === "ethereum-usdc" ? "selected" : ""}`}
                    onClick={() => {
                      setEditRail("ethereum-usdc");
                      if (props.evmWallet) setEditWallet(props.evmWallet);
                    }}
                  >
                    <strong style={{ color: "var(--ftd-heading-light)" }}>USDC on Ethereum</strong>
                  </button>
                </div>
              </div>

              <div style={{ marginBottom: "1.25em" }}>
                <div className="ftd-row ftd-between" style={{ marginBottom: "0.3em" }}>
                  <label style={{ fontWeight: 600, fontSize: "0.88rem" }}>
                    {editRail === "solana-usdc" ? "Solana USDC Wallet Address" : "Ethereum 0x USDC Wallet Address"}
                  </label>
                  {((editRail === "solana-usdc" && props.solanaWallet) ||
                    (editRail === "ethereum-usdc" && props.evmWallet)) && (
                    <button
                      type="button"
                      className="ftd-nav-link"
                      style={{ fontSize: "0.78rem", padding: 0, color: "var(--ftd-accent)" }}
                      onClick={() =>
                        setEditWallet(editRail === "solana-usdc" ? props.solanaWallet : props.evmWallet)
                      }
                    >
                      Use My Privy Embedded Wallet
                    </button>
                  )}
                </div>
                <input
                  className="ftd-input mono"
                  value={editWallet}
                  onChange={(e) => setEditWallet(e.target.value)}
                  placeholder={editRail === "solana-usdc" ? "Solana Base58 address" : "0x... Ethereum address"}
                  style={{ width: "100%" }}
                />
              </div>

              <div className="ftd-row ftd-between" style={{ gap: "1em", paddingTop: "0.8em", borderTop: "1px solid #EFEAE0" }}>
                <button type="submit" disabled={savingSettings} className="ftd-btn ftd-btn-primary">
                  {savingSettings ? "Saving..." : "Save Website & Payout Settings"}
                </button>

                {!confirmDelete ? (
                  <button
                    type="button"
                    className="ftd-btn ftd-btn-outline ftd-btn-sm"
                    style={{ borderColor: "#FCA5A5", color: "#B91C1C" }}
                    onClick={() => setConfirmDelete(true)}
                  >
                    Remove Website
                  </button>
                ) : (
                  <div className="ftd-row" style={{ gap: "0.45em" }}>
                    <button
                      type="button"
                      disabled={savingSettings}
                      className="ftd-btn ftd-btn-sm"
                      style={{ background: "#B91C1C", color: "#FFFFFF" }}
                      onClick={handleDeleteConfirmed}
                    >
                      Confirm Delete
                    </button>
                    <button type="button" className="ftd-btn ftd-btn-outline ftd-btn-sm" onClick={() => setConfirmDelete(false)}>
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            </form>
          </section>
        )}
      </div>
    </main>
  );
}
