import React, { useCallback, useEffect, useState } from "react";
import { safeNodeFetch } from "../lib/api";

interface WebhookItem {
  id: string;
  url: string;
  events: string[];
  secretPrefix: string;
  active: boolean;
  createdAt: number;
  lastDeliveryAt?: number;
  lastStatusCode?: number;
}

const COMPLIANCE_WEBHOOK_EVENTS = [
  { id: "compliance.opt_in_recorded", label: "Opt-In Recorded (sync CRM list)" },
  { id: "compliance.revoked", label: "Opt-Out / Revoked (auto-suppress & delete)" },
  { id: "compliance.blind_campaign_sent", label: "Blind Campaign Dispatched" },
] as const;

interface ComplianceWebhooksPanelProps {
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
}

export function ComplianceWebhooksPanel({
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
}: ComplianceWebhooksPanelProps) {
  const [webhooks, setWebhooks] = useState<WebhookItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [urlInput, setUrlInput] = useState("");
  const [selectedEvents, setSelectedEvents] = useState<string[]>([
    "compliance.opt_in_recorded",
    "compliance.revoked",
  ]);
  const [creating, setCreating] = useState(false);
  const [newSecretBanner, setNewSecretBanner] = useState<{ url: string; secret: string } | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<Record<string, { ok: boolean; statusCode?: number; error?: string; responseAckHash?: string }>>({});

  const fetchWebhooks = useCallback(async (signal?: AbortSignal) => {
    if (!authJwt || !selectedDepId) return;
    setLoading(true);
    try {
      const res = await safeNodeFetch(
        apiBase,
        `/v1/compliance/deployments/${encodeURIComponent(selectedDepId)}/webhooks`,
        { bearerToken: authJwt, allowCustomOriginJwt, signal }
      );
      if (signal?.aborted) return;
      if (res.ok) {
        const json = (await res.json()) as { data?: WebhookItem[] };
        if (signal?.aborted) return;
        setWebhooks(Array.isArray(json.data) ? json.data : []);
      } else {
        const errJson = (await res.json().catch(() => ({}))) as { error?: string };
        setWebhooks([]);
        notify?.(errJson.error || `Could not load webhooks (HTTP ${res.status})`, true);
      }
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      notify?.("Could not load webhooks.", true);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [apiBase, allowCustomOriginJwt, authJwt, selectedDepId, notify]);

  useEffect(() => {
    setWebhooks([]);
    setNewSecretBanner(null);
    setTestResult({});
    setUrlInput("");
    setTestingId(null);
    if (!isSignedIn || !authJwt || !selectedDepId) return;
    const ctrl = new AbortController();
    void fetchWebhooks(ctrl.signal);
    return () => {
      ctrl.abort();
    };
  }, [isSignedIn, authJwt, selectedDepId, fetchWebhooks]);

  const toggleEvent = (ev: string) => {
    setSelectedEvents((prev) =>
      prev.includes(ev) ? (prev.length === 1 ? prev : prev.filter((x) => x !== ev)) : [...prev, ev]
    );
  };

  const handleAddWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authJwt || !selectedDepId || !urlInput.trim()) return;
    setCreating(true);
    setNewSecretBanner(null);
    try {
      const res = await safeNodeFetch(
        apiBase,
        `/v1/compliance/deployments/${encodeURIComponent(selectedDepId)}/webhooks`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          bearerToken: authJwt,
          allowCustomOriginJwt,
          body: JSON.stringify({ url: urlInput.trim(), events: selectedEvents }),
        }
      );
      const json = (await res.json().catch(() => ({}))) as {
        data?: WebhookItem & { secret?: string };
        error?: string;
      };
      if (res.ok && json.data) {
        setUrlInput("");
        if (json.data.secret) {
          setNewSecretBanner({ url: json.data.url, secret: json.data.secret });
        }
        notify?.("Added signed compliance webhook!");
        await fetchWebhooks();
      } else {
        notify?.(json.error || `Failed to create webhook (HTTP ${res.status})`, true);
      }
    } catch {
      notify?.("Network error creating webhook.", true);
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!authJwt || !selectedDepId) return;
    try {
      const res = await safeNodeFetch(
        apiBase,
        `/v1/compliance/deployments/${encodeURIComponent(selectedDepId)}/webhooks/${encodeURIComponent(id)}`,
        { method: "DELETE", bearerToken: authJwt, allowCustomOriginJwt }
      );
      if (res.ok) {
        notify?.("Webhook removed.");
        await fetchWebhooks();
      } else {
        notify?.(`Could not delete webhook (HTTP ${res.status})`, true);
      }
    } catch {
      notify?.("Network error deleting webhook.", true);
    }
  };

  const handleTest = async (id: string) => {
    if (!authJwt || !selectedDepId) return;
    setTestingId(id);
    try {
      const res = await safeNodeFetch(
        apiBase,
        `/v1/compliance/deployments/${encodeURIComponent(selectedDepId)}/webhooks/${encodeURIComponent(id)}/test`,
        { method: "POST", bearerToken: authJwt, allowCustomOriginJwt }
      );
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        delivery?: { delivered: boolean; statusCode?: number; error?: string; responseAckHash?: string };
      };
      const del = json.delivery;
      const errMsg = del?.delivered
        ? undefined
        : del?.error || json.error || (del?.statusCode === 0 ? "Network error" : `HTTP ${del?.statusCode ?? res.status}`);
      setTestResult((prev) => ({
        ...prev,
        [id]: {
          ok: Boolean(del?.delivered),
          statusCode: del?.statusCode,
          error: errMsg,
          responseAckHash: del?.responseAckHash,
        },
      }));
      notify?.(
        del?.delivered
          ? `Test webhook delivered (HTTP ${del.statusCode || 200})!`
          : `Test webhook failed: ${errMsg}`,
        !del?.delivered
      );
      await fetchWebhooks();
    } catch {
      notify?.("Network error sending test webhook.", true);
    } finally {
      setTestingId(null);
    }
  };

  if (!isSignedIn || !authJwt) {
    return (
      <div className="v2-card-dark" style={{ padding: 24, textAlign: "center" }}>
        <h3 style={{ color: "#ffffff", margin: "0 0 8px" }}>Sign In to Connect Zapier, HubSpot or Klaviyo Webhooks</h3>
        <p style={{ color: "#b8d5e4", fontSize: "0.88rem", maxWidth: 540, margin: "0 auto 14px" }}>
          Receive real-time HMAC-SHA256 signed events every time a visitor opts in or revokes consent — scoped strictly to your site.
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
        No website deployments linked to your account yet. Connect a website first to register webhooks.
      </div>
    );
  }

  return (
    <div className="v2-card-dark" style={{ padding: 22, display: "grid", gap: 14 }}>
      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
        <div>
          <h3 style={{ color: "#ffffff", margin: "0 0 4px", fontSize: "1.1rem" }}>
            Signed CRM &amp; Zapier Webhooks
          </h3>
          <p style={{ margin: 0, color: "#b8d5e4", fontSize: "0.83rem" }}>
            Every delivery carries <code>X-FTDP-Signature</code>, <code>X-FTDP-Consent-Proof</code>, and{" "}
            <code>X-FTDP-Manifest</code> headers. Revocation ACKs feed directly into your Deletion Certificates.
          </p>
        </div>
        <select
          className="ftd-input"
          value={selectedDepId}
          onChange={(e) => onSelectDeployment(e.target.value)}
          style={{ maxWidth: 260 }}
        >
          {deployments.map((d) => (
            <option key={d.id} value={d.id}>{d.name}</option>
          ))}
        </select>
      </div>

      <form onSubmit={(e) => void handleAddWebhook(e)} style={{ display: "grid", gap: 10, padding: 14, borderRadius: 10, background: "rgba(2,16,25,0.55)", border: "1px solid rgba(104,199,189,0.22)" }}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          <input
            className="ftd-input"
            type="url"
            required
            placeholder="https://hooks.zapier.com/hooks/catch/..."
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            style={{ flex: 1, minWidth: 240 }}
          />
          <button type="submit" className="v2-btn v2-btn-gold v2-btn-sm" disabled={creating}>
            {creating ? "Saving..." : "+ Add Webhook"}
          </button>
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          {COMPLIANCE_WEBHOOK_EVENTS.map((ev) => {
            const active = selectedEvents.includes(ev.id);
            return (
              <label key={ev.id} style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: "0.76rem", color: active ? "#a7f3d0" : "#b8d5e4", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={active}
                  onChange={() => toggleEvent(ev.id)}
                />
                {ev.label}
              </label>
            );
          })}
        </div>
      </form>

      {newSecretBanner && (
        <div style={{ padding: 12, borderRadius: 10, background: "rgba(5,150,105,0.18)", border: "1px solid #34d399", fontSize: "0.8rem", color: "#ecfdf5" }}>
          <div style={{ fontWeight: 700, marginBottom: 4 }}>
            Save this HMAC signing secret now (shown once) for <code>{newSecretBanner.url}</code>:
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
            <code style={{ wordBreak: "break-all", color: "#fde68a" }}>{newSecretBanner.secret}</code>
            <button type="button" className="v2-btn v2-btn-glass v2-btn-sm" onClick={() => onCopy("Webhook HMAC Secret", newSecretBanner.secret)}>
              Copy Secret
            </button>
          </div>
        </div>
      )}

      {loading ? (
        <div style={{ color: "#9ec0d4", fontSize: "0.84rem" }}>Loading webhooks...</div>
      ) : webhooks.length === 0 ? (
        <div style={{ fontSize: "0.83rem", color: "#9ec0d4", padding: 14, borderRadius: 10, border: "1px dashed rgba(158,192,212,0.3)" }}>
          No webhooks registered for this site yet. Paste a Zapier Catch Hook, HubSpot workflow URL, or custom HTTPS endpoint above.
        </div>
      ) : (
        <div style={{ display: "grid", gap: 8 }}>
          {webhooks.map((wh) => {
            const tr = testResult[wh.id];
            return (
              <div
                key={wh.id}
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
                    <strong style={{ color: "#ffffff", wordBreak: "break-all" }}>{wh.url}</strong>
                    <div style={{ fontSize: "0.72rem", color: "#9ec0d4", marginTop: 2 }}>
                      Secret: <code>{wh.secretPrefix}</code> · Events: {wh.events.join(", ")}
                      {wh.lastStatusCode !== undefined
                        ? wh.lastStatusCode === 0
                          ? " · Last HTTP 0 (network error)"
                          : ` · Last HTTP ${wh.lastStatusCode}`
                        : ""}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="v2-btn v2-btn-glass v2-btn-sm"
                      disabled={testingId === wh.id}
                      onClick={() => void handleTest(wh.id)}
                    >
                      {testingId === wh.id ? "Sending..." : "Send Test Ping"}
                    </button>
                    <button
                      type="button"
                      className="v2-btn v2-btn-outline v2-btn-sm"
                      style={{ color: "#fca5a5", borderColor: "rgba(248,113,113,0.45)" }}
                      onClick={() => void handleDelete(wh.id)}
                    >
                      Delete
                    </button>
                  </div>
                </div>
                {tr && (
                  <div style={{ fontSize: "0.73rem", color: tr.ok ? "#86efac" : "#fca5a5", fontFamily: "var(--v2-mono)" }}>
                    {tr.ok
                      ? `✓ Delivered HTTP ${tr.statusCode || 200}${tr.responseAckHash ? ` · ackHash=${tr.responseAckHash.slice(0, 16)}...` : ""}`
                      : `✗ Delivery failed: ${tr.error || (tr.statusCode === 0 ? "HTTP 0 (network error)" : `HTTP ${tr.statusCode ?? "error"}`)}`}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
