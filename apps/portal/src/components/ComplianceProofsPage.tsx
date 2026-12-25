import React, { useCallback, useEffect, useState } from "react";
import { DEFAULT_NODE_URL } from "../lib/constants";
import { isSafeArweaveUrl, isSafeSolscanUrl } from "../lib/safeUrls";
import { Deployment } from "../lib/types";

interface ComplianceProofsPageProps {
  nodeUrl?: string;
  isSignedIn: boolean;
  authJwt: string;
  myDeployments: Deployment[];
  onSignIn: () => void;
  onOpenDevelopers: () => void;
  copyText?: (label: string, text: string) => void;
  notify?: (text: string, isError?: boolean) => void;
}

interface SimContact {
  id: string;
  email: string;
  name: string;
  purposes: string[];
  consentTimestampIso: string;
  consentProofHash: string;
  subjectHash: string;
  revoked: boolean;
}

interface SimProofResult {
  valid: boolean;
  groth16Verified: boolean;
  piiFields: 0;
  claimDigest: string;
  journalDigest: string;
  vkDigest: string;
  proofByteLength: number;
  statement: {
    epochId: string;
    consentMerkleRoot: string;
    revocationMerkleRoot: string;
    activeConsentedCount: number;
    revokedExcludedCount: number;
    jurisdictions: string[];
  };
}

interface ComplianceOverview {
  deploymentId: string;
  totals: {
    totalConsents: number;
    activeConsents: number;
    revokedConsents: number;
    erasedEnvelopes: number;
  };
  consentMerkleRoot: string;
  revocationMerkleRoot: string;
  smartContactLists: Array<{ listSlug: string; activeCount: number; revokedCount: number }>;
  byJurisdiction: Record<string, number>;
  byPurpose: Record<string, number>;
  readiness: {
    gdprReady: boolean;
    ccpaReady: boolean;
    euAiActReady: boolean;
    zeroPiiPublicProofs: boolean;
  };
  epochs: Array<{
    epochId: string;
    consentMerkleRoot: string;
    revocationMerkleRoot: string;
    activeConsentedCount: number;
    revokedExcludedCount: number;
    proofByteLength: number;
    claimDigest: string;
    vkDigest: string;
    receiptId: string;
    arweaveUrl: string | null;
    solanaExplorerUrl: string | null;
    verifyUrl: string;
    createdAt: number;
  }>;
}

interface SmartContactRow {
  consentId: string;
  subjectHash: string;
  email?: string;
  name?: string;
  listSlug: string;
  purposes: string[];
  jurisdiction: string;
  policyVersion: string;
  consentTimestampIso: string;
  consentProofHash: string;
  verifyUrl: string;
}

async function sha256PrefixedBrowser(input: string): Promise<string> {
  const buf = await window.crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return (
    "0x" +
    Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("")
  );
}

const INITIAL_SIM_CONTACTS: SimContact[] = [
  {
    id: "s1",
    email: "alice@newsreader.org",
    name: "Alice M.",
    purposes: ["marketing_email", "analytics"],
    consentTimestampIso: "2026-12-20T14:22:08.000Z",
    subjectHash: "0x8a1f3b2c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e701",
    consentProofHash: "0x4f90c2a8b1e3d4f5061728394a5b6c7d8e9f0a1b2c3d4e5f60718293a4b5c601",
    revoked: false,
  },
  {
    id: "s2",
    email: "ben@saasbuyer.io",
    name: "Ben K.",
    purposes: ["product_updates", "ai_training"],
    consentTimestampIso: "2026-12-21T09:05:41.000Z",
    subjectHash: "0x9b2e4c3d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e702",
    consentProofHash: "0x5a01d3b9c2f4e5a61728394a5b6c7d8e9f0a1b2c3d4e5f60718293a4b5c602",
    revoked: false,
  },
  {
    id: "s3",
    email: "carla@eu-citizen.de",
    name: "Carla V.",
    purposes: ["marketing_email", "ai_training"],
    consentTimestampIso: "2026-12-18T18:40:12.000Z",
    subjectHash: "0xac3f5d4e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e703",
    consentProofHash: "0x6b12e4c0d3a5f6b728394a5b6c7d8e9f0a1b2c3d4e5f60718293a4b5c603",
    revoked: true,
  },
];

export function ComplianceProofsPage({
  nodeUrl = DEFAULT_NODE_URL,
  isSignedIn,
  authJwt,
  myDeployments,
  onSignIn,
  onOpenDevelopers,
  copyText,
  notify,
}: ComplianceProofsPageProps) {
  const apiBase = (nodeUrl || DEFAULT_NODE_URL).replace(/\/+$/, "");
  const [activeTab, setActiveTab] = useState<"simulator" | "studio" | "verifier">("simulator");

  // Tab 1: Interactive Simulator (no login)
  const [simContacts, setSimContacts] = useState<SimContact[]>(INITIAL_SIM_CONTACTS);
  const [simJurisdiction, setSimJurisdiction] = useState<"GDPR" | "CCPA" | "EU_AI_ACT" | "GLOBAL">("GDPR");
  const [newEmail, setNewEmail] = useState("");
  const [newName, setNewName] = useState("");
  const [simProving, setSimProving] = useState(false);
  const [simProof, setSimProof] = useState<SimProofResult | null>(null);

  // Tab 2: Live Deployment Studio (signed in)
  const [selectedDepId, setSelectedDepId] = useState(myDeployments[0]?.id || "");
  const [overview, setOverview] = useState<ComplianceOverview | null>(null);
  const [contacts, setContacts] = useState<SmartContactRow[]>([]);
  const [loadingStudio, setLoadingStudio] = useState(false);
  const [provingEpoch, setProvingEpoch] = useState(false);
  const [listFilter, setListFilter] = useState("");
  const [purposeFilter, setPurposeFilter] = useState("");

  // Tab 3: Public Verifier
  const [verifyQuery, setVerifyQuery] = useState("");
  const [verifyLoading, setVerifyLoading] = useState(false);
  const [verifyResult, setVerifyResult] = useState<Record<string, unknown> | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedDepId && myDeployments.length > 0) {
      setSelectedDepId(myDeployments[0].id);
    }
  }, [selectedDepId, myDeployments]);

  const handleCopy = (label: string, text: string) => {
    if (copyText) {
      copyText(label, text);
    } else if (navigator.clipboard) {
      void navigator.clipboard
        .writeText(text)
        .then(() => notify?.(`Copied ${label}!`))
        .catch(() => notify?.(`Could not copy ${label} — please select and copy manually.`, true));
    } else {
      notify?.(`Clipboard unavailable — please select and copy ${label} manually.`, true);
    }
  };

  const fetchStudioData = useCallback(async () => {
    if (!authJwt || !selectedDepId) return;
    setLoadingStudio(true);
    try {
      const qs = new URLSearchParams();
      if (listFilter.trim()) qs.set("listSlug", listFilter.trim().toLowerCase());
      if (purposeFilter.trim()) qs.set("purpose", purposeFilter.trim().toLowerCase());
      const [ovRes, scRes] = await Promise.all([
        fetch(`${apiBase}/v1/compliance/deployments/${encodeURIComponent(selectedDepId)}/overview`, {
          headers: { Authorization: `Bearer ${authJwt}` },
        }),
        fetch(`${apiBase}/v1/compliance/deployments/${encodeURIComponent(selectedDepId)}/smart-contacts?${qs.toString()}`, {
          headers: { Authorization: `Bearer ${authJwt}` },
        }),
      ]);
      const errors: string[] = [];
      if (ovRes.ok) {
        setOverview((await ovRes.json()) as ComplianceOverview);
      } else {
        setOverview(null);
        const body = (await ovRes.json().catch(() => ({}))) as { error?: string };
        errors.push(`Overview (HTTP ${ovRes.status}): ${body.error || ovRes.statusText || "request failed"}`);
      }
      if (scRes.ok) {
        const scJson = (await scRes.json()) as { contacts?: SmartContactRow[] };
        setContacts(Array.isArray(scJson.contacts) ? scJson.contacts : []);
      } else {
        setContacts([]);
        const body = (await scRes.json().catch(() => ({}))) as { error?: string };
        errors.push(`Smart contacts (HTTP ${scRes.status}): ${body.error || scRes.statusText || "request failed"}`);
      }
      if (errors.length > 0) {
        notify?.(errors.join(" · "), true);
      }
    } catch {
      notify?.("Could not load compliance studio data right now.", true);
    } finally {
      setLoadingStudio(false);
    }
  }, [apiBase, authJwt, selectedDepId, listFilter, purposeFilter, notify]);

  useEffect(() => {
    if (activeTab === "studio" && isSignedIn && authJwt && selectedDepId) {
      void fetchStudioData();
    }
  }, [activeTab, isSignedIn, authJwt, selectedDepId, fetchStudioData]);

  async function handleAddSimOptIn(e: React.FormEvent) {
    e.preventDefault();
    const em = newEmail.trim().toLowerCase();
    if (!em || !em.includes("@")) {
      notify?.("Enter a valid sample email to simulate opt-in hashing.", true);
      return;
    }
    const iso = new Date().toISOString();
    const subjectHash = await sha256PrefixedBrowser(`sim-compliance:contact:${em}`);
    const consentProofHash = await sha256PrefixedBrowser(`ftdp:compliance-optin:v1|sim|${subjectHash}|${simJurisdiction}|${iso}`);
    setSimContacts((prev) => [
      {
        id: `s_${Date.now()}`,
        email: em,
        name: newName.trim() || "Subscriber",
        purposes: ["marketing_email", "ai_training"],
        consentTimestampIso: iso,
        subjectHash,
        consentProofHash,
        revoked: false,
      },
      ...prev,
    ]);
    setNewEmail("");
    setNewName("");
    setSimProof(null);
  }

  async function handleRunSimulatorProof() {
    setSimProving(true);
    try {
      const res = await fetch(`${apiBase}/v1/compliance/simulate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jurisdiction: simJurisdiction,
          contacts: simContacts.map((c) => ({
            subjectHash: c.subjectHash,
            purposes: c.purposes,
            revoked: c.revoked,
          })),
        }),
      });
      const json = (await res.json()) as SimProofResult & { error?: string };
      if (!res.ok) {
        notify?.(json.error || "Simulator proof failed", true);
        return;
      }
      setSimProof(json);
      notify?.("Generated & verified live 196-byte BLS12-381 Groth16 exclusion proof!");
    } catch (err) {
      notify?.(err instanceof Error ? err.message : "Could not reach FTDP node for simulation.", true);
    } finally {
      setSimProving(false);
    }
  }

  async function handleProveLiveEpoch() {
    if (!authJwt || !selectedDepId) return;
    setProvingEpoch(true);
    try {
      const res = await fetch(`${apiBase}/v1/compliance/deployments/${encodeURIComponent(selectedDepId)}/epochs/prove`, {
        method: "POST",
        headers: { Authorization: `Bearer ${authJwt}` },
      });
      const json = (await res.json()) as { epoch?: { epochId: string }; error?: string };
      if (!res.ok) {
        notify?.(json.error || "Could not prove regulatory audit epoch", true);
        return;
      }
      notify?.(`Proved regulatory audit epoch ${json.epoch?.epochId || ""}!`);
      void fetchStudioData();
    } catch (err) {
      notify?.(err instanceof Error ? err.message : "Failed to prove epoch", true);
    } finally {
      setProvingEpoch(false);
    }
  }

  async function handleExportContacts(format: "csv" | "hubspot" | "klaviyo" | "mailchimp") {
    if (!authJwt || !selectedDepId) return;
    const qs = new URLSearchParams({ format });
    if (listFilter.trim()) qs.set("listSlug", listFilter.trim().toLowerCase());
    if (purposeFilter.trim()) qs.set("purpose", purposeFilter.trim().toLowerCase());
    try {
      const res = await fetch(
        `${apiBase}/v1/compliance/deployments/${encodeURIComponent(selectedDepId)}/smart-contacts?${qs.toString()}`,
        { headers: { Authorization: `Bearer ${authJwt}` } }
      );
      if (!res.ok) {
        notify?.(`Export failed (HTTP ${res.status})`, true);
        return;
      }
      const text = await res.text();
      const ext = format === "csv" ? "csv" : "json";
      const mime = format === "csv" ? "text/csv;charset=utf-8" : "application/json;charset=utf-8";
      const blob = new Blob([text], { type: mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `ftdp-smart-contacts-${format}-${new Date().toISOString().slice(0, 10)}.${ext}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      notify?.(`Downloaded auto-compliant ${format.toUpperCase()} Smart Contact List!`);
    } catch {
      notify?.("Could not export Smart Contact List", true);
    }
  }

  async function handlePublicVerify(e: React.FormEvent) {
    e.preventDefault();
    const q = verifyQuery.trim();
    if (!q) return;
    setVerifyLoading(true);
    setVerifyError(null);
    setVerifyResult(null);
    try {
      const isEpoch = q.startsWith("cmp_");
      const url = isEpoch
        ? `${apiBase}/v1/compliance/epochs/${encodeURIComponent(q)}/verify`
        : `${apiBase}/v1/compliance/proofs/${encodeURIComponent(q)}/verify`;
      const res = await fetch(url);
      const json = (await res.json()) as Record<string, unknown>;
      if (!res.ok) {
        setVerifyError(String(json.error || `Not found (HTTP ${res.status})`));
        return;
      }
      setVerifyResult(json);
    } catch (err) {
      setVerifyError(err instanceof Error ? err.message : "Verification request failed");
    } finally {
      setVerifyLoading(false);
    }
  }

  const declarativeHtmlSnippet = `<form data-ftdp-compliance-list="newsletter-eu"
      data-ftdp-purposes="marketing_email,product_updates"
      data-ftdp-jurisdiction="GDPR"
      data-ftdp-policy-version="2026-04">
  <input type="email" name="email" placeholder="you@company.com" required />
  <input type="text" name="name" placeholder="First name" />
  <label>
    <input type="checkbox" data-ftdp-consent-checkbox required />
    I agree to receive updates (timestamped on-chain consent proof).
  </label>
  <button type="submit">Subscribe</button>
</form>`;

  const jsApiSnippet = `// 1. Initialize snippet v1.5.0 with compliance defaults
FTDP.init({
  endpoint: "${apiBase}",
  deploymentId: "${selectedDepId || "YOUR_DEPLOYMENT_ID"}",
  consentFlags: "11",
  compliance: {
    policyVersion: "2026-04",
    jurisdiction: "GDPR",
    defaultListSlug: "newsletter-eu"
  }
});

// 2. Timestamped opt-in proof (hashed locally in-browser)
const proof = await FTDP.recordOptIn({
  email: "alice@example.com",
  name: "Alice",
  purposes: ["marketing_email", "ai_training"],
  evidenceText: "Checked newsletter & AI opt-in box"
});
// -> returns { subjectHash, consentProofHash, consentTimestampIso, policyHash }

// 3. Zero-email revocation / GDPR Art. 17 erasure (never sends raw email)
await FTDP.recordRevocation({
  email: "alice@example.com",
  reason: "gdpr_erasure_request"
});`;

  const saasPullSnippet = `# Pull auto-compliant Smart Contact Lists into HubSpot, Klaviyo, Mailchimp, or CI
curl "${apiBase}/v1/compliance/deployments/${selectedDepId || "YOUR_DEPLOYMENT_ID"}/smart-contacts?format=hubspot&purpose=marketing_email" \\
  -H "x-ftdp-agent-key: ftdp_agt_YOUR_SCOPED_KEY"`;

  const activeSimContacts = simContacts.filter((c) => !c.revoked);
  const revokedSimContacts = simContacts.filter((c) => c.revoked);

  return (
    <main style={{ background: "#f7f3ea", minHeight: "85vh" }}>
      {/* ==================== HERO ==================== */}
      <section
        style={{
          background: "linear-gradient(155deg, #061b29 0%, #0d3247 55%, #114358 100%)",
          color: "#ffffff",
          padding: "56px 0 46px",
          borderBottom: "1px solid rgba(104, 199, 189, 0.25)",
        }}
      >
        <div className="v2-container">
          <div style={{ maxWidth: 820 }}>
            <div className="v2-eyebrow dark" style={{ marginBottom: 14 }}>
              <span className="v2-live-dot" />
              COMPLIANCE PROOF-AS-A-SERVICE · SNIPPET v1.5.0 · SMART CONTACT LISTS
            </div>
            <h1 style={{ fontSize: "clamp(1.9rem, 3.6vw, 2.85rem)", lineHeight: 1.12, color: "#ffffff", margin: "0 0 14px" }}>
              Turn Privacy Policies Into Court-Verifiable Math
            </h1>
            <p style={{ color: "#c8e0ed", fontSize: "1.02rem", lineHeight: 1.65, margin: "0 0 22px" }}>
              Even companies that never sell data on a marketplace face massive GDPR, CCPA, and EU AI Act
              risk proving their analytics and AI models respected every opt-out. FTDP v1.5.0 timestamps
              every opt-in right in your browser, feeds SaaS apps with{" "}
              <strong style={{ color: "#fde68a" }}>auto-compliant Smart Contact Lists</strong>, and uses
              DefraDB + RISC Zero + Solana &amp; Arweave to prove revoked users were excluded from every epoch.
            </p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
              <button
                type="button"
                className="v2-btn v2-btn-gold"
                onClick={() => {
                  setActiveTab("simulator");
                  document.getElementById("compliance-studio")?.scrollIntoView({ behavior: "smooth" });
                }}
              >
                Try Live Exclusion Proof Simulator →
              </button>
              <button type="button" className="v2-btn v2-btn-glass" onClick={onOpenDevelopers}>
                View API &amp; Snippet Docs
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* ==================== 3 REGULATORY FRAMEWORKS ==================== */}
      <section className="v2-band v2-band-cream">
        <div className="v2-container">
          <div className="v2-grid-3">
            <div className="v2-card" style={{ padding: 22 }}>
              <span className="v2-pill aqua" style={{ marginBottom: 10 }}>GDPR · Art. 7 &amp; Art. 17</span>
              <h3 style={{ margin: "0 0 8px", color: "var(--v2-navy)", fontSize: "1.14rem" }}>
                Timestamped Consent &amp; Cryptographic Erasure
              </h3>
              <p style={{ fontSize: "0.88rem", color: "var(--v2-slate)", lineHeight: 1.6, margin: 0 }}>
                Every opt-in captures an immutable ISO timestamp, policy version, policy hash, legal basis,
                and purpose list hashed via SHA-256. On revocation, the encrypted contact envelope is
                permanently deleted — keeping only a zero-PII revocation tombstone proof.
              </p>
            </div>
            <div className="v2-card" style={{ padding: 22 }}>
              <span className="v2-pill gold" style={{ marginBottom: 10 }}>CCPA / CPRA</span>
              <h3 style={{ margin: "0 0 8px", color: "var(--v2-navy)", fontSize: "1.14rem" }}>
                Instant Opt-Out &amp; L1 Escape Hatch
              </h3>
              <p style={{ fontSize: "0.88rem", color: "var(--v2-slate)", lineHeight: 1.6, margin: 0 }}>
                Calling <code>FTDP.recordRevocation()</code> hashes the identifier locally so raw emails
                never even touch the wire. Any user who signs a Solana SPL Memo v2 Force-Revoke is
                automatically excluded from Smart Contact Lists and every future audit epoch.
              </p>
            </div>
            <div className="v2-card" style={{ padding: 22 }}>
              <span className="v2-pill live" style={{ marginBottom: 10 }}>EU AI Act · Audit Trail</span>
              <h3 style={{ margin: "0 0 8px", color: "var(--v2-navy)", fontSize: "1.14rem" }}>
                Mathematically Proven Training Exclusions
              </h3>
              <p style={{ fontSize: "0.88rem", color: "var(--v2-slate)", lineHeight: 1.6, margin: 0 }}>
                DefraDB maintains verifiable consent trees and revocation logs; RISC Zero + BLS12-381
                Groth16 proofs verify revoked users were excluded from every epoch (<code>piiFields: 0</code>);
                Arweave Turbo + Solana Memo v2 anchor permanent, tamper-proof audit receipts.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* ==================== INTERACTIVE STUDIO ==================== */}
      <section id="compliance-studio" className="v2-band v2-band-dark">
        <div className="v2-container">
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "flex-end", gap: 16, marginBottom: 20 }}>
            <div>
              <span className="v2-eyebrow gold">Interactive Compliance Workbench</span>
              <h2 className="v2-section-h2" style={{ color: "#ffffff", marginBottom: 6 }}>
                Smart Contact Lists &amp; Exclusion Proof Studio
              </h2>
              <p style={{ color: "#c2dbe8", fontSize: "0.94rem", margin: 0, maxWidth: 680 }}>
                Test live GDPR/CCPA revocation exclusion without logging in, manage your site&apos;s
                auto-compliant SaaS contact feeds, or verify any public audit epoch hash.
              </p>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {[
                { id: "simulator" as const, label: "Live Simulator" },
                { id: "studio" as const, label: "My Smart Contact Lists" },
                { id: "verifier" as const, label: "Public Auditor Verifier" },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveTab(t.id)}
                  style={{
                    padding: "8px 14px",
                    borderRadius: 999,
                    fontSize: "0.8rem",
                    fontWeight: 700,
                    cursor: "pointer",
                    border: activeTab === t.id ? "1px solid #68c7bd" : "1px solid rgba(255,255,255,0.22)",
                    background: activeTab === t.id ? "#68c7bd" : "rgba(255,255,255,0.06)",
                    color: activeTab === t.id ? "#061b29" : "#dceef7",
                  }}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          {activeTab === "simulator" && (
            <div style={{ display: "grid", gap: 18 }}>
              <div className="v2-grid-2">
                <div className="v2-card-dark" style={{ padding: 20 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12, flexWrap: "wrap", gap: 8 }}>
                    <h3 style={{ color: "#ffffff", margin: 0, fontSize: "1.08rem" }}>
                      1. Timestamped Opt-Ins &amp; Instant Revocation
                    </h3>
                    <select
                      className="ftd-input"
                      value={simJurisdiction}
                      onChange={(e) => setSimJurisdiction(e.target.value as "GDPR" | "CCPA" | "EU_AI_ACT" | "GLOBAL")}
                      style={{ width: "auto" }}
                    >
                      <option value="GDPR">GDPR</option>
                      <option value="CCPA">CCPA</option>
                      <option value="EU_AI_ACT">EU AI Act</option>
                      <option value="GLOBAL">Global</option>
                    </select>
                  </div>

                  <form onSubmit={(e) => void handleAddSimOptIn(e)} style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 6 }}>
                    <input
                      className="ftd-input"
                      placeholder="synthetic-user@example.org"
                      value={newEmail}
                      onChange={(e) => setNewEmail(e.target.value)}
                      style={{ flex: 2, minWidth: 180 }}
                    />
                    <input
                      className="ftd-input"
                      placeholder="Name"
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      style={{ flex: 1, minWidth: 110 }}
                    />
                    <button type="submit" className="v2-btn v2-btn-primary v2-btn-sm">
                      + Add Opt-In
                    </button>
                  </form>
                  <div style={{ fontSize: "0.72rem", color: "#9ec0d4", marginBottom: 12 }}>
                    Use synthetic values — hashed locally via SHA-256 in your browser; only pre-hashed <code>subjectHash</code> values are sent to <code>/v1/compliance/simulate</code>.
                  </div>

                  <div style={{ display: "grid", gap: 8 }}>
                    {simContacts.map((c) => (
                      <div
                        key={c.id}
                        style={{
                          padding: "10px 12px",
                          borderRadius: 10,
                          background: c.revoked ? "rgba(239,68,68,0.12)" : "rgba(16,185,129,0.1)",
                          border: c.revoked ? "1px solid rgba(248,113,113,0.35)" : "1px solid rgba(52,211,153,0.3)",
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: 10,
                          flexWrap: "wrap",
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: "0.86rem", fontWeight: 700, color: c.revoked ? "#fca5a5" : "#86efac" }}>
                            {c.name} · {c.email} ({c.revoked ? "REVOKED / ERASED" : "ACTIVE OPT-IN"})
                          </div>
                          <div style={{ fontSize: "0.72rem", color: "#b6d4e4", fontFamily: "var(--v2-mono)" }}>
                            {c.consentTimestampIso} · {c.subjectHash.slice(0, 18)}...
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setSimContacts((prev) =>
                              prev.map((row) => (row.id === c.id ? { ...row, revoked: !row.revoked } : row))
                            );
                            setSimProof(null);
                          }}
                          className="v2-btn v2-btn-glass v2-btn-sm"
                        >
                          {c.revoked ? "Restore" : "Revoke / Erase"}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="v2-card-dark" style={{ padding: 20, display: "flex", flexDirection: "column", gap: 14 }}>
                  <div>
                    <h3 style={{ color: "#ffffff", margin: "0 0 6px", fontSize: "1.08rem" }}>
                      2. Auto-Compliant Smart Contact List Output
                    </h3>
                    <p style={{ fontSize: "0.82rem", color: "#9ec0d4", margin: 0 }}>
                      Revoked users vanish automatically — only contacts with active, timestamped
                      consent proofs feed HubSpot, Klaviyo, Mailchimp, or AI pipelines.
                    </p>
                  </div>

                  <div style={{ background: "rgba(2,16,25,0.65)", borderRadius: 10, padding: 12, border: "1px solid rgba(104,199,189,0.25)" }}>
                    <div style={{ fontSize: "0.74rem", fontWeight: 700, color: "#6ee7b7", marginBottom: 6 }}>
                      ACTIVE SAAS FEED: {activeSimContacts.length} allowed · {revokedSimContacts.length} excluded automatically
                    </div>
                    {activeSimContacts.length === 0 ? (
                      <div style={{ fontSize: "0.82rem", color: "#9ec0d4" }}>All contacts revoked — 0 contacts exported.</div>
                    ) : (
                      activeSimContacts.map((c) => (
                        <div key={c.id} style={{ fontSize: "0.78rem", color: "#e2f1f8", padding: "3px 0" }}>
                          ✓ <strong>{c.email}</strong> · proof <code>{c.consentProofHash.slice(0, 14)}...</code>
                        </div>
                      ))
                    )}
                  </div>

                  <button
                    type="button"
                    className="v2-btn v2-btn-gold"
                    onClick={() => void handleRunSimulatorProof()}
                    disabled={simProving}
                  >
                    {simProving ? "Generating BLS12-381 Groth16 Proof..." : "Generate Real BLS12-381 Exclusion Proof"}
                  </button>

                  {simProof && (
                    <div
                      style={{
                        padding: 12,
                        borderRadius: 10,
                        background: simProof.valid ? "rgba(5,150,105,0.16)" : "rgba(239,68,68,0.18)",
                        border: simProof.valid ? "1px solid rgba(52,211,153,0.45)" : "1px solid rgba(248,113,113,0.45)",
                        fontSize: "0.75rem",
                        color: "#e6f9ed",
                        fontFamily: "var(--v2-mono)",
                        display: "grid",
                        gap: 4,
                        wordBreak: "break-all",
                      }}
                    >
                      <div>
                        <strong>{simProof.valid ? "✓ VERIFIED" : "⚠ INVALID"}</strong> · {simProof.proofByteLength} B BLS12-381 Groth16 · piiFields={simProof.piiFields}
                      </div>
                      <div>active={simProof.statement.activeConsentedCount} · excluded={simProof.statement.revokedExcludedCount} · jurisdiction={simProof.statement.jurisdictions.join(",")}</div>
                      <div>consentRoot={simProof.statement.consentMerkleRoot.slice(0, 26)}...</div>
                      <div>revocationRoot={simProof.statement.revocationMerkleRoot.slice(0, 26)}...</div>
                      <div>claimDigest={simProof.claimDigest.slice(0, 26)}...</div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {activeTab === "studio" && (
            <div className="v2-card-dark" style={{ padding: 22 }}>
              {!isSignedIn || !authJwt ? (
                <div style={{ textAlign: "center", padding: "24px 12px" }}>
                  <h3 style={{ color: "#ffffff", marginBottom: 8 }}>Sign In to Manage Your Smart Contact Lists</h3>
                  <p style={{ color: "#b8d5e4", fontSize: "0.9rem", maxWidth: 560, margin: "0 auto 16px" }}>
                    View decrypted owner-only contacts backed by AES-256-GCM envelopes, download
                    auto-compliant HubSpot/Klaviyo/Mailchimp/CSV feeds, and prove live regulatory audit epochs.
                  </p>
                  <button type="button" className="v2-btn v2-btn-gold" onClick={onSignIn}>
                    Sign In to Compliance Studio →
                  </button>
                </div>
              ) : myDeployments.length === 0 ? (
                <div style={{ color: "#c2dbe8", fontSize: "0.9rem" }}>
                  No website deployments linked to your account yet. Connect a website first to start capturing timestamped opt-ins.
                </div>
              ) : (
                <div style={{ display: "grid", gap: 16 }}>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", justifyContent: "space-between" }}>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                      <select
                        className="ftd-input"
                        value={selectedDepId}
                        onChange={(e) => setSelectedDepId(e.target.value)}
                      >
                        {myDeployments.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.name} ({d.id.slice(0, 10)}...)
                          </option>
                        ))}
                      </select>
                      <input
                        className="ftd-input"
                        placeholder="Filter list slug..."
                        value={listFilter}
                        onChange={(e) => setListFilter(e.target.value)}
                      />
                      <select
                        className="ftd-input"
                        value={purposeFilter}
                        onChange={(e) => setPurposeFilter(e.target.value)}
                      >
                        <option value="">All purposes</option>
                        <option value="marketing_email">marketing_email</option>
                        <option value="analytics">analytics</option>
                        <option value="ai_training">ai_training</option>
                        <option value="product_updates">product_updates</option>
                        <option value="ad_personalization">ad_personalization</option>
                        <option value="data_union">data_union</option>
                      </select>
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                      <button type="button" className="v2-btn v2-btn-glass v2-btn-sm" onClick={() => void fetchStudioData()} disabled={loadingStudio}>
                        {loadingStudio ? "Refreshing..." : "Refresh"}
                      </button>
                      <button type="button" className="v2-btn v2-btn-gold v2-btn-sm" onClick={() => void handleProveLiveEpoch()} disabled={provingEpoch}>
                        {provingEpoch ? "Proving..." : "Prove Regulatory Audit Epoch"}
                      </button>
                    </div>
                  </div>

                  {overview && (
                    <div className="v2-grid-4">
                      <div style={{ background: "rgba(2,16,25,0.6)", padding: 14, borderRadius: 10 }}>
                        <div style={{ fontSize: "0.72rem", color: "#9ec0d4", textTransform: "uppercase" }}>Active Consents</div>
                        <div style={{ fontSize: "1.4rem", fontWeight: 800, color: "#6ee7b7" }}>{overview.totals.activeConsents}</div>
                      </div>
                      <div style={{ background: "rgba(2,16,25,0.6)", padding: 14, borderRadius: 10 }}>
                        <div style={{ fontSize: "0.72rem", color: "#9ec0d4", textTransform: "uppercase" }}>Revoked &amp; Erased</div>
                        <div style={{ fontSize: "1.4rem", fontWeight: 800, color: "#fca5a5" }}>{overview.totals.revokedConsents}</div>
                      </div>
                      <div style={{ background: "rgba(2,16,25,0.6)", padding: 14, borderRadius: 10 }}>
                        <div style={{ fontSize: "0.72rem", color: "#9ec0d4", textTransform: "uppercase" }}>Proved Audit Epochs</div>
                        <div style={{ fontSize: "1.4rem", fontWeight: 800, color: "#fde68a" }}>{overview.epochs.length}</div>
                      </div>
                      <div style={{ background: "rgba(2,16,25,0.6)", padding: 14, borderRadius: 10 }}>
                        <div style={{ fontSize: "0.72rem", color: "#9ec0d4", textTransform: "uppercase" }}>EU AI Act Ready</div>
                        <div style={{ fontSize: "1.4rem", fontWeight: 800, color: overview.readiness.euAiActReady ? "#6ee7b7" : "#fbbf24" }}>
                          {overview.readiness.euAiActReady ? "Yes ✓" : "Prove Epoch"}
                        </div>
                      </div>
                    </div>
                  )}

                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                    <button type="button" className="v2-btn v2-btn-primary v2-btn-sm" onClick={() => void handleExportContacts("csv")}>
                      Download CSV
                    </button>
                    <button type="button" className="v2-btn v2-btn-glass v2-btn-sm" onClick={() => void handleExportContacts("hubspot")}>
                      Export HubSpot JSON
                    </button>
                    <button type="button" className="v2-btn v2-btn-glass v2-btn-sm" onClick={() => void handleExportContacts("klaviyo")}>
                      Export Klaviyo JSON
                    </button>
                    <button type="button" className="v2-btn v2-btn-glass v2-btn-sm" onClick={() => void handleExportContacts("mailchimp")}>
                      Export Mailchimp JSON
                    </button>
                  </div>

                  <div style={{ display: "grid", gap: 8 }}>
                    {contacts.length === 0 ? (
                      <div style={{ fontSize: "0.84rem", color: "#9ec0d4", padding: 14, borderRadius: 10, border: "1px dashed rgba(158,192,212,0.3)" }}>
                        No active opt-in contacts yet for this deployment. Add <code>data-ftdp-compliance-list</code> to any form or call <code>FTDP.recordOptIn()</code>.
                      </div>
                    ) : (
                      contacts.slice(0, 25).map((c) => (
                        <div
                          key={c.consentId}
                          style={{
                            background: "rgba(2,16,25,0.6)",
                            border: "1px solid rgba(104,199,189,0.22)",
                            borderRadius: 10,
                            padding: "10px 12px",
                            display: "flex",
                            justifyContent: "space-between",
                            flexWrap: "wrap",
                            gap: 8,
                            fontSize: "0.8rem",
                          }}
                        >
                          <div>
                            <strong style={{ color: "#ffffff" }}>{c.email || c.subjectHash.slice(0, 18) + "..."}</strong>
                            {c.name ? ` · ${c.name}` : ""} · <span style={{ color: "#9ae8df" }}>{c.listSlug}</span> · {c.jurisdiction}
                            <div style={{ fontSize: "0.72rem", color: "#9ec0d4" }}>
                              {c.consentTimestampIso} · {c.purposes.join(", ")} · policy {c.policyVersion}
                            </div>
                          </div>
                          <button
                            type="button"
                            className="v2-btn v2-btn-glass v2-btn-sm"
                            onClick={() => handleCopy("Consent Proof Verify URL", c.verifyUrl)}
                          >
                            Copy Proof URL
                          </button>
                        </div>
                      ))
                    )}
                  </div>

                  {overview && overview.epochs.length > 0 && (
                    <div style={{ display: "grid", gap: 8 }}>
                      <div style={{ fontSize: "0.82rem", fontWeight: 700, color: "#fde68a" }}>Latest Regulatory Audit Epochs</div>
                      {overview.epochs.slice(0, 5).map((ep) => (
                        <div
                          key={ep.epochId}
                          style={{
                            background: "rgba(5,150,105,0.12)",
                            border: "1px solid rgba(52,211,153,0.3)",
                            borderRadius: 10,
                            padding: "10px 12px",
                            display: "flex",
                            justifyContent: "space-between",
                            flexWrap: "wrap",
                            alignItems: "center",
                            gap: 8,
                            fontSize: "0.78rem",
                          }}
                        >
                          <div>
                            <strong style={{ color: "#86efac" }}>{ep.epochId}</strong> · {ep.activeConsentedCount} active · {ep.revokedExcludedCount} excluded · {ep.proofByteLength} B Groth16
                          </div>
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                            <button
                              type="button"
                              className="v2-btn v2-btn-glass v2-btn-sm"
                              onClick={() => handleCopy("Epoch Verify URL", ep.verifyUrl)}
                            >
                              Copy Verify URL
                            </button>
                            {isSafeArweaveUrl(ep.arweaveUrl) && (
                              <a href={ep.arweaveUrl} target="_blank" rel="noopener noreferrer" className="v2-btn v2-btn-glass v2-btn-sm" style={{ textDecoration: "none" }}>
                                Arweave ↗
                              </a>
                            )}
                            {isSafeSolscanUrl(ep.solanaExplorerUrl) && (
                              <a href={ep.solanaExplorerUrl} target="_blank" rel="noopener noreferrer" className="v2-btn v2-btn-glass v2-btn-sm" style={{ textDecoration: "none" }}>
                                Solscan ↗
                              </a>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {activeTab === "verifier" && (
            <div className="v2-card-dark" style={{ padding: 22, display: "grid", gap: 14 }}>
              <h3 style={{ color: "#ffffff", margin: 0, fontSize: "1.1rem" }}>
                Public Regulator &amp; Auditor Verification Portal (0 Bytes PII)
              </h3>
              <form onSubmit={(e) => void handlePublicVerify(e)} style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                <input
                  className="ftd-input"
                  placeholder="Enter epochId (cmp_...) or consentProofHash (0x...)"
                  value={verifyQuery}
                  onChange={(e) => setVerifyQuery(e.target.value)}
                  style={{ flex: 1, minWidth: 260 }}
                />
                <button type="submit" className="v2-btn v2-btn-gold v2-btn-sm" disabled={verifyLoading}>
                  {verifyLoading ? "Verifying..." : "Verify Proof Live"}
                </button>
              </form>
              {verifyError && (
                <div style={{ padding: 12, borderRadius: 10, background: "rgba(239,68,68,0.18)", color: "#fca5a5", fontSize: "0.84rem" }}>
                  {verifyError}
                </div>
              )}
              {verifyResult && (
                <pre
                  style={{
                    margin: 0,
                    padding: 14,
                    borderRadius: 10,
                    background: "rgba(0,0,0,0.45)",
                    color: "#86efac",
                    fontSize: "0.76rem",
                    overflowX: "auto",
                  }}
                >
                  {JSON.stringify(verifyResult, null, 2)}
                </pre>
              )}
            </div>
          )}
        </div>
      </section>

      {/* ==================== SNIPPET v1.5.0 INTEGRATION ==================== */}
      <section className="v2-band v2-band-cream">
        <div className="v2-container">
          <span className="v2-eyebrow">Snippet v1.5.0 · Drop-In Compliance</span>
          <h2 className="v2-section-h2" style={{ marginBottom: 8 }}>
            Auto-Compliant Smart Contact Lists in 3 Lines of HTML
          </h2>
          <p className="v2-section-lead">
            Add <code>data-ftdp-compliance-list</code> to any newsletter, waitlist, or signup form —
            or call <code>FTDP.recordOptIn()</code> directly — and feed HubSpot, Klaviyo, Mailchimp,
            or internal AI pipelines strictly verified, opt-in-proven users.
          </p>

          <div className="v2-grid-2" style={{ marginBottom: 16 }}>
            <div className="v2-code-card" style={{ margin: 0 }}>
              <div className="v2-code-header">
                <span>1. Declarative HTML Form (Zero Extra JS)</span>
                <button
                  type="button"
                  onClick={() => handleCopy("HTML Compliance Form", declarativeHtmlSnippet)}
                  style={{ background: "none", border: "none", color: "#8ee0d6", fontWeight: 700, cursor: "pointer", fontSize: "0.74rem" }}
                >
                  Copy
                </button>
              </div>
              <pre className="v2-code-pre">{declarativeHtmlSnippet}</pre>
            </div>

            <div className="v2-code-card" style={{ margin: 0 }}>
              <div className="v2-code-header">
                <span>2. Programmatic JS API (v1.5.0)</span>
                <button
                  type="button"
                  onClick={() => handleCopy("FTDP v1.5.0 JS API", jsApiSnippet)}
                  style={{ background: "none", border: "none", color: "#8ee0d6", fontWeight: 700, cursor: "pointer", fontSize: "0.74rem" }}
                >
                  Copy
                </button>
              </div>
              <pre className="v2-code-pre">{jsApiSnippet}</pre>
            </div>
          </div>

          <div className="v2-code-card" style={{ margin: 0 }}>
            <div className="v2-code-header">
              <span>3. Feed SaaS CRM &amp; AI Pipelines (Auto-Compliant Smart Contact List Pull)</span>
              <button
                type="button"
                onClick={() => handleCopy("Smart Contact List cURL", saasPullSnippet)}
                style={{ background: "none", border: "none", color: "#8ee0d6", fontWeight: 700, cursor: "pointer", fontSize: "0.74rem" }}
              >
                Copy
              </button>
            </div>
            <pre className="v2-code-pre">{saasPullSnippet}</pre>
          </div>
        </div>
      </section>
    </main>
  );
}
