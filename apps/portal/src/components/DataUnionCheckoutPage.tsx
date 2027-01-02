import React, { useCallback, useEffect, useMemo, useState } from "react";
import { cleanBaseUrl, safeNodeFetch } from "../lib/api";
import {
  DEFAULT_NODE_URL,
  ENTERPRISE_CONTACT_EMAIL,
  ENTERPRISE_DATA_UNION_MAILTO,
  SOLANA_MAINNET_USDC_MINT,
} from "../lib/constants";
import { truncateAddress } from "../lib/format";
import { FALLBACK_UNIONS, type LiveUnionItem } from "./DataUnionsPage";

export type CheckoutTier = "24h" | "30d" | "annual";
export type FiatCheckoutTier = CheckoutTier | "enterprise-invoice";
type PaymentMethodTab = "fiat" | "usdc";

interface StripePlanItem {
  tier: FiatCheckoutTier;
  label: string;
  amountUsd: number;
  queryQuota: number;
  durationSec?: number;
}

interface StripeStatusState {
  checked: boolean;
  stripeEnabled: boolean;
  stripeWebhookConfigured: boolean;
  plans: StripePlanItem[];
}

const EMAIL_SIMPLE_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isSafeStripeCheckoutUrl(raw: unknown): raw is string {
  if (typeof raw !== "string" || !raw.trim()) return false;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password || parsed.port) return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host === "checkout.stripe.com" ||
      host === "billing.stripe.com" ||
      host === "invoice.stripe.com" ||
      host.endsWith(".stripe.com")
    );
  } catch {
    return false;
  }
}

function parseStripeStatus(raw: unknown): Omit<StripeStatusState, "checked"> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const stripeEnabled = typeof obj.stripeEnabled === "boolean" ? obj.stripeEnabled : false;
  const stripeWebhookConfigured =
    typeof obj.stripeWebhookConfigured === "boolean" ? obj.stripeWebhookConfigured : false;
  const rawPlans = Array.isArray(obj.plans) ? obj.plans : [];
  const plans: StripePlanItem[] = [];
  for (const p of rawPlans) {
    if (!p || typeof p !== "object" || Array.isArray(p)) continue;
    const item = p as Record<string, unknown>;
    if (item.tier !== "enterprise-invoice") continue;
    const amountUsd = typeof item.amountUsd === "number" && Number.isFinite(item.amountUsd) ? item.amountUsd : 0;
    const queryQuota = typeof item.queryQuota === "number" && Number.isFinite(item.queryQuota) ? item.queryQuota : 0;
    plans.push({
      tier: "enterprise-invoice",
      label: typeof item.label === "string" && item.label.trim() ? item.label : "Enterprise Custom Invoice",
      amountUsd,
      queryQuota,
      durationSec: typeof item.durationSec === "number" && Number.isFinite(item.durationSec) ? item.durationSec : undefined,
    });
  }
  return { stripeEnabled, stripeWebhookConfigured, plans };
}

export interface DataUnionCheckoutPageProps {
  nodeUrl?: string;
  allowCustomOriginJwt?: boolean;
  isSignedIn: boolean;
  authJwt?: string;
  initialUnionId?: string;
  initialTier?: CheckoutTier;
  onSignIn: () => void;
  onBackToUnions: (section?: "unions" | "passes") => void;
  onOpenDevelopers: () => void;
  copyText?: (label: string, text: string) => void;
  notify?: (text: string, isError?: boolean) => void;
}

function formatUsdcExact(val: number | undefined): string {
  if (typeof val !== "number" || !Number.isFinite(val)) return "$0.00";
  return Number.isInteger(val) ? `$${val.toLocaleString("en-US")}` : `$${val.toFixed(2)}`;
}

export function DataUnionCheckoutPage({
  nodeUrl,
  allowCustomOriginJwt = false,
  isSignedIn,
  authJwt = "",
  initialUnionId,
  onBackToUnions,
  onOpenDevelopers,
  copyText,
  notify,
}: DataUnionCheckoutPageProps) {
  const baseUrl = cleanBaseUrl(nodeUrl || DEFAULT_NODE_URL);
  const effectiveJwt = isSignedIn ? authJwt : "";

  const [unions, setUnions] = useState<LiveUnionItem[]>(FALLBACK_UNIONS);
  const [liveLoaded, setLiveLoaded] = useState(false);
  const [selectedUnionId, setSelectedUnionId] = useState<string>(
    initialUnionId && initialUnionId.trim() ? initialUnionId.trim() : FALLBACK_UNIONS[0].id
  );
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethodTab>("usdc");
  const [customerEmail, setCustomerEmail] = useState("");
  const [stripeStatus, setStripeStatus] = useState<StripeStatusState>({
    checked: false,
    stripeEnabled: false,
    stripeWebhookConfigured: false,
    plans: [],
  });
  const [fiatBusy, setFiatBusy] = useState(false);
  const [fiatError, setFiatError] = useState<string | null>(null);
  const [stripeCheckoutUrl, setStripeCheckoutUrl] = useState<string | null>(null);

  useEffect(() => {
    if (initialUnionId && initialUnionId.trim()) {
      setSelectedUnionId(initialUnionId.trim());
    }
  }, [initialUnionId]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await safeNodeFetch(
          baseUrl,
          `/v1/billing/stripe/status?unionId=${encodeURIComponent(selectedUnionId)}`,
          { timeoutMs: 8_000 }
        );
        if (!res.ok) {
          if (!cancelled) setStripeStatus({ checked: true, stripeEnabled: false, stripeWebhookConfigured: false, plans: [] });
          return;
        }
        const raw = (await res.json().catch(() => null)) as unknown;
        const parsed = parseStripeStatus(raw);
        if (!cancelled) {
          setStripeStatus(
            parsed ? { checked: true, ...parsed } : { checked: true, stripeEnabled: false, stripeWebhookConfigured: false, plans: [] }
          );
        }
      } catch {
        if (!cancelled) setStripeStatus({ checked: true, stripeEnabled: false, stripeWebhookConfigured: false, plans: [] });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [baseUrl, selectedUnionId]);

  const loadCatalog = useCallback(async () => {
    try {
      const res = await safeNodeFetch(baseUrl, "/v1/x402/unions", { timeoutMs: 8_000 });
      if (!res.ok) return;
      const json = (await res.json()) as { data?: LiveUnionItem[] };
      if (Array.isArray(json.data) && json.data.length > 0) {
        setUnions(json.data);
        setLiveLoaded(true);
        setSelectedUnionId((prev) => (json.data!.some((u) => u.id === prev) ? prev : json.data![0].id));
      }
    } catch {
      // Keep fallback metadata
    }
  }, [baseUrl]);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  const selectedUnion = useMemo(
    () => unions.find((u) => u.id === selectedUnionId) || unions[0] || FALLBACK_UNIONS[0],
    [unions, selectedUnionId]
  );

  const stripeReady = stripeStatus.stripeEnabled && stripeStatus.stripeWebhookConfigured;
  const enterpriseInvoicePlan = stripeStatus.plans[0] || null;

  const handleCopy = useCallback(
    (label: string, text: string) => {
      if (copyText) {
        copyText(label, text);
        return;
      }
      void navigator.clipboard?.writeText(text);
      notify?.(`Copied ${label}`);
    },
    [copyText, notify]
  );

  const curlSample = `curl -i "${baseUrl}/v1/x402/unions/${encodeURIComponent(selectedUnion.id)}/query"`;
  const curlFreeSample = `curl "${baseUrl}/v1/x402/unions/${encodeURIComponent(selectedUnion.id)}/sample"`;

  const handleStartStripeInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    const email = customerEmail.trim().toLowerCase();
    if (!EMAIL_SIMPLE_RE.test(email)) {
      setFiatError("Enter a valid work email address to receive your Enterprise invoice.");
      return;
    }
    if (!stripeReady) {
      setFiatError(`Card/Invoice checkout is not yet active on this node. Email ${ENTERPRISE_CONTACT_EMAIL} directly for a custom invoice.`);
      return;
    }
    setFiatBusy(true);
    setFiatError(null);
    setStripeCheckoutUrl(null);
    try {
      const res = await safeNodeFetch(baseUrl, "/v1/billing/stripe/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        bearerToken: effectiveJwt || undefined,
        allowCustomOriginJwt,
        body: JSON.stringify({
          unionId: selectedUnion.id,
          tier: "enterprise-invoice",
          customerEmail: email,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        checkoutUrl?: string;
        error?: string;
        message?: string;
      };
      if (res.ok && json.checkoutUrl && isSafeStripeCheckoutUrl(json.checkoutUrl)) {
        setStripeCheckoutUrl(json.checkoutUrl);
        window.location.assign(json.checkoutUrl);
      } else {
        setFiatError(json.message || json.error || `Could not create Enterprise invoice (HTTP ${res.status}).`);
      }
    } catch {
      setFiatError("Network error creating Stripe Enterprise invoice.");
    } finally {
      setFiatBusy(false);
    }
  };

  return (
    <main style={{ background: "#f7f3ea", minHeight: "85vh", paddingBottom: 56 }}>
      <section
        style={{
          background: "linear-gradient(155deg, #061b29 0%, #0d3247 55%, #114358 100%)",
          color: "#ffffff",
          padding: "40px 0 32px",
          borderBottom: "1px solid rgba(104, 199, 189, 0.25)",
        }}
      >
        <div className="v2-container">
          <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginBottom: 14 }}>
            <button
              type="button"
              className="v2-btn v2-btn-glass v2-btn-sm"
              onClick={() => onBackToUnions("unions")}
            >
              ← Back to Data Unions
            </button>
            <button
              type="button"
              className="v2-btn v2-btn-glass v2-btn-sm"
              onClick={onOpenDevelopers}
            >
              API &amp; MCP Docs
            </button>
          </div>
          <h1
            style={{
              fontFamily: "var(--ftd-font-display)",
              fontSize: "clamp(1.75rem, 3.3vw, 2.5rem)",
              fontWeight: 800,
              margin: "0 0 8px",
              color: "#ffffff",
            }}
          >
            Query {selectedUnion.name}
          </h1>
          <p style={{ margin: 0, maxWidth: 680, color: "rgba(222, 238, 248, 0.9)", lineHeight: 1.55 }}>
            Fixed-duration passes have been retired. Pay strictly per query over HTTP{" "}
            <strong>x402</strong> ({formatUsdcExact(selectedUnion.pricePerQueryUsdc)} USDC/query) or
            request a custom <strong>Enterprise Invoice</strong>.
          </p>
        </div>
      </section>

      <section className="v2-container" style={{ paddingTop: 28, display: "grid", gap: 20 }}>
        <div className="v2-card" style={{ padding: 20, display: "grid", gap: 14 }}>
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
            <label style={{ display: "grid", gap: 6, fontSize: "0.84rem", fontWeight: 700, color: "var(--v2-navy)", flex: "1 1 280px" }}>
              Select Data Union Feed
              <select
                value={selectedUnion.id}
                onChange={(e) => setSelectedUnionId(e.target.value)}
                style={{
                  padding: "10px 12px",
                  borderRadius: 9,
                  border: "1px solid var(--v2-border)",
                  background: "#fff",
                  color: "var(--v2-navy)",
                  fontSize: "0.9rem",
                }}
              >
                {unions.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name} — {formatUsdcExact(u.pricePerQueryUsdc)}/query
                  </option>
                ))}
              </select>
            </label>
            <span style={{ fontSize: "0.74rem", fontFamily: "var(--v2-mono)", color: liveLoaded ? "#156d65" : "var(--v2-slate)" }}>
              {liveLoaded ? "● Live Pricing" : "Standard Pricing"}
            </span>
          </div>

          <div role="tablist" aria-label="Billing method" style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            <button
              type="button"
              role="tab"
              aria-selected={paymentMethod === "usdc"}
              className={`v2-btn ${paymentMethod === "usdc" ? "v2-btn-primary" : "v2-btn-outline"} v2-btn-sm`}
              onClick={() => setPaymentMethod("usdc")}
            >
              Pay-Per-Query (x402 USDC)
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={paymentMethod === "fiat"}
              className={`v2-btn ${paymentMethod === "fiat" ? "v2-btn-gold" : "v2-btn-outline"} v2-btn-sm`}
              onClick={() => setPaymentMethod("fiat")}
            >
              Enterprise Custom Invoice
            </button>
          </div>
        </div>

        {paymentMethod === "usdc" && (
          <div className="v2-card" style={{ padding: 24, display: "grid", gap: 16 }}>
            <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
              <div>
                <h2 style={{ margin: "0 0 4px", fontSize: "1.2rem", color: "var(--v2-navy)" }}>
                  Pay-Per-Query via HTTP x402
                </h2>
                <p style={{ margin: 0, fontSize: "0.86rem", color: "var(--v2-slate)" }}>
                  No account minimums or expiring passes. Settle exact per-query amounts in Solana Mainnet-Beta USDC (mint{" "}
                  <code>{truncateAddress(SOLANA_MAINNET_USDC_MINT, 6, 4)}</code>).
                </p>
              </div>
              <div style={{ fontSize: "1.7rem", fontWeight: 800, color: "var(--v2-navy)" }}>
                {formatUsdcExact(selectedUnion.pricePerQueryUsdc)}
                <span style={{ fontSize: "0.85rem", fontWeight: 600, color: "var(--v2-slate)" }}> / query</span>
              </div>
            </div>

            <div className="v2-code-card" style={{ margin: 0 }}>
              <div className="v2-code-header">
                <span>1. Inspect Free k≥20 Sample ($0.00)</span>
                <button type="button" className="v2-btn v2-btn-glass v2-btn-sm" onClick={() => handleCopy("Free Sample cURL", curlFreeSample)}>
                  Copy
                </button>
              </div>
              <pre style={{ margin: 0, padding: 14, overflowX: "auto", fontSize: "0.82rem" }}>{curlFreeSample}</pre>
            </div>

            <div className="v2-code-card" style={{ margin: 0 }}>
              <div className="v2-code-header">
                <span>2. Request Live Paid Cohort (returns HTTP 402 x402 Challenge)</span>
                <button type="button" className="v2-btn v2-btn-glass v2-btn-sm" onClick={() => handleCopy("x402 Query cURL", curlSample)}>
                  Copy
                </button>
              </div>
              <pre style={{ margin: 0, padding: 14, overflowX: "auto", fontSize: "0.82rem" }}>{curlSample}</pre>
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
              <button type="button" className="v2-btn v2-btn-primary" onClick={onOpenDevelopers}>
                Open Full x402 &amp; MCP Guide →
              </button>
              <a href={ENTERPRISE_DATA_UNION_MAILTO} className="v2-btn v2-btn-outline">
                Need High-Volume Invoicing?
              </a>
            </div>
          </div>
        )}

        {paymentMethod === "fiat" && (
          <div className="v2-card" style={{ padding: 24, display: "grid", gap: 16 }}>
            <div>
              <h2 style={{ margin: "0 0 4px", fontSize: "1.2rem", color: "var(--v2-navy)" }}>
                Enterprise Custom Invoice
              </h2>
              <p style={{ margin: 0, fontSize: "0.88rem", color: "var(--v2-slate)", lineHeight: 1.55 }}>
                Need Net-30 invoicing, ACH/wire billing, Snowflake/BigQuery delivery, or custom SLA
                volume on <strong>{selectedUnion.name}</strong>?{" "}
                {stripeReady && enterpriseInvoicePlan
                  ? `Request an instant hosted Stripe invoice (${formatUsdcExact(enterpriseInvoicePlan.amountUsd)} reference for ${enterpriseInvoicePlan.queryQuota.toLocaleString("en-US")} queries) or email us for custom volume.`
                  : "Email our team directly for custom volume pricing and invoice setup."}
              </p>
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
              <a href={ENTERPRISE_DATA_UNION_MAILTO} className="v2-btn v2-btn-gold">
                Email {ENTERPRISE_CONTACT_EMAIL} →
              </a>
              <button
                type="button"
                className="v2-btn v2-btn-outline v2-btn-sm"
                onClick={() => handleCopy("Enterprise Email", ENTERPRISE_CONTACT_EMAIL)}
              >
                Copy Email
              </button>
            </div>

            {stripeReady && (
              <form
                onSubmit={(e) => void handleStartStripeInvoice(e)}
                style={{ borderTop: "1px solid var(--v2-border)", paddingTop: 16, display: "grid", gap: 10, maxWidth: 460 }}
              >
                <div style={{ fontSize: "0.84rem", fontWeight: 700, color: "var(--v2-navy)" }}>
                  Or Generate an Instant Hosted Stripe Invoice
                </div>
                <input
                  type="email"
                  required
                  value={customerEmail}
                  onChange={(e) => setCustomerEmail(e.target.value)}
                  placeholder="name@company.com"
                  style={{ padding: "10px 12px", borderRadius: 9, border: "1px solid var(--v2-border)", fontSize: "0.9rem" }}
                />
                <button type="submit" className="v2-btn v2-btn-primary" disabled={fiatBusy}>
                  {fiatBusy ? "Creating Stripe Invoice..." : "Continue to Enterprise Invoice →"}
                </button>
                {stripeCheckoutUrl && (
                  <a href={stripeCheckoutUrl} target="_blank" rel="noopener noreferrer" style={{ fontSize: "0.82rem", color: "#0369a1", textDecoration: "underline" }}>
                    Open Stripe Checkout ↗
                  </a>
                )}
              </form>
            )}

            {fiatError && (
              <div style={{ padding: 10, borderRadius: 8, background: "#fef2f2", border: "1px solid #fecaca", color: "#991b1b", fontSize: "0.84rem" }}>
                {fiatError}
              </div>
            )}
          </div>
        )}
      </section>
    </main>
  );
}
