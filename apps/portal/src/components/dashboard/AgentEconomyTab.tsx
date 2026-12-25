import React, { useCallback, useEffect, useState } from "react";
import { cleanBaseUrl, FtdpApiClient } from "../../lib/api";
import { formatRelativeTime } from "../../lib/format";

interface AgentEconomyTabProps {
  api: FtdpApiClient;
  nodeUrl: string;
  defaultUnionId: string;
  copyText: (label: string, text: string) => void;
  notify: (text: string, isError?: boolean) => void;
}

interface AgentKeyMeta {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  tenantId: string;
  dailySpendCeilingUsdc: number;
  dailyQueryCeiling: number;
  createdAt: number;
  revokedAt?: number;
}

interface LedgerEntry {
  id: string;
  timestamp: number;
  kind: string;
  unionId?: string;
  actorId?: string;
  amountUsdc?: number;
  publisherShareUsdc?: number;
  protocolFeeUsdc?: number;
  receiptId?: string;
  summary: string;
}

interface X402UnionSummary {
  id: string;
  name: string;
  category: string;
  pricePerQueryUsdc: number;
  contributorCount: number;
  stats: {
    queriesCount: number;
    totalUsdc: number;
    publisherShareUsdc: number;
    protocolFeeUsdc: number;
    signalCount: number;
  };
}

const ALL_SCOPES = ["read:catalog", "query:union", "write:pricing", "write:signals", "manage:union"] as const;
const OPERATOR_SCOPES = new Set<string>(["write:pricing", "manage:union"]);

export function AgentEconomyTab({ api, nodeUrl, defaultUnionId, copyText, notify }: AgentEconomyTabProps) {
  const base = cleanBaseUrl(nodeUrl);
  const [busy, setBusy] = useState(false);
  const [loadErrors, setLoadErrors] = useState<string[]>([]);
  const [isOperatorForbidden, setIsOperatorForbidden] = useState(false);

  // Kill Switch + Live Ledger
  const [killSwitch, setKillSwitch] = useState<{ active: boolean; reason?: string; activatedAt?: number }>({
    active: false,
  });
  const [killReason, setKillReason] = useState("");
  const [ledger, setLedger] = useState<LedgerEntry[]>([]);
  const [ledgerTotals, setLedgerTotals] = useState({
    queriesCount: 0,
    totalUsdc: 0,
    publisherShareUsdc: 0,
    protocolFeeUsdc: 0,
  });
  const [x402Unions, setX402Unions] = useState<X402UnionSummary[]>([]);

  // Scoped Agent Keys
  const [agentKeys, setAgentKeys] = useState<AgentKeyMeta[]>([]);
  const [newKeyName, setNewKeyName] = useState("Panorama AI Licensing Bot");
  const [newKeyScopes, setNewKeyScopes] = useState<string[]>(["read:catalog", "query:union"]);
  const [mintedKeySecret, setMintedKeySecret] = useState<string | null>(null);

  // Steward Agent Configurator
  const [selectedUnion, setSelectedUnion] = useState(defaultUnionId || "du_topnews_crypto_pulse");
  const [stewardEnabled, setStewardEnabled] = useState(true);
  const [stewardMode, setStewardMode] = useState<"quant_rules" | "byo_llm">("quant_rules");
  const [minPriceUsdc, setMinPriceUsdc] = useState("0.05");
  const [maxPriceUsdc, setMaxPriceUsdc] = useState("0.50");
  const [sybilCapPct, setSybilCapPct] = useState("50");
  const [llmProvider, setLlmProvider] = useState("openai");
  const [llmModel, setLlmModel] = useState("gpt-4o-mini");
  const [llmBaseUrl, setLlmBaseUrl] = useState("https://api.openai.com/v1");
  const [llmApiKey, setLlmApiKey] = useState("");
  const [stewardHasKey, setStewardHasKey] = useState(false);
  const [lastEpochSummary, setLastEpochSummary] = useState<string | null>(null);

  // Per-Tenant Daily Ceilings
  const [ceilingTenant, setCeilingTenant] = useState("default");
  const [dailySpendCap, setDailySpendCap] = useState("25");
  const [dailyQueryCap, setDailyQueryCap] = useState("5000");

  const loadState = useCallback(async () => {
    const errors: string[] = [];
    let sawForbidden = false;

    const recordErr = (label: string, err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      if (/\b(401|403|forbidden|operator)\b/i.test(msg)) {
        sawForbidden = true;
      }
      errors.push(`${label}: ${msg}`);
    };

    const [ljRes, ujRes, kjRes, sjRes] = await Promise.allSettled([
      api.agenticRequest<{
        killSwitch?: { active: boolean; reason?: string; activatedAt?: number };
        totals?: typeof ledgerTotals;
        entries?: LedgerEntry[];
      }>("/v1/agents/ledger?limit=25"),
      api.agenticRequest<{ data?: X402UnionSummary[] }>("/v1/x402/unions"),
      api.agenticRequest<{ data?: AgentKeyMeta[] }>("/v1/agents/keys"),
      api.agenticRequest<{
        data?: {
          enabled: boolean;
          mode: "quant_rules" | "byo_llm";
          minPriceUsdc: number;
          maxPriceUsdc: number;
          sybilShareCapPct: number;
          provider?: string;
          model?: string;
          baseUrl?: string;
          hasApiKey?: boolean;
          lastEpochReport?: { epochId: string; newPriceUsdc: number; reason: string };
        };
      }>(`/v1/agents/stewards/${encodeURIComponent(selectedUnion)}`),
    ]);

    if (ljRes.status === "fulfilled") {
      const lj = ljRes.value;
      if (lj.killSwitch) setKillSwitch(lj.killSwitch);
      if (lj.totals) setLedgerTotals(lj.totals);
      if (Array.isArray(lj.entries)) setLedger(lj.entries);
    } else {
      recordErr("Ledger (operator-only)", ljRes.reason);
    }

    if (ujRes.status === "fulfilled") {
      if (Array.isArray(ujRes.value.data)) setX402Unions(ujRes.value.data);
    } else {
      recordErr("x402 Unions", ujRes.reason);
    }

    if (kjRes.status === "fulfilled") {
      if (Array.isArray(kjRes.value.data)) setAgentKeys(kjRes.value.data);
    } else {
      recordErr("Agent Keys", kjRes.reason);
    }

    if (sjRes.status === "fulfilled") {
      const sj = sjRes.value;
      if (sj?.data) {
        setStewardEnabled(sj.data.enabled);
        setStewardMode(sj.data.mode);
        setMinPriceUsdc(String(sj.data.minPriceUsdc));
        setMaxPriceUsdc(String(sj.data.maxPriceUsdc));
        setSybilCapPct(String(sj.data.sybilShareCapPct));
        if (sj.data.provider) setLlmProvider(sj.data.provider);
        if (sj.data.model) setLlmModel(sj.data.model);
        if (sj.data.baseUrl) setLlmBaseUrl(sj.data.baseUrl);
        setStewardHasKey(Boolean(sj.data.hasApiKey));
        if (sj.data.lastEpochReport) {
          setLastEpochSummary(
            `${sj.data.lastEpochReport.epochId}: $${sj.data.lastEpochReport.newPriceUsdc} USDC (${sj.data.lastEpochReport.reason})`
          );
        } else {
          setLastEpochSummary(null);
        }
      }
    } else {
      recordErr("Steward Config (operator-only)", sjRes.reason);
    }

    setLoadErrors(errors);
    setIsOperatorForbidden(sawForbidden);
  }, [api, selectedUnion]);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  async function toggleKillSwitch() {
    setBusy(true);
    try {
      const nextActive = !killSwitch.active;
      const json = await api.agenticRequest<{ data?: typeof killSwitch }>("/v1/agents/kill-switch", {
        method: "POST",
        body: {
          active: nextActive,
          reason: killReason.trim() || (nextActive ? "Operator 1-click emergency freeze" : "Operator resumed"),
        },
      });
      if (json.data) setKillSwitch(json.data);
      notify(
        nextActive
          ? "Emergency Kill Switch ACTIVATED — autonomous x402 licensing & Steward Agents frozen."
          : "Emergency Kill Switch cleared — autonomous licensing resumed."
      );
      await loadState();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusy(false);
    }
  }

  async function handleMintKey(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const json = await api.agenticRequest<{ key?: string }>("/v1/agents/keys", {
        method: "POST",
        body: {
          name: newKeyName,
          scopes: newKeyScopes,
          tenantId: ceilingTenant || "default",
          dailySpendCeilingUsdc: Number(dailySpendCap) || 25,
          dailyQueryCeiling: Number(dailyQueryCap) || 5000,
        },
      });
      if (!json.key) throw new Error("No key returned");
      setMintedKeySecret(json.key);
      notify("Scoped agent key minted (SHA-256 hashed at rest). Copy it now — shown once.");
      await loadState();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusy(false);
    }
  }

  async function handleRevokeKey(id: string) {
    setBusy(true);
    try {
      await api.agenticRequest(`/v1/agents/keys/${encodeURIComponent(id)}`, { method: "DELETE" });
      notify("Agent key revoked immediately.");
      await loadState();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveSteward(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const payload: Record<string, unknown> = {
        enabled: stewardEnabled,
        mode: stewardMode,
        minPriceUsdc: Number(minPriceUsdc),
        maxPriceUsdc: Number(maxPriceUsdc),
        sybilShareCapPct: Number(sybilCapPct),
      };
      if (stewardMode === "byo_llm") {
        payload.provider = llmProvider;
        payload.model = llmModel;
        payload.baseUrl = llmBaseUrl;
        if (llmApiKey.trim()) payload.apiKey = llmApiKey.trim();
      }
      const json = await api.agenticRequest<{ keyCleared?: boolean }>(
        `/v1/agents/stewards/${encodeURIComponent(selectedUnion)}`,
        { method: "PUT", body: payload }
      );
      setLlmApiKey("");
      notify(
        json.keyCleared
          ? "Steward Agent saved (stored BYO LLM key cleared automatically because provider/baseUrl changed)."
          : "Steward Agent configuration saved securely."
      );
      await loadState();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusy(false);
    }
  }

  async function handleRunStewardEpoch() {
    setBusy(true);
    try {
      const json = await api.agenticRequest<{ report?: { epochId: string; newPriceUsdc: number } }>(
        `/v1/agents/stewards/${encodeURIComponent(selectedUnion)}/run`,
        { method: "POST" }
      );
      notify(`Steward epoch ${json.report?.epochId || ""} completed -> $${json.report?.newPriceUsdc} USDC/query.`);
      await loadState();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveCeilings(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api.agenticRequest("/v1/agents/ceilings", {
        method: "PUT",
        body: {
          tenantId: ceilingTenant.trim() || "default",
          dailySpendCeilingUsdc: Number(dailySpendCap),
          dailyQueryCeiling: Number(dailyQueryCap),
        },
      });
      notify(`Updated daily ceiling for "${ceilingTenant}": $${dailySpendCap} USDC / ${dailyQueryCap} queries.`);
      await loadState();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "1.25em" }}>
      {loadErrors.length > 0 && (
        <div
          className="ftd-alert-error"
          role="alert"
          style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: "0.82rem" }}
        >
          <strong>
            {isOperatorForbidden
              ? "Operator Access Required for Some Controls:"
              : "Some Agent Economy Endpoints Returned Errors:"}
          </strong>
          {loadErrors.map((msg) => (
            <div key={msg}>{msg}</div>
          ))}
        </div>
      )}

      {/* ==================== 1-CLICK EMERGENCY KILL SWITCH ==================== */}
      <section
        className="ftd-viz-card"
        style={{
          border: killSwitch.active ? "2px solid #DC2626" : "1px solid #BBF7D0",
          background: killSwitch.active ? "#FEF2F2" : "#F2FBF5",
        }}
      >
        <div className="ftd-row ftd-between" style={{ gap: "1em", flexWrap: "wrap", alignItems: "center" }}>
          <div>
            <div style={{ fontSize: "0.72rem", fontWeight: 800, letterSpacing: "0.08em", color: killSwitch.active ? "#B91C1C" : "#15803D" }}>
              {killSwitch.active ? "● EMERGENCY FREEZE ACTIVE" : "● AUTONOMOUS AGENT OPERATIONS LIVE"}
            </div>
            <h3 className="ftd-viz-title" style={{ marginTop: 2 }}>
              1-Click Agentic Emergency Kill Switch{" "}
              <span className="ftd-badge" style={{ fontSize: "0.66rem", verticalAlign: "middle" }}>
                Operator Only
              </span>
            </h3>
            <div className="ftd-viz-sub">
              {killSwitch.active
                ? `All autonomous x402 licensing, Steward repricing, and A2A RFD clearing are frozen (${killSwitch.reason || "Operator freeze"}).`
                : "Instantly freezes all autonomous x402 query licensing, Steward Agent repricing, and A2A RFD clearing."}
            </div>
          </div>

          <div className="ftd-row" style={{ gap: "0.6em", alignItems: "center" }}>
            <input
              type="text"
              className="ftd-input"
              placeholder="Optional audit reason..."
              value={killReason}
              onChange={(e) => setKillReason(e.target.value)}
              style={{ width: 200, marginBottom: 0 }}
            />
            <button
              type="button"
              disabled={busy || isOperatorForbidden}
              title={isOperatorForbidden ? "Requires node operator API key or operator role" : undefined}
              className="ftd-btn ftd-btn-sm"
              style={{
                background: killSwitch.active ? "#16A34A" : "#DC2626",
                color: "#FFFFFF",
                fontWeight: 700,
              }}
              onClick={() => void toggleKillSwitch()}
            >
              {killSwitch.active ? "Resume Autonomous Ops" : "🛑 Freeze All Agents Now"}
            </button>
          </div>
        </div>
      </section>

      {/* ==================== AGENT DISCOVERY & MCP ENDPOINTS ==================== */}
      <section className="ftd-viz-card-dark">
        <div className="ftd-row ftd-between" style={{ marginBottom: "0.75em", flexWrap: "wrap", gap: "0.5em" }}>
          <div>
            <h3 style={{ margin: 0, color: "#FFFFFF", fontSize: "1.05rem" }}>
              Agentic Data Economy Endpoints (x402 + Hosted Remote MCP + Panorama Interop)
            </h3>
            <div style={{ fontSize: "0.8rem", color: "rgba(255,255,255,0.72)" }}>
              Zero-PII guaranteed (<code>piiFields: 0</code>) · Verifiable <code>FTDP_CONSENT_V1</code> receipts · 96.5% Websites / 3.5% FTDF
            </div>
          </div>
          <span className="ftd-dash-pill-dark live">
            {ledgerTotals.queriesCount} settled · ${ledgerTotals.totalUsdc.toFixed(4)} USDC
          </span>
        </div>
        <div className="ftd-grid-3" style={{ gap: "0.7em" }}>
          {[
            { label: "Agent Discovery", url: "https://fairtradedata.org/.well-known/agent.json" },
            { label: "Hosted Remote MCP", url: `${base}/mcp` },
            { label: "x402 Data Unions", url: `${base}/v1/x402/unions` },
          ].map((item) => (
            <button
              key={item.label}
              type="button"
              onClick={() => copyText(item.label, item.url)}
              style={{
                textAlign: "left",
                padding: "0.7em 0.85em",
                borderRadius: 9,
                background: "rgba(255,255,255,0.06)",
                border: "1px solid rgba(124,229,218,0.25)",
                color: "#E8F4FA",
                cursor: "pointer",
              }}
            >
              <div style={{ fontSize: "0.7rem", fontWeight: 700, color: "#7CE5DA", textTransform: "uppercase" }}>
                {item.label} (Click to Copy)
              </div>
              <div className="mono" style={{ fontSize: "0.72rem", marginTop: 3, wordBreak: "break-all" }}>
                {item.url}
              </div>
            </button>
          ))}
        </div>
      </section>

      {/* ==================== SCOPED AGENT KEYS + STEWARD AGENT ==================== */}
      <section className="ftd-grid-2" style={{ gap: "1.25em" }}>
        {/* Left: Scoped Agent API Keys (ftdp_agt_...) */}
        <div className="ftd-viz-card">
          <h3 className="ftd-viz-title">Scoped Agent API Keys (<code>ftdp_agt_...</code>)</h3>
          <div className="ftd-viz-sub" style={{ marginBottom: "0.85em" }}>
            Authenticates Streamable-HTTP <code>/mcp</code> tools &amp; x402 clients. Only SHA-256 hashes are stored at rest.
          </div>

          <form onSubmit={(e) => void handleMintKey(e)} style={{ display: "flex", flexDirection: "column", gap: "0.65em" }}>
            <input
              type="text"
              className="ftd-input"
              value={newKeyName}
              onChange={(e) => setNewKeyName(e.target.value)}
              placeholder="Agent key name"
              style={{ marginBottom: 0 }}
            />
            <div style={{ display: "flex", flexWrap: "wrap", gap: "0.45em" }}>
              {ALL_SCOPES.map((sc) => {
                const checked = newKeyScopes.includes(sc);
                const operatorScope = OPERATOR_SCOPES.has(sc);
                const disabled = operatorScope && isOperatorForbidden;
                return (
                  <label
                    key={sc}
                    title={operatorScope ? "Operator-only scope (requires operator auth)" : undefined}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 5,
                      fontSize: "0.76rem",
                      padding: "3px 9px",
                      borderRadius: 999,
                      border: `1px solid ${checked ? "#124E73" : "#D9D4C9"}`,
                      background: checked ? "#EEF6FB" : "#FAF7F0",
                      opacity: disabled ? 0.55 : 1,
                      cursor: disabled ? "not-allowed" : "pointer",
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={disabled}
                      onChange={() =>
                        setNewKeyScopes((prev) => (prev.includes(sc) ? prev.filter((x) => x !== sc) : [...prev, sc]))
                      }
                    />
                    <code>{sc}</code>
                    {operatorScope && (
                      <span style={{ fontSize: "0.62rem", color: "#92400E", fontWeight: 700 }}>OP</span>
                    )}
                  </label>
                );
              })}
            </div>
            <button type="submit" disabled={busy} className="ftd-btn ftd-btn-primary ftd-btn-sm">
              + Mint Scoped Agent Key
            </button>
          </form>

          {mintedKeySecret && (
            <div className="ftd-sub-box" style={{ background: "#FFFBEB", border: "1px solid #F59E0B", marginTop: "0.8em" }}>
              <div style={{ fontSize: "0.74rem", fontWeight: 700, color: "#92400E" }}>
                NEW AGENT KEY (SHOWN ONCE — COPY NOW):
              </div>
              <div className="mono" style={{ fontSize: "0.76rem", wordBreak: "break-all", margin: "4px 0" }}>
                {mintedKeySecret}
              </div>
              <button
                type="button"
                className="ftd-btn ftd-btn-outline ftd-btn-sm"
                onClick={() => copyText("FTDP Agent Key", mintedKeySecret)}
              >
                Copy Key
              </button>
            </div>
          )}

          <div style={{ marginTop: "0.9em", display: "flex", flexDirection: "column", gap: "0.45em" }}>
            {agentKeys.slice(0, 6).map((k) => (
              <div
                key={k.id}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  padding: "0.45em 0.65em",
                  borderRadius: 8,
                  background: "#FAF7F0",
                  border: "1px solid #EAE4D8",
                  fontSize: "0.78rem",
                }}
              >
                <div>
                  <strong>{k.name}</strong> <code style={{ marginLeft: 4 }}>{k.keyPrefix}…</code>
                  <div style={{ fontSize: "0.7rem", color: "var(--ftd-text-light-muted)" }}>
                    {k.scopes.join(", ")} {k.revokedAt ? "· REVOKED" : ""}
                  </div>
                </div>
                {!k.revokedAt && (
                  <button
                    type="button"
                    className="ftd-btn ftd-btn-outline ftd-btn-sm"
                    style={{ fontSize: "0.72rem", padding: "0.2em 0.6em" }}
                    onClick={() => void handleRevokeKey(k.id)}
                  >
                    Revoke
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* Right: Data Union Steward Agent & Safety Ceilings */}
        <div className="ftd-viz-card">
          <div className="ftd-row ftd-between" style={{ marginBottom: "0.6em" }}>
            <div>
              <h3 className="ftd-viz-title">
                Data Union Steward Agent{" "}
                <span className="ftd-badge" style={{ fontSize: "0.66rem", verticalAlign: "middle" }}>
                  Operator / write:pricing
                </span>
              </h3>
              <div className="ftd-viz-sub">Dynamic USDC pricing, Sybil anomaly flagging &amp; epoch reports</div>
            </div>
            <button
              type="button"
              disabled={busy || isOperatorForbidden}
              title={isOperatorForbidden ? "Requires operator or write:pricing authorization" : undefined}
              className="ftd-btn ftd-btn-outline ftd-btn-sm"
              onClick={() => void handleRunStewardEpoch()}
            >
              ▶ Run Epoch Now
            </button>
          </div>

          <form onSubmit={(e) => void handleSaveSteward(e)} style={{ display: "flex", flexDirection: "column", gap: "0.6em" }}>
            <select
              className="ftd-input"
              value={selectedUnion}
              onChange={(e) => setSelectedUnion(e.target.value)}
              style={{ marginBottom: 0 }}
            >
              {(x402Unions.length > 0
                ? x402Unions
                : [{ id: "du_topnews_crypto_pulse", name: "News, Media & Crypto Pulse", pricePerQueryUsdc: 0.15 }]
              ).map((u) => (
                <option key={u.id} value={u.id}>
                  {u.id} (${u.pricePerQueryUsdc} USDC/q)
                </option>
              ))}
            </select>

            <div className="ftd-grid-2" style={{ gap: "0.55em" }}>
              <label style={{ fontSize: "0.78rem" }}>
                Mode
                <select
                  className="ftd-input"
                  value={stewardMode}
                  onChange={(e) => setStewardMode(e.target.value as "quant_rules" | "byo_llm")}
                  style={{ marginBottom: 0, marginTop: 3 }}
                >
                  <option value="quant_rules">Built-in Quant Rules</option>
                  <option value="byo_llm">BYO LLM (AES-256-GCM + SSRF Guard)</option>
                </select>
              </label>
              <label style={{ fontSize: "0.78rem" }}>
                Sybil Share Cap (%)
                <input
                  type="number"
                  className="ftd-input"
                  value={sybilCapPct}
                  onChange={(e) => setSybilCapPct(e.target.value)}
                  min={10}
                  max={100}
                  style={{ marginBottom: 0, marginTop: 3 }}
                />
              </label>
            </div>

            <div className="ftd-grid-2" style={{ gap: "0.55em" }}>
              <label style={{ fontSize: "0.78rem" }}>
                Min Price (USDC)
                <input type="number" step="0.001" className="ftd-input" value={minPriceUsdc} onChange={(e) => setMinPriceUsdc(e.target.value)} style={{ marginBottom: 0, marginTop: 3 }} />
              </label>
              <label style={{ fontSize: "0.78rem" }}>
                Max Price (USDC)
                <input type="number" step="0.001" className="ftd-input" value={maxPriceUsdc} onChange={(e) => setMaxPriceUsdc(e.target.value)} style={{ marginBottom: 0, marginTop: 3 }} />
              </label>
            </div>

            {stewardMode === "byo_llm" && (
              <div style={{ padding: "0.65em", borderRadius: 8, background: "#FAF7F0", border: "1px solid #E5DEC9", display: "flex", flexDirection: "column", gap: "0.5em" }}>
                <div className="ftd-grid-2" style={{ gap: "0.5em" }}>
                  <input className="ftd-input" value={llmProvider} onChange={(e) => setLlmProvider(e.target.value)} placeholder="Provider (openai)" style={{ marginBottom: 0 }} />
                  <input className="ftd-input" value={llmModel} onChange={(e) => setLlmModel(e.target.value)} placeholder="Model (gpt-4o-mini)" style={{ marginBottom: 0 }} />
                </div>
                <input className="ftd-input" value={llmBaseUrl} onChange={(e) => setLlmBaseUrl(e.target.value)} placeholder="HTTPS Base URL (SSRF-checked)" style={{ marginBottom: 0 }} />
                <input
                  type="password"
                  className="ftd-input"
                  value={llmApiKey}
                  onChange={(e) => setLlmApiKey(e.target.value)}
                  placeholder={stewardHasKey ? "Key stored encrypted (leave blank to keep; auto-cleared on URL change)" : "BYO LLM API Key (AES-256-GCM encrypted)"}
                  style={{ marginBottom: 0 }}
                />
              </div>
            )}

            <button
              type="submit"
              disabled={busy || isOperatorForbidden}
              title={isOperatorForbidden ? "Requires operator or write:pricing authorization" : undefined}
              className="ftd-btn ftd-btn-primary ftd-btn-sm"
            >
              Save Steward Configuration
            </button>
          </form>

          {lastEpochSummary && (
            <div className="ftd-sub-box mono" style={{ marginTop: "0.75em", fontSize: "0.74rem", background: "#F2FBF5" }}>
              <strong>Last Epoch:</strong> {lastEpochSummary}
            </div>
          )}

          {/* Per-Tenant Daily Safety Ceilings */}
          <form onSubmit={(e) => void handleSaveCeilings(e)} style={{ borderTop: "1px solid #EAE4D8", marginTop: "0.9em", paddingTop: "0.8em" }}>
            <div style={{ fontSize: "0.76rem", fontWeight: 700, color: "var(--ftd-heading-light)", marginBottom: "0.45em" }}>
              Per-Tenant Daily Spend &amp; Query Ceilings{" "}
              <span className="ftd-badge" style={{ fontSize: "0.62rem", verticalAlign: "middle" }}>
                Operator Only to Increase
              </span>
            </div>
            <div className="ftd-grid-3" style={{ gap: "0.5em", marginBottom: "0.55em" }}>
              <input className="ftd-input" value={ceilingTenant} onChange={(e) => setCeilingTenant(e.target.value)} disabled={isOperatorForbidden} placeholder="Tenant ID" style={{ marginBottom: 0 }} />
              <input type="number" className="ftd-input" value={dailySpendCap} onChange={(e) => setDailySpendCap(e.target.value)} placeholder="Max USDC/day" style={{ marginBottom: 0 }} />
              <input type="number" className="ftd-input" value={dailyQueryCap} onChange={(e) => setDailyQueryCap(e.target.value)} placeholder="Max queries/day" style={{ marginBottom: 0 }} />
            </div>
            <button type="submit" disabled={busy || isOperatorForbidden} className="ftd-btn ftd-btn-outline ftd-btn-sm">
              Update Daily Ceiling
            </button>
          </form>
        </div>
      </section>

      {/* ==================== UNIFIED LIVE LICENSING & PAYOUT LEDGER ==================== */}
      <section className="ftd-viz-card">
        <div className="ftd-row ftd-between" style={{ marginBottom: "0.75em" }}>
          <div>
            <h3 className="ftd-viz-title">
              Unified Live Licensing &amp; Payout Ledger{" "}
              <span className="ftd-badge" style={{ fontSize: "0.66rem", verticalAlign: "middle" }}>
                Operator Only
              </span>
            </h3>
            <div className="ftd-viz-sub">
              Real-time x402 query settlements, A2A RFD deal clearances, Steward repricing, and Kill Switch audit trail
            </div>
          </div>
          <div style={{ fontSize: "0.8rem", fontWeight: 700, color: "#15803D" }}>
            96.5% Publishers: ${ledgerTotals.publisherShareUsdc.toFixed(4)} USDC · 3.5% FTDF: ${ledgerTotals.protocolFeeUsdc.toFixed(4)} USDC
          </div>
        </div>

        {ledger.length === 0 ? (
          <div className="ftd-sub-box" style={{ background: "#FAF7F0", textAlign: "center", padding: "1.4em", fontSize: "0.85rem", color: "var(--ftd-text-light-muted)" }}>
            No autonomous agent settlements recorded yet. Run a Steward epoch or settle an x402 query to see live ledger entries and verifiable <code>FTDP_CONSENT_V1</code> receipts here.
          </div>
        ) : (
          <div style={{ maxHeight: 280, overflowY: "auto", display: "flex", flexDirection: "column", gap: "0.35em" }}>
            {ledger.map((entry) => (
              <div key={entry.id} className="ftd-event-row">
                <span style={{ width: 9, height: 9, borderRadius: "50%", background: entry.kind === "kill_switch_toggled" ? "#DC2626" : "#16A34A" }} />
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: "0.82rem", fontWeight: 600, color: "var(--ftd-heading-light)" }}>
                    <code>{entry.kind}</code> — {entry.summary}
                  </div>
                  <div className="mono" style={{ fontSize: "0.7rem", color: "var(--ftd-text-light-muted)" }}>
                    {entry.unionId ? `union=${entry.unionId} · ` : ""}
                    {entry.receiptId ? `receipt=${entry.receiptId}` : entry.actorId || ""}
                  </div>
                </div>
                <span style={{ fontSize: "0.74rem", color: "var(--ftd-text-light-muted)", whiteSpace: "nowrap" }}>
                  {formatRelativeTime(entry.timestamp)}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
