import React, { useState } from "react";
import { FtdpApiClient } from "../../lib/api";

type ConnectorTab = "plausible" | "ga4" | "shopify" | "cli";

interface ConnectorSyncResponse {
  accepted: boolean;
  connector: "plausible" | "ga4" | "shopify";
  importedCount: number;
  skippedDuplicates: number;
  rowsFetched: number;
  totalDeploymentRecords: number;
  merkleRoot: string;
  leafCount: number;
  piiFieldsShredded: string[];
  credentialsStored: false;
  piiFields: 0;
}

interface AutoBackfillConnectorsCardProps {
  api: FtdpApiClient;
  deploymentId: string;
  siteName: string;
  onImportComplete: () => void;
  notify: (text: string, isError?: boolean) => void;
}

export function AutoBackfillConnectorsCard(props: AutoBackfillConnectorsCardProps) {
  const [activeConnector, setActiveConnector] = useState<ConnectorTab>("plausible");
  const [syncing, setSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState<ConnectorSyncResponse | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  // Plausible fields
  const [plausibleSiteId, setPlausibleSiteId] = useState("");
  const [plausibleApiKey, setPlausibleApiKey] = useState("");
  const [plausiblePeriod, setPlausiblePeriod] = useState<"30d" | "6mo" | "12mo">("6mo");
  const [plausibleBaseUrl, setPlausibleBaseUrl] = useState("https://plausible.io");

  // GA4 fields
  const [ga4PropertyId, setGa4PropertyId] = useState("");
  const [ga4AuthMode, setGa4AuthMode] = useState<"oauth" | "service_account">("oauth");
  const [ga4AccessToken, setGa4AccessToken] = useState("");
  const [ga4ServiceJson, setGa4ServiceJson] = useState("");
  const [ga4Days, setGa4Days] = useState<number>(90);

  // Shopify fields
  const [shopifyDomain, setShopifyDomain] = useState("");
  const [shopifyToken, setShopifyToken] = useState("");
  const [shopifyDays, setShopifyDays] = useState<number>(90);

  // CLI format
  const [cliFormat, setCliFormat] = useState<"nginx" | "cloudflare" | "vercel">("nginx");
  const [cliCopied, setCliCopied] = useState(false);

  const cliCommand =
    cliFormat === "nginx"
      ? `npx @ftdp/import --file /var/log/nginx/access.log --format nginx --deployment ${props.deploymentId} --token $FTDP_TOKEN`
      : cliFormat === "cloudflare"
      ? `npx @ftdp/import --file ./cloudflare-logpush.jsonl --format cloudflare --deployment ${props.deploymentId} --token $FTDP_TOKEN`
      : `npx @ftdp/import --file ./vercel-logs.jsonl --format vercel --deployment ${props.deploymentId} --token $FTDP_TOKEN`;

  const runBackfill = async (payload: Record<string, unknown>) => {
    setSyncing(true);
    setSyncError(null);
    setSyncResult(null);
    try {
      const res = await props.api.agenticRequest<ConnectorSyncResponse>(
        `/api/v1/deployments/${encodeURIComponent(props.deploymentId)}/import/connector`,
        { method: "POST", body: payload }
      );
      setSyncResult(res);
      // Immediately clear secret fields from browser memory after successful one-shot backfill
      setPlausibleApiKey("");
      setGa4AccessToken("");
      setGa4ServiceJson("");
      setShopifyToken("");
      props.notify(
        `Backfilled ${res.importedCount} zero-PII events from ${res.connector.toUpperCase()} (${res.skippedDuplicates} duplicates skipped).`
      );
      props.onImportComplete();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setSyncError(msg);
      props.notify(msg, true);
    } finally {
      setSyncing(false);
    }
  };

  const copyCli = async () => {
    try {
      await navigator.clipboard.writeText(cliCommand);
      setCliCopied(true);
      props.notify("Copied @ftdp/import command to clipboard.");
      setTimeout(() => setCliCopied(false), 2000);
    } catch {
      props.notify("Copy failed — select and copy the command manually.", true);
    }
  };

  return (
    <section className="ftd-viz-card" style={{ padding: "1.5em" }}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          flexWrap: "wrap",
          gap: 10,
          marginBottom: "1em",
        }}
      >
        <div>
          <h2 style={{ color: "var(--ftd-heading-light)", margin: "0 0 4px", fontSize: "1.22rem" }}>
            1-Click Automated Historical Backfill (No Manual CSV Downloads)
          </h2>
          <p style={{ color: "var(--ftd-text-light-muted)", fontSize: "0.86rem", margin: 0, maxWidth: 760 }}>
            Pull 1–12 months of historical traffic directly from Plausible, Google Analytics 4, Shopify,
            or your server logs. Credentials are used strictly in-memory for one-shot backfill and are{" "}
            <strong>never saved to disk</strong>. All PII is shredded before entering your Data Union.
          </p>
        </div>
        <span
          className="ftd-badge"
          style={{ fontSize: "0.72rem", padding: "5px 10px", background: "#ecfdf5", color: "#065f46" }}
        >
          ✓ Zero Credentials Stored · piiFields: 0
        </span>
      </div>

      {/* Connector Selector Pills */}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: "1.1em" }}>
        {(
          [
            { id: "plausible", label: "Plausible Analytics API" },
            { id: "ga4", label: "Google Analytics 4 (GA4) API" },
            { id: "shopify", label: "Shopify Read-Only API" },
            { id: "cli", label: "1-Command Log CLI (@ftdp/import)" },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            className={`ftd-btn ftd-btn-sm ${activeConnector === tab.id ? "ftd-btn-primary" : "ftd-btn-outline"}`}
            onClick={() => {
              setActiveConnector(tab.id);
              setSyncError(null);
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* ==================== 1. PLAUSIBLE ANALYTICS API ==================== */}
      {activeConnector === "plausible" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void runBackfill({
              connector: "plausible",
              siteId: plausibleSiteId.trim(),
              apiKey: plausibleApiKey.trim(),
              period: plausiblePeriod,
              baseUrl: plausibleBaseUrl.trim() || "https://plausible.io",
            });
          }}
          style={{ display: "grid", gap: 12 }}
        >
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 10 }}>
            <div>
              <label style={{ display: "block", fontSize: "0.76rem", fontWeight: 700, marginBottom: 4 }}>
                Plausible Site Domain
              </label>
              <input
                type="text"
                required
                className="ftd-input"
                placeholder="topnews.example.com"
                value={plausibleSiteId}
                onChange={(e) => setPlausibleSiteId(e.target.value)}
              />
            </div>
            <div>
              <label style={{ display: "block", fontSize: "0.76rem", fontWeight: 700, marginBottom: 4 }}>
                Read-Only Plausible API Key
              </label>
              <input
                type="password"
                required
                className="ftd-input mono"
                placeholder="Paste Stats API key (never stored)"
                value={plausibleApiKey}
                onChange={(e) => setPlausibleApiKey(e.target.value)}
              />
            </div>
            <div>
              <label style={{ display: "block", fontSize: "0.76rem", fontWeight: 700, marginBottom: 4 }}>
                Backfill Window
              </label>
              <select
                className="ftd-input"
                value={plausiblePeriod}
                onChange={(e) => setPlausiblePeriod(e.target.value as "30d" | "6mo" | "12mo")}
              >
                <option value="30d">Last 30 Days</option>
                <option value="6mo">Last 6 Months</option>
                <option value="12mo">Last 12 Months</option>
              </select>
            </div>
            <div>
              <label style={{ display: "block", fontSize: "0.76rem", fontWeight: 700, marginBottom: 4 }}>
                Plausible Host (Optional Self-Hosted)
              </label>
              <input
                type="url"
                className="ftd-input mono"
                value={plausibleBaseUrl}
                onChange={(e) => setPlausibleBaseUrl(e.target.value)}
              />
            </div>
          </div>
          <div>
            <button type="submit" disabled={syncing} className="ftd-btn ftd-btn-primary">
              {syncing ? "Backfilling from Plausible..." : `Backfill Plausible History Into ${props.siteName} →`}
            </button>
          </div>
        </form>
      )}

      {/* ==================== 2. GOOGLE ANALYTICS 4 (GA4) DATA API ==================== */}
      {activeConnector === "ga4" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void runBackfill({
              connector: "ga4",
              propertyId: ga4PropertyId.trim(),
              dateRangeDays: ga4Days,
              ...(ga4AuthMode === "oauth"
                ? { accessToken: ga4AccessToken.trim() }
                : { serviceAccountJson: ga4ServiceJson.trim() }),
            });
          }}
          style={{ display: "grid", gap: 12 }}
        >
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 10 }}>
            <div>
              <label style={{ display: "block", fontSize: "0.76rem", fontWeight: 700, marginBottom: 4 }}>
                GA4 Numeric Property ID
              </label>
              <input
                type="text"
                required
                className="ftd-input mono"
                placeholder="e.g. 412345678"
                value={ga4PropertyId}
                onChange={(e) => setGa4PropertyId(e.target.value)}
              />
            </div>
            <div>
              <label style={{ display: "block", fontSize: "0.76rem", fontWeight: 700, marginBottom: 4 }}>
                Authentication Method
              </label>
              <select
                className="ftd-input"
                value={ga4AuthMode}
                onChange={(e) => setGa4AuthMode(e.target.value as "oauth" | "service_account")}
              >
                <option value="oauth">Google OAuth Access Token (analytics.readonly)</option>
                <option value="service_account">Google Service Account JSON Key</option>
              </select>
            </div>
            <div>
              <label style={{ display: "block", fontSize: "0.76rem", fontWeight: 700, marginBottom: 4 }}>
                Backfill Window
              </label>
              <select
                className="ftd-input"
                value={ga4Days}
                onChange={(e) => setGa4Days(Number(e.target.value))}
              >
                <option value={30}>Last 30 Days</option>
                <option value={90}>Last 90 Days</option>
                <option value={180}>Last 6 Months</option>
                <option value={365}>Last 12 Months</option>
              </select>
            </div>
          </div>

          {ga4AuthMode === "oauth" ? (
            <div>
              <label style={{ display: "block", fontSize: "0.76rem", fontWeight: 700, marginBottom: 4 }}>
                Google OAuth Access Token (<code>analytics.readonly</code> scope — used once, never stored)
              </label>
              <input
                type="password"
                required
                className="ftd-input mono"
                placeholder="ya29.a0..."
                value={ga4AccessToken}
                onChange={(e) => setGa4AccessToken(e.target.value)}
              />
            </div>
          ) : (
            <div>
              <label style={{ display: "block", fontSize: "0.76rem", fontWeight: 700, marginBottom: 4 }}>
                Google Service Account JSON (Viewer role on GA4 property — signed in-memory, never stored)
              </label>
              <textarea
                required
                rows={4}
                className="ftd-input mono"
                placeholder='{"type":"service_account","client_email":"...","private_key":"-----BEGIN PRIVATE KEY-----..."}'
                value={ga4ServiceJson}
                onChange={(e) => setGa4ServiceJson(e.target.value)}
              />
            </div>
          )}

          <div>
            <button type="submit" disabled={syncing} className="ftd-btn ftd-btn-primary">
              {syncing ? "Querying GA4 Data API..." : `Backfill GA4 Data Into ${props.siteName} →`}
            </button>
          </div>
        </form>
      )}

      {/* ==================== 3. SHOPIFY READ-ONLY ADMIN API ==================== */}
      {activeConnector === "shopify" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void runBackfill({
              connector: "shopify",
              storeDomain: shopifyDomain.trim(),
              accessToken: shopifyToken.trim(),
              dateRangeDays: shopifyDays,
            });
          }}
          style={{ display: "grid", gap: 12 }}
        >
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 10 }}>
            <div>
              <label style={{ display: "block", fontSize: "0.76rem", fontWeight: 700, marginBottom: 4 }}>
                Shopify Store Domain
              </label>
              <input
                type="text"
                required
                className="ftd-input mono"
                placeholder="your-store.myshopify.com"
                value={shopifyDomain}
                onChange={(e) => setShopifyDomain(e.target.value)}
              />
            </div>
            <div>
              <label style={{ display: "block", fontSize: "0.76rem", fontWeight: 700, marginBottom: 4 }}>
                Read-Only Admin Access Token (<code>read_orders</code>)
              </label>
              <input
                type="password"
                required
                className="ftd-input mono"
                placeholder="shpat_... (never stored)"
                value={shopifyToken}
                onChange={(e) => setShopifyToken(e.target.value)}
              />
            </div>
            <div>
              <label style={{ display: "block", fontSize: "0.76rem", fontWeight: 700, marginBottom: 4 }}>
                Backfill Window
              </label>
              <select
                className="ftd-input"
                value={shopifyDays}
                onChange={(e) => setShopifyDays(Number(e.target.value))}
              >
                <option value={30}>Last 30 Days</option>
                <option value={90}>Last 90 Days</option>
                <option value={180}>Last 6 Months</option>
                <option value={365}>Last 12 Months</option>
              </select>
            </div>
          </div>
          <div style={{ fontSize: "0.78rem", color: "var(--ftd-text-light-muted)" }}>
            Customer emails, names, street addresses, phones, and URL query strings are shredded in memory;
            customer IDs are salted SHA-256 hashed locally to stitch with <code>_shopify_y</code> visitors.
          </div>
          <div>
            <button type="submit" disabled={syncing} className="ftd-btn ftd-btn-primary">
              {syncing ? "Shredding & Syncing Shopify..." : `Backfill Shopify Demand Cohorts Into ${props.siteName} →`}
            </button>
          </div>
        </form>
      )}

      {/* ==================== 4. 1-COMMAND SERVER LOG IMPORTER CLI (@ftdp/import) ==================== */}
      {activeConnector === "cli" && (
        <div style={{ display: "grid", gap: 10 }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <span style={{ fontSize: "0.78rem", fontWeight: 700 }}>Server Log Format:</span>
            {(
              [
                { id: "nginx", label: "Nginx / Apache" },
                { id: "cloudflare", label: "Cloudflare Logpush JSONL" },
                { id: "vercel", label: "Vercel Log Drain JSONL" },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                className={`ftd-btn ftd-btn-sm ${cliFormat === f.id ? "ftd-btn-primary" : "ftd-btn-outline"}`}
                onClick={() => setCliFormat(f.id)}
              >
                {f.label}
              </button>
            ))}
          </div>

          <div
            style={{
              background: "#081c29",
              color: "#d9f3ef",
              borderRadius: 12,
              padding: "13px 15px",
              fontFamily: "var(--v2-mono)",
              fontSize: "0.78rem",
              overflowX: "auto",
              border: "1px solid rgba(104, 199, 189, 0.28)",
            }}
          >
            <div>{cliCommand}</div>
          </div>

          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <button type="button" className="ftd-btn ftd-btn-primary ftd-btn-sm" onClick={() => void copyCli()}>
              {cliCopied ? "✓ Command Copied" : "⧉ Copy 1-Command CLI"}
            </button>
            <span style={{ fontSize: "0.78rem", color: "var(--ftd-text-light-muted)" }}>
              Add <code>--dry-run</code> first to inspect shredded zero-PII output locally before uploading.
              Skips bots &amp; static assets, strips query strings, and SHA-256 hashes client IPs on your server.
            </span>
          </div>
        </div>
      )}

      {syncError && (
        <div className="ftd-alert-error" style={{ marginTop: "1em" }}>
          <strong>Connector Error:</strong> {syncError}
        </div>
      )}

      {syncResult && (
        <div
          style={{
            marginTop: "1em",
            background: "#ecfdf5",
            border: "1px solid #6ee7b7",
            borderRadius: 12,
            padding: "14px 16px",
            color: "#065f46",
          }}
        >
          <div style={{ fontWeight: 700, fontSize: "0.94rem", marginBottom: 4 }}>
            ✓ Automated {syncResult.connector.toUpperCase()} Backfill Complete (Credentials Discarded)
          </div>
          <div style={{ fontSize: "0.82rem", lineHeight: 1.55 }}>
            Imported <strong>{syncResult.importedCount}</strong> zero-PII records into{" "}
            <strong>{props.siteName}</strong> ({syncResult.skippedDuplicates} duplicates skipped ·{" "}
            {syncResult.leafCount} Merkle consent leaves · shredded:{" "}
            <code>{syncResult.piiFieldsShredded.join(", ")}</code>).
          </div>
          <div style={{ fontSize: "0.73rem", fontFamily: "var(--v2-mono)", marginTop: 5, opacity: 0.85 }}>
            Consent Merkle Root: {syncResult.merkleRoot}
          </div>
        </div>
      )}
    </section>
  );
}
