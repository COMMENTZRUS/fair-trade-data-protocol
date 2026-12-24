import React, { useState } from "react";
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
  const [capMaxReads, setCapMaxReads] = useState("50");
  const [capTtlHours, setCapTtlHours] = useState("24");
  const [issuedCap, setIssuedCap] = useState<Record<string, unknown> | null>(null);
  const [verifyTokenInput, setVerifyTokenInput] = useState("");
  const [verifyResult, setVerifyResult] = useState<Record<string, unknown> | null>(null);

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

  async function issueKeycard() {
    if (!isSignedIn) {
      onSignIn();
      return;
    }
    setBusy(true);
    try {
      const res = await api.agenticRequest<Record<string, unknown>>("/v1/access/capabilities/issue", {
        method: "POST",
        body: {
          res: capResource.trim(),
          act: ["read", "query", "delegate"],
          maxReads: Math.max(1, Number(capMaxReads) || 50),
          ttlSec: Math.max(60, (Number(capTtlHours) || 24) * 3600),
        },
      });
      setIssuedCap(res);
      if (typeof res.token === "string") setVerifyTokenInput(res.token);
      notify("Issued portable Ed25519 VIP Keycard (copy token once — only its hash is stored).");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not issue keycard", true);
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
                  placeholder="vault:living-history or private-union:pu_..."
                />
              </label>
              <label style={{ fontSize: "0.78rem", fontWeight: 700, color: "var(--v2-navy)" }}>
                Max Reads
                <input
                  className="ftd-input"
                  style={{ width: "100%", marginTop: 4 }}
                  value={capMaxReads}
                  onChange={(e) => setCapMaxReads(e.target.value)}
                />
              </label>
              <label style={{ fontSize: "0.78rem", fontWeight: 700, color: "var(--v2-navy)" }}>
                Expires In (Hours)
                <input
                  className="ftd-input"
                  style={{ width: "100%", marginTop: 4 }}
                  value={capTtlHours}
                  onChange={(e) => setCapTtlHours(e.target.value)}
                />
              </label>
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              <button type="button" className="v2-btn v2-btn-primary v2-btn-sm" disabled={busy} onClick={() => void issueKeycard()}>
                {isSignedIn ? "Issue Portable Keycard →" : "Sign In to Issue Keycard"}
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
                    `import { generateX25519KeyPair, sealZeroOperatorEnvelope, openZeroOperatorEnvelope } from "@ftdp/sdk";\n\nconst buyer = generateX25519KeyPair();\nconst { envelope, dekHex } = sealZeroOperatorEnvelope({ cohort: "solar" }, [{ recipientId: "buyer-1", publicKeyHex: buyer.publicKeyHex }], "private-union:pu_1");\n// Upload ONLY { envelope } to POST /v1/access/envelopes — never send dekHex or plaintext.`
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
