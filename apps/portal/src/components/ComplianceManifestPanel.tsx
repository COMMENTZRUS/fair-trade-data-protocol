import React, { useCallback, useEffect, useState } from "react";
import { safeNodeFetch } from "../lib/api";

interface SubProcessor {
  id: string;
  name: string;
  role: "crm" | "esp" | "sms" | "commerce" | "cms" | "automation" | "analytics" | "ads" | "ai";
  supportsSignedAck: boolean;
}

interface DeletionCertificate {
  revocationProofHash: string;
  deploymentId: string;
  subjectHash: string;
  revokedTimestampIso: string;
  certificateStatus: "complete" | "partial" | "pending" | "no_processors_declared";
  groth16EpochId: string | null;
  timeline: string[];
  certificateDigest: string;
}

const PROCESSOR_ID_RE = /^[a-z0-9][a-z0-9_-]{1,39}$/;

const ALL_PURPOSES = [
  "marketing_email",
  "transactional_sms",
  "marketing_sms",
  "voice_call",
  "surveys",
  "analytics",
  "ai_training",
  "product_updates",
  "ad_personalization",
  "data_union",
] as const;

const ALL_JURISDICTIONS = ["GDPR", "CCPA", "TCPA", "EU_AI_ACT", "GLOBAL"] as const;

const PRESET_PROCESSORS: SubProcessor[] = [
  { id: "hubspot", name: "HubSpot", role: "crm", supportsSignedAck: true },
  { id: "klaviyo", name: "Klaviyo", role: "esp", supportsSignedAck: true },
  { id: "mailchimp", name: "Mailchimp", role: "esp", supportsSignedAck: true },
  { id: "sendgrid", name: "SendGrid", role: "esp", supportsSignedAck: true },
  { id: "twilio", name: "Twilio", role: "sms", supportsSignedAck: true },
  { id: "zapier", name: "Zapier", role: "automation", supportsSignedAck: true },
  { id: "shopify", name: "Shopify", role: "commerce", supportsSignedAck: true },
];

interface ComplianceManifestPanelProps {
  apiBase: string;
  allowCustomOriginJwt?: boolean;
  isSignedIn: boolean;
  authJwt: string;
  selectedDepId: string;
  deployments: Array<{ id: string; name: string }>;
  onSelectDeployment: (depId: string) => void;
  onSignIn: () => void;
  onCopy: (label: string, text: string) => void;
  notify?: (text: string, isError?: boolean) => void;
  refreshToken?: number;
}

export function ComplianceManifestPanel({
  apiBase,
  allowCustomOriginJwt = false,
  isSignedIn,
  authJwt,
  selectedDepId,
  deployments,
  onSelectDeployment,
  onSignIn,
  onCopy,
  notify,
  refreshToken = 0,
}: ComplianceManifestPanelProps) {
  const [domain, setDomain] = useState("");
  const [policyVersion, setPolicyVersion] = useState("2026-04");
  const [slaSeconds, setSlaSeconds] = useState(60);
  const [allowedPurposes, setAllowedPurposes] = useState<string[]>(["marketing_email", "analytics"]);
  const [jurisdictions, setJurisdictions] = useState<string[]>(["GDPR", "CCPA", "TCPA"]);
  const [subProcessors, setSubProcessors] = useState<SubProcessor[]>([]);
  const [manifestJson, setManifestJson] = useState<Record<string, unknown> | null>(null);
  const [manifestHash, setManifestHash] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const [newProcName, setNewProcName] = useState("");
  const [newProcRole, setNewProcRole] = useState<SubProcessor["role"]>("crm");

  const [certificates, setCertificates] = useState<DeletionCertificate[]>([]);
  const [loadingCerts, setLoadingCerts] = useState(false);

  const fetchAll = useCallback(async (signal?: AbortSignal) => {
    if (!selectedDepId) return;
    setLoading(true);
    setLoadingCerts(true);
    try {
      const mRes = await safeNodeFetch(
        apiBase,
        `/v1/compliance/deployments/${encodeURIComponent(selectedDepId)}/manifest`,
        { signal, allowCustomOriginJwt }
      );
      if (signal?.aborted) return;
      if (mRes.ok) {
        const json = (await mRes.json()) as {
          manifest?: {
            domain?: string;
            policyVersion?: string;
            revocationSlaSeconds?: number;
            allowedPurposes?: string[];
            jurisdictions?: string[];
            subProcessors?: SubProcessor[];
          };
          manifestHash?: string;
        };
        if (signal?.aborted) return;
        const m = json.manifest;
        if (m) {
          setManifestJson(m as Record<string, unknown>);
          setDomain(m.domain || "");
          setPolicyVersion(m.policyVersion || "2026-04");
          setSlaSeconds(m.revocationSlaSeconds ?? 60);
          setAllowedPurposes(Array.isArray(m.allowedPurposes) ? m.allowedPurposes : ["marketing_email", "analytics"]);
          setJurisdictions(Array.isArray(m.jurisdictions) ? m.jurisdictions : ["GDPR", "CCPA", "TCPA"]);
          setSubProcessors(Array.isArray(m.subProcessors) ? m.subProcessors : []);
        } else {
          setManifestJson(null);
        }
        setManifestHash(json.manifestHash || "");
      } else {
        const errJson = (await mRes.json().catch(() => ({}))) as { error?: string };
        setManifestJson(null);
        setManifestHash("");
        setDomain("");
        setSubProcessors([]);
        notify?.(errJson.error || `Could not load manifest (HTTP ${mRes.status})`, true);
      }

      if (authJwt) {
        const cRes = await safeNodeFetch(
          apiBase,
          `/v1/compliance/deployments/${encodeURIComponent(selectedDepId)}/revocations`,
          { bearerToken: authJwt, allowCustomOriginJwt, signal }
        );
        if (signal?.aborted) return;
        if (cRes.ok) {
          const cJson = (await cRes.json()) as { certificates?: DeletionCertificate[] };
          if (signal?.aborted) return;
          setCertificates(Array.isArray(cJson.certificates) ? cJson.certificates : []);
        } else {
          setCertificates([]);
        }
      } else {
        setCertificates([]);
      }
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      notify?.("Could not load manifest or deletion certificates.", true);
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
        setLoadingCerts(false);
      }
    }
  }, [apiBase, allowCustomOriginJwt, authJwt, selectedDepId, notify]);

  useEffect(() => {
    setDomain("");
    setPolicyVersion("2026-04");
    setSlaSeconds(60);
    setAllowedPurposes(["marketing_email", "analytics"]);
    setJurisdictions(["GDPR", "CCPA", "TCPA"]);
    setSubProcessors([]);
    setManifestJson(null);
    setManifestHash("");
    setCertificates([]);
    setNewProcName("");
    if (!isSignedIn || !selectedDepId) return;
    const ctrl = new AbortController();
    void fetchAll(ctrl.signal);
    return () => {
      ctrl.abort();
    };
  }, [isSignedIn, selectedDepId, refreshToken, fetchAll]);

  const toggleItem = (list: string[], value: string, setter: (next: string[]) => void) => {
    if (list.includes(value)) {
      if (list.length === 1) return;
      setter(list.filter((v) => v !== value));
    } else {
      setter([...list, value]);
    }
  };

  const addProcessor = (preset?: SubProcessor) => {
    const proc: SubProcessor = preset || {
      id: newProcName.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^[-_]+|[-_]+$/g, "").slice(0, 32),
      name: newProcName.trim().slice(0, 48),
      role: newProcRole,
      supportsSignedAck: true,
    };
    if (!proc.id || !proc.name) return;
    if (!PROCESSOR_ID_RE.test(proc.id)) {
      notify?.("Processor name must produce a 2-40 character lowercase alphanumeric ID.", true);
      return;
    }
    if (subProcessors.some((p) => p.id === proc.id)) {
      notify?.(`${proc.name} is already declared.`);
      return;
    }
    setSubProcessors((prev) => [...prev, proc]);
    if (!preset) setNewProcName("");
  };

  const handleSaveManifest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authJwt || !selectedDepId) return;
    setSaving(true);
    try {
      const res = await safeNodeFetch(
        apiBase,
        `/v1/compliance/deployments/${encodeURIComponent(selectedDepId)}/manifest`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          bearerToken: authJwt,
          allowCustomOriginJwt,
          body: JSON.stringify({
            domain: domain.trim(),
            policyVersion: policyVersion.trim(),
            revocationSlaSeconds: Number(slaSeconds) || 60,
            allowedPurposes,
            jurisdictions,
            subProcessors,
          }),
        }
      );
      const json = (await res.json().catch(() => ({}))) as {
        manifest?: Record<string, unknown>;
        manifestHash?: string;
        error?: string;
      };
      if (res.ok && json.manifest) {
        setManifestJson(json.manifest);
        if (json.manifestHash) setManifestHash(json.manifestHash);
        notify?.("Saved domain consent manifest!");
      } else {
        notify?.(json.error || `Save failed (HTTP ${res.status})`, true);
      }
    } catch {
      notify?.("Network error saving manifest.", true);
    } finally {
      setSaving(false);
    }
  };

  const handleDownloadJson = () => {
    if (!manifestJson) return;
    const blob = new Blob([JSON.stringify(manifestJson, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "ftdp-consent.json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    notify?.("Downloaded ftdp-consent.json — upload to /.well-known/ftdp-consent.json");
  };

  if (!isSignedIn || !authJwt) {
    return (
      <div className="v2-card-dark" style={{ padding: 24, textAlign: "center" }}>
        <h3 style={{ color: "#ffffff", margin: "0 0 8px" }}>Sign In to Edit Your Manifest &amp; Deletion Certificates</h3>
        <p style={{ color: "#b8d5e4", fontSize: "0.88rem", maxWidth: 540, margin: "0 auto 14px" }}>
          Configure your <code>/.well-known/ftdp-consent.json</code> policy, declare sub-processors like HubSpot &amp; Klaviyo,
          and inspect live Chain-of-Custody Deletion Certificates.
        </p>
        <button type="button" className="v2-btn v2-btn-gold v2-btn-sm" onClick={onSignIn}>
          Sign In →
        </button>
      </div>
    );
  }

  if (deployments.length === 0) {
    return (
      <div className="v2-card-dark" style={{ padding: 22, color: "#c2dbe8", fontSize: "0.9rem" }}>
        No website deployments linked to your account yet. Connect a website first to configure its consent manifest.
      </div>
    );
  }

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <form onSubmit={(e) => void handleSaveManifest(e)} className="v2-card-dark" style={{ padding: 22, display: "grid", gap: 14 }}>
        <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
          <div>
            <h3 style={{ color: "#ffffff", margin: "0 0 4px", fontSize: "1.1rem" }}>
              Domain Consent Manifest Editor (<code>/.well-known/ftdp-consent.json</code>)
            </h3>
            <p style={{ margin: 0, color: "#b8d5e4", fontSize: "0.83rem" }}>
              Edit your public privacy posture with zero manual JSON, then download and host it at{" "}
              <code>https://{domain || "yoursite.com"}/.well-known/ftdp-consent.json</code>.
            </p>
          </div>
          <select
            className="ftd-input"
            value={selectedDepId}
            onChange={(e) => onSelectDeployment(e.target.value)}
            style={{ maxWidth: 260 }}
          >
            {deployments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </div>

        <div className="v2-grid-3" style={{ gap: 10 }}>
          <label style={{ display: "grid", gap: 4, fontSize: "0.76rem", color: "#9ec0d4" }}>
            Domain Hostname
            <input className="ftd-input" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="example.com" required />
          </label>
          <label style={{ display: "grid", gap: 4, fontSize: "0.76rem", color: "#9ec0d4" }}>
            Policy Version
            <input className="ftd-input" value={policyVersion} onChange={(e) => setPolicyVersion(e.target.value)} placeholder="2026-04" required />
          </label>
          <label style={{ display: "grid", gap: 4, fontSize: "0.76rem", color: "#9ec0d4" }}>
            Revocation SLA (seconds)
            <input
              className="ftd-input"
              type="number"
              min={5}
              max={86400}
              value={slaSeconds}
              onChange={(e) => setSlaSeconds(Number(e.target.value))}
            />
          </label>
        </div>

        <div>
          <div style={{ fontSize: "0.76rem", color: "#9ec0d4", marginBottom: 6 }}>Allowed Purposes</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {ALL_PURPOSES.map((p) => {
              const active = allowedPurposes.includes(p);
              return (
                <button
                  key={p}
                  type="button"
                  onClick={() => toggleItem(allowedPurposes, p, setAllowedPurposes)}
                  style={{
                    fontSize: "0.74rem",
                    padding: "4px 10px",
                    borderRadius: 999,
                    cursor: "pointer",
                    border: active ? "1px solid #34d399" : "1px solid rgba(255,255,255,0.2)",
                    background: active ? "rgba(16,185,129,0.2)" : "rgba(255,255,255,0.04)",
                    color: active ? "#a7f3d0" : "#b8d5e4",
                    fontWeight: active ? 700 : 500,
                  }}
                >
                  {active ? "✓ " : ""}{p}
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <div style={{ fontSize: "0.76rem", color: "#9ec0d4", marginBottom: 6 }}>Jurisdictions</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {ALL_JURISDICTIONS.map((j) => {
              const active = jurisdictions.includes(j);
              return (
                <button
                  key={j}
                  type="button"
                  onClick={() => toggleItem(jurisdictions, j, setJurisdictions)}
                  style={{
                    fontSize: "0.74rem",
                    padding: "4px 10px",
                    borderRadius: 999,
                    cursor: "pointer",
                    border: active ? "1px solid #68c7bd" : "1px solid rgba(255,255,255,0.2)",
                    background: active ? "rgba(104,199,189,0.2)" : "rgba(255,255,255,0.04)",
                    color: active ? "#9ae8df" : "#b8d5e4",
                    fontWeight: active ? 700 : 500,
                  }}
                >
                  {active ? "✓ " : ""}{j.replace("_", " ")}
                </button>
              );
            })}
          </div>
        </div>

        <div style={{ display: "grid", gap: 8 }}>
          <div style={{ fontSize: "0.76rem", color: "#9ec0d4" }}>Declared Sub-Processors (tracked in Deletion Certificates)</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {PRESET_PROCESSORS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="v2-btn v2-btn-glass v2-btn-sm"
                onClick={() => addProcessor(preset)}
              >
                + {preset.name}
              </button>
            ))}
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            <input
              className="ftd-input"
              placeholder="Custom processor name (e.g. Intercom)"
              value={newProcName}
              onChange={(e) => setNewProcName(e.target.value)}
              style={{ flex: 1, minWidth: 200 }}
            />
            <select
              className="ftd-input"
              value={newProcRole}
              onChange={(e) => setNewProcRole(e.target.value as SubProcessor["role"])}
              style={{ width: 130 }}
            >
              <option value="crm">CRM</option>
              <option value="esp">Email (ESP)</option>
              <option value="sms">SMS</option>
              <option value="commerce">Commerce</option>
              <option value="cms">CMS</option>
              <option value="automation">Automation</option>
              <option value="analytics">Analytics</option>
              <option value="ads">Ads</option>
              <option value="ai">AI</option>
            </select>
            <button type="button" className="v2-btn v2-btn-glass v2-btn-sm" onClick={() => addProcessor()}>
              Add
            </button>
          </div>
          {subProcessors.length > 0 && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {subProcessors.map((sp) => (
                <span
                  key={sp.id}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    padding: "4px 10px",
                    borderRadius: 999,
                    background: "rgba(2,16,25,0.7)",
                    border: "1px solid rgba(104,199,189,0.35)",
                    color: "#e2f1f8",
                    fontSize: "0.75rem",
                  }}
                >
                  {sp.name} <span style={{ color: "#8ee0d6" }}>({sp.role})</span>
                  <button
                    type="button"
                    aria-label={`Remove ${sp.name}`}
                    onClick={() => setSubProcessors((prev) => prev.filter((p) => p.id !== sp.id))}
                    style={{ background: "none", border: "none", color: "#fca5a5", cursor: "pointer", padding: 0, fontWeight: 800 }}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", paddingTop: 4 }}>
          <button type="submit" className="v2-btn v2-btn-gold v2-btn-sm" disabled={saving || loading}>
            {saving ? "Saving..." : "Save Manifest"}
          </button>
          <button type="button" className="v2-btn v2-btn-primary v2-btn-sm" onClick={handleDownloadJson} disabled={!manifestJson}>
            Download ftdp-consent.json
          </button>
          <button
            type="button"
            className="v2-btn v2-btn-glass v2-btn-sm"
            onClick={() => manifestJson && onCopy("ftdp-consent.json", JSON.stringify(manifestJson, null, 2))}
            disabled={!manifestJson}
          >
            Copy JSON
          </button>
          {manifestHash && (
            <span style={{ fontSize: "0.72rem", color: "#8ee0d6", fontFamily: "var(--v2-mono)" }}>
              hash: {manifestHash.slice(0, 18)}...
            </span>
          )}
        </div>
      </form>

      <div className="v2-card-dark" style={{ padding: 22, display: "grid", gap: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <div>
            <h3 style={{ color: "#ffffff", margin: "0 0 4px", fontSize: "1.06rem" }}>
              Live Chain-of-Custody Deletion Certificates ({certificates.length})
            </h3>
            <p style={{ margin: 0, color: "#b8d5e4", fontSize: "0.82rem" }}>
              Automatically created whenever a user opts out or you click <strong>Revoke &amp; Erase</strong> on a contact row.
            </p>
          </div>
          <button type="button" className="v2-btn v2-btn-glass v2-btn-sm" onClick={() => void fetchAll()} disabled={loadingCerts}>
            {loadingCerts ? "Refreshing..." : "Refresh"}
          </button>
        </div>

        {certificates.length === 0 ? (
          <div style={{ fontSize: "0.83rem", color: "#9ec0d4", padding: 14, borderRadius: 10, border: "1px dashed rgba(158,192,212,0.3)" }}>
            No revocations yet for this site. Revoke a contact in <strong>My Smart Contact Lists</strong> to see a live Deletion Certificate timeline here.
          </div>
        ) : (
          <div style={{ display: "grid", gap: 10 }}>
            {certificates.map((cert) => {
              const certUrl = `${apiBase}/v1/compliance/revocations/${cert.revocationProofHash}/certificate`;
              const statusColor =
                cert.certificateStatus === "complete"
                  ? "#6ee7b7"
                  : cert.certificateStatus === "partial"
                  ? "#fde68a"
                  : cert.certificateStatus === "no_processors_declared"
                  ? "#94a3b8"
                  : "#fca5a5";
              const statusLabel =
                cert.certificateStatus === "no_processors_declared"
                  ? "NO PROCESSORS DECLARED"
                  : cert.certificateStatus;
              return (
                <div
                  key={cert.revocationProofHash}
                  style={{
                    background: "rgba(2,16,25,0.65)",
                    border: "1px solid rgba(104,199,189,0.22)",
                    borderRadius: 10,
                    padding: 12,
                    display: "grid",
                    gap: 6,
                    fontSize: "0.79rem",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                    <div>
                      <strong style={{ color: statusColor, textTransform: "uppercase", marginRight: 8 }}>
                        {statusLabel}
                      </strong>
                      <code style={{ color: "#dceef7" }}>{cert.revocationProofHash.slice(0, 20)}...</code> ·{" "}
                      <span style={{ color: "#9ec0d4" }}>{cert.revokedTimestampIso}</span>
                    </div>
                    <button type="button" className="v2-btn v2-btn-glass v2-btn-sm" onClick={() => onCopy("Deletion Certificate URL", certUrl)}>
                      Copy Certificate URL
                    </button>
                  </div>
                  {cert.timeline.length > 0 && (
                    <div style={{ display: "grid", gap: 3, color: "#9ae8df", fontFamily: "var(--v2-mono)", fontSize: "0.73rem" }}>
                      {cert.timeline.map((line, idx) => (
                        <div key={idx}>• {line}</div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
