import React, { useCallback, useEffect, useRef, useState } from "react";
import { FtdpApiClient } from "../lib/api";
import { Deployment } from "../lib/types";
import { SOLANA_MAINNET_PROGRAMS } from "../lib/constants";
import { truncateAddress } from "../lib/format";
import { PrivateUnion3DSummary, PrivateUnionVault3D } from "./dashboard/enterpriseCharts3d";
import { DecentralizedAccessStudio } from "./DecentralizedAccessStudio";
import { SiteOwnerGuideBar } from "./SiteOwnerGuideBar";

interface PrivateUnionsPageProps {
  api: FtdpApiClient;
  isSignedIn: boolean;
  hasBearerJwt?: boolean;
  myDeployments: Deployment[];
  onSignIn: () => void;
  onOpenCleanRooms: () => void;
  onOpenDevelopers: () => void;
  copyText: (label: string, text: string) => void;
  notify: (text: string, isError?: boolean) => void;
}

interface PrivateInviteView {
  id: string;
  role: string;
  codePrefix: string;
  expiresAt: number;
  usedAt: number | null;
  usedBy: string | null;
}

interface PrivatePixelView {
  id: string;
  network: string;
  pixelId: string;
  label?: string;
  consentGateBit: number;
  piiDecoupled: boolean;
  addedAt: number;
}

interface PrivateUnionView {
  id: string;
  name: string;
  description: string;
  category: string;
  complianceProfile: string;
  visibility: string;
  settlementRail: string;
  pricePerQueryUsdc: number;
  publisherSplitBps: number;
  protocolFeeBps: number;
  requireMemberApproval: boolean;
  requireBuyerApproval: boolean;
  paused: boolean;
  ownerLabel: string;
  ownerId?: string;
  autoCreated?: boolean;
  autoCreatedForDeploymentId?: string;
  autoCreatedDomain?: string;
  policyHash: string;
  memberCount: number;
  buyerCount: number;
  deploymentCount: number;
  pixelCount?: number;
  pixelNetworks?: string[];
  pixelConfigs?: PrivatePixelView[];
  myRole: string;
  approvedMembers?: string[];
  approvedBuyers?: string[];
  deploymentIds?: string[];
  invites?: PrivateInviteView[];
  onChainPlan: {
    evmFactoryCall: string;
    evmRegistryCall: string;
    solanaProgramId: string;
    unionIdBytes32: string;
  };
  stats: { queriesCount: number; totalUsdc: number };
}

const COMPLIANCE_OPTIONS = [
  { id: "US-CCPA", label: "US CCPA / CPRA", desc: "California & US state privacy ready" },
  { id: "SOC2-Enterprise", label: "SOC 2 Enterprise", desc: "B2B vendor security & audit trails" },
  { id: "HIPAA-DeID", label: "HIPAA De-Identified", desc: "Strict zero-PII de-identified cohorts" },
  { id: "Custom-MSA", label: "Custom Enterprise MSA", desc: "Pin your legal MSA policyHash on-chain" },
];

export function PrivateUnionsPage({
  api,
  isSignedIn,
  hasBearerJwt,
  myDeployments,
  onSignIn,
  onOpenCleanRooms,
  onOpenDevelopers,
  copyText,
  notify,
}: PrivateUnionsPageProps) {
  const [unions, setUnions] = useState<PrivateUnionView[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [loading, setLoading] = useState(false);
  const loadUnionsReqIdRef = useRef(0);
  const activeUnionIdRef = useRef("");

  // Create form state
  const [name, setName] = useState("US Retail Media Private Union");
  const [description, setDescription] = useState(
    "Invite-only behavioral & shopping cohort pool for vetted North American brands and publishers."
  );
  const [category, setCategory] = useState("retail-media");
  const [complianceProfile, setComplianceProfile] = useState("US-CCPA");
  const [settlementRail, setSettlementRail] = useState<"solana-usdc" | "ethereum-usdc" | "dual">("solana-usdc");
  const [priceUsdc, setPriceUsdc] = useState("15");
  const [publisherSplitPct, setPublisherSplitPct] = useState(96.5);
  const [requireMemberApproval, setRequireMemberApproval] = useState(true);
  const [requireBuyerApproval, setRequireBuyerApproval] = useState(true);
  const [creating, setCreating] = useState(false);

  // Join by invite state
  const [joinUnionId, setJoinUnionId] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [joining, setJoining] = useState(false);

  // Manage state
  const [inviteRole, setInviteRole] = useState<"member" | "buyer" | "both">("buyer");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [latestInviteCode, setLatestInviteCode] = useState<{ unionId: string; code: string; hash: string } | null>(null);
  const [newMemberInput, setNewMemberInput] = useState("");
  const [newBuyerInput, setNewBuyerInput] = useState("");
  const [selectedDepToLink, setSelectedDepToLink] = useState("");
  const [queryResult, setQueryResult] = useState<Record<string, unknown> | null>(null);
  const [busy, setBusy] = useState(false);

  // Private Union Pixel IDs state
  const [pixelNetwork, setPixelNetwork] = useState("meta");
  const [pixelIdInput, setPixelIdInput] = useState("");
  const [pixelLabelInput, setPixelLabelInput] = useState("");
  const [pixelSnippet, setPixelSnippet] = useState<string>("");

  const loadUnions = useCallback(async () => {
    const reqId = ++loadUnionsReqIdRef.current;
    if (!isSignedIn) {
      setUnions([]);
      setSelectedId("");
      setLatestInviteCode(null);
      setQueryResult(null);
      setPixelSnippet("");
      setLoadError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      const res = await api.agenticRequest<{ data: PrivateUnionView[] }>("/v1/private-unions");
      if (reqId !== loadUnionsReqIdRef.current) return;
      const list = Array.isArray(res.data) ? res.data : [];
      setUnions(list);
      setSelectedId((prev) => (prev && list.some((u) => u.id === prev) ? prev : list[0]?.id || ""));
    } catch (err) {
      if (reqId !== loadUnionsReqIdRef.current) return;
      setUnions([]);
      setLoadError(err instanceof Error ? err.message : "Could not load Private Data Unions. Please retry.");
    } finally {
      if (reqId === loadUnionsReqIdRef.current) setLoading(false);
    }
  }, [api, isSignedIn, hasBearerJwt]);

  useEffect(() => {
    void loadUnions();
    return () => {
      loadUnionsReqIdRef.current += 1;
    };
  }, [loadUnions]);

  const activeUnion = unions.find((u) => u.id === selectedId) || unions[0] || null;
  activeUnionIdRef.current = activeUnion?.id || "";
  const isOwner = activeUnion?.myRole === "owner";

  const previewUnionSummary: PrivateUnion3DSummary = {
    name: name.trim() || "Private Data Union Preview",
    complianceProfile,
    paused: false,
    memberCount: 3,
    buyerCount: 2,
    deploymentCount: myDeployments.length || 3,
    pricePerQueryUsdc: Number(priceUsdc) || 15,
    publisherSplitBps: Math.round(publisherSplitPct * 100),
    protocolFeeBps: Math.round((100 - publisherSplitPct) * 100),
    settlementRail,
    stats: { queriesCount: 0, totalUsdc: 0 },
  };

  async function handleCreateUnion(e: React.FormEvent) {
    e.preventDefault();
    if (!isSignedIn) {
      onSignIn();
      return;
    }
    const parsedPrice = Number(priceUsdc);
    if (!Number.isFinite(parsedPrice) || parsedPrice < 0.01 || parsedPrice > 10000) {
      notify("Price per query must be a valid number between 0.01 and 10,000 USDC.", true);
      return;
    }
    setCreating(true);
    try {
      const res = await api.agenticRequest<{ data: PrivateUnionView }>("/v1/private-unions", {
        method: "POST",
        body: {
          name: name.trim(),
          description: description.trim(),
          category: category.trim(),
          complianceProfile,
          settlementRail,
          pricePerQueryUsdc: Number(parsedPrice.toFixed(4)),
          publisherSplitBps: Math.round(publisherSplitPct * 100),
          requireMemberApproval,
          requireBuyerApproval,
        },
      });
      notify(`Created Private Data Union "${res.data.name}". Generate invite codes below!`);
      await loadUnions();
      setSelectedId(res.data.id);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not create private union.", true);
    } finally {
      setCreating(false);
    }
  }

  async function handleJoinWithInvite(e: React.FormEvent) {
    e.preventDefault();
    if (!isSignedIn) {
      onSignIn();
      return;
    }
    if (!joinUnionId.trim() || !joinCode.trim()) {
      notify("Enter both the Private Union ID and invite code.", true);
      return;
    }
    setJoining(true);
    try {
      const res = await api.agenticRequest<{ data: PrivateUnionView }>(
        `/v1/private-unions/${encodeURIComponent(joinUnionId.trim())}/join`,
        { method: "POST", body: { inviteCode: joinCode.trim() } }
      );
      notify(`Joined "${res.data.name}" as ${res.data.myRole}!`);
      setJoinCode("");
      await loadUnions();
      setSelectedId(res.data.id);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Invite redemption failed.", true);
    } finally {
      setJoining(false);
    }
  }

  async function handleCreateInvite() {
    if (!activeUnion) return;
    setBusy(true);
    try {
      const res = await api.agenticRequest<{ inviteCode: string; onChainInviteHash: string }>(
        `/v1/private-unions/${encodeURIComponent(activeUnion.id)}/invites`,
        { method: "POST", body: { role: inviteRole, expiresInHours: 168 } }
      );
      setLatestInviteCode({ unionId: activeUnion.id, code: res.inviteCode, hash: res.onChainInviteHash });
      notify(`Single-use ${inviteRole} invite generated! Copy it now (only its hash is saved).`);
      await loadUnions();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to generate invite.", true);
    } finally {
      setBusy(false);
    }
  }

  async function handleAllowlistUpdate(body: Record<string, unknown>, successMsg: string): Promise<boolean> {
    if (!activeUnion) return false;
    setBusy(true);
    try {
      await api.agenticRequest(`/v1/private-unions/${encodeURIComponent(activeUnion.id)}/allowlist`, {
        method: "POST",
        body,
      });
      notify(successMsg);
      await loadUnions();
      return true;
    } catch (err) {
      notify(err instanceof Error ? err.message : "Update failed.", true);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function handleRunQuery() {
    if (!activeUnion) return;
    setBusy(true);
    try {
      const res = await api.agenticRequest<{ data: Record<string, unknown>; receipt: Record<string, unknown> }>(
        `/v1/private-unions/${encodeURIComponent(activeUnion.id)}/query`,
        { method: "POST", body: {} }
      );
      setQueryResult(res);
      notify(`Authorized query settled — signed FTDP_CONSENT_V1 receipt issued (piiFields: 0).`);
      await loadUnions();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Query blocked or failed.", true);
    } finally {
      setBusy(false);
    }
  }

  async function handleAddPixel(e: React.FormEvent) {
    e.preventDefault();
    if (!activeUnion || !pixelIdInput.trim()) return;
    const targetUnionId = activeUnion.id;
    setBusy(true);
    try {
      const res = await api.agenticRequest<{ data: { consentSnippet?: string } }>(
        `/v1/private-unions/${encodeURIComponent(targetUnionId)}/pixels`,
        {
          method: "POST",
          body: {
            network: pixelNetwork,
            pixelId: pixelIdInput.trim(),
            ...(pixelLabelInput.trim() ? { label: pixelLabelInput.trim() } : {}),
            consentGateBit: 8,
          },
        }
      );
      setPixelIdInput("");
      setPixelLabelInput("");
      if (res.data?.consentSnippet && activeUnionIdRef.current === targetUnionId) {
        setPixelSnippet(res.data.consentSnippet);
      }
      notify(`Attached ${pixelNetwork} Pixel ID (consent-gated behind FTDP bit 8).`);
      await loadUnions();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not attach Pixel ID.", true);
    } finally {
      setBusy(false);
    }
  }

  async function handleRemovePixel(pixelEntryId: string) {
    if (!activeUnion) return;
    const targetUnionId = activeUnion.id;
    setBusy(true);
    try {
      const res = await api.agenticRequest<{ data: { consentSnippet?: string } }>(
        `/v1/private-unions/${encodeURIComponent(targetUnionId)}/pixels/${encodeURIComponent(pixelEntryId)}`,
        { method: "DELETE" }
      );
      if (res.data?.consentSnippet !== undefined && activeUnionIdRef.current === targetUnionId) {
        setPixelSnippet(res.data.consentSnippet);
      }
      notify("Pixel ID removed from private union.");
      await loadUnions();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not remove Pixel ID.", true);
    } finally {
      setBusy(false);
    }
  }

  async function handleCopyPixelSnippet() {
    if (!activeUnion) return;
    const targetUnionId = activeUnion.id;
    try {
      if (pixelSnippet) {
        copyText("Private Union Consent-Gated Pixel Snippet", pixelSnippet);
        return;
      }
      const res = await api.agenticRequest<{ data: { consentSnippet: string } }>(
        `/v1/private-unions/${encodeURIComponent(targetUnionId)}/pixels`,
        { method: "GET" }
      );
      if (activeUnionIdRef.current === targetUnionId) {
        setPixelSnippet(res.data.consentSnippet);
      }
      copyText("Private Union Consent-Gated Pixel Snippet", res.data.consentSnippet);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not load pixel snippet.", true);
    }
  }

  const escapedSolName = (name || "Private Union")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/[\r\n]+/g, " ");
  const previewFactoryCall = `DataUnionFactory.createAdminDataUnion(
  "${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 28) || "private-union"}",
  "${escapedSolName}",
  unionAdmin,
  [address(0), USDC],
  address(0),
  0
);
PrivateDataUnionRegistry.registerPrivateUnion(
  salt,
  splitterAddress,
  policyHash, // ${complianceProfile}
  ${requireMemberApproval}, // requireMemberApproval
  ${requireBuyerApproval}  // requireBuyerApproval
);`;

  return (
    <main>
      {/* ==================== HERO ==================== */}
      <section className="v2-hero" style={{ paddingTop: 64, paddingBottom: 56 }}>
        <div className="v2-container">
          <div style={{ maxWidth: 880 }}>
            <h1 className="v2-hero-title" style={{ fontSize: "clamp(2rem, 4.2vw, 3.3rem)", marginBottom: 14 }}>
              Private Data Unions:{" "}
              <span className="v2-gradient-text">Invite-Only Data Co-Ops</span>{" "}
              Settled in US Dollars.
            </h1>
            <p className="v2-hero-sub" style={{ maxWidth: 760, marginBottom: 22 }}>
              Spin up a closed, permissioned Data Union in 60 seconds using our internally audited{" "}
              <strong style={{ color: "#ffffff" }}>PrivateDataUnionRegistry</strong> and{" "}
              <strong style={{ color: "#ffffff" }}>FtdpAdminSplitter</strong> contracts. Approve exactly
              which websites can contribute and which buyers can query — with{" "}
              <strong style={{ color: "#fde09b" }}>zero volatile tokens</strong>,{" "}
              <strong style={{ color: "#fde09b" }}>zero raw PII</strong>, and instant USDC revenue splits.
            </p>
            <div className="v2-hero-actions">
              <button
                type="button"
                className="v2-btn v2-btn-gold v2-btn-lg"
                onClick={() => document.getElementById("pdu-studio")?.scrollIntoView({ behavior: "smooth" })}
              >
                Launch a Private Union →
              </button>
              <button type="button" className="v2-btn v2-btn-glass v2-btn-lg" onClick={onOpenCleanRooms}>
                Explore Data Clean Rooms
              </button>
            </div>
          </div>

          <div className="v2-telemetry-bar" style={{ marginTop: 32 }}>
            <div className="v2-metric-tile">
              <div className="v2-metric-label">Access Model</div>
              <div className="v2-metric-value">Invite-Only</div>
              <div className="v2-metric-sub">Member &amp; Buyer Allowlists</div>
            </div>
            <div className="v2-metric-tile">
              <div className="v2-metric-label">Settlement Currency</div>
              <div className="v2-metric-value">100% USDC</div>
              <div className="v2-metric-sub">Zero Volatile Tokens</div>
            </div>
            <div className="v2-metric-tile">
              <div className="v2-metric-label">On-Chain Pause Switch</div>
              <div className="v2-metric-value">1-Click</div>
              <div className="v2-metric-sub">Instant Kill Switch</div>
            </div>
            <div className="v2-metric-tile">
              <div className="v2-metric-label">Invite Security</div>
              <div className="v2-metric-value">SHA-256</div>
              <div className="v2-metric-sub">Single-Use Hash Locks</div>
            </div>
            <div className="v2-metric-tile">
              <div className="v2-metric-label">Raw PII Shared</div>
              <div className="v2-metric-value">0 Bytes</div>
              <div className="v2-metric-sub">FTDP_CONSENT_V1 Receipts</div>
            </div>
          </div>
        </div>
      </section>

      <SiteOwnerGuideBar />

      {/* ==================== COMPARISON VS OCEAN PROTOCOL ==================== */}
      <section className="v2-band v2-band-sand">
        <div className="v2-container">
          <h2 className="v2-section-h2" style={{ marginBottom: 8 }}>
            More Intuitive Than Ocean Protocol. Safer Than Data Brokers.
          </h2>
          <p className="v2-section-lead" style={{ maxWidth: 780 }}>
            Legacy Web3 data marketplaces forced teams to buy speculative tokens, manage AMM liquidity pools,
            and expose open listings to unvetted buyers. Fair Trade Data gives US brands, publishers, and AI
            teams the exact controls legal &amp; procurement actually ask for.
          </p>

          <div className="v2-card" style={{ padding: 0, overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 680, fontSize: "0.88rem" }}>
              <thead>
                <tr style={{ background: "#0b2232", color: "#ffffff", textAlign: "left" }}>
                  <th style={{ padding: "14px 16px" }}>Capability</th>
                  <th style={{ padding: "14px 16px", color: "#fde09b" }}>FTDP Private Data Unions</th>
                  <th style={{ padding: "14px 16px", color: "#9ae8df" }}>FTDP Public Unions</th>
                  <th style={{ padding: "14px 16px", color: "#cbd5e1" }}>Ocean Protocol</th>
                  <th style={{ padding: "14px 16px", color: "#cbd5e1" }}>Legacy Data Brokers</th>
                </tr>
              </thead>
              <tbody>
                {[
                  ["Currency & Pricing", "100% US Dollars (USDC)", "100% US Dollars (USDC)", "Volatile tokens / datatokens", "Opaque wire invoices"],
                  ["Access Control", "Strict Member & Buyer Allowlists", "Open B2B co-op", "Primarily permissionless", "Closed middleman deals"],
                  ["Setup Complexity", "2-min No-Code Studio", "2-min Connect Site wizard", "Complex CLI / token pools", "Months of legal redline"],
                  ["Personal Data (PII)", "0 Bytes (locked in browser/vault)", "0 Bytes (ZK-verified)", "Varies by publisher", "Often trades raw IDs"],
                  ["Revenue Split", "Custom (default 96.5% / 3.5%)", "96.5% Sites / 3.5% Foundation", "Pool/marketplace fees", "Middlemen take 40–70%"],
                  ["AI Agent Support", "Native x402, MCP & Receipts", "Native x402, MCP & Receipts", "Limited / manual scripts", "None (PDFs & SFTP)"],
                  ["Compliance Profile", "US-CCPA, SOC 2, HIPAA-DeID", "GDPR / CCPA zero-PII", "Token compliance risk", "High breach liability"],
                ].map(([cap, priv, pub, ocean, broker], idx) => (
                  <tr
                    key={cap}
                    style={{
                      borderTop: "1px solid var(--v2-border)",
                      background: idx % 2 === 0 ? "#ffffff" : "#faf7f0",
                    }}
                  >
                    <td style={{ padding: "12px 16px", fontWeight: 700, color: "var(--v2-navy)" }}>{cap}</td>
                    <td style={{ padding: "12px 16px", fontWeight: 600, color: "#15803d" }}>✓ {priv}</td>
                    <td style={{ padding: "12px 16px", color: "var(--v2-navy)" }}>{pub}</td>
                    <td style={{ padding: "12px 16px", color: "#64748b" }}>{ocean}</td>
                    <td style={{ padding: "12px 16px", color: "#64748b" }}>{broker}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* ==================== STUDIO: CREATE + JOIN + MANAGE ==================== */}
      <section id="pdu-studio" className="v2-band v2-band-cream">
        <div className="v2-container">
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "flex-end", gap: 14, marginBottom: 22 }}>
            <div>
              <h2 className="v2-section-h2" style={{ marginBottom: 6 }}>
                Private Data Union Studio
              </h2>
              <p className="v2-section-lead" style={{ marginBottom: 0 }}>
                Create a permissioned union, generate single-use invite codes, link your verified websites,
                and inspect the exact Solidity &amp; Solana contract plan.
              </p>
            </div>
            {!isSignedIn && (
              <button type="button" className="v2-btn v2-btn-primary" onClick={onSignIn}>
                Sign In to Launch &amp; Manage →
              </button>
            )}
          </div>

          <PrivateUnionVault3D
            union={activeUnion || previewUnionSummary}
            totalUnions={unions.length}
            isPreview={!activeUnion}
          />

          <div className="v2-grid-2" style={{ alignItems: "start", gap: 22 }}>
            {/* Create Form */}
            <form className="v2-card" style={{ padding: 22 }} onSubmit={(e) => void handleCreateUnion(e)}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
                <h3 style={{ margin: 0, color: "var(--v2-navy)", fontSize: "1.14rem" }}>1. Create Private Data Union</h3>
                <span className="v2-pill aqua">Permissioned</span>
              </div>

              <label htmlFor="pdu-name" style={{ display: "block", fontSize: "0.82rem", fontWeight: 700, marginBottom: 5 }}>
                Union Name
              </label>
              <input
                id="pdu-name"
                type="text"
                className="ftd-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Heartland Retail Media Alliance"
                required
                style={{ width: "100%", marginBottom: 12 }}
              />

              <label htmlFor="pdu-desc" style={{ display: "block", fontSize: "0.82rem", fontWeight: 700, marginBottom: 5 }}>
                Description &amp; Purpose
              </label>
              <textarea
                id="pdu-desc"
                className="ftd-input"
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                style={{ width: "100%", marginBottom: 12, resize: "vertical" }}
              />

              <div className="v2-grid-2" style={{ gap: 12, marginBottom: 12 }}>
                <div>
                  <label htmlFor="pdu-compliance" style={{ display: "block", fontSize: "0.82rem", fontWeight: 700, marginBottom: 5 }}>
                    Compliance Profile
                  </label>
                  <select
                    id="pdu-compliance"
                    className="ftd-input"
                    value={complianceProfile}
                    onChange={(e) => setComplianceProfile(e.target.value)}
                    style={{ width: "100%" }}
                  >
                    {COMPLIANCE_OPTIONS.map((c) => (
                      <option key={c.id} value={c.id}>{c.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="pdu-rail" style={{ display: "block", fontSize: "0.82rem", fontWeight: 700, marginBottom: 5 }}>
                    Settlement Rail (USDC)
                  </label>
                  <select
                    id="pdu-rail"
                    className="ftd-input"
                    value={settlementRail}
                    onChange={(e) => setSettlementRail(e.target.value as "solana-usdc" | "ethereum-usdc" | "dual")}
                    style={{ width: "100%" }}
                  >
                    <option value="solana-usdc">Solana USDC (&lt;$0.001/tx)</option>
                    <option value="ethereum-usdc">Ethereum USDC</option>
                    <option value="dual">Dual-Chain (Solana + EVM)</option>
                  </select>
                </div>
              </div>

              <div className="v2-grid-2" style={{ gap: 12, marginBottom: 12 }}>
                <div>
                  <label htmlFor="pdu-price" style={{ display: "block", fontSize: "0.82rem", fontWeight: 700, marginBottom: 5 }}>
                    Price per Query (USDC)
                  </label>
                  <input
                    id="pdu-price"
                    type="number"
                    min="0.01"
                    step="0.01"
                    className="ftd-input"
                    value={priceUsdc}
                    onChange={(e) => setPriceUsdc(e.target.value)}
                    style={{ width: "100%" }}
                  />
                </div>
                <div>
                  <label htmlFor="pdu-category" style={{ display: "block", fontSize: "0.82rem", fontWeight: 700, marginBottom: 5 }}>
                    Category Tag
                  </label>
                  <input
                    id="pdu-category"
                    type="text"
                    className="ftd-input"
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    style={{ width: "100%" }}
                  />
                </div>
              </div>

              <label htmlFor="pdu-split" style={{ display: "block", fontSize: "0.82rem", fontWeight: 700, marginBottom: 4 }}>
                Contributor Split: {publisherSplitPct.toFixed(1)}% Members / {(100 - publisherSplitPct).toFixed(1)}% Protocol
              </label>
              <input
                id="pdu-split"
                type="range"
                min="80"
                max="99"
                step="0.5"
                value={publisherSplitPct}
                onChange={(e) => setPublisherSplitPct(Number(e.target.value))}
                style={{ width: "100%", marginBottom: 12 }}
              />

              <div style={{ display: "grid", gap: 8, marginBottom: 16 }}>
                <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "0.86rem", cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={requireMemberApproval}
                    onChange={(e) => setRequireMemberApproval(e.target.checked)}
                  />
                  Require admin approval or invite for contributors (not permissionless)
                </label>
                <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "0.86rem", cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={requireBuyerApproval}
                    onChange={(e) => setRequireBuyerApproval(e.target.checked)}
                  />
                  Require admin approval or invite for buyers &amp; AI agents
                </label>
              </div>

              <button type="submit" className="v2-btn v2-btn-primary" style={{ width: "100%" }} disabled={creating}>
                {creating
                  ? "Creating Private Union..."
                  : isSignedIn
                  ? "Create Private Data Union →"
                  : "Sign In to Create Private Union →"}
              </button>
            </form>

            {/* Right Column: Join with Invite + Live Contract Preview */}
            <div style={{ display: "grid", gap: 18 }}>
              <form className="v2-card" style={{ padding: 20 }} onSubmit={(e) => void handleJoinWithInvite(e)}>
                <h3 style={{ margin: "0 0 8px", color: "var(--v2-navy)", fontSize: "1.08rem" }}>
                  2. Redeem an Invite Code
                </h3>
                <p style={{ fontSize: "0.85rem", color: "var(--v2-slate)", marginBottom: 12 }}>
                  Received a single-use <code>ftdp_inv_...</code> invite from an enterprise partner? Enter it below
                  to join their allowlist.
                </p>
                <input
                  type="text"
                  className="ftd-input"
                  aria-label="Private Union ID"
                  value={joinUnionId}
                  onChange={(e) => setJoinUnionId(e.target.value)}
                  placeholder="Private Union ID (e.g. pdu_retail_...)"
                  style={{ width: "100%", marginBottom: 8 }}
                />
                <input
                  type="text"
                  className="ftd-input"
                  aria-label="Invite code"
                  value={joinCode}
                  onChange={(e) => setJoinCode(e.target.value)}
                  placeholder="Invite code (ftdp_inv_...)"
                  style={{ width: "100%", marginBottom: 10 }}
                />
                <button type="submit" className="v2-btn v2-btn-outline v2-btn-sm" disabled={joining}>
                  {joining ? "Verifying..." : "Join Private Union"}
                </button>
              </form>

              <div className="v2-code-card" style={{ margin: 0 }}>
                <div className="v2-code-header">
                  <span>Live On-Chain Registration Plan (PrivateDataUnionRegistry.sol)</span>
                  <button
                    type="button"
                    className="v2-copy-btn"
                    onClick={() => copyText("Private Union Solidity Plan", previewFactoryCall)}
                  >
                    Copy
                  </button>
                </div>
                <pre className="v2-code-pre">{previewFactoryCall}</pre>
              </div>
              <div style={{ fontSize: "0.78rem", color: "var(--v2-slate)", padding: "0 4px" }}>
                Solana settlement uses live Mainnet MultiSplitter{" "}
                <code>{truncateAddress(SOLANA_MAINNET_PROGRAMS.adminUnion.programId, 10, 6)}</code>.{" "}
                <button
                  type="button"
                  onClick={onOpenDevelopers}
                  style={{ background: "none", border: "none", color: "var(--v2-navy)", fontWeight: 700, cursor: "pointer", padding: 0, textDecoration: "underline" }}
                >
                  View Contract Docs →
                </button>
              </div>
            </div>
          </div>

          {/* Manage Existing Private Unions */}
          {isSignedIn && (
            <div className="v2-card" style={{ padding: 22, marginTop: 24 }}>
              <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 10, marginBottom: 16 }}>
                <div>
                  <h3 style={{ margin: 0, color: "var(--v2-navy)", fontSize: "1.16rem" }}>
                    3. Manage Your Private Data Unions ({unions.length})
                  </h3>
                  <div style={{ fontSize: "0.84rem", color: "var(--v2-slate)" }}>
                    Control invites, member/buyer allowlists, pause switches, and authorized queries.
                  </div>
                </div>
                <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={() => void loadUnions()} disabled={loading}>
                  {loading ? "Refreshing..." : "Refresh"}
                </button>
              </div>

              {loadError && (
                <div style={{ marginBottom: 12, padding: "10px 14px", borderRadius: 10, background: "#fef2f2", color: "#991b1b", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, fontSize: "0.84rem" }}>
                  <span>{loadError}</span>
                  <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" disabled={loading} onClick={() => void loadUnions()}>
                    Retry
                  </button>
                </div>
              )}

              {unions.length === 0 ? (
                <div style={{ padding: 20, borderRadius: 10, background: "var(--v2-sand)", fontSize: "0.88rem", color: "var(--v2-slate)" }}>
                  No Private Data Unions yet. Create your first invite-only union above or redeem a partner&apos;s invite code.
                </div>
              ) : (
                <div style={{ display: "grid", gap: 16 }}>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                    {unions.map((u) => (
                      <button
                        key={u.id}
                        type="button"
                        className={`v2-btn v2-btn-sm ${activeUnion?.id === u.id ? "v2-btn-primary" : "v2-btn-outline"}`}
                        onClick={() => {
                          setSelectedId(u.id);
                          setQueryResult(null);
                          setPixelSnippet("");
                        }}
                      >
                        {u.paused ? "⏸ " : "● "}
                        {u.name}
                      </button>
                    ))}
                  </div>

                  {activeUnion && (
                    <div style={{ borderTop: "1px solid var(--v2-border)", paddingTop: 16, display: "grid", gap: 16 }}>
                      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
                        <div>
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 6 }}>
                            <span
                              className={`v2-pill ${activeUnion.paused ? "" : "live"}`}
                              style={
                                activeUnion.paused
                                  ? { background: "rgba(217, 119, 6, 0.14)", color: "#92400e", border: "1px solid rgba(217, 119, 6, 0.35)" }
                                  : undefined
                              }
                            >
                              {activeUnion.paused ? "Paused" : "Active"}
                            </span>
                            <span className="v2-pill aqua">{activeUnion.complianceProfile}</span>
                            <span className="v2-pill gold">${activeUnion.pricePerQueryUsdc} USDC / query</span>
                            <span className="v2-pill">Role: {activeUnion.myRole}</span>
                            {activeUnion.autoCreated && (
                              <span className="v2-pill aqua">Auto-created for website</span>
                            )}
                          </div>
                          <code style={{ fontSize: "0.78rem", color: "var(--v2-navy)" }}>ID: {activeUnion.id}</code>
                        </div>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                          <button
                            type="button"
                            className="v2-btn v2-btn-primary v2-btn-sm"
                            disabled={busy || activeUnion.paused}
                            onClick={() => void handleRunQuery()}
                          >
                            Run Authorized Query
                          </button>
                          {isOwner && (
                            <button
                              type="button"
                              className="v2-btn v2-btn-outline v2-btn-sm"
                              disabled={busy}
                              onClick={() =>
                                void handleAllowlistUpdate(
                                  { paused: !activeUnion.paused },
                                  activeUnion.paused ? "Private Union resumed." : "Private Union paused immediately."
                                )
                              }
                            >
                              {activeUnion.paused ? "Resume Union" : "Emergency Pause"}
                            </button>
                          )}
                        </div>
                      </div>

                      {isOwner && (
                        <div className="v2-grid-2" style={{ gap: 16 }}>
                          <div style={{ padding: 14, borderRadius: 10, background: "var(--v2-sand)", border: "1px solid var(--v2-border)" }}>
                            <div style={{ fontWeight: 700, fontSize: "0.9rem", marginBottom: 8 }}>Generate Single-Use Invite</div>
                            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
                              <select
                                className="ftd-input"
                                aria-label="Invite role"
                                value={inviteRole}
                                onChange={(e) => setInviteRole(e.target.value as "member" | "buyer" | "both")}
                              >
                                <option value="buyer">Buyer (Query Only)</option>
                                <option value="member">Member (Contributor)</option>
                                <option value="both">Both (Member + Buyer)</option>
                              </select>
                              <button
                                type="button"
                                className="v2-btn v2-btn-primary v2-btn-sm"
                                disabled={busy}
                                onClick={() => void handleCreateInvite()}
                              >
                                Mint Invite Code
                              </button>
                            </div>
                            {latestInviteCode && latestInviteCode.unionId === activeUnion.id && (
                              <div style={{ padding: 10, borderRadius: 8, background: "#0b2232", color: "#fde09b", fontSize: "0.78rem" }}>
                                <div>Copy this once (only SHA-256 hash is stored):</div>
                                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginTop: 4 }}>
                                  <code style={{ color: "#ffffff", wordBreak: "break-all" }}>{latestInviteCode.code}</code>
                                  <button
                                    type="button"
                                    className="v2-copy-btn"
                                    onClick={() => copyText("Invite Code", latestInviteCode.code)}
                                  >
                                    Copy
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>

                          <div style={{ padding: 14, borderRadius: 10, background: "var(--v2-sand)", border: "1px solid var(--v2-border)" }}>
                            <div style={{ fontWeight: 700, fontSize: "0.9rem", marginBottom: 8 }}>
                              Allowlists ({activeUnion.memberCount} Members · {activeUnion.buyerCount} Buyers)
                            </div>
                            <div style={{ display: "flex", gap: 6, marginBottom: 6 }}>
                              <input
                                type="text"
                                className="ftd-input"
                                aria-label="Approve member email or wallet"
                                placeholder="Approve member email / wallet"
                                value={newMemberInput}
                                onChange={(e) => setNewMemberInput(e.target.value)}
                                disabled={busy}
                                style={{ flex: 1 }}
                              />
                              <button
                                type="button"
                                className="v2-btn v2-btn-outline v2-btn-sm"
                                disabled={busy || !newMemberInput.trim()}
                                onClick={() => {
                                  const val = newMemberInput.trim();
                                  if (!val) return;
                                  void handleAllowlistUpdate({ addMember: val }, "Member added.").then((ok) => {
                                    if (ok) setNewMemberInput("");
                                  });
                                }}
                              >
                                Add
                              </button>
                            </div>
                            {(activeUnion.approvedMembers?.length ?? 0) > 0 && (
                              <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginBottom: 8 }}>
                                {activeUnion.approvedMembers?.map((m) => (
                                  <span
                                    key={`m-${m}`}
                                    className="v2-pill"
                                    style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: "0.74rem" }}
                                  >
                                    <span>{m}</span>
                                    <button
                                      type="button"
                                      disabled={busy}
                                      aria-label={`Remove member ${m}`}
                                      onClick={() => {
                                        if (m.toLowerCase() === (activeUnion.ownerId || activeUnion.ownerLabel || "").toLowerCase()) {
                                          notify("Cannot remove the union owner from the allowlist.", true);
                                          return;
                                        }
                                        void handleAllowlistUpdate({ removeMember: m }, `Removed member ${m}.`);
                                      }}
                                      style={{ background: "none", border: "none", color: "inherit", cursor: busy ? "not-allowed" : "pointer", padding: 0, fontWeight: 700, lineHeight: 1 }}
                                    >
                                      ×
                                    </button>
                                  </span>
                                ))}
                              </div>
                            )}
                            <div style={{ display: "flex", gap: 6, marginBottom: 6 }}>
                              <input
                                type="text"
                                className="ftd-input"
                                aria-label="Approve buyer email or wallet"
                                placeholder="Approve buyer email / wallet"
                                value={newBuyerInput}
                                onChange={(e) => setNewBuyerInput(e.target.value)}
                                disabled={busy}
                                style={{ flex: 1 }}
                              />
                              <button
                                type="button"
                                className="v2-btn v2-btn-outline v2-btn-sm"
                                disabled={busy || !newBuyerInput.trim()}
                                onClick={() => {
                                  const val = newBuyerInput.trim();
                                  if (!val) return;
                                  void handleAllowlistUpdate({ addBuyer: val }, "Buyer added.").then((ok) => {
                                    if (ok) setNewBuyerInput("");
                                  });
                                }}
                              >
                                Add
                              </button>
                            </div>
                            {(activeUnion.approvedBuyers?.length ?? 0) > 0 && (
                              <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginBottom: 8 }}>
                                {activeUnion.approvedBuyers?.map((b) => (
                                  <span
                                    key={`b-${b}`}
                                    className="v2-pill aqua"
                                    style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: "0.74rem" }}
                                  >
                                    <span>{b}</span>
                                    <button
                                      type="button"
                                      disabled={busy}
                                      aria-label={`Remove buyer ${b}`}
                                      onClick={() => {
                                        if (b.toLowerCase() === (activeUnion.ownerId || activeUnion.ownerLabel || "").toLowerCase()) {
                                          notify("Cannot remove the union owner from the allowlist.", true);
                                          return;
                                        }
                                        void handleAllowlistUpdate({ removeBuyer: b }, `Removed buyer ${b}.`);
                                      }}
                                      style={{ background: "none", border: "none", color: "inherit", cursor: busy ? "not-allowed" : "pointer", padding: 0, fontWeight: 700, lineHeight: 1 }}
                                    >
                                      ×
                                    </button>
                                  </span>
                                ))}
                              </div>
                            )}
                            {myDeployments.length > 0 && (
                              <div style={{ display: "flex", gap: 6, marginBottom: (activeUnion.deploymentIds?.length ?? 0) > 0 ? 8 : 0 }}>
                                <select
                                  className="ftd-input"
                                  aria-label="Link verified website deployment"
                                  value={selectedDepToLink}
                                  onChange={(e) => setSelectedDepToLink(e.target.value)}
                                  disabled={busy}
                                  style={{ flex: 1 }}
                                >
                                  <option value="">Link one of your verified websites...</option>
                                  {myDeployments.map((d) => (
                                    <option key={d.id} value={d.id}>{d.name}</option>
                                  ))}
                                </select>
                                <button
                                  type="button"
                                  className="v2-btn v2-btn-outline v2-btn-sm"
                                  disabled={busy || !selectedDepToLink}
                                  onClick={() => {
                                    const val = selectedDepToLink;
                                    if (!val) return;
                                    void handleAllowlistUpdate({ addDeploymentId: val }, "Website linked to private union.").then((ok) => {
                                      if (ok) setSelectedDepToLink("");
                                    });
                                  }}
                                >
                                  Link
                                </button>
                              </div>
                            )}
                            {(activeUnion.deploymentIds?.length ?? 0) > 0 && (
                              <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                                {activeUnion.deploymentIds?.map((depId) => {
                                  const match = myDeployments.find((d) => d.id === depId);
                                  const label = match ? match.name : depId;
                                  return (
                                    <span
                                      key={`d-${depId}`}
                                      className="v2-pill gold"
                                      style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: "0.74rem" }}
                                    >
                                      <span>{label}</span>
                                      <button
                                        type="button"
                                        disabled={busy}
                                        aria-label={`Unlink deployment ${label}`}
                                        onClick={() => void handleAllowlistUpdate({ removeDeploymentId: depId }, `Unlinked ${label}.`)}
                                        style={{ background: "none", border: "none", color: "inherit", cursor: busy ? "not-allowed" : "pointer", padding: 0, fontWeight: 700, lineHeight: 1 }}
                                      >
                                        ×
                                      </button>
                                    </span>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        </div>
                      )}

                      {activeUnion && (isOwner || activeUnion.myRole === "member" || activeUnion.myRole === "both") && (
                        <div style={{ padding: 14, borderRadius: 10, background: "var(--v2-sand)", border: "1px solid var(--v2-border)", display: "grid", gap: 10 }}>
                          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                            <div>
                              <div style={{ fontWeight: 700, fontSize: "0.9rem" }}>
                                Attached Pixel IDs ({activeUnion.pixelConfigs?.length ?? activeUnion.pixelCount ?? 0}) · Consent-Gated
                              </div>
                              <div style={{ fontSize: "0.78rem", color: "var(--v2-slate)" }}>
                                Visible strictly to approved members &amp; owner. Fires only after visitor consent bit <code>8</code> (<code>FTDP.onConsent(8, ...)</code>) — zero raw PII enters union queries.
                              </div>
                            </div>
                            {(activeUnion.pixelConfigs?.length ?? 0) > 0 && (
                              <button
                                type="button"
                                className="v2-btn v2-btn-outline v2-btn-sm"
                                disabled={busy}
                                onClick={() => void handleCopyPixelSnippet()}
                              >
                                Copy Consent-Gated Snippet
                              </button>
                            )}
                          </div>

                          {(activeUnion.pixelConfigs?.length ?? 0) > 0 && (
                            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                              {activeUnion.pixelConfigs?.map((px) => (
                                <span
                                  key={px.id}
                                  className="v2-pill aqua"
                                  style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: "0.75rem" }}
                                >
                                  <strong>{px.network}</strong>
                                  <code>{px.pixelId}</code>
                                  {px.label ? <span>({px.label})</span> : null}
                                  <span style={{ opacity: 0.75 }}>bit {px.consentGateBit}</span>
                                  {isOwner && (
                                    <button
                                      type="button"
                                      disabled={busy}
                                      aria-label={`Remove ${px.network} pixel ${px.pixelId}`}
                                      onClick={() => void handleRemovePixel(px.id)}
                                      style={{ background: "none", border: "none", color: "inherit", cursor: busy ? "not-allowed" : "pointer", padding: 0, fontWeight: 700, lineHeight: 1 }}
                                    >
                                      ×
                                    </button>
                                  )}
                                </span>
                              ))}
                            </div>
                          )}

                          {isOwner && (
                            <form onSubmit={(e) => void handleAddPixel(e)} style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                              <select
                                className="ftd-input"
                                aria-label="Pixel network"
                                value={pixelNetwork}
                                onChange={(e) => setPixelNetwork(e.target.value)}
                                disabled={busy}
                              >
                                <option value="meta">Meta / Instagram</option>
                                <option value="google_ads">Google Ads (AW-...)</option>
                                <option value="ga4">GA4 (G-...)</option>
                                <option value="x">X (Twitter)</option>
                                <option value="tiktok">TikTok</option>
                                <option value="reddit">Reddit</option>
                                <option value="snap">Snap</option>
                                <option value="linkedin">LinkedIn</option>
                              </select>
                              <input
                                type="text"
                                className="ftd-input"
                                aria-label="Pixel ID"
                                placeholder="Pixel / Tag ID (e.g. 123456789012345 or AW-123456)"
                                value={pixelIdInput}
                                onChange={(e) => setPixelIdInput(e.target.value)}
                                disabled={busy}
                                style={{ flex: 1, minWidth: 180 }}
                              />
                              <input
                                type="text"
                                className="ftd-input"
                                aria-label="Optional label"
                                placeholder="Label (optional, no PII)"
                                value={pixelLabelInput}
                                onChange={(e) => setPixelLabelInput(e.target.value)}
                                disabled={busy}
                                style={{ width: 170 }}
                              />
                              <button type="submit" className="v2-btn v2-btn-primary v2-btn-sm" disabled={busy || !pixelIdInput.trim()}>
                                Add Pixel ID
                              </button>
                            </form>
                          )}
                        </div>
                      )}

                      {queryResult && (
                        <div className="v2-code-card" style={{ margin: 0 }}>
                          <div className="v2-code-header">
                            <span>Authorized Query Output + Signed FTDP_CONSENT_V1 Receipt</span>
                            <button
                              type="button"
                              className="v2-copy-btn"
                              onClick={() => copyText("Private Union Query Receipt", JSON.stringify(queryResult, null, 2))}
                            >
                              Copy JSON
                            </button>
                          </div>
                          <pre className="v2-code-pre">{JSON.stringify(queryResult, null, 2)}</pre>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      <DecentralizedAccessStudio
        api={api}
        isSignedIn={isSignedIn}
        activePrivateUnionId={activeUnion?.id}
        onSignIn={onSignIn}
        copyText={copyText}
        notify={notify}
      />
    </main>
  );
}
