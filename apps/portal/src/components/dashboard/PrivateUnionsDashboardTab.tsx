import React, { useCallback, useEffect, useState } from "react";
import { FtdpApiClient } from "../../lib/api";
import { Deployment } from "../../lib/types";
import { PrivateUnionVault3D } from "./enterpriseCharts3d";

interface PrivateUnionsDashboardTabProps {
  api: FtdpApiClient;
  hasBearerJwt?: boolean;
  myDeployments: Deployment[];
  copyText: (label: string, text: string) => void;
  notify: (text: string, isError?: boolean) => void;
  onOpenPublicPage?: () => void;
}

interface PrivateInviteView {
  id: string;
  role: string;
  codePrefix: string;
  expiresAt: number;
  usedAt: number | null;
  usedBy: string | null;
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
  policyHash: string;
  memberCount: number;
  buyerCount: number;
  deploymentCount: number;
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

type SubView = "manage" | "create" | "join";

const COMPLIANCE_CARDS = [
  { id: "US-CCPA", title: "US CCPA / CPRA", desc: "State privacy ready" },
  { id: "SOC2-Enterprise", title: "SOC 2 Enterprise", desc: "B2B audit trail" },
  { id: "HIPAA-DeID", title: "HIPAA De-Identified", desc: "Strict zero-PII" },
  { id: "Custom-MSA", title: "Custom MSA", desc: "Pin policyHash" },
];

export function PrivateUnionsDashboardTab({
  api,
  hasBearerJwt,
  myDeployments,
  copyText,
  notify,
  onOpenPublicPage,
}: PrivateUnionsDashboardTabProps) {
  const [subView, setSubView] = useState<SubView>("manage");
  const [unions, setUnions] = useState<PrivateUnionView[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);

  // Create form
  const [name, setName] = useState("US Retail Media Private Union");
  const [description, setDescription] = useState("Invite-only behavioral co-op for vetted brands & publishers.");
  const [category, setCategory] = useState("retail-media");
  const [complianceProfile, setComplianceProfile] = useState("US-CCPA");
  const [settlementRail, setSettlementRail] = useState<"solana-usdc" | "ethereum-usdc" | "dual">("solana-usdc");
  const [priceUsdc, setPriceUsdc] = useState("15");
  const [splitPct, setSplitPct] = useState(96.5);
  const [requireMemberApproval, setRequireMemberApproval] = useState(true);
  const [requireBuyerApproval, setRequireBuyerApproval] = useState(true);

  // Join form
  const [joinUnionId, setJoinUnionId] = useState("");
  const [joinCode, setJoinCode] = useState("");

  // Manage controls
  const [inviteRole, setInviteRole] = useState<"member" | "buyer" | "both">("buyer");
  const [latestInvite, setLatestInvite] = useState<{ unionId: string; code: string; hash: string } | null>(null);
  const [newMember, setNewMember] = useState("");
  const [newBuyer, setNewBuyer] = useState("");
  const [linkDepId, setLinkDepId] = useState("");
  const [queryResult, setQueryResult] = useState<Record<string, unknown> | null>(null);
  const [showPlan, setShowPlan] = useState(false);

  const loadUnions = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await api.agenticRequest<{ data: PrivateUnionView[] }>("/v1/private-unions");
      const list = Array.isArray(res.data) ? res.data : [];
      setUnions(list);
      setSelectedId((prev) => (prev && list.some((u) => u.id === prev) ? prev : list[0]?.id || ""));
    } catch (err) {
      setUnions([]);
      setLoadError(err instanceof Error ? err.message : "Could not load Private Data Unions. Complete sign-in and retry.");
    } finally {
      setLoading(false);
    }
  }, [api, hasBearerJwt]);

  useEffect(() => {
    void loadUnions();
  }, [loadUnions]);

  const activeUnion = unions.find((u) => u.id === selectedId) || unions[0] || null;
  const isOwner = activeUnion?.myRole === "owner";

  const totalMembers = unions.reduce((acc, u) => acc + u.memberCount, 0);
  const totalBuyers = unions.reduce((acc, u) => acc + u.buyerCount, 0);
  const totalQueries = unions.reduce((acc, u) => acc + u.stats.queriesCount, 0);
  const totalUsdc = unions.reduce((acc, u) => acc + u.stats.totalUsdc, 0);

  async function handleCreate(preset?: Partial<{ name: string; description: string; complianceProfile: string }>) {
    const parsedPrice = Number(priceUsdc);
    if (!preset && (!Number.isFinite(parsedPrice) || parsedPrice < 0.01 || parsedPrice > 10000)) {
      notify("Price per query must be a valid number between 0.01 and 10,000 USDC.", true);
      return;
    }
    const finalPrice =
      preset && (!Number.isFinite(parsedPrice) || parsedPrice < 0.01 || parsedPrice > 10000)
        ? 15
        : Number(parsedPrice.toFixed(4));
    setBusy(true);
    try {
      const res = await api.agenticRequest<{ data: PrivateUnionView }>("/v1/private-unions", {
        method: "POST",
        body: {
          name: (preset?.name || name).trim(),
          description: (preset?.description || description).trim(),
          category: category.trim() || "retail-media",
          complianceProfile: preset?.complianceProfile || complianceProfile,
          settlementRail,
          pricePerQueryUsdc: finalPrice,
          publisherSplitBps: Math.round(splitPct * 100),
          requireMemberApproval,
          requireBuyerApproval,
        },
      });
      notify(`Launched Private Union "${res.data.name}"!`);
      await loadUnions();
      setSelectedId(res.data.id);
      setSubView("manage");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not create Private Union.", true);
    } finally {
      setBusy(false);
    }
  }

  async function handleJoin(e: React.FormEvent) {
    e.preventDefault();
    if (!joinUnionId.trim() || !joinCode.trim()) {
      notify("Enter both the Union ID and invite code.", true);
      return;
    }
    setBusy(true);
    try {
      const res = await api.agenticRequest<{ data: PrivateUnionView }>(
        `/v1/private-unions/${encodeURIComponent(joinUnionId.trim())}/join`,
        { method: "POST", body: { inviteCode: joinCode.trim() } }
      );
      notify(`Joined "${res.data.name}"!`);
      setJoinCode("");
      await loadUnions();
      setSelectedId(res.data.id);
      setSubView("manage");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Invite failed.", true);
    } finally {
      setBusy(false);
    }
  }

  async function handleMintInvite() {
    if (!activeUnion) return;
    setBusy(true);
    try {
      const res = await api.agenticRequest<{ inviteCode: string; onChainInviteHash: string }>(
        `/v1/private-unions/${encodeURIComponent(activeUnion.id)}/invites`,
        { method: "POST", body: { role: inviteRole, expiresInHours: 168 } }
      );
      setLatestInvite({ unionId: activeUnion.id, code: res.inviteCode, hash: res.onChainInviteHash });
      notify(`Minted single-use ${inviteRole} invite code!`);
      await loadUnions();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Invite mint failed.", true);
    } finally {
      setBusy(false);
    }
  }

  async function handleAllowlist(body: Record<string, unknown>, msg: string) {
    if (!activeUnion) return;
    setBusy(true);
    try {
      await api.agenticRequest(`/v1/private-unions/${encodeURIComponent(activeUnion.id)}/allowlist`, {
        method: "POST",
        body,
      });
      notify(msg);
      await loadUnions();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Allowlist update failed.", true);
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
      notify("Authorized query settled with signed FTDP_CONSENT_V1 receipt (0 PII).");
      await loadUnions();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Query blocked or failed.", true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      {/* KPI Strip */}
      <section className="ftd-kpi-grid">
        <div className="ftd-kpi-card" style={{ "--kpi-accent": "#2BB5A7", "--kpi-bg": "rgba(43,181,167,0.14)" } as React.CSSProperties}>
          <div className="ftd-kpi-header"><span className="ftd-kpi-label">Active Private Unions</span></div>
          <div className="ftd-kpi-value">{unions.length}</div>
          <div className="ftd-kpi-foot"><span>Invite-only co-ops</span><span className="ftd-badge live">ALLOWLIST</span></div>
        </div>
        <div className="ftd-kpi-card" style={{ "--kpi-accent": "#E49C30", "--kpi-bg": "rgba(228,156,48,0.14)" } as React.CSSProperties}>
          <div className="ftd-kpi-header"><span className="ftd-kpi-label">Approved Partners</span></div>
          <div className="ftd-kpi-value">{totalMembers + totalBuyers}</div>
          <div className="ftd-kpi-foot"><span>{totalMembers} members · {totalBuyers} buyers</span></div>
        </div>
        <div className="ftd-kpi-card" style={{ "--kpi-accent": "#16A34A", "--kpi-bg": "rgba(22,163,74,0.12)" } as React.CSSProperties}>
          <div className="ftd-kpi-header"><span className="ftd-kpi-label">Authorized Queries</span></div>
          <div className="ftd-kpi-value" style={{ color: "#15803D" }}>${totalUsdc.toFixed(2)}</div>
          <div className="ftd-kpi-foot"><span>{totalQueries} settled · 100% USDC</span></div>
        </div>
        <div className="ftd-kpi-card" style={{ "--kpi-accent": "#0EA5E9", "--kpi-bg": "rgba(14,165,233,0.12)" } as React.CSSProperties}>
          <div className="ftd-kpi-header"><span className="ftd-kpi-label">Privacy Firewall</span></div>
          <div className="ftd-kpi-value">0 Bytes</div>
          <div className="ftd-kpi-foot"><span>FTDP_CONSENT_V1 receipts</span></div>
        </div>
      </section>

      {loadError && (
        <div style={{ marginBottom: 12, padding: "10px 14px", borderRadius: 10, background: "#fef2f2", color: "#991b1b", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, fontSize: "0.84rem" }}>
          <span>{loadError}</span>
          <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" disabled={loading} onClick={() => void loadUnions()}>
            Retry
          </button>
        </div>
      )}

      {/* Modern 3D Vault Topology / Split Ring */}
      <PrivateUnionVault3D union={activeUnion} totalUnions={unions.length} />

      {/* Sub-navigation bar */}
      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 10, marginBottom: 16 }}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          <button type="button" className={`v2-btn v2-btn-sm ${subView === "manage" ? "v2-btn-primary" : "v2-btn-outline"}`} onClick={() => setSubView("manage")}>
            Manage &amp; Allowlists ({unions.length})
          </button>
          <button type="button" className={`v2-btn v2-btn-sm ${subView === "create" ? "v2-btn-primary" : "v2-btn-outline"}`} onClick={() => setSubView("create")}>
            + Create Private Union
          </button>
          <button type="button" className={`v2-btn v2-btn-sm ${subView === "join" ? "v2-btn-primary" : "v2-btn-outline"}`} onClick={() => setSubView("join")}>
            Redeem Partner Invite
          </button>
        </div>
        {onOpenPublicPage && (
          <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={onOpenPublicPage}>
            Full Overview &amp; vs. Ocean ↗
          </button>
        )}
      </div>

      {/* MANAGE VIEW */}
      {subView === "manage" && (
        <div className="v2-card" style={{ padding: 20 }}>
          {unions.length === 0 ? (
            <div style={{ textAlign: "center", padding: "1.6em 1em" }}>
              <h3 style={{ margin: "0 0 8px", color: "var(--v2-navy)" }}>Spin Up Your First Invite-Only Data Union</h3>
              <p style={{ color: "var(--v2-slate)", maxWidth: 560, margin: "0 auto 1.2em", fontSize: "0.9rem" }}>
                Control exactly who can contribute websites and who can query trends — zero volatile tokens, instant USDC payouts, and a 1-click pause switch.
              </p>
              <div style={{ display: "flex", justifyContent: "center", flexWrap: "wrap", gap: 10 }}>
                <button
                  type="button"
                  className="v2-btn v2-btn-gold"
                  disabled={busy}
                  onClick={() =>
                    void handleCreate({
                      name: "US Retail Media Private Union",
                      description: "Quick-launched permissioned alliance for vetted US retailers and publishers.",
                      complianceProfile: "US-CCPA",
                    })
                  }
                >
                  {busy ? "Launching..." : "Quick-Launch US Retail Media Union →"}
                </button>
                <button type="button" className="v2-btn v2-btn-outline" onClick={() => setSubView("create")}>
                  Customize Settings
                </button>
              </div>
            </div>
          ) : (
            <div style={{ display: "grid", gap: 16 }}>
              <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  {unions.map((u) => (
                    <button
                      key={u.id}
                      type="button"
                      className={`v2-btn v2-btn-sm ${activeUnion?.id === u.id ? "v2-btn-primary" : "v2-btn-outline"}`}
                      onClick={() => {
                        setSelectedId(u.id);
                        setQueryResult(null);
                      }}
                    >
                      {u.paused ? "⏸ " : "● "}
                      {u.name}
                    </button>
                  ))}
                </div>
                <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={() => void loadUnions()} disabled={loading}>
                  {loading ? "Refreshing..." : "Refresh"}
                </button>
              </div>

              {activeUnion && (
                <>
                  <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 10, paddingTop: 12, borderTop: "1px solid var(--v2-border)" }}>
                    <div>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 4 }}>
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
                        <span className="v2-pill gold">${activeUnion.pricePerQueryUsdc} USDC/query</span>
                        <span className="v2-pill">Role: {activeUnion.myRole}</span>
                      </div>
                      <code style={{ fontSize: "0.76rem", color: "var(--v2-navy)" }}>
                        {activeUnion.id}
                      </code>{" "}
                      <button type="button" className="v2-copy-btn" onClick={() => copyText("Private Union ID", activeUnion.id)} style={{ marginLeft: 4 }}>
                        Copy ID
                      </button>
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                      <button type="button" className="v2-btn v2-btn-primary v2-btn-sm" disabled={busy || activeUnion.paused} onClick={() => void handleRunQuery()}>
                        Run Authorized Query
                      </button>
                      {isOwner && (
                        <button
                          type="button"
                          className="v2-btn v2-btn-outline v2-btn-sm"
                          disabled={busy}
                          onClick={() =>
                            void handleAllowlist(
                              { paused: !activeUnion.paused },
                              activeUnion.paused ? "Private Union resumed." : "Private Union paused immediately."
                            )
                          }
                        >
                          {activeUnion.paused ? "Resume Union" : "Emergency Pause"}
                        </button>
                      )}
                      <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" onClick={() => setShowPlan((p) => !p)}>
                        {showPlan ? "Hide Contract Plan" : "On-Chain Plan"}
                      </button>
                    </div>
                  </div>

                  {isOwner && (
                    <div className="v2-grid-2" style={{ gap: 16 }}>
                      <div style={{ padding: 14, borderRadius: 12, background: "var(--v2-sand)", border: "1px solid var(--v2-border)", display: "grid", gap: 10 }}>
                        <div style={{ fontWeight: 700, color: "var(--v2-navy)" }}>Mint Single-Use Invite Code</div>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                          <select aria-label="Invite role" className="ftd-input" value={inviteRole} onChange={(e) => setInviteRole(e.target.value as "member" | "buyer" | "both")}>
                            <option value="buyer">Buyer (Query Only)</option>
                            <option value="member">Member (Contributor)</option>
                            <option value="both">Both (Member + Buyer)</option>
                          </select>
                          <button type="button" className="v2-btn v2-btn-primary v2-btn-sm" disabled={busy} onClick={() => void handleMintInvite()}>
                            Mint Invite
                          </button>
                        </div>
                        {latestInvite && latestInvite.unionId === activeUnion.id && (
                          <div style={{ padding: 10, borderRadius: 8, background: "#0b2232", color: "#fde09b", fontSize: "0.78rem" }}>
                            <div>Copy now (only SHA-256 hash stored):</div>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginTop: 4 }}>
                              <code style={{ color: "#ffffff", wordBreak: "break-all" }}>{latestInvite.code}</code>
                              <button type="button" className="v2-copy-btn" onClick={() => copyText("Invite Code", latestInvite.code)}>Copy</button>
                            </div>
                          </div>
                        )}
                        {myDeployments.length > 0 && (
                          <div style={{ display: "flex", gap: 6, marginTop: 4 }}>
                            <select aria-label="Link verified website" className="ftd-input" value={linkDepId} onChange={(e) => setLinkDepId(e.target.value)} style={{ flex: 1 }}>
                              <option value="">Link verified website...</option>
                              {myDeployments.map((d) => (
                                <option key={d.id} value={d.id}>{d.name}</option>
                              ))}
                            </select>
                            <button
                              type="button"
                              disabled={busy || !linkDepId}
                              className="v2-btn v2-btn-outline v2-btn-sm"
                              onClick={() => {
                                if (!linkDepId) return;
                                void handleAllowlist({ addDeploymentId: linkDepId }, "Website linked.");
                                setLinkDepId("");
                              }}
                            >
                              Link
                            </button>
                          </div>
                        )}
                      </div>

                      <div style={{ padding: 14, borderRadius: 12, background: "var(--v2-sand)", border: "1px solid var(--v2-border)", display: "grid", gap: 10 }}>
                        <div style={{ fontWeight: 700, color: "var(--v2-navy)" }}>
                          Allowlist Chips ({activeUnion.memberCount} Members · {activeUnion.buyerCount} Buyers)
                        </div>
                        {(activeUnion.deploymentIds || []).length > 0 && (
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 4 }}>
                            {(activeUnion.deploymentIds || []).map((depId) => {
                              const depName = myDeployments.find((d) => d.id === depId)?.name || depId.slice(0, 14);
                              return (
                                <span key={`d-${depId}`} className="v2-pill" style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                                  {depName}
                                  <button
                                    type="button"
                                    aria-label={`Unlink website ${depName}`}
                                    disabled={busy}
                                    onClick={() => void handleAllowlist({ removeDeploymentId: depId }, "Website unlinked.")}
                                    style={{ background: "none", border: "none", cursor: "pointer", padding: 0, fontWeight: 800, color: "inherit" }}
                                  >
                                    ×
                                  </button>
                                </span>
                              );
                            })}
                          </div>
                        )}
                        <div style={{ display: "flex", gap: 6 }}>
                          <input aria-label="Member email or wallet" className="ftd-input" placeholder="Add member email or wallet" value={newMember} onChange={(e) => setNewMember(e.target.value)} style={{ flex: 1 }} />
                          <button
                            type="button"
                            disabled={busy || !newMember.trim()}
                            className="v2-btn v2-btn-outline v2-btn-sm"
                            onClick={() => {
                              if (!newMember.trim()) return;
                              void handleAllowlist({ addMember: newMember.trim() }, "Member added.");
                              setNewMember("");
                            }}
                          >
                            + Member
                          </button>
                        </div>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                          {(activeUnion.approvedMembers || []).map((m) => (
                            <span key={`m-${m}`} className="v2-pill aqua" style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                              {m.slice(0, 18)}
                              <button
                                type="button"
                                disabled={busy}
                                aria-label={`Remove member ${m}`}
                                onClick={() => {
                                  const ownerKey = (activeUnion.ownerId || activeUnion.ownerLabel || "").toLowerCase();
                                  if (m.toLowerCase() === ownerKey) {
                                    notify("Cannot remove the union owner from the allowlist.", true);
                                    return;
                                  }
                                  void handleAllowlist({ removeMember: m }, "Member removed.");
                                }}
                                style={{ background: "none", border: "none", cursor: "pointer", padding: 0, fontWeight: 800, color: "inherit" }}
                              >
                                ×
                              </button>
                            </span>
                          ))}
                        </div>
                        <div style={{ display: "flex", gap: 6 }}>
                          <input aria-label="Buyer email or wallet" className="ftd-input" placeholder="Add buyer email or wallet" value={newBuyer} onChange={(e) => setNewBuyer(e.target.value)} style={{ flex: 1 }} />
                          <button
                            type="button"
                            disabled={busy || !newBuyer.trim()}
                            className="v2-btn v2-btn-outline v2-btn-sm"
                            onClick={() => {
                              if (!newBuyer.trim()) return;
                              void handleAllowlist({ addBuyer: newBuyer.trim() }, "Buyer added.");
                              setNewBuyer("");
                            }}
                          >
                            + Buyer
                          </button>
                        </div>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                          {(activeUnion.approvedBuyers || []).map((b) => (
                            <span key={`b-${b}`} className="v2-pill gold" style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                              {b.slice(0, 18)}
                              <button
                                type="button"
                                disabled={busy}
                                aria-label={`Remove buyer ${b}`}
                                onClick={() => {
                                  const ownerKey = (activeUnion.ownerId || activeUnion.ownerLabel || "").toLowerCase();
                                  if (b.toLowerCase() === ownerKey) {
                                    notify("Cannot remove the union owner from the allowlist.", true);
                                    return;
                                  }
                                  void handleAllowlist({ removeBuyer: b }, "Buyer removed.");
                                }}
                                style={{ background: "none", border: "none", color: "inherit", cursor: "pointer", padding: 0, fontWeight: 800 }}
                              >
                                ×
                              </button>
                            </span>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}

                  {showPlan && (
                    <div className="v2-code-card" style={{ margin: 0 }}>
                      <div className="v2-code-header">
                        <span>PrivateDataUnionRegistry.sol Deployment Plan</span>
                        <button
                          type="button"
                          className="v2-copy-btn"
                          onClick={() => copyText("Solidity Plan", `${activeUnion.onChainPlan.evmFactoryCall}\n${activeUnion.onChainPlan.evmRegistryCall}`)}
                        >
                          Copy
                        </button>
                      </div>
                      <pre className="v2-code-pre">{`${activeUnion.onChainPlan.evmFactoryCall}\n${activeUnion.onChainPlan.evmRegistryCall}`}</pre>
                    </div>
                  )}

                  {queryResult && (
                    <div className="v2-code-card" style={{ margin: 0 }}>
                      <div className="v2-code-header">
                        <span>Signed FTDP_CONSENT_V1 Receipt &amp; Aggregate Output (0 PII)</span>
                        <button type="button" className="v2-copy-btn" onClick={() => copyText("Query Output", JSON.stringify(queryResult, null, 2))}>
                          Copy JSON
                        </button>
                      </div>
                      <pre className="v2-code-pre">{JSON.stringify(queryResult, null, 2)}</pre>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}

      {/* CREATE VIEW */}
      {subView === "create" && (
        <form
          className="v2-card"
          style={{ padding: 22 }}
          onSubmit={(e) => {
            e.preventDefault();
            void handleCreate();
          }}
        >
          <h3 style={{ margin: "0 0 12px", color: "var(--v2-navy)" }}>Create a New Private Data Union</h3>
          <div className="v2-grid-2" style={{ gap: 12, marginBottom: 12 }}>
            <div>
              <label htmlFor="pdu-dash-name" style={{ display: "block", fontSize: "0.82rem", fontWeight: 700, marginBottom: 4 }}>Union Name</label>
              <input id="pdu-dash-name" minLength={3} maxLength={100} className="ftd-input" value={name} onChange={(e) => setName(e.target.value)} required style={{ width: "100%" }} />
            </div>
            <div>
              <label htmlFor="pdu-dash-cat" style={{ display: "block", fontSize: "0.82rem", fontWeight: 700, marginBottom: 4 }}>Category</label>
              <input id="pdu-dash-cat" maxLength={48} className="ftd-input" value={category} onChange={(e) => setCategory(e.target.value)} style={{ width: "100%" }} />
            </div>
          </div>
          <label htmlFor="pdu-dash-desc" style={{ display: "block", fontSize: "0.82rem", fontWeight: 700, marginBottom: 4 }}>Description</label>
          <textarea id="pdu-dash-desc" maxLength={360} className="ftd-input" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} style={{ width: "100%", marginBottom: 14 }} />

          <label style={{ display: "block", fontSize: "0.82rem", fontWeight: 700, marginBottom: 6 }}>US Compliance Profile</label>
          <div className="v2-grid-4" style={{ gap: 8, marginBottom: 14 }}>
            {COMPLIANCE_CARDS.map((c) => (
              <button
                key={c.id}
                type="button"
                className={`v2-card ${complianceProfile === c.id ? "v2-card-primary" : ""}`}
                onClick={() => setComplianceProfile(c.id)}
                style={{ padding: 12, textAlign: "left", cursor: "pointer", borderWidth: complianceProfile === c.id ? 2 : 1 }}
              >
                <div style={{ fontWeight: 700, fontSize: "0.86rem", color: "var(--v2-navy)" }}>{c.title}</div>
                <div style={{ fontSize: "0.75rem", color: "var(--v2-slate)" }}>{c.desc}</div>
              </button>
            ))}
          </div>

          <div className="v2-grid-2" style={{ gap: 12, marginBottom: 12 }}>
            <div>
              <label style={{ display: "block", fontSize: "0.82rem", fontWeight: 700, marginBottom: 4 }}>Settlement Rail</label>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {(["solana-usdc", "ethereum-usdc", "dual"] as const).map((rail) => (
                  <button
                    key={rail}
                    type="button"
                    className={`v2-btn v2-btn-sm ${settlementRail === rail ? "v2-btn-primary" : "v2-btn-outline"}`}
                    onClick={() => setSettlementRail(rail)}
                  >
                    {rail === "solana-usdc" ? "Solana USDC" : rail === "ethereum-usdc" ? "Ethereum USDC" : "Dual-Chain"}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label style={{ display: "block", fontSize: "0.82rem", fontWeight: 700, marginBottom: 4 }}>Price per Query (USDC)</label>
              <input type="number" min="0.01" step="0.01" className="ftd-input" value={priceUsdc} onChange={(e) => setPriceUsdc(e.target.value)} style={{ width: "100%" }} />
            </div>
          </div>

          <label style={{ display: "block", fontSize: "0.82rem", fontWeight: 700, marginBottom: 4 }}>
            Revenue Split: {splitPct.toFixed(1)}% Members / {(100 - splitPct).toFixed(1)}% Protocol
          </label>
          <input type="range" min={80} max={99} step={0.5} value={splitPct} onChange={(e) => setSplitPct(Number(e.target.value))} style={{ width: "100%", marginBottom: 12 }} />

          <div style={{ display: "grid", gap: 6, marginBottom: 16 }}>
            <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: "0.86rem", cursor: "pointer" }}>
              <input type="checkbox" checked={requireMemberApproval} onChange={(e) => setRequireMemberApproval(e.target.checked)} />
              Require admin approval or invite for contributors
            </label>
            <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: "0.86rem", cursor: "pointer" }}>
              <input type="checkbox" checked={requireBuyerApproval} onChange={(e) => setRequireBuyerApproval(e.target.checked)} />
              Require admin approval or invite for buyers &amp; AI agents
            </label>
          </div>

          <button type="submit" className="v2-btn v2-btn-primary" disabled={busy}>
            {busy ? "Creating..." : "Create Private Data Union →"}
          </button>
        </form>
      )}

      {/* JOIN VIEW */}
      {subView === "join" && (
        <form className="v2-card" style={{ padding: 22, maxWidth: 560 }} onSubmit={(e) => void handleJoin(e)}>
          <h3 style={{ margin: "0 0 8px", color: "var(--v2-navy)" }}>Redeem a Partner Invite Code</h3>
          <p style={{ fontSize: "0.86rem", color: "var(--v2-slate)", marginBottom: 12 }}>
            Enter the Private Union ID and single-use <code>ftdp_inv_...</code> invite code shared by your enterprise partner.
          </p>
          <input className="ftd-input" placeholder="Private Union ID (pdu_...)" value={joinUnionId} onChange={(e) => setJoinUnionId(e.target.value)} style={{ width: "100%", marginBottom: 10 }} />
          <input className="ftd-input" placeholder="Invite Code (ftdp_inv_...)" value={joinCode} onChange={(e) => setJoinCode(e.target.value)} style={{ width: "100%", marginBottom: 12 }} />
          <button type="submit" className="v2-btn v2-btn-primary" disabled={busy}>
            {busy ? "Verifying..." : "Join Private Union →"}
          </button>
        </form>
      )}
    </div>
  );
}
