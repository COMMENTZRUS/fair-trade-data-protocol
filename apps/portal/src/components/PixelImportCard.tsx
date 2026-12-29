import React, { useState } from "react";
import { canAttachBearerToNode, cleanBaseUrl, safeNodeFetch } from "../lib/api";
import { DEFAULT_NODE_URL } from "../lib/constants";

interface PixelImportCardProps {
  nodeUrl?: string;
  allowCustomOriginJwt?: boolean;
  isSignedIn: boolean;
  authJwt?: string;
  onSignIn: () => void;
  copyText?: (label: string, text: string) => void;
  notify?: (text: string, isError?: boolean) => void;
}

const PUBLIC_UNIONS = [
  { id: "du_ecommerce_shopping_intent", label: "E-Commerce & Shopping Intent" },
  { id: "ftdp-panorama-behavioral-ad-union", label: "Panorama Behavioral & Shopping Intent" },
  { id: "du_topnews_crypto_pulse", label: "News, Media & Crypto Pulse" },
  { id: "du_ugc_creator_trends", label: "Creator & Community Trends" },
  { id: "du_ai_training_verified", label: "Verified AI Training & RAG" },
];

const PIXEL_NETWORKS = [
  { id: "meta", label: "Meta (Facebook / Instagram)" },
  { id: "google_ads", label: "Google Ads" },
  { id: "ga4", label: "Google Analytics 4" },
  { id: "x", label: "X (Twitter)" },
  { id: "tiktok", label: "TikTok" },
  { id: "reddit", label: "Reddit" },
  { id: "snap", label: "Snap" },
  { id: "linkedin", label: "LinkedIn" },
  { id: "custom", label: "Custom CSV / JSON" },
];

const SAMPLE_CSV = [
  "event,topic,email,phone,ip_address,fbp,fbclid,gclid,external_id,device,region,source,count",
  "AddToCart,streetwear,alice@example.com,+14155550101,203.0.113.5,fb.1.123.456,IwAR123abc,EAIaIQobChMI,cust_101,mobile,US-CA,instagram,2",
  "ViewContent,apparel,bob@example.com,+14155550102,198.51.100.7,fb.1.789.012,IwAR456def,,cust_102,desktop,US-NY,search,1",
  "Purchase,ebooks,carol@example.com,,192.0.2.8,,,EAIaIQobCh99,cust_103,mobile,US-TX,newsletter,1",
].join("\n");

interface ImportReceipt {
  unionId: string;
  network: string;
  decoupled: boolean;
  piiFields: number;
  importedCount: number;
  rejectedPiiRows: number;
  skippedInvalidRows: number;
  piiFieldsShredded: string[];
  trackerIdsStripped: string[];
  receiptHash: string;
}

export function PixelImportCard({
  nodeUrl,
  allowCustomOriginJwt,
  isSignedIn,
  authJwt,
  onSignIn,
  copyText,
  notify,
}: PixelImportCardProps) {
  const [unionId, setUnionId] = useState("du_ecommerce_shopping_intent");
  const [network, setNetwork] = useState("meta");
  const [inputText, setInputText] = useState(SAMPLE_CSV);
  const [consentAttested, setConsentAttested] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<ImportReceipt | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  async function handleImport(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setResult(null);
    if (!isSignedIn || !authJwt) {
      onSignIn();
      return;
    }
    if (!consentAttested) {
      setErrorMsg("Confirm lawful consent attestation before importing.");
      return;
    }
    const trimmed = inputText.trim();
    if (!trimmed) {
      setErrorMsg("Paste a CSV export or JSON array of pixel events.");
      return;
    }
    const base = cleanBaseUrl(nodeUrl || DEFAULT_NODE_URL);
    if (!canAttachBearerToNode(base, Boolean(allowCustomOriginJwt))) {
      setErrorMsg("Cannot send auth token to an untrusted custom node origin.");
      return;
    }

    let body: Record<string, unknown>;
    if (trimmed.startsWith("[")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (!Array.isArray(parsed)) throw new Error("JSON input must be an array of objects.");
        body = { network, consentAttested: true, rows: parsed };
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "Invalid JSON array.");
        return;
      }
    } else {
      body = { network, consentAttested: true, csvText: trimmed };
    }

    setSubmitting(true);
    try {
      const res = await safeNodeFetch(base, `/v1/unions/${encodeURIComponent(unionId)}/pixel-import`, {
        method: "POST",
        bearerToken: authJwt,
        allowCustomOriginJwt: Boolean(allowCustomOriginJwt),
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
      const json = (await res.json().catch(() => ({}))) as Partial<ImportReceipt> & { error?: string };
      if (!res.ok) {
        throw new Error(json.error || `Pixel import failed (HTTP ${res.status})`);
      }
      setResult(json as ImportReceipt);
      notify?.(`Imported ${json.importedCount ?? 0} zero-PII events into ${unionId}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Pixel import failed.";
      setErrorMsg(msg);
      notify?.(msg, true);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="v2-card" style={{ padding: 24, marginTop: 22, background: "#ffffff" }}>
      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "flex-start", gap: 12, marginBottom: 14 }}>
        <div>
          <span className="v2-pill aqua" style={{ marginBottom: 8 }}>PII Decoupler · Public Data Unions</span>
          <h3 style={{ fontFamily: "var(--ftd-font-body)", fontSize: "1.2rem", fontWeight: 700, color: "var(--v2-navy)", margin: "0 0 6px" }}>
            Import Pixel Data Into Public Unions (Zero PII Stored)
          </h3>
          <p style={{ fontSize: "0.88rem", color: "var(--v2-slate)", lineHeight: 1.5, margin: 0, maxWidth: 740 }}>
            Paste CSV or JSON event exports from Meta, Google Ads, GA4, X, TikTok, Reddit, Snap, or LinkedIn.
            Emails, phones, IPs, names, and tracker IDs (<code>fbclid</code>, <code>gclid</code>, <code>_fbp</code>, <code>_fbc</code>, <code>ttclid</code>)
            are shredded automatically; opaque visitor IDs are salted-SHA256 hashed and discarded. Any row with PII embedded in retained text is rejected fail-closed.
          </p>
        </div>
        <button
          type="button"
          className="v2-btn v2-btn-outline v2-btn-sm"
          onClick={() => {
            setInputText(SAMPLE_CSV);
            setErrorMsg(null);
            setResult(null);
          }}
        >
          Load Sample Export
        </button>
      </div>

      <form onSubmit={(e) => void handleImport(e)} style={{ display: "grid", gap: 12 }}>
        <div className="v2-grid-2" style={{ gap: 12 }}>
          <label style={{ display: "grid", gap: 4, fontSize: "0.82rem", fontWeight: 600, color: "var(--v2-navy)" }}>
            Target Public Data Union
            <select className="ftd-input" value={unionId} onChange={(e) => setUnionId(e.target.value)}>
              {PUBLIC_UNIONS.map((u) => (
                <option key={u.id} value={u.id}>{u.label}</option>
              ))}
            </select>
          </label>
          <label style={{ display: "grid", gap: 4, fontSize: "0.82rem", fontWeight: 600, color: "var(--v2-navy)" }}>
            Source Pixel Network
            <select className="ftd-input" value={network} onChange={(e) => setNetwork(e.target.value)}>
              {PIXEL_NETWORKS.map((n) => (
                <option key={n.id} value={n.id}>{n.label}</option>
              ))}
            </select>
          </label>
        </div>

        <label style={{ display: "grid", gap: 4, fontSize: "0.82rem", fontWeight: 600, color: "var(--v2-navy)" }}>
          Pixel Export (CSV with header row or JSON array — max 500 rows / 256 KB)
          <textarea
            className="ftd-input"
            rows={5}
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            placeholder="event,topic,device,region,count"
            style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: "0.78rem" }}
          />
        </label>

        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "0.84rem", color: "var(--v2-slate)", cursor: "pointer" }}>
          <input
            type="checkbox"
            checked={consentAttested}
            onChange={(e) => setConsentAttested(e.target.checked)}
          />
          <span>I attest these events were collected lawfully with consent and authorize FTDP to strip all PII &amp; tracker IDs prior to import.</span>
        </label>

        <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
          <button type="submit" className="v2-btn v2-btn-primary v2-btn-sm" disabled={submitting}>
            {isSignedIn
              ? submitting
                ? "Decoupling & Importing..."
                : "Decouple PII & Import to Public Union"
              : "Sign In to Import Pixel Data"}
          </button>
          <span style={{ fontSize: "0.78rem", color: "var(--v2-slate)" }}>
            Only aggregate <code>piiFields: 0</code> behavioral cohorts enter the union.
          </span>
        </div>
      </form>

      {errorMsg && (
        <div style={{ marginTop: 12, padding: "10px 14px", borderRadius: 8, background: "#fef2f2", color: "#991b1b", fontSize: "0.84rem" }}>
          {errorMsg}
        </div>
      )}

      {result && (
        <div style={{ marginTop: 14, padding: 14, borderRadius: 10, background: "#0b2232", color: "#e2e8f0", fontSize: "0.8rem" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 8 }}>
            <strong style={{ color: "#86efac" }}>
              ✓ Imported {result.importedCount} Zero-PII Events (piiFields: {result.piiFields})
            </strong>
            {copyText && (
              <button
                type="button"
                className="v2-copy-btn"
                onClick={() => copyText("Pixel Import Receipt", JSON.stringify(result, null, 2))}
              >
                Copy Receipt
              </button>
            )}
          </div>
          <div style={{ display: "grid", gap: 4, lineHeight: 1.5 }}>
            <div><strong>Shredded PII fields:</strong> {result.piiFieldsShredded.length ? result.piiFieldsShredded.join(", ") : "none present"}</div>
            <div><strong>Stripped tracker/click IDs:</strong> {result.trackerIdsStripped.length ? result.trackerIdsStripped.join(", ") : "none present"}</div>
            <div><strong>Rejected rows (embedded PII in text):</strong> {result.rejectedPiiRows} · <strong>Skipped invalid:</strong> {result.skippedInvalidRows}</div>
            <div><strong>Receipt Hash:</strong> <code style={{ color: "#fde09b", wordBreak: "break-all" }}>{result.receiptHash}</code></div>
          </div>
        </div>
      )}
    </div>
  );
}
