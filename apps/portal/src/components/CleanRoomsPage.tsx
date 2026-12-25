import React, { useCallback, useEffect, useRef, useState } from "react";
import { FtdpApiClient } from "../lib/api";
import { Deployment } from "../lib/types";
import {
  chunkCohortRows,
  hashCsvTextToCohort,
  readAndHashCsvFile,
  sanitizeDatasetFileName,
} from "../lib/csvHash";
import {
  CleanRoomOverlap3D,
  CohortSuppression3DChart,
  PrivacyBudget3DGauge,
} from "./dashboard/enterpriseCharts3d";

interface CleanRoomsPageProps {
  api: FtdpApiClient;
  isSignedIn: boolean;
  hasBearerJwt?: boolean;
  myDeployments: Deployment[];
  onSignIn: () => void;
  onOpenPrivateUnions: () => void;
  onOpenDevelopers: () => void;
  copyText: (label: string, text: string) => void;
  notify: (text: string, isError?: boolean) => void;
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
  retentionHours: number;
  valueProp: string;
}

interface CleanRoomSegment {
  segment: string;
  topic: string;
  matchedCount: number | null;
  partnerACount: number | null;
  partnerBCount: number | null;
  conversionRatePct: number | null;
  affinityIndex: number | null;
  avgDwellSeconds: number | null;
  suppressed: boolean;
  suppressionReason?: string;
}

interface CleanRoomResult {
  roomId: string;
  algorithm: CleanRoomAlgorithm;
  rowsExposed: number;
  piiFields: number;
  minCohortSize: number;
  differentialPrivacy: { enabled: boolean; epsilonSpent: number; mechanism: string };
  partners: Array<{ partnerId: string; partnerLabel: string; distinctRecords: number; sharePct: number; payoutUsdc: number }>;
  summary: {
    totalUniquePartnerA: number;
    totalUniquePartnerB: number;
    matchedOverlap: number;
    overlapPctOfA: number;
    overlapPctOfB: number;
    jaccardIndexPct: number;
    incrementalReach: number;
    suppressedSegmentsCount: number;
    attributedRevenueUsdc?: number;
    conversionLiftPct?: number;
    estimatedRoas?: number;
    avgDwellSeconds?: number;
    avgScrollPct?: number;
    returningRatePct?: number;
    readinessScore?: number;
  };
  segments: CleanRoomSegment[];
  settlement: { priceUsdc: number; publisherPoolUsdc: number; foundationFeeUsdc: number; splitRatio: string };
  attestation: { datasetsRoot: string; resultCidHash: string; attestationHash: string; verifiedAt: number };
}

interface CleanRoomView {
  id: string;
  name: string;
  description: string;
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
  hashingSalt?: string;
  myRole: string;
  datasetCount: number;
  participantCount: number;
  auditCount: number;
  datasets: Array<{ id: string; name: string; partnerLabel: string; kind: string; rowCount: number; distinctKeys: number }>;
  onChainPlan: { escrowContract: string; roomIdBytes32: string; policyHash: string; minCohortSize: number };
}

interface AuditEntry {
  id: string;
  jobId: string;
  timestamp: number;
  actorId: string;
  algorithm: string;
  matchedOverlap: number;
  suppressedSegments: number;
  epsilonSpent: number;
  rowsExposed: number;
  piiFields: number;
  attestationHash: string;
}

const DEFAULT_BLUEPRINTS: Blueprint[] = [
  {
    id: "retail_media_attribution",
    title: "Retail Media & Ad Attribution",
    subtitle: "Measure closed-loop ad sales across publisher impressions & brand checkout hashes",
    industry: "Retail & CPG",
    complianceProfile: "US-CCPA",
    defaultAlgorithm: "conversion_attribution",
    approvedAlgorithms: ["conversion_attribution", "audience_overlap", "topic_affinity_lift"],
    defaultMinCohortSize: 50,
    defaultDpEnabled: true,
    defaultEpsilon: 0.5,
    maxEpsilonBudget: 5.0,
    suggestedPriceUsdc: 25,
    retentionHours: 168,
    valueProp: "Prove ROAS and incremental conversions in real time without uploading a customer list to an ad network.",
  },
  {
    id: "audience_overlap",
    title: "Cross-Publisher Audience Overlap",
    subtitle: "Compute deduplicated reach & Jaccard overlap between two media or SaaS partners",
    industry: "Media & Publishing",
    complianceProfile: "SOC2-Enterprise",
    defaultAlgorithm: "audience_overlap",
    approvedAlgorithms: ["audience_overlap", "engagement_benchmark", "topic_affinity_lift"],
    defaultMinCohortSize: 50,
    defaultDpEnabled: true,
    defaultEpsilon: 0.5,
    maxEpsilonBudget: 6.0,
    suggestedPriceUsdc: 15,
    retentionHours: 168,
    valueProp: "Find high-value shared cohorts and incremental reach while hiding any segment below your k-anonymity floor.",
  },
  {
    id: "ai_training_sandbox",
    title: "Enterprise AI & RAG Training Sandbox",
    subtitle: "Let vetted AI teams score domain readiness, topic density & human reading quality",
    industry: "AI & Enterprise SaaS",
    complianceProfile: "SOC2-Enterprise",
    defaultAlgorithm: "ai_rag_feature_summary",
    approvedAlgorithms: ["ai_rag_feature_summary", "topic_affinity_lift", "engagement_benchmark"],
    defaultMinCohortSize: 25,
    defaultDpEnabled: true,
    defaultEpsilon: 0.4,
    maxEpsilonBudget: 4.0,
    suggestedPriceUsdc: 50,
    retentionHours: 72,
    valueProp: "License verified enterprise knowledge signals with cryptographic receipts and zero raw row extraction.",
  },
  {
    id: "regulated_cohort_study",
    title: "Regulated Finance / Health Cohort Study",
    subtitle: "De-identified multi-institution benchmarking with strict k-anonymity & ε-DP budgets",
    industry: "Healthcare & Fintech",
    complianceProfile: "HIPAA-DeID",
    defaultAlgorithm: "engagement_benchmark",
    approvedAlgorithms: ["engagement_benchmark", "audience_overlap", "topic_affinity_lift"],
    defaultMinCohortSize: 100,
    defaultDpEnabled: true,
    defaultEpsilon: 0.25,
    maxEpsilonBudget: 2.0,
    suggestedPriceUsdc: 75,
    retentionHours: 24,
    valueProp: "Enforce hard mathematical privacy budgets, k >= 100 suppression, and immutable audit trails for US compliance teams.",
  },
];

const ALGO_LABELS: Record<CleanRoomAlgorithm, string> = {
  audience_overlap: "Audience Overlap & Incremental Reach",
  conversion_attribution: "Conversion Attribution & ROAS Lift",
  topic_affinity_lift: "Topic Affinity Lift Index",
  ai_rag_feature_summary: "AI & RAG Feature Readiness Score",
  engagement_benchmark: "Cross-Partner Engagement Benchmark",
};

export function CleanRoomsPage({
  api,
  isSignedIn,
  hasBearerJwt,
  myDeployments,
  onSignIn,
  onOpenPrivateUnions,
  onOpenDevelopers,
  copyText,
  notify,
}: CleanRoomsPageProps) {
  const [blueprints, setBlueprints] = useState<Blueprint[]>(DEFAULT_BLUEPRINTS);
  const [selectedBp, setSelectedBp] = useState<Blueprint>(DEFAULT_BLUEPRINTS[0]);

  // Simulator controls (works immediately with zero login!)
  const [simAlgo, setSimAlgo] = useState<CleanRoomAlgorithm>("conversion_attribution");
  const [simK, setSimK] = useState(50);
  const [simDpEnabled, setSimDpEnabled] = useState(true);
  const [simEpsilon, setSimEpsilon] = useState(0.5);
  const [simResult, setSimResult] = useState<CleanRoomResult | null>(null);
  const [simRunning, setSimRunning] = useState(false);
  const simSeqRef = useRef(0);
  const simDebounceRef = useRef<number | null>(null);

  // Authenticated workspace state
  const [rooms, setRooms] = useState<CleanRoomView[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activeRoomId, setActiveRoomId] = useState("");
  const [auditEntries, setAuditEntries] = useState<AuditEntry[]>([]);
  const [roomName, setRoomName] = useState("Q4 Brand × Publisher Clean Room");
  const [roomPrice, setRoomPrice] = useState("25");
  const [creatingRoom, setCreatingRoom] = useState(false);

  // Client-side SHA-256 hashing upload state
  const [dsName, setDsName] = useState("Partner CRM Cohort (Hashed Locally)");
  const [roomSalt, setRoomSalt] = useState("");
  const lastSyncedSaltRoomRef = useRef("");
  const [rawLines, setRawLines] = useState(
    "alice@brand-demo.com,outdoor-runners,running-shoes,true,145\nbob@brand-demo.com,outdoor-runners,running-shoes,false,0\ncarol@brand-demo.com,ev-shoppers,electric-vehicles,true,220"
  );
  const [hashPreview, setHashPreview] = useState<string>("");
  const [selectedDepId, setSelectedDepId] = useState("");
  const [joinRoomId, setJoinRoomId] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [jobResult, setJobResult] = useState<{ roomId: string; data: CleanRoomResult } | null>(null);
  const [latestInvite, setLatestInvite] = useState<{ roomId: string; code: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .agenticRequest<{ data: Blueprint[] }>("/v1/clean-rooms/templates")
      .then((res) => {
        if (Array.isArray(res.data) && res.data.length > 0) setBlueprints(res.data);
      })
      .catch(() => {});
  }, [api]);

  const runSimulation = useCallback(
    async (algo = simAlgo, k = simK, dp = simDpEnabled, eps = simEpsilon) => {
      const seq = ++simSeqRef.current;
      setSimRunning(true);
      try {
        const res = await api.agenticRequest<{ data: CleanRoomResult }>("/v1/clean-rooms/simulate", {
          method: "POST",
          body: {
            algorithm: algo,
            minCohortSize: k,
            differentialPrivacyEnabled: dp,
            epsilon: eps,
            priceUsdc: selectedBp.suggestedPriceUsdc,
          },
        });
        if (seq === simSeqRef.current) setSimResult(res.data);
      } catch (err) {
        if (seq === simSeqRef.current) {
          notify(err instanceof Error ? err.message : "Simulator temporarily unreachable.", true);
        }
      } finally {
        if (seq === simSeqRef.current) setSimRunning(false);
      }
    },
    [api, simAlgo, simK, simDpEnabled, simEpsilon, selectedBp.suggestedPriceUsdc, notify]
  );

  const scheduleSimulation = useCallback(
    (algo: CleanRoomAlgorithm, k: number, dp: boolean, eps: number) => {
      if (simDebounceRef.current !== null) window.clearTimeout(simDebounceRef.current);
      simDebounceRef.current = window.setTimeout(() => {
        void runSimulation(algo, k, dp, eps);
      }, 220);
    },
    [runSimulation]
  );

  useEffect(() => {
    void runSimulation("conversion_attribution", 50, true, 0.5);
    return () => {
      if (simDebounceRef.current !== null) window.clearTimeout(simDebounceRef.current);
    };
  }, []);

  const loadRooms = useCallback(async () => {
    if (!isSignedIn) {
      setRooms([]);
      setLoadError(null);
      return;
    }
    setLoadError(null);
    try {
      const res = await api.agenticRequest<{ data: CleanRoomView[] }>("/v1/clean-rooms");
      const list = Array.isArray(res.data) ? res.data : [];
      setRooms(list);
      setActiveRoomId((prev) => (prev && list.some((r) => r.id === prev) ? prev : list[0]?.id || ""));
    } catch (err) {
      setRooms([]);
      setLoadError(err instanceof Error ? err.message : "Could not load Clean Rooms. Please retry.");
    }
  }, [api, isSignedIn, hasBearerJwt]);

  useEffect(() => {
    void loadRooms();
  }, [loadRooms]);

  const activeRoom = rooms.find((r) => r.id === activeRoomId) || rooms[0] || null;
  useEffect(() => {
    if (!activeRoom) return;
    if (lastSyncedSaltRoomRef.current !== activeRoom.id) {
      lastSyncedSaltRoomRef.current = activeRoom.id;
      setRoomSalt(activeRoom.hashingSalt || "");
    }
  }, [activeRoom?.id, activeRoom?.hashingSalt]);
  const scopedJobResult = activeRoom && jobResult?.roomId === activeRoom.id ? jobResult.data : null;
  const canAttachDatasets = Boolean(
    activeRoom && activeRoom.active && (activeRoom.myRole === "admin" || activeRoom.myRole === "contributor")
  );
  const canRunLiveJobs = Boolean(
    activeRoom &&
      activeRoom.active &&
      (activeRoom.myRole === "admin" || activeRoom.myRole === "analyst") &&
      activeRoom.datasetCount >= 2
  );

  useEffect(() => {
    setAuditEntries([]);
    if (!isSignedIn || !activeRoom) return;
    let cancelled = false;
    api
      .agenticRequest<{ data: AuditEntry[] }>(`/v1/clean-rooms/${encodeURIComponent(activeRoom.id)}/audit`)
      .then((res) => {
        if (!cancelled) setAuditEntries(Array.isArray(res.data) ? res.data : []);
      })
      .catch((err) => {
        if (!cancelled) {
          setAuditEntries([]);
          notify?.(err instanceof Error ? err.message : "Could not load clean-room audit log", true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [api, isSignedIn, activeRoom?.id, activeRoom?.auditCount]);

  function applyBlueprint(bp: Blueprint) {
    setSelectedBp(bp);
    setSimAlgo(bp.defaultAlgorithm);
    setSimK(bp.defaultMinCohortSize);
    setSimDpEnabled(bp.defaultDpEnabled);
    setSimEpsilon(bp.defaultEpsilon);
    setRoomName(`${bp.title} Room`);
    setRoomPrice(String(bp.suggestedPriceUsdc));
    void runSimulation(bp.defaultAlgorithm, bp.defaultMinCohortSize, bp.defaultDpEnabled, bp.defaultEpsilon);
  }

  async function uploadChunksWithRollback(
    roomId: string,
    baseName: string,
    rows: Awaited<ReturnType<typeof hashCsvTextToCohort>>["rows"]
  ) {
    const chunks = chunkCohortRows(rows);
    const createdIds: string[] = [];
    try {
      for (let i = 0; i < chunks.length; i++) {
        const label = chunks.length > 1 ? `${baseName} (${i + 1}/${chunks.length})` : baseName;
        const res = await api.agenticRequest<{ data?: { id?: string } }>(
          `/v1/clean-rooms/${encodeURIComponent(roomId)}/datasets`,
          {
            method: "POST",
            body: { name: label, hashedRows: chunks[i] },
          }
        );
        if (res.data?.id) createdIds.push(res.data.id);
      }
    } catch (err) {
      for (const id of createdIds) {
        try {
          await api.agenticRequest(
            `/v1/clean-rooms/${encodeURIComponent(roomId)}/datasets/${encodeURIComponent(id)}`,
            { method: "DELETE" }
          );
        } catch {
          // Best-effort cleanup of partial chunks
        }
      }
      throw err;
    }
  }

  async function handleCreateRoom(e: React.FormEvent) {
    e.preventDefault();
    if (!isSignedIn) {
      onSignIn();
      return;
    }
    const parsedPrice = Number(roomPrice);
    if (!Number.isFinite(parsedPrice) || parsedPrice < 1 || parsedPrice > 10000) {
      notify("Fee per run must be a valid number between 1 and 10,000 USDC.", true);
      return;
    }
    setCreatingRoom(true);
    try {
      const res = await api.agenticRequest<{ data: CleanRoomView }>("/v1/clean-rooms", {
        method: "POST",
        body: {
          name: roomName.trim(),
          template: selectedBp.id,
          complianceProfile: selectedBp.complianceProfile,
          minCohortSize: simK,
          differentialPrivacyEnabled: simDpEnabled,
          epsilonPerQuery: simEpsilon,
          maxEpsilonBudget: selectedBp.maxEpsilonBudget,
          pricePerQueryUsdc: Number(parsedPrice.toFixed(2)),
          approvedAlgorithms: selectedBp.approvedAlgorithms,
        },
      });
      notify(`Created Enterprise Data Clean Room "${res.data.name}"!`);
      await loadRooms();
      setActiveRoomId(res.data.id);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not create clean room.", true);
    } finally {
      setCreatingRoom(false);
    }
  }

  async function handleHashAndUpload() {
    if (!activeRoom || !canAttachDatasets) return;
    setBusy(true);
    try {
      const parsed = await hashCsvTextToCohort(rawLines, { salt: roomSalt });
      if (parsed.rows.length === 0) {
        notify("Paste at least one valid row to hash locally.", true);
        return;
      }
      const notes = [
        parsed.skippedInvalid ? `${parsed.skippedInvalid} invalid skipped` : "",
        parsed.truncatedCount ? `${parsed.truncatedCount} truncated` : "",
      ].filter(Boolean);
      setHashPreview(
        `${parsed.rows.length} rows hashed locally (${parsed.previewDigest})${notes.length ? ` · ${notes.join(", ")}` : ""} — raw emails NEVER sent!`
      );
      await uploadChunksWithRollback(
        activeRoom.id,
        sanitizeDatasetFileName(dsName.trim() || "Client-Hashed Cohort"),
        parsed.rows
      );
      notify(
        `Uploaded ${parsed.rows.length} SHA-256 hashed records${notes.length ? ` (${notes.join(", ")})` : ""} with zero raw PII transmitted!`
      );
      await loadRooms();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Upload failed.", true);
    } finally {
      setBusy(false);
    }
  }

  async function handleCsvFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !activeRoom || !canAttachDatasets) return;
    setBusy(true);
    try {
      const parsed = await readAndHashCsvFile(file, { salt: roomSalt });
      if (parsed.rows.length === 0) {
        notify("No valid rows found in CSV file.", true);
        return;
      }
      const cleanName = sanitizeDatasetFileName(file.name);
      const notes = [
        parsed.skippedInvalid ? `${parsed.skippedInvalid} invalid skipped` : "",
        parsed.truncatedCount ? `${parsed.truncatedCount} truncated` : "",
      ].filter(Boolean);
      setDsName(cleanName);
      setHashPreview(
        `${parsed.rows.length} rows hashed in memory from ${cleanName} (${parsed.previewDigest})${notes.length ? ` · ${notes.join(", ")}` : ""}`
      );
      await uploadChunksWithRollback(activeRoom.id, cleanName, parsed.rows);
      notify(
        `Uploaded ${parsed.rows.length} SHA-256 hashed rows from "${cleanName}"${notes.length ? ` (${notes.join(", ")})` : ""}.`
      );
      await loadRooms();
    } catch (err) {
      notify(err instanceof Error ? err.message : "CSV upload failed.", true);
    } finally {
      e.target.value = "";
      setBusy(false);
    }
  }

  async function handleLinkDeployment() {
    if (!activeRoom || !selectedDepId || !canAttachDatasets) return;
    const depLabel = myDeployments.find((d) => d.id === selectedDepId)?.name || "FTDP Deployment Dataset";
    setBusy(true);
    try {
      await api.agenticRequest(`/v1/clean-rooms/${encodeURIComponent(activeRoom.id)}/datasets`, {
        method: "POST",
        body: { name: depLabel, deploymentId: selectedDepId },
      });
      notify(`Linked "${depLabel}" to this Clean Room.`);
      setSelectedDepId("");
      await loadRooms();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to link deployment.", true);
    } finally {
      setBusy(false);
    }
  }

  async function handleRunRoomJob(algo: CleanRoomAlgorithm) {
    if (!activeRoom || !canRunLiveJobs) return;
    setBusy(true);
    try {
      const res = await api.agenticRequest<{ data: CleanRoomResult }>(
        `/v1/clean-rooms/${encodeURIComponent(activeRoom.id)}/jobs`,
        { method: "POST", body: { algorithm: algo } }
      );
      setJobResult({ roomId: activeRoom.id, data: res.data });
      notify(`Clean-room job "${ALGO_LABELS[algo]}" completed (0 raw rows exposed, attested).`);
      await loadRooms();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Job failed.", true);
    } finally {
      setBusy(false);
    }
  }

  async function handleMintPartnerInvite(role: "contributor" | "analyst" | "auditor") {
    if (!activeRoom) return;
    setBusy(true);
    try {
      const res = await api.agenticRequest<{ inviteCode: string }>(
        `/v1/clean-rooms/${encodeURIComponent(activeRoom.id)}/invites`,
        { method: "POST", body: { role, expiresInHours: 168 } }
      );
      setLatestInvite({ roomId: activeRoom.id, code: res.inviteCode });
      notify(`Generated single-use ${role} invite code.`);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not mint invite.", true);
    } finally {
      setBusy(false);
    }
  }

  async function handleJoinRoom(e: React.FormEvent) {
    e.preventDefault();
    if (!isSignedIn) {
      onSignIn();
      return;
    }
    if (!joinRoomId.trim() || !joinCode.trim()) {
      notify("Enter both the Clean Room ID and invite code.", true);
      return;
    }
    setBusy(true);
    try {
      const res = await api.agenticRequest<{ data: CleanRoomView }>(
        `/v1/clean-rooms/${encodeURIComponent(joinRoomId.trim())}/join`,
        { method: "POST", body: { inviteCode: joinCode.trim() } }
      );
      notify(`Joined Clean Room "${res.data.name}"!`);
      setJoinCode("");
      await loadRooms();
      setActiveRoomId(res.data.id);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to join clean room.", true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main>
      {/* ==================== HERO ==================== */}
      <section className="v2-hero" style={{ paddingTop: 64, paddingBottom: 56 }}>
        <div className="v2-container">
          <div style={{ maxWidth: 900 }}>
            <span className="v2-eyebrow dark" style={{ marginBottom: 14 }}>
              <span className="v2-live-dot" />
              Enterprise Clean Rooms · DataCleanRoomEscrow.sol
            </span>
            <h1 className="v2-hero-title" style={{ fontSize: "clamp(2rem, 4.2vw, 3.3rem)", marginBottom: 14 }}>
              Collaborate on Customer Overlap &amp; AI{" "}
              <span className="v2-gradient-text">Without Sharing Customer Lists.</span>
            </h1>
            <p className="v2-hero-sub" style={{ maxWidth: 780, marginBottom: 22 }}>
              Like Snowflake Data Clean Rooms meets a{" "}
              <strong style={{ color: "#ffffff" }}>cleaner, US-dollar-native Ocean Compute-to-Data</strong>.
              Two or more companies match SHA-256 hashed audiences, measure closed-loop ad attribution, or score
              AI training readiness — while smart contracts enforce{" "}
              <strong style={{ color: "#fde09b" }}>k-anonymity minimums, ε-differential privacy budgets</strong>,
              and <strong style={{ color: "#68c7bd" }}>zero raw row exports</strong>.
            </p>
            <div className="v2-hero-actions">
              <button
                type="button"
                className="v2-btn v2-btn-gold v2-btn-lg"
                onClick={() => document.getElementById("dcr-simulator")?.scrollIntoView({ behavior: "smooth" })}
              >
                Try Live Clean-Room Simulator →
              </button>
              <button type="button" className="v2-btn v2-btn-glass v2-btn-lg" onClick={onOpenPrivateUnions}>
                View Private Data Unions
              </button>
            </div>
          </div>

          <div className="v2-telemetry-bar" style={{ marginTop: 32 }}>
            <div className="v2-metric-tile">
              <div className="v2-metric-label">Raw Rows Exposed</div>
              <div className="v2-metric-value">0 Rows</div>
              <div className="v2-metric-sub">Aggregates Only</div>
            </div>
            <div className="v2-metric-tile">
              <div className="v2-metric-label">Hashing Location</div>
              <div className="v2-metric-value">In-Browser</div>
              <div className="v2-metric-sub">Client-Side SHA-256</div>
            </div>
            <div className="v2-metric-tile">
              <div className="v2-metric-label">Privacy Guardrails</div>
              <div className="v2-metric-value">k-Anon + ε-DP</div>
              <div className="v2-metric-sub">On-Chain Minimum Floor</div>
            </div>
            <div className="v2-metric-tile">
              <div className="v2-metric-label">Partner Settlement</div>
              <div className="v2-metric-value">96.5% USDC</div>
              <div className="v2-metric-sub">Auto-Split via Escrow</div>
            </div>
            <div className="v2-metric-tile">
              <div className="v2-metric-label">Compliance Audit</div>
              <div className="v2-metric-value">Immutable</div>
              <div className="v2-metric-sub">Every Query Attested</div>
            </div>
          </div>
        </div>
      </section>

      {/* ==================== 4 ENTERPRISE BLUEPRINTS ==================== */}
      <section className="v2-band v2-band-sand">
        <div className="v2-container">
          <span className="v2-eyebrow">Pick a Ready-Made Blueprint</span>
          <h2 className="v2-section-h2" style={{ marginBottom: 8 }}>
            Four Enterprise Clean-Room Use Cases
          </h2>
          <p className="v2-section-lead">
            Click any blueprint below to load its privacy guardrails into both the live simulator and room builder.
          </p>

          <div className="v2-grid-4">
            {blueprints.map((bp) => {
              const active = selectedBp.id === bp.id;
              return (
                <button
                  key={bp.id}
                  type="button"
                  className={`v2-card ${active ? "v2-card-primary" : ""}`}
                  onClick={() => applyBlueprint(bp)}
                  style={{
                    textAlign: "left",
                    padding: 18,
                    cursor: "pointer",
                    borderWidth: active ? 2 : 1,
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", gap: 6 }}>
                    <span className="v2-pill aqua">{bp.industry}</span>
                    <span className="v2-pill gold">k ≥ {bp.defaultMinCohortSize}</span>
                  </div>
                  <div style={{ fontWeight: 700, color: "var(--v2-navy)", fontSize: "1rem" }}>{bp.title}</div>
                  <div style={{ fontSize: "0.84rem", color: "var(--v2-slate)", lineHeight: 1.48 }}>{bp.valueProp}</div>
                  <div style={{ marginTop: "auto", fontSize: "0.78rem", fontWeight: 700, color: active ? "#15803d" : "var(--v2-navy)" }}>
                    {active ? "✓ Loaded in Simulator" : "Load Blueprint →"}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* ==================== LIVE INTERACTIVE SIMULATOR ==================== */}
      <section id="dcr-simulator" className="v2-band v2-band-dark">
        <div className="v2-container">
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "flex-end", gap: 14, marginBottom: 20 }}>
            <div>
              <span className="v2-eyebrow gold">Interactive · No Login Required</span>
              <h2 className="v2-section-h2" style={{ color: "#ffffff", marginBottom: 6 }}>
                Live Data Clean-Room Simulator
              </h2>
              <p style={{ color: "rgba(235, 245, 250, 0.84)", maxWidth: 740, marginBottom: 0 }}>
                Matches a synthetic US Retail Brand CRM (1,240 hashed shoppers) against a Publisher Media Network
                (1,680+ hashed readers). Raise <strong>k-Anonymity</strong> below to watch small cohorts automatically lock!
              </p>
            </div>
            <button
              type="button"
              className="v2-btn v2-btn-gold"
              disabled={simRunning}
              onClick={() => void runSimulation()}
            >
              {simRunning ? "Computing..." : "Re-Run Clean-Room Job"}
            </button>
          </div>

          <div className="v2-card-dark" style={{ padding: 20, marginBottom: 20 }}>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 18 }}>
              <div>
                <label style={{ display: "block", fontSize: "0.78rem", color: "#9ae8df", marginBottom: 6, fontWeight: 700 }}>
                  Approved Algorithm
                </label>
                <select
                  className="ftd-input"
                  value={simAlgo}
                  onChange={(e) => {
                    const next = e.target.value as CleanRoomAlgorithm;
                    setSimAlgo(next);
                    void runSimulation(next, simK, simDpEnabled, simEpsilon);
                  }}
                  style={{ width: "100%" }}
                >
                  {(Object.keys(ALGO_LABELS) as CleanRoomAlgorithm[]).map((a) => (
                    <option key={a} value={a}>{ALGO_LABELS[a]}</option>
                  ))}
                </select>
              </div>

              <div>
                <label style={{ display: "block", fontSize: "0.78rem", color: "#9ae8df", marginBottom: 6, fontWeight: 700 }}>
                  k-Anonymity Floor: k ≥ {simK} people
                </label>
                <input
                  aria-label="k-Anonymity floor"
                  type="range"
                  min={10}
                  max={150}
                  step={5}
                  value={simK}
                  onChange={(e) => {
                    const next = Number(e.target.value);
                    setSimK(next);
                    scheduleSimulation(simAlgo, next, simDpEnabled, simEpsilon);
                  }}
                  style={{ width: "100%" }}
                />
              </div>

              <div>
                <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "0.78rem", color: "#9ae8df", marginBottom: 6, fontWeight: 700, cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={simDpEnabled}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setSimDpEnabled(next);
                      void runSimulation(simAlgo, simK, next, simEpsilon);
                    }}
                  />
                  Differential Privacy Noise (ε = {simEpsilon})
                </label>
                <input
                  aria-label="Differential privacy epsilon"
                  type="range"
                  min={0.1}
                  max={2.0}
                  step={0.1}
                  disabled={!simDpEnabled}
                  value={simEpsilon}
                  onChange={(e) => {
                    const next = Number(e.target.value);
                    setSimEpsilon(next);
                    scheduleSimulation(simAlgo, simK, simDpEnabled, next);
                  }}
                  style={{ width: "100%" }}
                />
              </div>
            </div>
          </div>

          {simResult && (
            <div style={{ display: "grid", gap: 16 }}>
              <div className="v2-grid-4">
                <div className="v2-card-dark" style={{ padding: 16 }}>
                  <div style={{ fontSize: "0.74rem", color: "#9ae8df", textTransform: "uppercase" }}>Matched Overlap</div>
                  <div style={{ fontSize: "1.6rem", fontWeight: 800, color: "#ffffff" }}>
                    {simResult.summary.matchedOverlap.toLocaleString()}
                  </div>
                  <div style={{ fontSize: "0.78rem", color: "#cbd5e1" }}>
                    {simResult.summary.overlapPctOfA}% of Brand · Jaccard {simResult.summary.jaccardIndexPct}%
                  </div>
                </div>
                <div className="v2-card-dark" style={{ padding: 16 }}>
                  <div style={{ fontSize: "0.74rem", color: "#fde68a", textTransform: "uppercase" }}>
                    {simResult.summary.conversionLiftPct !== undefined ? "Conversion Lift / ROAS" : "AI Readiness Score"}
                  </div>
                  <div style={{ fontSize: "1.6rem", fontWeight: 800, color: "#fde09b" }}>
                    {simResult.summary.conversionLiftPct !== undefined
                      ? `${simResult.summary.conversionLiftPct >= 0 ? "+" : ""}${simResult.summary.conversionLiftPct}%`
                      : `${simResult.summary.readinessScore}/99`}
                  </div>
                  <div style={{ fontSize: "0.78rem", color: "#cbd5e1" }}>
                    {simResult.summary.attributedRevenueUsdc !== undefined
                      ? `$${simResult.summary.attributedRevenueUsdc.toLocaleString()} attributed · ${simResult.summary.estimatedRoas}x`
                      : `Avg dwell ${simResult.summary.avgDwellSeconds}s · ${simResult.summary.avgScrollPct}% scroll`}
                  </div>
                </div>
                <div className="v2-card-dark" style={{ padding: 16 }}>
                  <div style={{ fontSize: "0.74rem", color: "#fca5a5", textTransform: "uppercase" }}>Locked Segments (&lt; k)</div>
                  <div style={{ fontSize: "1.6rem", fontWeight: 800, color: "#ffffff" }}>
                    {simResult.summary.suppressedSegmentsCount} Hidden
                  </div>
                  <div style={{ fontSize: "0.78rem", color: "#cbd5e1" }}>Auto-suppressed below {simResult.minCohortSize}</div>
                </div>
                <div className="v2-card-dark" style={{ padding: 16 }}>
                  <div style={{ fontSize: "0.74rem", color: "#86efac", textTransform: "uppercase" }}>Raw PII / Rows Leaked</div>
                  <div style={{ fontSize: "1.6rem", fontWeight: 800, color: "#6ee7b7" }}>0 / 0</div>
                  <div style={{ fontSize: "0.78rem", color: "#cbd5e1" }}>
                    {simResult.differentialPrivacy.enabled
                      ? `Discrete Gaussian (zCDP) ε=${simResult.differentialPrivacy.epsilonSpent} + Per-Key Privacy Odometer`
                      : "k-Anonymity Only"}
                  </div>
                </div>
              </div>

              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))",
                  gap: 16,
                  alignItems: "stretch",
                }}
              >
                <CleanRoomOverlap3D
                  result={simResult}
                  roomName="Retail Brand × Publisher (Demo)"
                  isSimulated
                />
                <PrivacyBudget3DGauge
                  epsilonUsed={simResult.differentialPrivacy.epsilonSpent}
                  maxEpsilonBudget={selectedBp.maxEpsilonBudget}
                  minCohortSize={simResult.minCohortSize}
                  dpEnabled={simResult.differentialPrivacy.enabled}
                  partners={simResult.partners}
                  foundationFeeUsdc={simResult.settlement.foundationFeeUsdc}
                />
              </div>

              <CohortSuppression3DChart
                segments={simResult.segments}
                minCohortSize={simResult.minCohortSize}
                dpEnabled={simResult.differentialPrivacy.enabled}
                epsilonSpent={simResult.differentialPrivacy.epsilonSpent}
              />

              <div className="v2-card" style={{ padding: 0, overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 640, fontSize: "0.86rem" }}>
                  <thead>
                    <tr style={{ background: "#0b2232", color: "#ffffff", textAlign: "left" }}>
                      <th style={{ padding: "12px 14px" }}>Cohort Segment</th>
                      <th style={{ padding: "12px 14px" }}>Topic</th>
                      <th style={{ padding: "12px 14px" }}>Matched Overlap</th>
                      <th style={{ padding: "12px 14px" }}>Conv. Rate</th>
                      <th style={{ padding: "12px 14px" }}>Affinity Index</th>
                      <th style={{ padding: "12px 14px" }}>Privacy Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {simResult.segments.map((seg, i) => (
                      <tr
                        key={seg.segment}
                        style={{
                          borderTop: "1px solid var(--v2-border)",
                          background: seg.suppressed ? "#fef2f2" : i % 2 === 0 ? "#ffffff" : "#faf7f0",
                        }}
                      >
                        <td style={{ padding: "10px 14px", fontWeight: 700, color: "var(--v2-navy)" }}>{seg.segment}</td>
                        <td style={{ padding: "10px 14px", color: "#475569" }}>{seg.topic}</td>
                        <td style={{ padding: "10px 14px", fontFamily: "var(--v2-mono)" }}>
                          {seg.suppressed ? "—" : seg.matchedCount?.toLocaleString()}
                        </td>
                        <td style={{ padding: "10px 14px" }}>
                          {seg.suppressed ? "—" : `${seg.conversionRatePct}%`}
                        </td>
                        <td style={{ padding: "10px 14px" }}>
                          {seg.suppressed ? "—" : `${seg.affinityIndex}x`}
                        </td>
                        <td style={{ padding: "10px 14px" }}>
                          {seg.suppressed ? (
                            <span style={{ background: "#fee2e2", color: "#991b1b", padding: "3px 9px", borderRadius: 999, fontSize: "0.75rem", fontWeight: 700 }}>
                              Suppressed (&lt; k={simResult.minCohortSize})
                            </span>
                          ) : (
                            <span style={{ background: "#dcfce7", color: "#166534", padding: "3px 9px", borderRadius: 999, fontSize: "0.75rem", fontWeight: 700 }}>
                              Safe Aggregate
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="v2-card-dark" style={{ padding: "12px 16px", display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 10, fontSize: "0.78rem" }}>
                <div>
                  <strong style={{ color: "#8ee0d6" }}>Attestation Hash:</strong>{" "}
                  <code style={{ color: "#ffffff" }}>{simResult.attestation.attestationHash.slice(0, 26)}...</code>{" "}
                  · <strong style={{ color: "#fde09b" }}>Partner Split:</strong>{" "}
                  {simResult.partners.map((p) => `${p.partnerLabel.split(" ")[0]} $${p.payoutUsdc}`).join(" / ")} (96.5% / 3.5%)
                </div>
                <button
                  type="button"
                  className="v2-copy-btn"
                  onClick={() => copyText("Clean-Room Attestation JSON", JSON.stringify(simResult.attestation, null, 2))}
                >
                  Copy Proof
                </button>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* ==================== AUTHENTICATED CLEAN ROOM WORKSPACE ==================== */}
      <section className="v2-band v2-band-cream">
        <div className="v2-container">
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "flex-end", gap: 14, marginBottom: 20 }}>
            <div>
              <span className="v2-eyebrow">Enterprise Workspace</span>
              <h2 className="v2-section-h2" style={{ marginBottom: 6 }}>
                Create &amp; Run a Real Data Clean Room
              </h2>
              <p className="v2-section-lead" style={{ marginBottom: 0 }}>
                Identifiers are SHA-256 hashed <strong>right inside your browser</strong> before upload — our server
                rejects any raw email, phone, SSN, or card sequence fail-closed.
              </p>
            </div>
            {!isSignedIn && (
              <button type="button" className="v2-btn v2-btn-primary" onClick={onSignIn}>
                Sign In to Open Workspace →
              </button>
            )}
          </div>

          {loadError && (
            <div style={{ marginBottom: 14, padding: "10px 14px", borderRadius: 10, background: "#fef2f2", color: "#991b1b", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, fontSize: "0.84rem" }}>
              <span>{loadError}</span>
              <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={() => void loadRooms()}>
                Retry
              </button>
            </div>
          )}

          <div className="v2-grid-2" style={{ alignItems: "start", gap: 22 }}>
            <form className="v2-card" style={{ padding: 20 }} onSubmit={(e) => void handleCreateRoom(e)}>
              <h3 style={{ margin: "0 0 10px", color: "var(--v2-navy)" }}>1. Launch Clean Room ({selectedBp.complianceProfile})</h3>
              <label htmlFor="crp-room-name" style={{ display: "block", fontSize: "0.82rem", fontWeight: 700, marginBottom: 4 }}>Room Name</label>
              <input
                id="crp-room-name"
                type="text"
                minLength={3}
                maxLength={100}
                required
                className="ftd-input"
                value={roomName}
                onChange={(e) => setRoomName(e.target.value)}
                style={{ width: "100%", marginBottom: 10 }}
              />
              <div className="v2-grid-2" style={{ gap: 10, marginBottom: 12 }}>
                <div>
                  <label htmlFor="crp-room-price" style={{ display: "block", fontSize: "0.82rem", fontWeight: 700, marginBottom: 4 }}>Fee per Run (USDC)</label>
                  <input
                    id="crp-room-price"
                    type="number"
                    min={1}
                    max={10000}
                    step="0.01"
                    className="ftd-input"
                    value={roomPrice}
                    onChange={(e) => setRoomPrice(e.target.value)}
                    style={{ width: "100%" }}
                  />
                </div>
                <div>
                  <div style={{ display: "block", fontSize: "0.82rem", fontWeight: 700, marginBottom: 4 }}>Guardrails</div>
                  <div style={{ padding: "8px 10px", borderRadius: 8, background: "var(--v2-sand)", fontSize: "0.82rem", fontWeight: 600 }}>
                    k ≥ {simK} · {simDpEnabled ? `ε=${simEpsilon}/${selectedBp.maxEpsilonBudget}` : "No DP"}
                  </div>
                </div>
              </div>
              <button type="submit" className="v2-btn v2-btn-primary" style={{ width: "100%" }} disabled={creatingRoom}>
                {creatingRoom ? "Deploying..." : isSignedIn ? "Create Enterprise Clean Room →" : "Sign In to Create Room →"}
              </button>
            </form>

            <form className="v2-card" style={{ padding: 20 }} onSubmit={(e) => void handleJoinRoom(e)}>
              <h3 style={{ margin: "0 0 8px", color: "var(--v2-navy)" }}>2. Join a Partner&apos;s Clean Room</h3>
              <p style={{ fontSize: "0.84rem", color: "var(--v2-slate)", marginBottom: 10 }}>
                Redeem a partner&apos;s single-use <code>ftdp_dcr_...</code> invite code as Contributor, Analyst, or Auditor.
              </p>
              <input
                type="text"
                aria-label="Clean Room ID"
                className="ftd-input"
                placeholder="Clean Room ID (dcr_...)"
                value={joinRoomId}
                onChange={(e) => setJoinRoomId(e.target.value)}
                style={{ width: "100%", marginBottom: 8 }}
              />
              <input
                type="text"
                aria-label="Clean Room Invite Code"
                className="ftd-input"
                placeholder="Invite Code (ftdp_dcr_...)"
                value={joinCode}
                onChange={(e) => setJoinCode(e.target.value)}
                style={{ width: "100%", marginBottom: 10 }}
              />
              <button type="submit" disabled={busy} className="v2-btn v2-btn-outline v2-btn-sm">
                Redeem Clean-Room Invite
              </button>
            </form>
          </div>

          {isSignedIn && rooms.length > 0 && activeRoom && (
            <div className="v2-card" style={{ padding: 22, marginTop: 22 }}>
              <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 16 }}>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  {rooms.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      aria-pressed={r.id === activeRoom.id}
                      className={`v2-btn v2-btn-sm ${r.id === activeRoom.id ? "v2-btn-primary" : "v2-btn-outline"}`}
                      onClick={() => {
                        setActiveRoomId(r.id);
                      }}
                    >
                      {r.name}
                    </button>
                  ))}
                </div>
                <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" disabled={busy} onClick={() => void loadRooms()}>
                  ↻ Refresh
                </button>
              </div>

              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", marginBottom: 14 }}>
                <span className="v2-pill aqua">{activeRoom.complianceProfile}</span>
                <span className="v2-pill gold">k ≥ {activeRoom.minCohortSize}</span>
                <span className="v2-pill live">
                  ε Budget Left: {activeRoom.epsilonRemaining} / {activeRoom.maxEpsilonBudget}
                </span>
                <span className="v2-pill">{activeRoom.datasetCount} Datasets</span>
                <code style={{ fontSize: "0.75rem" }}>{activeRoom.id}</code>
              </div>

              <div className="v2-grid-2" style={{ gap: 18 }}>
                <div style={{ padding: 14, borderRadius: 10, background: "var(--v2-sand)", border: "1px solid var(--v2-border)" }}>
                  <div style={{ fontWeight: 700, marginBottom: 6 }}>Attach Client-Side SHA-256 Hashed Cohort</div>
                  <input
                    type="text"
                    aria-label="Dataset name"
                    className="ftd-input"
                    value={dsName}
                    onChange={(e) => setDsName(e.target.value)}
                    style={{ width: "100%", marginBottom: 8 }}
                  />
                  <div style={{ display: "flex", gap: 6, marginBottom: 8, alignItems: "center" }}>
                    <input
                      type="text"
                      aria-label="Shared 256-bit room hashing salt"
                      className="ftd-input"
                      placeholder="Auto-generated 256-bit room salt (must match partners)"
                      value={roomSalt}
                      onChange={(e) => setRoomSalt(e.target.value)}
                      style={{ flex: 1, fontFamily: "var(--v2-mono)", fontSize: "0.76rem" }}
                    />
                    {activeRoom.hashingSalt && (
                      <button
                        type="button"
                        className="v2-copy-btn"
                        onClick={() => copyText("256-bit Room Salt", activeRoom.hashingSalt || "")}
                        style={{ whiteSpace: "nowrap" }}
                      >
                        Copy 256-bit Room Salt
                      </button>
                    )}
                  </div>
                  <input
                    type="file"
                    aria-label="Upload CSV cohort file to hash in browser"
                    accept=".csv,text/csv"
                    disabled={busy || !canAttachDatasets}
                    onChange={(e) => void handleCsvFile(e)}
                    style={{ width: "100%", fontSize: "0.78rem", marginBottom: 8 }}
                  />
                  <textarea
                    aria-label="Manual CSV lines to hash locally"
                    className="ftd-input"
                    rows={3}
                    value={rawLines}
                    onChange={(e) => setRawLines(e.target.value)}
                    style={{ width: "100%", fontFamily: "var(--v2-mono)", fontSize: "0.75rem", marginBottom: 8 }}
                  />
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                    <button type="button" className="v2-btn v2-btn-primary v2-btn-sm" disabled={busy || !canAttachDatasets} onClick={() => void handleHashAndUpload()}>
                      Hash Locally &amp; Upload
                    </button>
                    {!canAttachDatasets && (
                      <span style={{ fontSize: "0.74rem", color: "var(--v2-slate)" }}>
                        Contributor/Admin role required on an active room.
                      </span>
                    )}
                    {hashPreview && <span style={{ fontSize: "0.74rem", color: "#15803d" }}>✓ {hashPreview}</span>}
                  </div>
                  {myDeployments.length > 0 && (
                    <div style={{ display: "flex", gap: 6, marginTop: 10 }}>
                      <select
                        aria-label="Link verified FTDP website"
                        className="ftd-input"
                        value={selectedDepId}
                        onChange={(e) => setSelectedDepId(e.target.value)}
                        style={{ flex: 1 }}
                      >
                        <option value="">Or link verified FTDP website...</option>
                        {myDeployments.map((d) => (
                          <option key={d.id} value={d.id}>{d.name}</option>
                        ))}
                      </select>
                      <button type="button" disabled={busy || !selectedDepId || !canAttachDatasets} className="v2-btn v2-btn-outline v2-btn-sm" onClick={() => void handleLinkDeployment()}>
                        Link
                      </button>
                    </div>
                  )}
                </div>

                <div style={{ padding: 14, borderRadius: 10, background: "var(--v2-sand)", border: "1px solid var(--v2-border)", display: "grid", gap: 10 }}>
                  <div>
                    <div style={{ fontWeight: 700, marginBottom: 6 }}>Run Approved Compute Job</div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                      {activeRoom.approvedAlgorithms.map((algo) => (
                        <button
                          key={algo}
                          type="button"
                          className="v2-btn v2-btn-primary v2-btn-sm"
                          disabled={busy || !canRunLiveJobs}
                          onClick={() => void handleRunRoomJob(algo)}
                        >
                          Run {algo.replace(/_/g, " ")}
                        </button>
                      ))}
                    </div>
                    {!canRunLiveJobs && (
                      <div style={{ fontSize: "0.74rem", color: "var(--v2-slate)", marginTop: 4 }}>
                        {activeRoom.datasetCount < 2
                          ? "Attach datasets from 2 distinct partners to enable live jobs."
                          : "Admin or Analyst role required on an active room."}
                      </div>
                    )}
                  </div>
                  {activeRoom.myRole === "admin" && (
                    <div>
                      <div style={{ fontWeight: 700, marginBottom: 6 }}>Invite Enterprise Partner</div>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        <button type="button" disabled={busy} className="v2-btn v2-btn-outline v2-btn-sm" onClick={() => void handleMintPartnerInvite("contributor")}>
                          + Contributor Invite
                        </button>
                        <button type="button" disabled={busy} className="v2-btn v2-btn-outline v2-btn-sm" onClick={() => void handleMintPartnerInvite("analyst")}>
                          + Analyst Invite
                        </button>
                        <button type="button" disabled={busy} className="v2-btn v2-btn-outline v2-btn-sm" onClick={() => void handleMintPartnerInvite("auditor")}>
                          + Auditor Invite
                        </button>
                      </div>
                      {latestInvite && latestInvite.roomId === activeRoom.id && (
                        <div style={{ marginTop: 8, fontSize: "0.78rem" }}>
                          <code>{latestInvite.code}</code>{" "}
                          <button type="button" className="v2-copy-btn" onClick={() => copyText("Clean Room Invite", latestInvite.code)}>
                            Copy
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {scopedJobResult && (
                <div className="v2-code-card" style={{ marginTop: 16, marginBottom: 0 }}>
                  <div className="v2-code-header">
                    <span>Latest Clean-Room Job Output (0 Raw Rows Exposed)</span>
                    <button
                      type="button"
                      className="v2-copy-btn"
                      onClick={() => copyText("Clean-Room Result", JSON.stringify(scopedJobResult, null, 2))}
                    >
                      Copy JSON
                    </button>
                  </div>
                  <pre className="v2-code-pre">{JSON.stringify(scopedJobResult, null, 2)}</pre>
                </div>
              )}

              {auditEntries.length > 0 && (
                <div style={{ marginTop: 16 }}>
                  <div style={{ fontWeight: 700, fontSize: "0.9rem", marginBottom: 6 }}>
                    Immutable Clean-Room Audit Log ({auditEntries.length})
                  </div>
                  <div style={{ display: "grid", gap: 6 }}>
                    {auditEntries.slice(0, 6).map((a) => (
                      <div
                        key={a.id}
                        style={{
                          padding: "8px 12px",
                          borderRadius: 8,
                          background: "#ffffff",
                          border: "1px solid var(--v2-border)",
                          fontSize: "0.8rem",
                          display: "flex",
                          flexWrap: "wrap",
                          justifyContent: "space-between",
                          gap: 8,
                        }}
                      >
                        <span>
                          <strong>{a.jobId}</strong> · {a.algorithm} · overlap {a.matchedOverlap} · {a.suppressedSegments} suppressed · ε={a.epsilonSpent}
                        </span>
                        <code>{a.attestationHash.slice(0, 18)}...</code>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          <div style={{ marginTop: 22, textAlign: "center" }}>
            <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={onOpenDevelopers}>
              Read DataCleanRoomEscrow.sol &amp; REST API Docs →
            </button>
          </div>
        </div>
      </section>
    </main>
  );
}
