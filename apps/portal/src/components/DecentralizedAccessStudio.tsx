import React, { useEffect, useState } from "react";
import { FtdpApiClient } from "../lib/api";

interface DecentralizedAccessStudioProps {
  api: FtdpApiClient;
  isSignedIn: boolean;
  activePrivateUnionId?: string;
  onSignIn: () => void;
  copyText: (label: string, text: string) => void;
  notify: (text: string, isError?: boolean) => void;
}

type StudioTab = "keycards" | "envelopes" | "solana-pda";

const CAPABILITY_ACTIONS = [
  "read",
  "query",
  "stream",
  "compute",
  "decrypt_envelope",
  "delegate",
] as const;

export function DecentralizedAccessStudio({
  api,
  isSignedIn,
  activePrivateUnionId,
  onSignIn,
  copyText,
  notify,
}: DecentralizedAccessStudioProps) {
  const [tab, setTab] = useState<StudioTab>("keycards");
  const [busy, setBusy] = useState(false);

  // Tab 1: Portable VIP Keycards (Ed25519 UCAN capability chains)
  const [issuerInfo, setIssuerInfo] = useState<Record<string, unknown> | null>(null);
  const [capResource, setCapResource] = useState(
    activePrivateUnionId ? `private-union:${activePrivateUnionId}` : "vault:living-history"
  );
  const [capActions, setCapActions] = useState<string[]>([
    "read",
    "query",
    "decrypt_envelope",
    "delegate",
  ]);
  const [capMaxReads, setCapMaxReads] = useState("50");
  const [capTtlHours, setCapTtlHours] = useState("24");
  const [issuedCap, setIssuedCap] = useState<Record<string, unknown> | null>(null);
  const [verifyTokenInput, setVerifyTokenInput] = useState("");
  const [verifyResult, setVerifyResult] = useState<Record<string, unknown> | null>(null);
  const [capabilities, setCapabilities] = useState<Array<Record<string, unknown>>>([]);
  const [delegateParentToken, setDelegateParentToken] = useState("");
  const [delegateAud, setDelegateAud] = useState("");
  const [delegateResource, setDelegateResource] = useState("");
  const [delegateMaxReads, setDelegateMaxReads] = useState("10");
  const [delegateTtlHours, setDelegateTtlHours] = useState("12");
  const [delegatedCap, setDelegatedCap] = useState<Record<string, unknown> | null>(null);

  useEffect(() => {
    if (activePrivateUnionId) {
      setCapResource(`private-union:${activePrivateUnionId}`);
    }
  }, [activePrivateUnionId]);

  // Tab 2: Zero-Operator Sealed Envelopes
  const [envelopes, setEnvelopes] = useState<Array<Record<string, unknown>>>([]);
  const [envLoaded, setEnvLoaded] = useState(false);

  // Tab 3: Solana AccessGrant Companion PDA Lookup
  const [solUnionId, setSolUnionId] = useState("ftdp-panorama-behavioral-ad-union");
  const [solBuyerPubkey, setSolBuyerPubkey] = useState("");
  const [solVerifyOnChain, setSolVerifyOnChain] = useState(false);
  const [solResult, setSolResult] = useState<Record<string, unknown> | null>(null);

  async function loadIssuer() {
    setBusy(true);
    try {
      const res = await api.agenticRequest<Record<string, unknown>>("/v1/access/issuer");
      setIssuerInfo(res);
      notify("Loaded node Ed25519 issuer key & trusted federation roots.");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not reach /v1/access/issuer", true);
    } finally {
      setBusy(false);
    }
  }

  function toggleAction(action: string) {
    setCapActions((prev) =>
      prev.includes(action) ? prev.filter((a) => a !== action) : [...prev, action]
    );
  }

  function parsePositiveInt(raw: string, label: string, min: number): number | null {
    const trimmed = raw.trim();
    if (!trimmed) {
      notify(`${label} is required.`, true);
      return null;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < min) {
      notify(`${label} must be an integer >= ${min}.`, true);
      return null;
    }
    return parsed;
  }

  function parsePositiveTtlSec(rawHours: string): number | null {
    const trimmed = rawHours.trim();
    if (!trimmed) {
      notify("Expiry (hours) is required.", true);
      return null;
    }
    const hours = Number(trimmed);
    if (!Number.isFinite(hours) || hours <= 0) {
      notify("Expiry (hours) must be a positive number.", true);
      return null;
    }
    const ttlSec = Math.floor(hours * 3600);
    if (ttlSec < 60) {
      notify("Expiry must be at least 60 seconds (0.017 hours).", true);
      return null;
    }
    return ttlSec;
  }

  async function loadCapabilities() {
    if (!isSignedIn) {
      onSignIn();
      return;
    }
    setBusy(true);
    try {
      const res = await api.agenticRequest<{ data?: Array<Record<string, unknown>> }>("/v1/access/capabilities");
      setCapabilities(Array.isArray(res.data) ? res.data : []);
      notify("Loaded issued capability keycards.");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not load capabilities", true);
    } finally {
      setBusy(false);
    }
  }

  async function issueKeycard() {
    if (!isSignedIn) {
      onSignIn();
      return;
    }
    const cleanRes = capResource.trim();
    if (!cleanRes) {
      notify("Resource URI is required.", true);
      return;
    }
    if (capActions.length === 0) {
      notify("Select at least one capability action.", true);
      return;
    }
    const maxReads = parsePositiveInt(capMaxReads, "Max Reads", 1);
    if (maxReads === null) return;
    const ttlSec = parsePositiveTtlSec(capTtlHours);
    if (ttlSec === null) return;

    setBusy(true);
    try {
      const res = await api.agenticRequest<Record<string, unknown>>("/v1/access/capabilities/issue", {
        method: "POST",
        body: {
          res: cleanRes,
          act: capActions,
          maxReads,
          ttlSec,
        },
      });
      setIssuedCap(res);
      if (typeof res.token === "string") {
        setVerifyTokenInput(res.token);
        setDelegateParentToken(res.token);
      }
      notify("Issued portable Ed25519 VIP Keycard (copy token once — only its hash is stored).");
      void loadCapabilities();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not issue keycard", true);
    } finally {
      setBusy(false);
    }
  }

  async function delegateKeycard() {
    if (!isSignedIn) {
      onSignIn();
      return;
    }
    if (!delegateParentToken.trim() || !delegateAud.trim()) {
      notify("Parent token and recipient Ed25519 audience pubkey are required.", true);
      return;
    }
    if (capActions.length === 0) {
      notify("Select at least one capability action to delegate.", true);
      return;
    }
    const maxReads = parsePositiveInt(delegateMaxReads, "Delegated Max Reads", 1);
    if (maxReads === null) return;
    const ttlSec = parsePositiveTtlSec(delegateTtlHours);
    if (ttlSec === null) return;

    setBusy(true);
    try {
      const body: Record<string, unknown> = {
        parentToken: delegateParentToken.trim(),
        aud: delegateAud.trim(),
        act: capActions,
        maxReads,
        exp: Math.floor(Date.now() / 1000) + ttlSec,
      };
      if (delegateResource.trim()) body.res = delegateResource.trim();
      const res = await api.agenticRequest<Record<string, unknown>>("/v1/access/capabilities/delegate", {
        method: "POST",
        body,
      });
      setDelegatedCap(res);
      if (typeof res.token === "string") setVerifyTokenInput(res.token);
      notify("Delegated narrower child keycard (revoking the parent invalidates this child).");
      void loadCapabilities();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not delegate keycard", true);
    } finally {
      setBusy(false);
    }
  }

  async function revokeKeycard(capId: string) {
    if (!isSignedIn) {
      onSignIn();
      return;
    }
    setBusy(true);
    try {
      await api.agenticRequest(`/v1/access/capabilities/${encodeURIComponent(capId)}/revoke`, {
        method: "POST",
      });
      notify(`Revoked keycard ${capId} (and all delegated child cards).`);
      void loadCapabilities();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not revoke keycard", true);
    } finally {
      setBusy(false);
    }
  }

  async function verifyKeycard() {
    if (!verifyTokenInput.trim()) return;
    setBusy(true);
    try {
      const res = await api.agenticRequest<Record<string, unknown>>("/v1/access/capabilities/verify", {
        method: "POST",
        body: { token: verifyTokenInput.trim() },
      });
      setVerifyResult(res);
      notify(res.valid ? "Keycard signature, scope & revocation check passed!" : String(res.reason || "Keycard rejected"), !res.valid);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Verification failed", true);
    } finally {
      setBusy(false);
    }
  }

  async function loadEnvelopes() {
    if (!isSignedIn) {
      onSignIn();
      return;
    }
    setBusy(true);
    try {
      const res = await api.agenticRequest<{ data?: Array<Record<string, unknown>> }>("/v1/access/envelopes");
      setEnvelopes(Array.isArray(res.data) ? res.data : []);
      setEnvLoaded(true);
      notify("Loaded zero-operator sealed envelopes.");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not load sealed envelopes", true);
    } finally {
      setBusy(false);
    }
  }

  async function lookupSolanaPda() {
    if (!solBuyerPubkey.trim()) {
      notify("Enter a valid Solana wallet address first.", true);
      return;
    }
    setBusy(true);
    try {
      const qs = solVerifyOnChain ? "?verifyOnChain=true" : "";
      const res = await api.agenticRequest<{ data?: Record<string, unknown> }>(
        `/v1/access/solana-grant/${encodeURIComponent(solUnionId)}/${encodeURIComponent(solBuyerPubkey.trim())}${qs}`
      );
      setSolResult(res.data || res);
      notify("Derived companion Solana AccessGrant PDA & instruction plan.");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Invalid Solana address or lookup failed", true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="v2-band v2-band-sand" id="decentralized-access-control">
      <div className="v2-container">
        <div style={{ marginBottom: 18 }}>
          <span className="v2-eyebrow">No Lit Protocol · No SourceHub · 100% USDC</span>
          <h2 className="v2-section-h2" style={{ marginBottom: 6 }}>
            Decentralized Access Control Studio
          </h2>
          <p className="v2-section-lead" style={{ maxWidth: 780, marginBottom: 0 }}>
            Control who can read private cohorts and vaults directly with portable signed keycards, client-side
            sealed-envelope encryption, and Solana permission receipts — with zero extra blockchains or utility tokens.
          </p>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 20 }} role="tablist" aria-label="Access control tools">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "keycards"}
            className={`v2-btn v2-btn-sm ${tab === "keycards" ? "v2-btn-primary" : "v2-btn-outline"}`}
            onClick={() => setTab("keycards")}
          >
            1. Portable VIP Keycards
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "envelopes"}
            className={`v2-btn v2-btn-sm ${tab === "envelopes" ? "v2-btn-primary" : "v2-btn-outline"}`}
            onClick={() => setTab("envelopes")}
          >
            2. Sealed-Envelope Sharing
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "solana-pda"}
            className={`v2-btn v2-btn-sm ${tab === "solana-pda" ? "v2-btn-primary" : "v2-btn-outline"}`}
            onClick={() => setTab("solana-pda")}
          >
            3. Solana Permission Receipt
          </button>
        </div>

        {tab === "keycards" && (
          <div className="v2-card" style={{ padding: 22, display: "flex", flexDirection: "column", gap: 16 }}>
            <div>
              <h3 style={{ margin: "0 0 6px", color: "var(--v2-navy)" }}>Portable Ed25519 Keycards (UCAN-Style Delegation)</h3>
              <p style={{ margin: 0, fontSize: "0.88rem", color: "var(--v2-slate)", lineHeight: 1.55 }}>
                Any independent FTDP server can verify these signed tokens locally in under 1 millisecond. Delegate narrower
                sub-keycards to teammates or AI agents — canceling the parent card or broadcasting a Solana Force-Revoke
                instantly cancels every child card.
              </p>
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" disabled={busy} onClick={() => void loadIssuer()}>
                Inspect Node Issuer Key
              </button>
            </div>

            {issuerInfo && (
              <div className="v2-code-card" style={{ margin: 0 }}>
                <div className="v2-code-header">
                  <span>Trusted Capability Issuer</span>
                  <button type="button" className="v2-copy-btn" onClick={() => copyText("Issuer JSON", JSON.stringify(issuerInfo, null, 2))}>
                    Copy
                  </button>
                </div>
                <pre className="v2-code-pre">{JSON.stringify(issuerInfo, null, 2)}</pre>
              </div>
            )}

            <div className="v2-grid-3" style={{ gap: 10 }}>
              <label style={{ fontSize: "0.78rem", fontWeight: 700, color: "var(--v2-navy)" }}>
                Resource URI
                <input
                  className="ftd-input"
                  style={{ width: "100%", marginTop: 4 }}
                  value={capResource}
                  onChange={(e) => setCapResource(e.target.value)}
                  placeholder="union:<id>, private-union:<id>, clean-room:<id>, envelope:<id>, or vault:living-history"
                />
              </label>
              <label style={{ fontSize: "0.78rem", fontWeight: 700, color: "var(--v2-navy)" }}>
                Max Reads
                <input
                  className="ftd-input"
                  type="number"
                  min={1}
                  step={1}
                  style={{ width: "100%", marginTop: 4 }}
                  value={capMaxReads}
                  onChange={(e) => setCapMaxReads(e.target.value)}
                />
              </label>
              <label style={{ fontSize: "0.78rem", fontWeight: 700, color: "var(--v2-navy)" }}>
                Expires In (Hours)
                <input
                  className="ftd-input"
                  type="number"
                  min={0.02}
                  step="any"
                  style={{ width: "100%", marginTop: 4 }}
                  value={capTtlHours}
                  onChange={(e) => setCapTtlHours(e.target.value)}
                />
              </label>
            </div>

            <fieldset style={{ border: "1px solid var(--v2-border)", borderRadius: 10, padding: "10px 12px", margin: 0 }}>
              <legend style={{ fontSize: "0.76rem", fontWeight: 700, color: "var(--v2-navy)", padding: "0 6px" }}>
                Allowed Capability Actions (include decrypt_envelope for Sealed Envelopes)
              </legend>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                {CAPABILITY_ACTIONS.map((act) => {
                  const checked = capActions.includes(act);
                  return (
                    <label
                      key={act}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 6,
                        fontSize: "0.78rem",
                        padding: "4px 10px",
                        borderRadius: 999,
                        border: `1px solid ${checked ? "#124E73" : "var(--v2-border)"}`,
                        background: checked ? "#EEF6FB" : "#FAF7F0",
                        cursor: "pointer",
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleAction(act)}
                      />
                      <code>{act}</code>
                    </label>
                  );
                })}
              </div>
            </fieldset>

            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              <button type="button" className="v2-btn v2-btn-primary v2-btn-sm" disabled={busy} onClick={() => void issueKeycard()}>
                {isSignedIn ? "Issue Portable Keycard →" : "Sign In to Issue Keycard"}
              </button>
              <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" disabled={busy} onClick={() => void loadCapabilities()}>
                Load My Keycards
              </button>
            </div>

            {issuedCap && (
              <div className="v2-code-card" style={{ margin: 0 }}>
                <div className="v2-code-header">
                  <span>Issued Keycard (Shown Once — Header: x-ftdp-capability)</span>
                  <button
                    type="button"
                    className="v2-copy-btn"
                    onClick={() => copyText("Capability Token", String(issuedCap.token || JSON.stringify(issuedCap)))}
                  >
                    Copy Token
                  </button>
                </div>
                <pre className="v2-code-pre">{JSON.stringify(issuedCap, null, 2)}</pre>
              </div>
            )}

            <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingTop: 10, borderTop: "1px solid var(--v2-border)" }}>
              <strong style={{ fontSize: "0.86rem", color: "var(--v2-navy)" }}>
                Delegate Narrower Sub-Keycard (POST /v1/access/capabilities/delegate)
              </strong>
              <p style={{ margin: 0, fontSize: "0.78rem", color: "var(--v2-slate)" }}>
                Note: server-side delegation requires a dev node with explicit delegation enabled, or pass your own client-signed delegated token via <code>@ftdp/sdk</code>.
              </p>
              <div className="v2-grid-2" style={{ gap: 8 }}>
                <input
                  className="ftd-input"
                  placeholder="Parent ftdp_cap_v1... token"
                  value={delegateParentToken}
                  onChange={(e) => setDelegateParentToken(e.target.value)}
                />
                <input
                  className="ftd-input"
                  placeholder="Recipient Ed25519 audience pubkey (Base58)"
                  value={delegateAud}
                  onChange={(e) => setDelegateAud(e.target.value)}
                />
              </div>
              <div className="v2-grid-3" style={{ gap: 8 }}>
                <input
                  className="ftd-input"
                  placeholder="Optional narrowed resource URI"
                  value={delegateResource}
                  onChange={(e) => setDelegateResource(e.target.value)}
                />
                <input
                  className="ftd-input"
                  type="number"
                  min={1}
                  step={1}
                  placeholder="Max Reads"
                  value={delegateMaxReads}
                  onChange={(e) => setDelegateMaxReads(e.target.value)}
                />
                <input
                  className="ftd-input"
                  type="number"
                  min={0.02}
                  step="any"
                  placeholder="TTL (hours)"
                  value={delegateTtlHours}
                  onChange={(e) => setDelegateTtlHours(e.target.value)}
                />
              </div>
              <div>
                <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" disabled={busy} onClick={() => void delegateKeycard()}>
                  Delegate Sub-Keycard →
                </button>
              </div>
              {delegatedCap && (
                <div className="v2-code-card" style={{ margin: 0 }}>
                  <div className="v2-code-header">
                    <span>Delegated Child Keycard</span>
                    <button
                      type="button"
                      className="v2-copy-btn"
                      onClick={() => copyText("Delegated Token", String(delegatedCap.token || JSON.stringify(delegatedCap)))}
                    >
                      Copy Token
                    </button>
                  </div>
                  <pre className="v2-code-pre">{JSON.stringify(delegatedCap, null, 2)}</pre>
                </div>
              )}
            </div>

            {capabilities.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6, paddingTop: 10, borderTop: "1px solid var(--v2-border)" }}>
                <strong style={{ fontSize: "0.86rem", color: "var(--v2-navy)" }}>My Issued Keycards</strong>
                {capabilities.slice(0, 10).map((cap) => {
                  const id = String(cap.id || "");
                  const revoked = Boolean(cap.revokedAt);
                  return (
                    <div
                      key={id}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 8,
                        flexWrap: "wrap",
                        padding: "8px 10px",
                        borderRadius: 8,
                        background: revoked ? "#FEF2F2" : "#FAF7F0",
                        border: `1px solid ${revoked ? "#FECACA" : "var(--v2-border)"}`,
                        fontSize: "0.78rem",
                      }}
                    >
                      <div>
                        <code>{id}</code> · <strong>{String(cap.res || "")}</strong> · acts: {Array.isArray(cap.act) ? cap.act.join(", ") : ""}
                        <div style={{ fontSize: "0.72rem", color: "var(--v2-slate)" }}>
                          reads: {String(cap.readsUsed ?? 0)}{cap.maxReads !== undefined ? `/${String(cap.maxReads)}` : ""}{revoked ? " · REVOKED" : ""}
                        </div>
                      </div>
                      {!revoked && id && (
                        <button
                          type="button"
                          className="v2-btn v2-btn-outline v2-btn-sm"
                          disabled={busy}
                          onClick={() => void revokeKeycard(id)}
                        >
                          Revoke
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", paddingTop: 8, borderTop: "1px solid var(--v2-border)" }}>
              <input
                className="ftd-input"
                style={{ flex: "1 1 300px" }}
                placeholder="Paste any ftdp_cap_v1... token to verify signature, expiry & revocations"
                value={verifyTokenInput}
                onChange={(e) => setVerifyTokenInput(e.target.value)}
              />
              <button type="button" className="v2-btn v2-btn-gold v2-btn-sm" disabled={busy || !verifyTokenInput.trim()} onClick={() => void verifyKeycard()}>
                Verify Keycard
              </button>
            </div>

            {verifyResult && (
              <div className="v2-code-card" style={{ margin: 0 }}>
                <div className="v2-code-header">
                  <span>Verification Result</span>
                </div>
                <pre className="v2-code-pre">{JSON.stringify(verifyResult, null, 2)}</pre>
              </div>
            )}
          </div>
        )}

        {tab === "envelopes" && (
          <div className="v2-card" style={{ padding: 22, display: "flex", flexDirection: "column", gap: 14 }}>
            <h3 style={{ margin: 0, color: "var(--v2-navy)" }}>Zero-Operator X25519 Sealed Envelopes</h3>
            <p style={{ margin: 0, fontSize: "0.88rem", color: "var(--v2-slate)", lineHeight: 1.55 }}>
              Lock private datasets or memory bundles on your own device with AES-256-GCM, then seal a copy of just the
              32-byte safe key inside an envelope only your buyer&apos;s X25519 key can open. FTDP servers reject any
              plaintext or unwrapped key upload automatically — not even FTDP can read what is inside.
            </p>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button type="button" className="v2-btn v2-btn-primary v2-btn-sm" disabled={busy} onClick={() => void loadEnvelopes()}>
                {isSignedIn ? "Load My Sealed Envelopes" : "Sign In to View Envelopes"}
              </button>
              <button
                type="button"
                className="v2-btn v2-btn-outline v2-btn-sm"
                onClick={() =>
                  copyText(
                    "SDK Sealed-Envelope Example",
                    `import { generateX25519KeyPair, sealZeroOperatorEnvelope, openZeroOperatorEnvelope } from "@ftdp/sdk";\n\nconst buyer = generateX25519KeyPair();\nconst resourceId = "private-union:pu_1";\nconst label = "Solar Cohort Q4 Envelope"; // 1-120 chars; ZERO PII allowed in label or resourceId\nconst { envelope, dekHex } = sealZeroOperatorEnvelope(\n  { cohort: "solar" },\n  [{ recipientId: "buyer-1", publicKeyHex: buyer.publicKeyHex }],\n  resourceId\n);\n// Upload ONLY { label, resourceId, envelope } to POST /v1/access/envelopes — NEVER send dekHex or plaintext.`
                  )
                }
              >
                Copy @ftdp/sdk Code Example
              </button>
            </div>
            {envLoaded && (
              envelopes.length === 0 ? (
                <p style={{ fontSize: "0.85rem", color: "var(--v2-slate)", margin: 0 }}>
                  No sealed envelopes stored yet for this account. Use <code>@ftdp/sdk</code> to seal client-side and post to <code>/v1/access/envelopes</code>.
                </p>
              ) : (
                <div className="v2-code-card" style={{ margin: 0 }}>
                  <div className="v2-code-header"><span>Stored Ciphertext Envelopes (0 Plaintext)</span></div>
                  <pre className="v2-code-pre">{JSON.stringify(envelopes, null, 2)}</pre>
                </div>
              )
            )}
          </div>
        )}

        {tab === "solana-pda" && (
          <div className="v2-card" style={{ padding: 22, display: "flex", flexDirection: "column", gap: 14 }}>
            <h3 style={{ margin: 0, color: "var(--v2-navy)" }}>Solana On-Chain AccessGrant Companion PDA</h3>
            <p style={{ margin: 0, fontSize: "0.88rem", color: "var(--v2-slate)", lineHeight: 1.55 }}>
              Derives the exact companion permission PDA (<code>[&quot;access_grant&quot;, splitter, buyer]</code>) next to your
              live Solana USDC MultiSplitter — putting payment, permission scope, expiry, and revocation on one chain
              without altering any existing Mainnet account layout.
            </p>
            <div className="v2-grid-2" style={{ gap: 12 }}>
              <label style={{ fontSize: "0.78rem", fontWeight: 700, color: "var(--v2-navy)" }}>
                Data Union
                <select className="ftd-input" style={{ width: "100%", marginTop: 4 }} value={solUnionId} onChange={(e) => setSolUnionId(e.target.value)}>
                  <option value="ftdp-panorama-behavioral-ad-union">Panorama Behavioral &amp; Shopping Intent</option>
                  <option value="du_ecommerce_shopping_intent">E-Commerce &amp; Shopping Intent</option>
                  <option value="du_ai_training_verified">Verified AI Training &amp; RAG</option>
                  <option value="du_topnews_crypto_pulse">News, Media &amp; Crypto Pulse</option>
                  <option value="du_ugc_creator_trends">Creator &amp; Community Trends</option>
                </select>
              </label>
              <label style={{ fontSize: "0.78rem", fontWeight: 700, color: "var(--v2-navy)" }}>
                Buyer Solana Wallet (Base58)
                <input
                  className="ftd-input"
                  style={{ width: "100%", marginTop: 4 }}
                  placeholder="Enter 32-byte Solana public key..."
                  value={solBuyerPubkey}
                  onChange={(e) => setSolBuyerPubkey(e.target.value)}
                />
              </label>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: "0.84rem", color: "var(--v2-slate)" }}>
                <input type="checkbox" checked={solVerifyOnChain} onChange={(e) => setSolVerifyOnChain(e.target.checked)} />
                Check live Solana RPC state
              </label>
              <button type="button" className="v2-btn v2-btn-primary v2-btn-sm" disabled={busy} onClick={() => void lookupSolanaPda()}>
                Derive PDA &amp; Instruction Plan →
              </button>
            </div>
            {solResult && (
              <div className="v2-code-card" style={{ margin: 0 }}>
                <div className="v2-code-header">
                  <span>Companion AccessGrant PDA &amp; Ready-to-Sign Instructions</span>
                  <button type="button" className="v2-copy-btn" onClick={() => copyText("Solana AccessGrant PDA", JSON.stringify(solResult, null, 2))}>
                    Copy JSON
                  </button>
                </div>
                <pre className="v2-code-pre">{JSON.stringify(solResult, null, 2)}</pre>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
