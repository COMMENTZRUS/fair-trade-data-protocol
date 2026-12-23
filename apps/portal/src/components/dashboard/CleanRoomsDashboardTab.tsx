import React, { useCallback, useEffect, useState } from "react";
import { FtdpApiClient } from "../../lib/api";
import { Deployment } from "../../lib/types";
import {
  CleanRoomOverlap3D,
  CleanRoomResultLike,
  CohortSuppression3DChart,
  PrivacyBudget3DGauge,
} from "./enterpriseCharts3d";

interface CleanRoomsDashboardTabProps {
  api: FtdpApiClient;
  myDeployments: Deployment[];
  copyText: (label: string, text: string) => void;
  notify: (text: string, isError?: boolean) => void;
  onOpenPublicPage?: () => void;
}

type CleanRoomAlgorithm =
  | "audience_overlap"
  | "conversion_attribution"
  | "topic_affinity_lift"
  | "ai_rag_feature_summary"
  | "engagement_benchmark";

interface Blueprint {
  id: string;
  title: string;
  subtitle: string;
  industry: string;
  complianceProfile: string;
  defaultAlgorithm: CleanRoomAlgorithm;
  approvedAlgorithms: CleanRoomAlgorithm[];
  defaultMinCohortSize: number;
  defaultDpEnabled: boolean;
  defaultEpsilon: number;
  maxEpsilonBudget: number;
  suggestedPriceUsdc: number;
  valueProp: string;
}

interface CleanRoomView {
  id: string;
  name: string;
  template: string;
  complianceProfile: string;
  minCohortSize: number;
  differentialPrivacyEnabled: boolean;
  epsilonPerQuery: number;
  maxEpsilonBudget: number;
  epsilonUsed: number;
  epsilonRemaining: number;
  approvedAlgorithms: CleanRoomAlgorithm[];
  pricePerQueryUsdc: number;
  active: boolean;
  myRole: string;
  datasetCount: number;
  participantCount: number;
  auditCount: number;
  datasets: Array<{ id: string; name: string; partnerLabel: string; kind: string; rowCount: number; distinctKeys: number }>;
}

interface AuditEntry {
  id: string;
  jobId: string;
  timestamp: number;
  algorithm: string;
  matchedOverlap: number;
  suppressedSegments: number;
  epsilonSpent: number;
  attestationHash: string;
}

interface CleanRoomResultFull extends CleanRoomResultLike {
  attestation: { datasetsRoot: string; resultCidHash: string; attestationHash: string; verifiedAt: number };
}

type SubView = "compute" | "datasets" | "create";

const ALGO_LABELS: Record<CleanRoomAlgorithm, string> = {
  audience_overlap: "Audience Overlap",
  conversion_attribution: "Conversion Attribution",
  topic_affinity_lift: "Topic Affinity Lift",
  ai_rag_feature_summary: "AI & RAG Readiness",
  engagement_benchmark: "Engagement Benchmark",
};

const DEFAULT_BLUEPRINTS: Blueprint[] = [
  {
    id: "retail_media_attribution",
    title: "Retail Media & Attribution",
    subtitle: "Closed-loop ROAS without sharing CRM lists",
    industry: "Retail & CPG",
    complianceProfile: "US-CCPA",
    defaultAlgorithm: "conversion_attribution",
    approvedAlgorithms: ["conversion_attribution", "audience_overlap", "topic_affinity_lift"],
    defaultMinCohortSize: 50,
    defaultDpEnabled: true,
    defaultEpsilon: 0.5,
    maxEpsilonBudget: 5.0,
    suggestedPriceUsdc: 25,
    valueProp: "Prove ROAS and lift with zero customer list exposure.",
  },
  {
    id: "audience_overlap",
    title: "Audience Overlap",
    subtitle: "Deduplicated reach & Jaccard similarity",
    industry: "Media",
    complianceProfile: "SOC2-Enterprise",
    defaultAlgorithm: "audience_overlap",
    approvedAlgorithms: ["audience_overlap", "engagement_benchmark", "topic_affinity_lift"],
    defaultMinCohortSize: 50,
    defaultDpEnabled: true,
    defaultEpsilon: 0.5,
    maxEpsilonBudget: 6.0,
    suggestedPriceUsdc: 15,
    valueProp: "Size shared cohorts while locking segments under k.",
  },
  {
    id: "ai_training_sandbox",
    title: "AI & RAG Sandbox",
    subtitle: "Quality scoring & topic density",
    industry: "AI / SaaS",
    complianceProfile: "SOC2-Enterprise",
    defaultAlgorithm: "ai_rag_feature_summary",
    approvedAlgorithms: ["ai_rag_feature_summary", "topic_affinity_lift", "engagement_benchmark"],
    defaultMinCohortSize: 25,
    defaultDpEnabled: true,
    defaultEpsilon: 0.4,
    maxEpsilonBudget: 4.0,
    suggestedPriceUsdc: 50,
    valueProp: "License verified signals with zero raw row dumps.",
  },
  {
    id: "regulated_cohort_study",
    title: "Regulated Cohort Study",
    subtitle: "Strict k≥100 & tight ε-DP budgets",
    industry: "Health / FinTech",
    complianceProfile: "HIPAA-DeID",
    defaultAlgorithm: "engagement_benchmark",
    approvedAlgorithms: ["engagement_benchmark", "audience_overlap", "topic_affinity_lift"],
    defaultMinCohortSize: 100,
    defaultDpEnabled: true,
    defaultEpsilon: 0.25,
    maxEpsilonBudget: 2.0,
    suggestedPriceUsdc: 75,
    valueProp: "Immutable audit trail for regulated US enterprises.",
  },
];

async function sha256Browser(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input.trim().toLowerCase());
  const hashBuf = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hashBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function CleanRoomsDashboardTab({
  api,
  myDeployments,
  copyText,
  notify,
  onOpenPublicPage,
}: CleanRoomsDashboardTabProps) {
  const [subView, setSubView] = useState<SubView>("compute");
  const [blueprints, setBlueprints] = useState<Blueprint[]>(DEFAULT_BLUEPRINTS);
  const [selectedBp, setSelectedBp] = useState<Blueprint>(DEFAULT_BLUEPRINTS[0]);
  const [rooms, setRooms] = useState<CleanRoomView[]>([]);
  const [activeRoomId, setActiveRoomId] = useState("");
  const [auditEntries, setAuditEntries] = useState<AuditEntry[]>([]);

  // Simulator / Preview controls
  const [useSimulatorMode, setUseSimulatorMode] = useState(true);
  const [simAlgo, setSimAlgo] = useState<CleanRoomAlgorithm>("conversion_attribution");
  const [simK, setSimK] = useState(50);
  const [simDpEnabled, setSimDpEnabled] = useState(true);
  const [simEps, setSimEps] = useState(0.5);
  const [simResult, setSimResult] = useState<CleanRoomResultFull | null>(null);
  const [liveResult, setLiveResult] = useState<CleanRoomResultFull | null>(null);

  // Create form
  const [roomName, setRoomName] = useState("Q4 Brand × Publisher Clean Room");
  const [roomPrice, setRoomPrice] = useState("25");

  // Datasets & Partners
  const [dsName, setDsName] = useState("CRM Cohort (Browser SHA-256)");
  const [rawLines, setRawLines] = useState(
    "alice@brand-demo.com,outdoor-runners,running-shoes,true,145\nbob@brand-demo.com,outdoor-runners,running-shoes,false,0\ncarol@brand-demo.com,ev-shoppers,electric-vehicles,true,220"
  );
  const [hashPreview, setHashPreview] = useState("");
  const [selectedDepId, setSelectedDepId] = useState("");
  const [joinRoomId, setJoinRoomId] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [latestInvite, setLatestInvite] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .agenticRequest<{ data: Blueprint[] }>("/v1/clean-rooms/templates")
      .then((res) => {
        if (Array.isArray(res.data) && res.data.length > 0) setBlueprints(res.data);
      })
      .catch(() => {});
  }, [api]);

  const loadRooms = useCallback(async () => {
    try {
      const res = await api.agenticRequest<{ data: CleanRoomView[] }>("/v1/clean-rooms");
      const list = Array.isArray(res.data) ? res.data : [];
      setRooms(list);
      setActiveRoomId((prev) => (prev && list.some((r) => r.id === prev) ? prev : list[0]?.id || ""));
    } catch {
      setRooms([]);
    }
  }, [api]);

  useEffect(() => {
    void loadRooms();
  }, [loadRooms]);

  const runSim = useCallback(
    async (algo = simAlgo, k = simK, dp = simDpEnabled, eps = simEps) => {
      setBusy(true);
      try {
        const res = await api.agenticRequest<{ data: CleanRoomResultFull }>("/v1/clean-rooms/simulate", {
          method: "POST",
          body: {
            algorithm: algo,
            minCohortSize: k,
            differentialPrivacyEnabled: dp,
            epsilon: eps,
            priceUsdc: selectedBp.suggestedPriceUsdc,
          },
        });
        setSimResult(res.data);
      } catch (err) {
        notify(err instanceof Error ? err.message : "Simulator unreachable.", true);
      } finally {
        setBusy(false);
      }
    },
    [api, simAlgo, simK, simDpEnabled, simEps, selectedBp.suggestedPriceUsdc, notify]
  );

  useEffect(() => {
    void runSim("conversion_attribution", 50, true, 0.5);
  }, []);

  const activeRoom = rooms.find((r) => r.id === activeRoomId) || rooms[0] || null;

  useEffect(() => {
    if (!activeRoom) {
      setAuditEntries([]);
      return;
    }
    api
      .agenticRequest<{ data: AuditEntry[] }>(`/v1/clean-rooms/${encodeURIComponent(activeRoom.id)}/audit`)
      .then((res) => setAuditEntries(Array.isArray(res.data) ? res.data : []))
      .catch(() => setAuditEntries([]));
  }, [api, activeRoom?.id, activeRoom?.auditCount]);

  // Live vs simulator chart source — NEVER conflated!
  const showingSimulated = useSimulatorMode || !liveResult;
  const chartData = showingSimulated ? simResult : liveResult;
  const totalDatasets = rooms.reduce((acc, r) => acc + r.datasetCount, 0);

  async function handleCreateRoom(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await api.agenticRequest<{ data: CleanRoomView }>("/v1/clean-rooms", {
        method: "POST",
        body: {
          name: roomName.trim(),
          template: selectedBp.id,
          complianceProfile: selectedBp.complianceProfile,
          minCohortSize: simK,
          differentialPrivacyEnabled: simDpEnabled,
          epsilonPerQuery: simEps,
          maxEpsilonBudget: selectedBp.maxEpsilonBudget,
          pricePerQueryUsdc: Number(roomPrice) || selectedBp.suggestedPriceUsdc,
          approvedAlgorithms: selectedBp.approvedAlgorithms,
        },
      });
      notify(`Created Clean Room "${res.data.name}"!`);
      await loadRooms();
      setActiveRoomId(res.data.id);
      setLiveResult(null);
      setUseSimulatorMode(false);
      setSubView("datasets");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not create Clean Room.", true);
    } finally {
      setBusy(false);
    }
  }

  async function handleHashAndUpload() {
    if (!activeRoom) return;
    setBusy(true);
    try {
      const lines = rawLines
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      const hashedRows = [];
      for (const line of lines) {
        const [rawId, seg = "general", topic = seg, conv = "false", rev = "0"] = line.split(",").map((p) => p.trim());
        if (!rawId) continue;
        const digest = await sha256Browser(rawId);
        hashedRows.push({
          keyHash: digest,
          segment: seg,
          topic,
          converted: conv.toLowerCase() === "true",
          revenueUsdc: Number(rev) || 0,
        });
      }
      if (hashedRows.length === 0) {
        notify("Add at least one row to hash.", true);
        return;
      }
      setHashPreview(`${hashedRows[0].keyHash.slice(0, 22)}… (raw PII never left your browser)`);
      await api.agenticRequest(`/v1/clean-rooms/${encodeURIComponent(activeRoom.id)}/datasets`, {
        method: "POST",
        body: { name: dsName.trim() || "Client-Hashed Cohort", hashedRows },
      });
      notify(`Uploaded ${hashedRows.length} SHA-256 hashed rows!`);
      await loadRooms();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Upload failed.", true);
    } finally {
      setBusy(false);
    }
  }

  async function handleCsvFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const lines = text.split(/\r?\n/).filter((l) => l.trim() && !/^email,|^id,/i.test(l.trim()));
    setRawLines(lines.slice(0, 200).join("\n"));
    setDsName(file.name.replace(/\.csv$/i, ""));
    if (lines[0]) {
      const firstId = lines[0].split(",")[0] || "";
      const preview = await sha256Browser(firstId);
      setHashPreview(`"${firstId.slice(0, 14)}…" → ${preview.slice(0, 18)}…`);
    }
  }

  async function handleRunLiveJob(algo: CleanRoomAlgorithm) {
    if (!activeRoom) return;
    setBusy(true);
    try {
      const res = await api.agenticRequest<{ data: CleanRoomResultFull }>(
        `/v1/clean-rooms/${encodeURIComponent(activeRoom.id)}/jobs`,
        { method: "POST", body: { algorithm: algo } }
      );
      setLiveResult(res.data);
      setUseSimulatorMode(false);
      notify(`Completed "${ALGO_LABELS[algo]}" — 0 raw rows exposed!`);
      await loadRooms();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Job failed.", true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      {/* KPI Strip */}
      <section className="ftd-kpi-grid">
        <div className="ftd-kpi-card" style={{ "--kpi-accent": "#2BB5A7", "--kpi-bg": "rgba(43,181,167,0.14)" } as React.CSSProperties}>
          <div className="ftd-kpi-header"><span className="ftd-kpi-label">Active Clean Rooms</span></div>
          <div className="ftd-kpi-value">{rooms.length}</div>
          <div className="ftd-kpi-foot"><span>{totalDatasets} hashed datasets attached</span></div>
        </div>
        <div className="ftd-kpi-card" style={{ "--kpi-accent": "#16A34A", "--kpi-bg": "rgba(22,163,74,0.12)" } as React.CSSProperties}>
          <div className="ftd-kpi-header"><span className="ftd-kpi-label">Matched Overlap</span></div>
          <div className="ftd-kpi-value" style={{ color: "#15803D" }}>{(chartData?.summary.matchedOverlap ?? 0).toLocaleString()}</div>
          <div className="ftd-kpi-foot">
            <span>{showingSimulated ? "Simulator Preview" : "Live Room Result"}</span>
            <span className="ftd-badge live">{showingSimulated ? "SIM" : "LIVE"}</span>
          </div>
        </div>
        <div className="ftd-kpi-card" style={{ "--kpi-accent": "#E11D48", "--kpi-bg": "rgba(225,29,72,0.1)" } as React.CSSProperties}>
          <div className="ftd-kpi-header"><span className="ftd-kpi-label">Suppressed (&lt; k)</span></div>
          <div className="ftd-kpi-value">{chartData?.summary.suppressedSegmentsCount ?? 0}</div>
          <div className="ftd-kpi-foot"><span>Hidden below k={chartData?.minCohortSize ?? simK}</span></div>
        </div>
        <div className="ftd-kpi-card" style={{ "--kpi-accent": "#E49C30", "--kpi-bg": "rgba(228,156,48,0.14)" } as React.CSSProperties}>
          <div className="ftd-kpi-header"><span className="ftd-kpi-label">DP Budget Left</span></div>
          <div className="ftd-kpi-value">
            {activeRoom && !showingSimulated
              ? `${activeRoom.epsilonRemaining}`
              : `${Math.max(0, selectedBp.maxEpsilonBudget - (simDpEnabled ? simEps : 0)).toFixed(1)}`}
          </div>
          <div className="ftd-kpi-foot"><span>0 raw rows exposed</span></div>
        </div>
      </section>

      {/* Modern 3D Visualization Grid */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 360px), 1fr))",
          gap: "1.1em",
          marginBottom: "0.2em",
        }}
      >
        <CleanRoomOverlap3D
          result={chartData}
          roomName={showingSimulated ? "Retail Brand × Publisher (Demo)" : activeRoom?.name}
          isSimulated={showingSimulated}
        />
        <PrivacyBudget3DGauge
          epsilonUsed={activeRoom && !showingSimulated ? activeRoom.epsilonUsed : simDpEnabled ? simEps : 0}
          maxEpsilonBudget={activeRoom && !showingSimulated ? activeRoom.maxEpsilonBudget : selectedBp.maxEpsilonBudget}
          minCohortSize={chartData?.minCohortSize ?? simK}
          dpEnabled={chartData?.differentialPrivacy.enabled ?? simDpEnabled}
          partners={chartData?.partners || []}
          foundationFeeUsdc={chartData?.settlement.foundationFeeUsdc ?? 0.88}
        />
      </div>

      <CohortSuppression3DChart
        segments={chartData?.segments || []}
        minCohortSize={chartData?.minCohortSize ?? simK}
        dpEnabled={chartData?.differentialPrivacy.enabled ?? simDpEnabled}
        epsilonSpent={chartData?.differentialPrivacy.epsilonSpent ?? (simDpEnabled ? simEps : 0)}
      />

      {/* Sub-navigation bar */}
      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 10, margin: "1.25em 0 1em" }}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          <button type="button" className={`v2-btn v2-btn-sm ${subView === "compute" ? "v2-btn-primary" : "v2-btn-outline"}`} onClick={() => setSubView("compute")}>
            Compute &amp; 3D Simulator
          </button>
          <button type="button" className={`v2-btn v2-btn-sm ${subView === "datasets" ? "v2-btn-primary" : "v2-btn-outline"}`} onClick={() => setSubView("datasets")}>
            Datasets &amp; Partners (SHA-256)
          </button>
          <button type="button" className={`v2-btn v2-btn-sm ${subView === "create" ? "v2-btn-primary" : "v2-btn-outline"}`} onClick={() => setSubView("create")}>
            + New Clean Room
          </button>
        </div>
        {onOpenPublicPage && (
          <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={onOpenPublicPage}>
            Open Full Clean Room Page ↗
          </button>
        )}
      </div>

      {/* COMPUTE & 3D SIMULATOR */}
      {subView === "compute" && (
        <div className="v2-card" style={{ padding: 20, display: "grid", gap: 16 }}>
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              <button
                type="button"
                className={`v2-btn v2-btn-sm ${useSimulatorMode ? "v2-btn-gold" : "v2-btn-outline"}`}
                onClick={() => setUseSimulatorMode(true)}
              >
                Interactive Simulator
              </button>
              {rooms.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  className={`v2-btn v2-btn-sm ${!useSimulatorMode && activeRoom?.id === r.id ? "v2-btn-primary" : "v2-btn-outline"}`}
                  onClick={() => {
                    setActiveRoomId(r.id);
                    setUseSimulatorMode(false);
                  }}
                >
                  {r.name}
                </button>
              ))}
            </div>
            {showingSimulated && (
              <button type="button" className="v2-btn v2-btn-primary v2-btn-sm" disabled={busy} onClick={() => void runSim()}>
                {busy ? "Computing..." : "Re-Run 3D Simulation"}
              </button>
            )}
          </div>

          {useSimulatorMode || !activeRoom ? (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 14, padding: 14, borderRadius: 12, background: "var(--v2-sand)", border: "1px solid var(--v2-border)" }}>
              <div>
                <label style={{ display: "block", fontSize: "0.78rem", fontWeight: 700, marginBottom: 4 }}>Approved Algorithm</label>
                <select
                  className="ftd-input"
                  value={simAlgo}
                  onChange={(e) => {
                    const next = e.target.value as CleanRoomAlgorithm;
                    setSimAlgo(next);
                    void runSim(next, simK, simDpEnabled, simEps);
                  }}
                  style={{ width: "100%" }}
                >
                  {(Object.keys(ALGO_LABELS) as CleanRoomAlgorithm[]).map((a) => (
                    <option key={a} value={a}>{ALGO_LABELS[a]}</option>
                  ))}
                </select>
              </div>
              <div>
                <label style={{ display: "block", fontSize: "0.78rem", fontWeight: 700, marginBottom: 4 }}>k-Anonymity Shield: k ≥ {simK}</label>
                <input
                  type="range"
                  min={10}
                  max={150}
                  step={5}
                  value={simK}
                  onChange={(e) => setSimK(Number(e.target.value))}
                  onMouseUp={() => void runSim(simAlgo, simK, simDpEnabled, simEps)}
                  onTouchEnd={() => void runSim(simAlgo, simK, simDpEnabled, simEps)}
                  style={{ width: "100%" }}
                />
              </div>
              <div>
                <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: "0.78rem", fontWeight: 700, marginBottom: 4, cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={simDpEnabled}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setSimDpEnabled(next);
                      void runSim(simAlgo, simK, next, simEps);
                    }}
                  />
                  Laplace ε-DP Noise (ε={simEps})
                </label>
                <input
                  type="range"
                  min={0.1}
                  max={2.0}
                  step={0.1}
                  disabled={!simDpEnabled}
                  value={simEps}
                  onChange={(e) => setSimEps(Number(e.target.value))}
                  onMouseUp={() => void runSim(simAlgo, simK, simDpEnabled, simEps)}
                  onTouchEnd={() => void runSim(simAlgo, simK, simDpEnabled, simEps)}
                  style={{ width: "100%" }}
                />
              </div>
            </div>
          ) : (
            <div style={{ padding: 14, borderRadius: 12, background: "var(--v2-sand)", border: "1px solid var(--v2-border)", display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {activeRoom.approvedAlgorithms.map((algo) => (
                  <button key={algo} type="button" className="v2-btn v2-btn-primary v2-btn-sm" disabled={busy} onClick={() => void handleRunLiveJob(algo)}>
                    Run {ALGO_LABELS[algo]}
                  </button>
                ))}
              </div>
              <code style={{ fontSize: "0.75rem" }}>{activeRoom.id}</code>
            </div>
          )}

          {chartData?.attestation && (
            <div style={{ padding: "10px 14px", borderRadius: 10, background: "#0b2232", color: "#dcebf3", fontSize: "0.78rem", display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <span>
                <strong style={{ color: "#86efac" }}>Attestation:</strong>{" "}
                <code style={{ color: "#ffffff" }}>{chartData.attestation.attestationHash.slice(0, 28)}…</code>
              </span>
              <button type="button" className="v2-copy-btn" onClick={() => copyText("Attestation Proof", JSON.stringify(chartData.attestation, null, 2))}>
                Copy Proof
              </button>
            </div>
          )}

          {!useSimulatorMode && auditEntries.length > 0 && (
            <div>
              <div style={{ fontWeight: 700, fontSize: "0.88rem", marginBottom: 6, color: "var(--v2-navy)" }}>
                Immutable Audit Log ({auditEntries.length})
              </div>
              <div style={{ display: "grid", gap: 6 }}>
                {auditEntries.slice(0, 5).map((a) => (
                  <div key={a.id} style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", padding: "8px 12px", borderRadius: 8, background: "var(--v2-sand)", fontSize: "0.8rem" }}>
                    <span><strong>{a.jobId}</strong> · {a.algorithm} · overlap {a.matchedOverlap} · {a.suppressedSegments} suppressed · ε={a.epsilonSpent}</span>
                    <code>{a.attestationHash.slice(0, 16)}…</code>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* DATASETS & PARTNERS */}
      {subView === "datasets" && (
        <div className="v2-grid-2" style={{ gap: 18 }}>
          <div className="v2-card" style={{ padding: 20, display: "grid", gap: 10 }}>
            <h3 style={{ margin: 0, color: "var(--v2-navy)" }}>Attach Browser-Hashed Cohort (SHA-256)</h3>
            {!activeRoom ? (
              <p style={{ fontSize: "0.86rem", color: "var(--v2-slate)" }}>
                Create a Clean Room first in <strong>+ New Clean Room</strong>, then attach SHA-256 hashed datasets here.
              </p>
            ) : (
              <>
                <div style={{ fontSize: "0.8rem", color: "var(--v2-slate)" }}>
                  Target Room: <strong>{activeRoom.name}</strong> (raw emails/SSNs/cards rejected fail-closed)
                </div>
                <input className="ftd-input" value={dsName} onChange={(e) => setDsName(e.target.value)} />
                <input type="file" accept=".csv,text/csv" onChange={(e) => void handleCsvFile(e)} style={{ fontSize: "0.8rem" }} />
                <textarea className="ftd-input" rows={4} value={rawLines} onChange={(e) => setRawLines(e.target.value)} style={{ fontFamily: "var(--v2-mono)", fontSize: "0.74rem" }} />
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                  <button type="button" className="v2-btn v2-btn-primary v2-btn-sm" disabled={busy} onClick={() => void handleHashAndUpload()}>
                    Hash in Browser &amp; Upload
                  </button>
                  {hashPreview && <span style={{ fontSize: "0.74rem", color: "#15803d" }}>✓ {hashPreview}</span>}
                </div>
                {myDeployments.length > 0 && (
                  <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
                    <select className="ftd-input" value={selectedDepId} onChange={(e) => setSelectedDepId(e.target.value)} style={{ flex: 1 }}>
                      <option value="">Or link verified FTDP website…</option>
                      {myDeployments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                    </select>
                    <button
                      type="button"
                      className="v2-btn v2-btn-outline v2-btn-sm"
                      onClick={async () => {
                        if (!selectedDepId) return;
                        try {
                          await api.agenticRequest(`/v1/clean-rooms/${encodeURIComponent(activeRoom.id)}/datasets`, {
                            method: "POST",
                            body: { name: "FTDP Deployment Dataset", deploymentId: selectedDepId },
                          });
                          notify("Linked deployment dataset.");
                          setSelectedDepId("");
                          await loadRooms();
                        } catch (err) {
                          notify(err instanceof Error ? err.message : "Link failed.", true);
                        }
                      }}
                    >
                      Link
                    </button>
                  </div>
                )}
              </>
            )}
          </div>

          <div className="v2-card" style={{ padding: 20, display: "grid", gap: 12 }}>
            <h3 style={{ margin: 0, color: "var(--v2-navy)" }}>Invite or Join Enterprise Partner</h3>
            {activeRoom && activeRoom.myRole === "admin" && (
              <div style={{ padding: 12, borderRadius: 10, background: "var(--v2-sand)", display: "grid", gap: 8 }}>
                <div style={{ fontWeight: 700, fontSize: "0.85rem" }}>Invite to {activeRoom.name}</div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {(["contributor", "analyst", "auditor"] as const).map((role) => (
                    <button
                      key={role}
                      type="button"
                      className="v2-btn v2-btn-outline v2-btn-sm"
                      onClick={async () => {
                        try {
                          const res = await api.agenticRequest<{ inviteCode: string }>(
                            `/v1/clean-rooms/${encodeURIComponent(activeRoom.id)}/invites`,
                            { method: "POST", body: { role } }
                          );
                          setLatestInvite(res.inviteCode);
                          notify(`Minted ${role} invite.`);
                        } catch (err) {
                          notify(err instanceof Error ? err.message : "Invite failed.", true);
                        }
                      }}
                    >
                      + {role}
                    </button>
                  ))}
                </div>
                {latestInvite && (
                  <div style={{ fontSize: "0.78rem" }}>
                    <code>{latestInvite}</code>{" "}
                    <button type="button" className="v2-copy-btn" onClick={() => copyText("Clean Room Invite", latestInvite)}>Copy</button>
                  </div>
                )}
              </div>
            )}

            <form
              style={{ display: "grid", gap: 8 }}
              onSubmit={async (e) => {
                e.preventDefault();
                if (!joinRoomId.trim() || !joinCode.trim()) return;
                try {
                  const res = await api.agenticRequest<{ data: CleanRoomView }>(
                    `/v1/clean-rooms/${encodeURIComponent(joinRoomId.trim())}/join`,
                    { method: "POST", body: { inviteCode: joinCode.trim() } }
                  );
                  notify(`Joined "${res.data.name}"!`);
                  setJoinCode("");
                  await loadRooms();
                  setActiveRoomId(res.data.id);
                } catch (err) {
                  notify(err instanceof Error ? err.message : "Join failed.", true);
                }
              }}
            >
              <div style={{ fontWeight: 700, fontSize: "0.85rem" }}>Redeem Partner Invite Code</div>
              <input className="ftd-input" placeholder="Clean Room ID (dcr_...)" value={joinRoomId} onChange={(e) => setJoinRoomId(e.target.value)} />
              <input className="ftd-input" placeholder="Invite Code (ftdp_dcr_...)" value={joinCode} onChange={(e) => setJoinCode(e.target.value)} />
              <button type="submit" className="v2-btn v2-btn-primary v2-btn-sm">Join Clean Room</button>
            </form>
          </div>
        </div>
      )}

      {/* CREATE BLUEPRINT VIEW */}
      {subView === "create" && (
        <form className="v2-card" style={{ padding: 22 }} onSubmit={(e) => void handleCreateRoom(e)}>
          <h3 style={{ margin: "0 0 10px", color: "var(--v2-navy)" }}>Choose a Blueprint &amp; Launch Clean Room</h3>
          <div className="v2-grid-4" style={{ gap: 10, marginBottom: 16 }}>
            {blueprints.map((bp) => {
              const active = selectedBp.id === bp.id;
              return (
                <button
                  key={bp.id}
                  type="button"
                  className={`v2-card ${active ? "v2-card-primary" : ""}`}
                  onClick={() => {
                    setSelectedBp(bp);
                    setSimAlgo(bp.defaultAlgorithm);
                    setSimK(bp.defaultMinCohortSize);
                    setSimDpEnabled(bp.defaultDpEnabled);
                    setSimEps(bp.defaultEpsilon);
                    setRoomName(`${bp.title} Room`);
                    setRoomPrice(String(bp.suggestedPriceUsdc));
                  }}
                  style={{ padding: 12, textAlign: "left", cursor: "pointer", borderWidth: active ? 2 : 1 }}
                >
                  <div style={{ fontWeight: 700, fontSize: "0.86rem", color: "var(--v2-navy)", marginBottom: 3 }}>{bp.title}</div>
                  <div style={{ fontSize: "0.75rem", color: "var(--v2-slate)" }}>k ≥ {bp.defaultMinCohortSize} · {bp.complianceProfile}</div>
                </button>
              );
            })}
          </div>
          <div className="v2-grid-2" style={{ gap: 12, marginBottom: 14 }}>
            <div>
              <label style={{ display: "block", fontSize: "0.82rem", fontWeight: 700, marginBottom: 4 }}>Clean Room Name</label>
              <input className="ftd-input" value={roomName} onChange={(e) => setRoomName(e.target.value)} required style={{ width: "100%" }} />
            </div>
            <div>
              <label style={{ display: "block", fontSize: "0.82rem", fontWeight: 700, marginBottom: 4 }}>Fee per Run (USDC)</label>
              <input type="number" min={1} className="ftd-input" value={roomPrice} onChange={(e) => setRoomPrice(e.target.value)} style={{ width: "100%" }} />
            </div>
          </div>
          <button type="submit" className="v2-btn v2-btn-primary" disabled={busy}>
            {busy ? "Launching..." : `Launch ${selectedBp.complianceProfile} Clean Room →`}
          </button>
        </form>
      )}
    </div>
  );
}
