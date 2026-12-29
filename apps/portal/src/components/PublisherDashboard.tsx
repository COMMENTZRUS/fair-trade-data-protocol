import React, { useCallback, useEffect, useMemo, useState } from "react";
import { FtdpApiClient } from "../lib/api";
import {
  computeFlagMask,
  DEFAULT_CONSENT_BITS,
  SOLANA_MAINNET_PROGRAMS,
  STANDARD_CONSENT_FLAGS,
} from "../lib/constants";
import { slugify, truncateAddress } from "../lib/format";
import { buildSnippetCode } from "../lib/snippet";
import { SiteOwnerGuideBar } from "./SiteOwnerGuideBar";
import {
  AnalyticsPayload,
  ConsentFlagDefinition,
  DataUnion,
  Deployment,
  DomainRecord,
  UsdcPayoutRail,
} from "../lib/types";
import { AnalyticsTab } from "./dashboard/AnalyticsTab";
import { DnsSnippetTab } from "./dashboard/DnsSnippetTab";
import { ConsentRulesTab } from "./dashboard/ConsentRulesTab";
import { PayoutSettingsTab } from "./dashboard/PayoutSettingsTab";
import { AgentEconomyTab } from "./dashboard/AgentEconomyTab";
import { TalkToYourDataTab } from "./dashboard/TalkToYourDataTab";
import { HistoricalImportTab } from "./dashboard/HistoricalImportTab";
import { PrivateUnionsDashboardTab } from "./dashboard/PrivateUnionsDashboardTab";
import { CleanRoomsDashboardTab } from "./dashboard/CleanRoomsDashboardTab";
import { ComplianceProofsPage } from "./ComplianceProofsPage";
import { DataUnionChatHub } from "./DataUnionChatHub";

interface PublisherDashboardProps {
  api: FtdpApiClient;
  nodeUrl: string;
  allowCustomOriginJwt?: boolean;
  nodeOnline: boolean;
  defradbConnected: boolean;
  authenticated: boolean;
  hasBearerJwt?: boolean;
  authJwt?: string;
  userEmail: string;
  solanaWallet: string;
  evmWallet: string;
  myDeployments: Deployment[];
  selectedDepId: string;
  setSelectedDepId: (id: string) => void;
  unions: DataUnion[];
  onSignIn: () => void;
  onStartOnboard: () => void;
  onOpenPrivateUnions?: () => void;
  onOpenCleanRooms?: () => void;
  onOpenComplianceProofs?: () => void;
  onOpenDevelopers?: () => void;
  onAddDomain: (deploymentId: string, domain: string) => Promise<DomainRecord | null>;
  onVerifyDomain: (deploymentId: string, domain: string) => Promise<DomainRecord | null>;
  onUpdateFlags: (deploymentId: string, flags: ConsentFlagDefinition[]) => Promise<boolean>;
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
    topic?: string,
    extraAnon?: Record<string, unknown>
  ) => Promise<boolean>;
  onRunMetering: (unionId: string) => Promise<void>;
  meterResult: Record<string, unknown> | null;
  copyText: (label: string, text: string) => void;
  notify: (text: string, isError?: boolean) => void;
}

type DashTab =
  | "analytics"
  | "union-chat"
  | "import"
  | "agents"
  | "private-unions"
  | "clean-rooms"
  | "compliance"
  | "dns-snippet"
  | "privacy"
  | "payouts";

type Gate2Tab = "setup" | "private-unions" | "clean-rooms" | "compliance" | "chat";

const SAMPLE_STREAMS: Array<{ event: string; topic: string; extra: Record<string, unknown> }> = [
  {
    event: "article_read_complete",
    topic: "artificial-intelligence",
    extra: {
      maxScrollPct: 92,
      activeReadSeconds: 68,
      isReturningReader: true,
      visitCount: 4,
      deviceClass: "desktop",
      trafficChannel: "social",
      timeOfDayBucket: "morning",
      language: "en-US",
    },
  },
  {
    event: "outbound_click",
    topic: "finance",
    extra: {
      destinationHost: "reuters.com",
      destinationPath: "/markets/us-rates-outlook",
      deviceClass: "mobile",
      trafficChannel: "search",
      timeOfDayBucket: "afternoon",
      language: "en-GB",
    },
  },
  {
    event: "page_view",
    topic: "world-news",
    extra: {
      isReturningReader: false,
      visitCount: 1,
      deviceClass: "desktop",
      trafficChannel: "newsletter",
      timeOfDayBucket: "evening",
      language: "de-DE",
      isSpaNavigation: true,
    },
  },
  {
    event: "search_query",
    topic: "technology",
    extra: {
      query: "ai chips energy demand",
      deviceClass: "tablet",
      trafficChannel: "direct",
      timeOfDayBucket: "night",
      language: "ja-JP",
    },
  },
  {
    event: "scroll_depth",
    topic: "climate-tech",
    extra: {
      maxScrollPct: 84,
      activeReadSeconds: 51,
      isReturningReader: true,
      visitCount: 3,
      deviceClass: "mobile",
      trafficChannel: "referral",
      timeOfDayBucket: "afternoon",
      language: "en-CA",
    },
  },
];

export function PublisherDashboard(props: PublisherDashboardProps) {
  const [activeTab, setActiveTab] = useState<DashTab>("analytics");
  const [gate2Tab, setGate2Tab] = useState<Gate2Tab>("setup");
  const hadDepRef = React.useRef(false);
  const analyticsReqIdRef = React.useRef(0);
  const [siteFilter, setSiteFilter] = useState("");
  const [analytics, setAnalytics] = useState<AnalyticsPayload | null>(null);
  const [analyticsError, setAnalyticsError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [csvDone, setCsvDone] = useState(false);
  const [sampleCursor, setSampleCursor] = useState(0);

  // DNS & Snippet Tab state
  const [dnsBusy, setDnsBusy] = useState(false);

  // Consent Rules Tab state
  const [activeBits, setActiveBits] = useState<number[]>(DEFAULT_CONSENT_BITS);
  const [savingFlags, setSavingFlags] = useState(false);

  // Payout Settings Tab state
  const [editName, setEditName] = useState("");
  const [editRail, setEditRail] = useState<UsdcPayoutRail>("solana-usdc");
  const [editWallet, setEditWallet] = useState("");
  const [savingSettings, setSavingSettings] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const isSignedIn = Boolean(props.authenticated || props.solanaWallet || props.evmWallet);

  const currentDep = useMemo(
    () =>
      props.myDeployments.find((d) => d.id === props.selectedDepId) ||
      props.myDeployments[0] ||
      null,
    [props.myDeployments, props.selectedDepId]
  );

  // Preserve active Enterprise/Chat tab when websites hydrate asynchronously (Gate 2 -> Full Dashboard)
  useEffect(() => {
    if (!hadDepRef.current && currentDep) {
      if (gate2Tab === "private-unions") setActiveTab("private-unions");
      else if (gate2Tab === "clean-rooms") setActiveTab("clean-rooms");
      else if (gate2Tab === "chat") setActiveTab("union-chat");
      else if (gate2Tab === "compliance") setActiveTab("compliance");
    }
    hadDepRef.current = Boolean(currentDep);
  }, [currentDep, gate2Tab]);

  // Keep flags & settings synced with selected deployment and async wallet updates
  useEffect(() => {
    if (!currentDep) return;
    setEditName(currentDep.name);
    const rail = currentDep.payoutRail || "solana-usdc";
    setEditRail(rail);
    setEditWallet(
      currentDep.payoutWallet ||
        (rail === "ethereum-usdc" ? props.evmWallet : props.solanaWallet) ||
        ""
    );
    setActiveBits(
      currentDep.flags && currentDep.flags.length > 0
        ? currentDep.flags.map((f) => f.bit)
        : DEFAULT_CONSENT_BITS
    );
    setConfirmDelete(false);
    setCsvDone(false);
  }, [
    currentDep?.id,
    currentDep?.name,
    currentDep?.payoutRail,
    currentDep?.payoutWallet,
    currentDep?.flags,
    props.solanaWallet,
    props.evmWallet,
  ]);

  const fetchAnalytics = useCallback(async () => {
    const reqId = ++analyticsReqIdRef.current;
    if (!currentDep?.id) {
      setAnalytics(null);
      setAnalyticsError(null);
      return;
    }
    if (!props.nodeOnline) {
      setAnalytics(null);
      setAnalyticsError("FTDP node is currently offline. Reconnect or try again shortly.");
      return;
    }
    setLoading(true);
    setAnalyticsError(null);
    setAnalytics((prev) => (prev?.deployment?.id === currentDep.id ? prev : null));
    try {
      const data = await props.api.getAnalytics(currentDep.id);
      if (analyticsReqIdRef.current !== reqId) return;
      setAnalytics(data);
    } catch (err) {
      if (analyticsReqIdRef.current !== reqId) return;
      setAnalytics(null);
      setAnalyticsError(
        err instanceof Error ? err.message : "Could not load live analytics from ftdp-node."
      );
    } finally {
      if (analyticsReqIdRef.current === reqId) {
        setLoading(false);
      }
    }
  }, [props.api, currentDep?.id, props.nodeOnline]);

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
        sample.topic,
        sample.extra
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
    const filename = `ftdp-${slugify(currentDep.name, "ftdp")}-behavioral-hashed-pii.csv`;

    try {
      const csvText = await props.api.exportCsv(currentDep.id);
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
    } catch (err) {
      props.notify(
        err instanceof Error ? err.message : "Failed to download CSV export.",
        true
      );
    } finally {
      setExportingCsv(false);
    }
  }

  async function handleAddDomain(domainName: string) {
    if (!currentDep?.id) return;
    setDnsBusy(true);
    try {
      const rec = await props.onAddDomain(currentDep.id, domainName);
      if (rec) await fetchAnalytics();
    } finally {
      setDnsBusy(false);
    }
  }

  async function handleVerifyDomain(domainName: string) {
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
      const selected = STANDARD_CONSENT_FLAGS.filter((f) => activeBits.includes(f.bit));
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
              SITE OWNER LOGIN · LIVE ACCOUNT DATA
            </span>
            <h1 className="ftd-dash-hero-title" style={{ fontSize: "2.1rem" }}>
              Log In to Your Site Owner Dashboard
            </h1>
            <p className="ftd-dash-hero-sub" style={{ margin: "0.6em auto 1.6em", maxWidth: 580 }}>
              Sign in with Email, Google, or a wallet to manage your websites, verify DNS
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
                Log In / Sign Up →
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

          <div style={{ marginTop: "1.25em" }}>
            <SiteOwnerGuideBar variant="inline" />
          </div>
        </div>
      </main>
    );
  }

  // ==================== UNIFIED GATE 2 & FULL DASHBOARD SHELL ====================
  // Keeps PrivateUnionsDashboardTab & CleanRoomsDashboardTab in identical React tree slots
  // so async deployment hydration never unmounts them or discards one-time invite codes.
  const showPrivateUnions = !currentDep ? gate2Tab === "private-unions" : activeTab === "private-unions";
  const showCleanRooms = !currentDep ? gate2Tab === "clean-rooms" : activeTab === "clean-rooms";
  const showComplianceSuite = !currentDep ? gate2Tab === "compliance" : activeTab === "compliance";

  const payoutRail: UsdcPayoutRail =
    analytics?.deployment.payoutRail || currentDep?.payoutRail || "solana-usdc";
  const payoutWallet =
    analytics?.deployment.payoutWallet ||
    currentDep?.payoutWallet ||
    (payoutRail === "ethereum-usdc" ? props.evmWallet : props.solanaWallet) ||
    "";
  const primaryUnion =
    analytics?.enrolledUnions?.[0] || {
      id: props.unions[0]?.id || "ftdp-panorama-behavioral-ad-union",
      name:
        props.unions[0]?.name ||
        "Panorama Behavioral Ad Data Union (Solana Mainnet-Beta — USDC)",
      programId:
        props.unions[0]?.solana?.programId || SOLANA_MAINNET_PROGRAMS.adminUnion.programId,
      payoutMint: props.unions[0]?.solana?.payoutMint || SOLANA_MAINNET_PROGRAMS.usdcMint,
      payoutSymbol: props.unions[0]?.solana?.payoutSymbol || "USDC",
    };

  const scopedAnalytics =
    currentDep && analytics?.deployment?.id === currentDep.id ? analytics : null;
  const primaryDomain = scopedAnalytics?.domains?.[0]?.domain || "your-site.com";
  const liveSnippetCode = currentDep
    ? buildSnippetCode({
        nodeUrl: props.nodeUrl,
        deploymentId: currentDep.id,
        namespace: primaryDomain,
        consentFlags: computeFlagMask(activeBits),
        payoutRail,
        payoutWallet,
        siteName: currentDep.name,
      })
    : "";

  return (
    <main className="ftd-section ftd-section-light ftd-portal-panel">
      <div className="ftd-container" style={{ maxWidth: currentDep ? 1160 : 1140 }}>
        {!currentDep ? (
          <>
            <section className="ftd-dash-hero">
              <div className="ftd-dash-hero-top">
                <div>
                  <div style={{ display: "flex", gap: "0.5em", flexWrap: "wrap" }}>
                    <span className="ftd-dash-pill-dark live">
                      <span className="ftd-dash-live-dot" />
                      Signed In
                    </span>
                    <span className="ftd-dash-pill-dark gold">0 Websites Connected Yet</span>
                  </div>
                  <h1 className="ftd-dash-hero-title">
                    Welcome{props.userEmail ? `, ${props.userEmail.split("@")[0]}` : ""}!
                  </h1>
                  <p className="ftd-dash-hero-sub">
                    Your real account and USDC wallets are ready. Launch Private Data Unions or
                    Enterprise Data Clean Rooms right away, or connect your first website for live
                    behavioral telemetry — zero fake or demo data is shown as your account data.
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
                      <span>{truncateAddress(props.solanaWallet, 8, 6)} ⧉</span>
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
                      <span>{truncateAddress(props.evmWallet, 8, 6)} ⧉</span>
                    </button>
                  )}
                </div>

                <div className="ftd-dash-tabs" role="tablist">
                  {(
                    [
                      { id: "setup", label: "Connect Website" },
                      { id: "private-unions", label: "Private Unions" },
                      { id: "clean-rooms", label: "Data Clean Rooms" },
                      { id: "compliance", label: "Compliance Suite" },
                      { id: "chat", label: "Talk to Data Unions" },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={gate2Tab === tab.id}
                      className={`ftd-dash-tab ${gate2Tab === tab.id ? "active" : ""}`}
                      onClick={() => setGate2Tab(tab.id)}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>
            </section>

            <SiteOwnerGuideBar variant="inline" />

            {gate2Tab === "setup" && (
              <>
                <div className="ftd-viz-card" style={{ textAlign: "center", padding: "2.2em 1.6em", marginBottom: "1.4em" }}>
                  <h2 style={{ color: "var(--ftd-heading-light)", marginBottom: "0.35em" }}>
                    Ready to Connect Your First Website?
                  </h2>
                  <p style={{ color: "var(--ftd-text-light-muted)", maxWidth: 640, margin: "0 auto 1.4em" }}>
                    Add your domain, verify 1 DNS TXT record, and paste 1 lightweight script tag. Or
                    open the <strong>Private Unions</strong> and <strong>Data Clean Rooms</strong> tabs
                    above right now to manage invite-only co-ops and privacy-safe overlap rooms with zero
                    website setup required.
                  </p>
                  <div style={{ display: "flex", justifyContent: "center", gap: "0.65em", flexWrap: "wrap" }}>
                    <button type="button" className="ftd-btn ftd-btn-primary" onClick={props.onStartOnboard}>
                      Connect My First Website Now →
                    </button>
                    <button
                      type="button"
                      className="ftd-btn ftd-btn-outline"
                      onClick={() => setGate2Tab("private-unions")}
                    >
                      Launch Private Union
                    </button>
                    <button
                      type="button"
                      className="ftd-btn ftd-btn-outline"
                      onClick={() => setGate2Tab("clean-rooms")}
                    >
                      Open Clean Room Studio
                    </button>
                    <button
                      type="button"
                      className="ftd-btn ftd-btn-outline"
                      onClick={() => setGate2Tab("compliance")}
                    >
                      Open Compliance Suite
                    </button>
                  </div>
                </div>

                <section
                  style={{
                    background: "linear-gradient(155deg, #0d2536, #12364d)",
                    borderRadius: 16,
                    padding: "20px 22px",
                    border: "1px solid rgba(104, 199, 189, 0.28)",
                  }}
                >
                  <div style={{ marginBottom: 14 }}>
                    <span className="v2-eyebrow gold" style={{ marginBottom: 6 }}>
                      Talk to Your Data Unions
                    </span>
                    <h2
                      style={{
                        fontFamily: "var(--ftd-font-display)",
                        fontSize: "1.4rem",
                        color: "#ffffff",
                        margin: "0 0 4px",
                      }}
                    >
                      Explore &amp; Chat With Live Data Unions While You Set Up
                    </h2>
                    <p style={{ color: "rgba(225, 240, 248, 0.8)", fontSize: "0.86rem", marginBottom: 0 }}>
                      Once your website is connected above, this tab automatically unlocks private
                      owner-only analytics for your own site.
                    </p>
                  </div>
                  <DataUnionChatHub nodeUrl={props.nodeUrl} compact copyText={props.copyText} />
                </section>
              </>
            )}

            {gate2Tab === "chat" && (
              <section
                style={{
                  background: "linear-gradient(155deg, #0d2536, #12364d)",
                  borderRadius: 16,
                  padding: "20px 22px",
                  border: "1px solid rgba(104, 199, 189, 0.28)",
                }}
              >
                <div style={{ marginBottom: 14 }}>
                  <span className="v2-eyebrow gold" style={{ marginBottom: 6 }}>
                    Talk to Your Data Unions
                  </span>
                  <h2
                    style={{
                      fontFamily: "var(--ftd-font-display)",
                      fontSize: "1.4rem",
                      color: "#ffffff",
                      margin: "0 0 4px",
                    }}
                  >
                    Explore &amp; Chat With Live Data Unions
                  </h2>
                  <p style={{ color: "rgba(225, 240, 248, 0.8)", fontSize: "0.86rem", marginBottom: 0 }}>
                    Once your website is connected, private owner-only analytics for your own site unlock
                    automatically inside your dashboard.
                  </p>
                </div>
                <DataUnionChatHub nodeUrl={props.nodeUrl} compact copyText={props.copyText} />
              </section>
            )}
          </>
        ) : (
          <>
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
                className="ftd-btn ftd-btn-dark-outline ftd-btn-sm"
                style={{
                  borderColor: "rgba(253, 230, 138, 0.55)",
                  color: "#fde68a",
                }}
                onClick={() => setActiveTab("union-chat")}
              >
                💬 Talk to My Data Union
              </button>
              <button
                type="button"
                disabled={streaming}
                className="ftd-btn ftd-btn-dark-outline ftd-btn-sm"
                onClick={() => void handleSimulateEvent()}
              >
                {streaming ? "Streaming..." : "⚡ Send Test Event"}
              </button>
              <button
                type="button"
                disabled={exportingCsv}
                className="ftd-btn ftd-btn-dark-outline ftd-btn-sm"
                onClick={() => void handleDownloadCsv()}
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
                  <span>{truncateAddress(payoutWallet, 6, 4)} ⧉</span>
                </button>
              )}
            </div>

            <div className="ftd-dash-tabs" role="tablist">
              {(
                [
                  { id: "analytics", label: "Live Analytics" },
                  { id: "union-chat", label: "💬 Talk to My Data Union" },
                  { id: "import", label: "📥 Import Historical Data" },
                  { id: "agents", label: "Agent Economy" },
                  { id: "private-unions", label: "Private Unions" },
                  { id: "clean-rooms", label: "Data Clean Rooms" },
                  { id: "compliance", label: "Compliance Suite" },
                  { id: "dns-snippet", label: "DNS & Snippet" },
                  { id: "privacy", label: "Consent & Privacy" },
                  { id: "payouts", label: "USDC Payout Settings" },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === tab.id}
                  className={`ftd-dash-tab ${activeTab === tab.id ? "active" : ""}`}
                  style={
                    tab.id === "union-chat" && activeTab !== "union-chat"
                      ? { borderColor: "rgba(253, 230, 138, 0.5)", color: "#fde68a" }
                      : undefined
                  }
                  onClick={() => setActiveTab(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>
        </section>

        <SiteOwnerGuideBar variant="inline" />

        {/* ==================== ANALYTICS ERROR BANNER ==================== */}
        {analyticsError && (
          <div className="ftd-alert-error ftd-row ftd-between" style={{ marginBottom: "1.1em" }}>
            <span>
              <strong>Unable to sync live metrics:</strong> {analyticsError}
            </span>
            <button
              type="button"
              className="ftd-btn ftd-btn-outline ftd-btn-sm"
              onClick={() => void fetchAnalytics()}
            >
              Retry
            </button>
          </div>
        )}

        {/* ==================== YOUR CONNECTED WEBSITES PORTFOLIO STRIP ==================== */}
        <section className="ftd-site-portfolio">
          <div className="ftd-row ftd-between" style={{ gap: "0.75em", flexWrap: "wrap", alignItems: "center" }}>
            <div>
              <strong style={{ color: "var(--ftd-heading-light)", fontSize: "0.98rem" }}>
                Your Connected Websites ({props.myDeployments.length})
              </strong>
              <span style={{ fontSize: "0.8rem", color: "var(--ftd-text-light-muted)", marginLeft: "0.65em" }}>
                Click any website to manage its live charts, DNS, code snippet, consent flags &amp; USDC payouts
              </span>
            </div>
            {props.myDeployments.length > 1 && (
              <div style={{ display: "flex", gap: "0.5em", flexWrap: "wrap", alignItems: "center" }}>
                {props.myDeployments.length >= 5 && (
                  <input
                    type="search"
                    value={siteFilter}
                    onChange={(e) => setSiteFilter(e.target.value)}
                    placeholder="Filter websites..."
                    aria-label="Filter connected websites"
                    style={{
                      padding: "0.35em 0.65em",
                      borderRadius: 8,
                      border: "1px solid var(--ftd-border-light)",
                      fontSize: "0.8rem",
                      minWidth: 155,
                    }}
                  />
                )}
                <select
                  value={currentDep.id}
                  aria-label="Switch active website"
                  onChange={(e) => props.setSelectedDepId(e.target.value)}
                  style={{
                    padding: "0.35em 0.65em",
                    borderRadius: 8,
                    border: "1px solid var(--ftd-border-light)",
                    fontSize: "0.8rem",
                    background: "#FFFFFF",
                    color: "var(--ftd-heading-light)",
                    fontWeight: 600,
                    maxWidth: 240,
                  }}
                >
                  {props.myDeployments.map((site) => (
                    <option key={site.id} value={site.id}>
                      {site.name} ({truncateAddress(site.id, 8, 0)})
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <div className="ftd-site-portfolio-grid">
            {props.myDeployments
              .filter((site) => {
                const q = siteFilter.trim().toLowerCase();
                if (!q) return true;
                return site.name.toLowerCase().includes(q) || site.id.toLowerCase().includes(q);
              })
              .map((site) => {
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
                      {truncateAddress(site.id, 10, 0)}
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
            <button
              type="button"
              className="ftd-site-add-card"
              onClick={() => setActiveTab("compliance")}
            >
              <span style={{ fontSize: "1.1rem", lineHeight: 1 }}>⚖️</span>
              <span>Smart Contact Lists &amp; Compliance</span>
            </button>
          </div>
        </section>

        {activeTab === "analytics" && (
          <AnalyticsTab
            key={currentDep.id}
            currentDep={currentDep}
            analytics={analytics?.deployment?.id === currentDep.id ? analytics : null}
            payoutRail={payoutRail}
            primaryUnion={primaryUnion}
            streaming={streaming}
            exportingCsv={exportingCsv}
            csvDone={csvDone}
            meterResult={props.meterResult}
            onSimulateEvent={() => void handleSimulateEvent()}
            onDownloadCsv={() => void handleDownloadCsv()}
            onRunMetering={(uid) => void props.onRunMetering(uid)}
            onOpenDnsSnippet={() => setActiveTab("dns-snippet")}
          />
        )}

        {activeTab === "union-chat" && (
          <TalkToYourDataTab
            key={currentDep.id}
            api={props.api}
            nodeUrl={props.nodeUrl}
            deploymentId={currentDep.id}
            siteName={currentDep.name}
            defaultUnionId={primaryUnion.id}
            copyText={props.copyText}
          />
        )}

        {activeTab === "import" && (
          <HistoricalImportTab
            key={currentDep.id}
            api={props.api}
            deploymentId={currentDep.id}
            siteName={currentDep.name}
            enrolledUnionNames={
              analytics?.deployment?.id === currentDep.id
                ? analytics.enrolledUnions?.map((u) => u.name) || (primaryUnion?.name ? [primaryUnion.name] : [])
                : primaryUnion?.name
                  ? [primaryUnion.name]
                  : []
            }
            onImportComplete={() => void fetchAnalytics()}
            notify={props.notify}
          />
        )}

        {activeTab === "agents" && (
          <AgentEconomyTab
            key={currentDep.id}
            api={props.api}
            nodeUrl={props.nodeUrl}
            defaultUnionId={primaryUnion.id}
            copyText={props.copyText}
            notify={props.notify}
          />
        )}

        {activeTab === "dns-snippet" && (
          <DnsSnippetTab
            key={currentDep.id}
            currentDep={currentDep}
            domains={analytics?.deployment?.id === currentDep.id ? analytics.domains || [] : []}
            payoutRail={payoutRail}
            snippetCode={liveSnippetCode}
            dnsBusy={dnsBusy}
            onAddDomain={handleAddDomain}
            onVerifyDomain={handleVerifyDomain}
            onCopy={props.copyText}
          />
        )}

        {activeTab === "privacy" && (
          <ConsentRulesTab
            key={currentDep.id}
            activeBits={activeBits}
            setActiveBits={setActiveBits}
            savingFlags={savingFlags}
            onSaveFlags={() => void handleSaveFlags()}
          />
        )}

        {activeTab === "payouts" && (
          <PayoutSettingsTab
            key={currentDep.id}
            editName={editName}
            setEditName={setEditName}
            editRail={editRail}
            setEditRail={setEditRail}
            editWallet={editWallet}
            setEditWallet={setEditWallet}
            solanaWallet={props.solanaWallet}
            evmWallet={props.evmWallet}
            savingSettings={savingSettings}
            confirmDelete={confirmDelete}
            setConfirmDelete={setConfirmDelete}
            onSaveSettings={handleSaveSettings}
            onDeleteConfirmed={() => void handleDeleteConfirmed()}
          />
        )}
          </>
        )}

        {showPrivateUnions && (
          <PrivateUnionsDashboardTab
            api={props.api}
            hasBearerJwt={props.hasBearerJwt}
            myDeployments={props.myDeployments}
            copyText={props.copyText}
            notify={props.notify}
            onOpenPublicPage={props.onOpenPrivateUnions}
          />
        )}

        {showCleanRooms && (
          <CleanRoomsDashboardTab
            api={props.api}
            hasBearerJwt={props.hasBearerJwt}
            myDeployments={props.myDeployments}
            copyText={props.copyText}
            notify={props.notify}
            onOpenPublicPage={props.onOpenCleanRooms}
          />
        )}

        {showComplianceSuite && (
          <div style={{ borderRadius: 16, overflow: "hidden", border: "1px solid var(--v2-border, rgba(13,37,54,0.12))" }}>
            <ComplianceProofsPage
              nodeUrl={props.nodeUrl}
              allowCustomOriginJwt={props.allowCustomOriginJwt}
              isSignedIn={isSignedIn}
              authJwt={props.authJwt || ""}
              myDeployments={props.myDeployments}
              selectedDepId={currentDep?.id || props.selectedDepId || ""}
              onSelectDeployment={props.setSelectedDepId}
              onSignIn={props.onSignIn}
              onOpenDevelopers={props.onOpenDevelopers || (() => {})}
              copyText={props.copyText}
              notify={props.notify}
              embedded
              defaultTab={props.myDeployments.length > 0 ? "studio" : "simulator"}
            />
          </div>
        )}
      </div>
    </main>
  );
}
