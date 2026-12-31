import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cleanBaseUrl, safeNodeFetch } from "../lib/api";
import { DEFAULT_NODE_URL, SOLANA_MAINNET_USDC_MINT } from "../lib/constants";
import { truncateAddress } from "../lib/format";
import {
  defaultPlans,
  FALLBACK_UNIONS,
  type LiveUnionItem,
  type SubscriptionPlan,
} from "./DataUnionsPage";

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
    const tier = item.tier;
    if (tier !== "24h" && tier !== "30d" && tier !== "annual" && tier !== "enterprise-invoice") {
      continue;
    }
    const amountUsd = typeof item.amountUsd === "number" && Number.isFinite(item.amountUsd) ? item.amountUsd : null;
    const queryQuota = typeof item.queryQuota === "number" && Number.isFinite(item.queryQuota) ? item.queryQuota : 0;
    if (amountUsd === null) continue;
    plans.push({
      tier,
      label: typeof item.label === "string" && item.label.trim() ? item.label : tier,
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

interface X402InvoiceRequirements {
  scheme?: string;
  network: string;
  mint: string;
  recipient: string;
  amountUsdc: number;
  amountRaw?: string;
  amountBaseUnits: string;
  nonce: string;
  memo: string;
  expiresAt: string;
  revenueSplit?: {
    publishersPct: number;
    protocolPct: number;
  };
}

interface MintSuccessPayload {
  pass: {
    passId: string;
    unionId: string;
    tier: CheckoutTier;
    priceUsdc: number;
    queryQuota: number;
    remainingQueries: number;
    expiresAt: number;
    txSignature: string;
    receiptId?: string;
    status: string;
  };
  passToken: string;
  capabilityToken?: string;
  receipt?: {
    receiptId?: string;
    consentRoot?: string;
    contributorCount?: number;
  };
  warning?: string;
}

function formatUsdcExact(val: number | undefined): string {
  if (typeof val !== "number" || !Number.isFinite(val)) return "$0.00";
  return Number.isInteger(val) ? `$${val}` : `$${val.toFixed(2)}`;
}

function formatDuration(durationSec: number): string {
  if (durationSec <= 86_400) return "24 hours";
  if (durationSec <= 86_400 * 31) return "30 days";
  return "365 days";
}

function formatCountdown(remainingSec: number): string {
  if (remainingSec <= 0) return "Expired";
  const m = Math.floor(remainingSec / 60);
  const s = remainingSec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function DataUnionCheckoutPage({
  nodeUrl,
  allowCustomOriginJwt = false,
  isSignedIn,
  authJwt = "",
  initialUnionId,
  initialTier = "30d",
  onSignIn,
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
  const [selectedTier, setSelectedTier] = useState<CheckoutTier>(initialTier);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethodTab>("usdc");
  const [fiatTier, setFiatTier] = useState<FiatCheckoutTier>(initialTier);
  const [customerEmail, setCustomerEmail] = useState("");
  const [stripeStatus, setStripeStatus] = useState<StripeStatusState>({
    checked: false,
    stripeEnabled: false,
    stripeWebhookConfigured: false,
    plans: [],
  });
  const [fiatBusy, setFiatBusy] = useState(false);
  const [fiatNotice, setFiatNotice] = useState<string | null>(null);
  const [fiatError, setFiatError] = useState<string | null>(null);
  const [stripeUnavailable, setStripeUnavailable] = useState(false);
  const [stripeCheckoutUrl, setStripeCheckoutUrl] = useState<string | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [webhookUrl, setWebhookUrl] = useState("");
  const [holderPublicKey, setHolderPublicKey] = useState("");

  const [invoiceBusy, setInvoiceBusy] = useState(false);
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [invoice, setInvoice] = useState<{
    unionId: string;
    tier: CheckoutTier;
    plan: SubscriptionPlan;
    requirements: X402InvoiceRequirements;
    rawBody: Record<string, unknown>;
  } | null>(null);
  const [txSignature, setTxSignature] = useState("");
  const [minted, setMinted] = useState<MintSuccessPayload | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const selectionKeyRef = useRef("");

  // Sync URL prop updates when user navigates directly to another union/tier
  useEffect(() => {
    if (initialUnionId && initialUnionId.trim()) {
      setSelectedUnionId(initialUnionId.trim());
    }
  }, [initialUnionId]);

  useEffect(() => {
    setSelectedTier(initialTier);
    setFiatTier((prev) => (prev === "enterprise-invoice" ? prev : initialTier));
  }, [initialTier]);

  // Safely check Stripe fiat checkout availability for the selected Data Union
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
          if (!cancelled) {
            setStripeStatus({ checked: true, stripeEnabled: false, stripeWebhookConfigured: false, plans: [] });
          }
          return;
        }
        const raw = (await res.json().catch(() => null)) as unknown;
        const parsed = parseStripeStatus(raw);
        if (!cancelled) {
          setStripeStatus(
            parsed
              ? { checked: true, ...parsed }
              : { checked: true, stripeEnabled: false, stripeWebhookConfigured: false, plans: [] }
          );
        }
      } catch {
        if (!cancelled) {
          setStripeStatus({ checked: true, stripeEnabled: false, stripeWebhookConfigured: false, plans: [] });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [baseUrl, selectedUnionId]);

  // Clear stale invoice if union or tier changes
  const selectionKey = `${selectedUnionId}::${selectedTier}`;
  useEffect(() => {
    if (selectionKeyRef.current && selectionKeyRef.current !== selectionKey) {
      setInvoice(null);
      setCheckoutError(null);
      setTxSignature("");
      setMinted(null);
      setFiatError(null);
      setFiatNotice(null);
      setStripeCheckoutUrl(null);
    }
    selectionKeyRef.current = selectionKey;
  }, [selectionKey]);

  // Fetch live Data Union catalog & pricing from node
  const loadCatalog = useCallback(async () => {
    try {
      const res = await safeNodeFetch(baseUrl, "/v1/x402/unions", { timeoutMs: 8_000 });
      if (!res.ok) return;
      const json = (await res.json()) as { data?: LiveUnionItem[] };
      if (Array.isArray(json.data) && json.data.length > 0) {
        setUnions(json.data);
        setLiveLoaded(true);
        setSelectedUnionId((prev) =>
          json.data!.some((u) => u.id === prev) ? prev : json.data![0].id
        );
      }
    } catch {
      // Keep fallback union metadata cleanly if node is temporarily unreachable
    }
  }, [baseUrl]);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  // Tick invoice expiration countdown while an invoice is active
  useEffect(() => {
    if (!invoice) return;
    const t = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [invoice]);

  const selectedUnion = useMemo(
    () => unions.find((u) => u.id === selectedUnionId) || unions[0] || FALLBACK_UNIONS[0],
    [unions, selectedUnionId]
  );

  const plans = useMemo(
    () => selectedUnion.subscriptionPlans || defaultPlans(selectedUnion.pricePerQueryUsdc),
    [selectedUnion]
  );

  const selectedPlan = useMemo(
    () => plans.find((p) => p.tier === selectedTier) || plans[1] || plans[0],
    [plans, selectedTier]
  );

  const stripeReady = stripeStatus.stripeEnabled && stripeStatus.stripeWebhookConfigured;
  const fiatPlanOptions: StripePlanItem[] = useMemo(() => {
    if (stripeStatus.plans.length > 0) return stripeStatus.plans;
    return [
      ...plans.map((p) => ({
        tier: p.tier as FiatCheckoutTier,
        label: p.label,
        amountUsd: p.priceUsdc,
        queryQuota: p.queryQuota,
        durationSec: p.durationSec,
      })),
      {
        tier: "enterprise-invoice" as FiatCheckoutTier,
        label: "Enterprise Invoice (Pilot / Annual)",
        amountUsd: 0,
        queryQuota: 0,
      },
    ];
  }, [stripeStatus.plans, plans]);

  const selectedFiatPlan = useMemo(
    () => fiatPlanOptions.find((p) => p.tier === fiatTier) || fiatPlanOptions[0],
    [fiatPlanOptions, fiatTier]
  );

  const effectiveAmount =
    paymentMethod === "fiat" && selectedFiatPlan.amountUsd > 0
      ? selectedFiatPlan.amountUsd
      : invoice?.requirements.amountUsdc ?? selectedPlan.priceUsdc;
  const isCustomEnterpriseInvoice = paymentMethod === "fiat" && fiatTier === "enterprise-invoice" && selectedFiatPlan.amountUsd <= 0;
  const pubPct = invoice?.requirements.revenueSplit?.publishersPct ?? selectedPlan.splitBps.publishers / 100;
  const protoPct = invoice?.requirements.revenueSplit?.protocolPct ?? selectedPlan.splitBps.protocol / 100;
  const pubAmount = Number(((effectiveAmount * pubPct) / 100).toFixed(2));
  const protoAmount = Number((effectiveAmount - pubAmount).toFixed(2));
  const effectivePerQuery =
    selectedPlan.queryQuota > 0 ? effectiveAmount / selectedPlan.queryQuota : selectedUnion.pricePerQueryUsdc;

  const expiresRemainingSec = invoice
    ? Math.max(0, Math.floor((new Date(invoice.requirements.expiresAt).getTime() - nowMs) / 1000))
    : 0;
  const invoiceExpired = Boolean(invoice && expiresRemainingSec <= 0);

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

  const buildPassBody = (extra?: Record<string, unknown>): Record<string, unknown> => {
    const body: Record<string, unknown> = {
      unionId: selectedUnion.id,
      tier: selectedPlan.tier,
      ...(extra || {}),
    };
    const wh = webhookUrl.trim();
    if (wh) body.webhookUrl = wh;
    const pk = holderPublicKey.trim();
    if (pk) body.holderPublicKey = pk;
    return body;
  };

  async function handleStartStripeCheckout(e: React.FormEvent) {
    e.preventDefault();
    const emailTrimmed = customerEmail.trim().toLowerCase();
    if (!EMAIL_SIMPLE_RE.test(emailTrimmed)) {
      setFiatError("Enter a valid work email address so we can deliver your receipt or invoice.");
      return;
    }
    setFiatBusy(true);
    setFiatError(null);
    setFiatNotice(null);
    setStripeUnavailable(false);
    setStripeCheckoutUrl(null);
    try {
      const origin = typeof window !== "undefined" ? window.location.origin : "";
      const hasHttpOrigin = origin.startsWith("https://") || origin.startsWith("http://localhost");
      const queryBase = `union=${encodeURIComponent(selectedUnion.id)}&tier=${encodeURIComponent(selectedTier)}`;
      const payload: Record<string, unknown> = {
        unionId: selectedUnion.id,
        tier: fiatTier,
        customerEmail: emailTrimmed,
      };
      if (hasHttpOrigin) {
        payload.successUrl = `${origin}/#union-checkout?${queryBase}&stripe=success`;
        payload.cancelUrl = `${origin}/#union-checkout?${queryBase}&stripe=cancel`;
      }
      const res = await safeNodeFetch(baseUrl, "/v1/billing/stripe/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        bearerToken: effectiveJwt || undefined,
        allowCustomOriginJwt,
        timeoutMs: 12_000,
        body: JSON.stringify(payload),
      });
      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
        checkoutUrl?: string;
        mode?: string;
      };
      if (res.status === 503 && json.error === "stripe_not_configured") {
        setStripeUnavailable(true);
        setFiatNotice(
          "Card/ACH Stripe checkout is being enabled — use Instant USDC right now or request an invoice for annual pilots."
        );
        return;
      }
      if (!res.ok) {
        if (res.status === 503) {
          setStripeUnavailable(true);
          setFiatNotice(
            "Card/ACH Stripe checkout is being enabled — use Instant USDC right now or request an invoice for annual pilots."
          );
          return;
        }
        setFiatError(json.message || json.error || `Could not start Stripe checkout (HTTP ${res.status}).`);
        return;
      }
      if (!isSafeStripeCheckoutUrl(json.checkoutUrl)) {
        setFiatError("Checkout endpoint returned an unexpected payment URL; redirect blocked for safety.");
        return;
      }
      setStripeCheckoutUrl(json.checkoutUrl);
      notify?.("Stripe checkout session created — redirecting securely...");
      window.location.assign(json.checkoutUrl);
    } catch {
      setStripeUnavailable(true);
      setFiatNotice(
        "Card/ACH Stripe checkout is currently unreachable — use Instant USDC right now or request an invoice for annual pilots."
      );
    } finally {
      setFiatBusy(false);
    }
  }

  async function handleGenerateInvoice() {
    if (!isSignedIn || !effectiveJwt) {
      onSignIn();
      return;
    }
    setInvoiceBusy(true);
    setCheckoutError(null);
    setMinted(null);
    setTxSignature("");
    try {
      const res = await safeNodeFetch(baseUrl, "/v1/subscriptions/passes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        bearerToken: effectiveJwt,
        allowCustomOriginJwt,
        timeoutMs: 10_000,
        body: JSON.stringify(buildPassBody()),
      });
      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
        plan?: SubscriptionPlan;
        paymentRequirements?: X402InvoiceRequirements;
      };
      if (res.status === 402 && json.paymentRequirements) {
        setNowMs(Date.now());
        setInvoice({
          unionId: selectedUnion.id,
          tier: selectedPlan.tier,
          plan: json.plan || selectedPlan,
          requirements: json.paymentRequirements,
          rawBody: json as Record<string, unknown>,
        });
        notify?.(`Generated live ${selectedPlan.tier.toUpperCase()} USDC invoice.`);
      } else {
        setCheckoutError(json.message || json.error || `Could not create invoice (HTTP ${res.status}).`);
      }
    } catch {
      setCheckoutError("Could not reach ftdp-node to generate a live USDC invoice. Please retry.");
    } finally {
      setInvoiceBusy(false);
    }
  }

  async function handleVerifyAndMint() {
    if (!invoice || !effectiveJwt) return;
    if (invoiceExpired) {
      setCheckoutError("This invoice expired. Generate a fresh USDC invoice before verifying payment.");
      return;
    }
    const cleanSig = txSignature.trim();
    if (cleanSig.length < 64) {
      setCheckoutError("Paste a valid finalized Solana transaction signature (64–96 base58 characters).");
      return;
    }
    setVerifyBusy(true);
    setCheckoutError(null);
    try {
      const res = await safeNodeFetch(baseUrl, "/v1/subscriptions/passes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        bearerToken: effectiveJwt,
        allowCustomOriginJwt,
        timeoutMs: 15_000,
        body: JSON.stringify(
          buildPassBody({
            paymentProof: {
              nonce: invoice.requirements.nonce,
              txSignature: cleanSig,
              network: "solana:mainnet-beta",
            },
          })
        ),
      });
      const json = (await res.json().catch(() => ({}))) as MintSuccessPayload & {
        error?: string;
        message?: string;
      };
      if (res.status === 201 && json.pass && json.passToken) {
        setMinted(json);
        setInvoice(null);
        notify?.(`Subscription pass ${json.pass.passId} activated!`);
      } else if (res.status === 409) {
        setCheckoutError("This transaction signature was already used for another purchase (replay rejected).");
      } else {
        setCheckoutError(
          json.message ||
            json.error ||
            `On-chain payment verification failed (HTTP ${res.status}). Confirm the exact amount, mint, and SPL Memo finalized on Solana Mainnet.`
        );
      }
    } catch {
      setCheckoutError("Network error while verifying transaction on-chain. Your signature is safe — click Retry.");
    } finally {
      setVerifyBusy(false);
    }
  }

  const quickStartCurl = minted
    ? `curl -s "${baseUrl}/v1/subscriptions/passes/${encodeURIComponent(minted.pass.passId)}/feed?format=sse" \\
  -H "x-ftdp-subscription-pass: ${minted.passToken}"`
    : "";

  const currentStep = minted ? 4 : invoice ? 3 : isSignedIn ? 2 : 1;

  return (
    <div className="v2-page">
      <section className="v2-band v2-band-dark" style={{ paddingTop: 28, paddingBottom: 32 }}>
        <div className="v2-container" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
            <button
              type="button"
              className="v2-btn v2-btn-glass v2-btn-sm"
              onClick={() => onBackToUnions("passes")}
            >
              ← Back to Data Unions
            </button>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
              <span className="v2-pill aqua">Card / Invoice · Solana USDC</span>
              <span className="v2-pill" style={{ background: "rgba(255,255,255,0.08)", color: "#e2f1f8", border: "1px solid rgba(255,255,255,0.16)" }}>
                Zero Tokens · Zero PII
              </span>
            </div>
          </div>

          <div>
            <h1 className="v2-h1" style={{ fontSize: "clamp(1.65rem, 3.2vw, 2.3rem)", margin: "6px 0 8px", color: "#fff" }}>
              Subscribe to {selectedUnion.name}
            </h1>
            <p style={{ margin: 0, maxWidth: 680, color: "rgba(220,238,248,0.82)", fontSize: "0.94rem" }}>
              Mint a prepaid API &amp; SSE streaming pass settled in digital US Dollars (USDC) with an instant{" "}
              <code>FTDP_CONSENT_V1</code> receipt and portable capability keycard.
            </p>
          </div>

          {/* Step progress strip */}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 4 }}>
            {[
              { n: 1, label: "Select Plan" },
              { n: 2, label: "Sign In" },
              { n: 3, label: "Send USDC + Memo" },
              { n: 4, label: "Activate Pass" },
            ].map((step) => {
              const done = currentStep > step.n || Boolean(minted && step.n === 4);
              const active = currentStep === step.n && !minted;
              return (
                <div
                  key={step.n}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 8,
                    padding: "6px 12px",
                    borderRadius: 999,
                    fontSize: "0.78rem",
                    fontWeight: 700,
                    background: done
                      ? "rgba(16,185,129,0.22)"
                      : active
                      ? "rgba(253,224,155,0.2)"
                      : "rgba(255,255,255,0.06)",
                    color: done ? "#a7f3d0" : active ? "#fde68a" : "rgba(220,238,248,0.68)",
                    border: done
                      ? "1px solid rgba(52,211,153,0.45)"
                      : active
                      ? "1px solid rgba(253,224,155,0.45)"
                      : "1px solid rgba(255,255,255,0.12)",
                  }}
                >
                  <span>{done ? "✓" : step.n}</span>
                  <span>{step.label}</span>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      <section className="v2-band v2-band-cream" style={{ paddingTop: 28, paddingBottom: 48 }}>
        <div
          className="v2-container"
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 340px), 1fr))",
            gap: 24,
            alignItems: "start",
          }}
        >
          {/* LEFT: Main Checkout Steps */}
          <div style={{ display: "flex", flexDirection: "column", gap: 18, minWidth: 0, gridColumn: "span 1" }}>
            {checkoutError && (
              <div
                role="alert"
                style={{
                  padding: "12px 14px",
                  borderRadius: 10,
                  background: "#fef2f2",
                  border: "1px solid #fecaca",
                  color: "#991b1b",
                  fontSize: "0.86rem",
                  lineHeight: 1.45,
                }}
              >
                <strong>Action needed:</strong> {checkoutError}
              </div>
            )}

            {/* SUCCESS RECEIPT */}
            {minted && (
              <div
                className="v2-card"
                style={{
                  padding: 22,
                  border: "2px solid #10b981",
                  background: "#f0fdf4",
                  display: "flex",
                  flexDirection: "column",
                  gap: 14,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                  <div>
                    <span className="v2-pill live">Pass Activated</span>
                    <h2 style={{ margin: "6px 0 2px", color: "#064e3b", fontSize: "1.3rem" }}>
                      You&apos;re subscribed to {selectedUnion.name}!
                    </h2>
                    <div style={{ fontSize: "0.82rem", color: "#065f46" }}>
                      Pass <code>{minted.pass.passId}</code> · {minted.pass.tier.toUpperCase()} ·{" "}
                      {minted.pass.queryQuota.toLocaleString()} queries · Active through{" "}
                      <strong>{new Date(minted.pass.expiresAt * 1000).toLocaleDateString()}</strong>
                    </div>
                  </div>
                  <a
                    href={`https://solscan.io/tx/${encodeURIComponent(minted.pass.txSignature)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="v2-btn v2-btn-outline v2-btn-sm"
                  >
                    View on Solscan ↗
                  </a>
                </div>

                <div
                  style={{
                    padding: 12,
                    borderRadius: 10,
                    background: "#fef3c7",
                    border: "1px solid #f59e0b",
                    color: "#78350f",
                    fontSize: "0.82rem",
                  }}
                >
                  <strong>Save these credentials now:</strong> tokens are hashed at rest on the node and are shown{" "}
                  <strong>only once</strong>.
                </div>

                <div style={{ display: "grid", gap: 10 }}>
                  <div style={{ padding: 12, borderRadius: 10, background: "#0b2232", color: "#e2f1f8" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 6 }}>
                      <span style={{ fontSize: "0.72rem", fontFamily: "var(--v2-mono)", color: "#8ee0d6" }}>
                        PASS TOKEN (x-ftdp-subscription-pass)
                      </span>
                      <button
                        type="button"
                        className="v2-btn v2-btn-glass v2-btn-sm"
                        onClick={() => handleCopy("Pass Token", minted.passToken)}
                      >
                        Copy Token
                      </button>
                    </div>
                    <code style={{ fontSize: "0.78rem", wordBreak: "break-all" }}>{minted.passToken}</code>
                  </div>

                  {minted.capabilityToken && (
                    <div style={{ padding: 12, borderRadius: 10, background: "#0b2232", color: "#e2f1f8" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 6 }}>
                        <span style={{ fontSize: "0.72rem", fontFamily: "var(--v2-mono)", color: "#fde68a" }}>
                          PORTABLE CAPABILITY KEYCARD (UCAN)
                        </span>
                        <button
                          type="button"
                          className="v2-btn v2-btn-glass v2-btn-sm"
                          onClick={() => handleCopy("Capability Token", minted.capabilityToken!)}
                        >
                          Copy Keycard
                        </button>
                      </div>
                      <code style={{ fontSize: "0.76rem", wordBreak: "break-all" }}>{minted.capabilityToken}</code>
                    </div>
                  )}

                  <div style={{ padding: 12, borderRadius: 10, background: "#071722", color: "#e2f1f8" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 6 }}>
                      <span style={{ fontSize: "0.72rem", fontFamily: "var(--v2-mono)", color: "#8ee0d6" }}>
                        QUICK START SSE STREAM
                      </span>
                      <button
                        type="button"
                        className="v2-btn v2-btn-glass v2-btn-sm"
                        onClick={() => handleCopy("Quick Start cURL", quickStartCurl)}
                      >
                        Copy cURL
                      </button>
                    </div>
                    <pre style={{ margin: 0, fontSize: "0.74rem", whiteSpace: "pre-wrap", wordBreak: "break-all" }}>
                      {quickStartCurl}
                    </pre>
                  </div>
                </div>

                {minted.receipt?.receiptId && (
                  <div style={{ fontSize: "0.78rem", color: "#065f46" }}>
                    Consent Receipt: <code>{minted.receipt.receiptId}</code> ·{" "}
                    Contributors: <strong>{minted.receipt.contributorCount ?? selectedUnion.contributorCount}</strong>
                  </div>
                )}

                <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                  <button
                    type="button"
                    className="v2-btn v2-btn-primary"
                    onClick={() => onBackToUnions("passes")}
                  >
                    View My Active Passes →
                  </button>
                  <button
                    type="button"
                    className="v2-btn v2-btn-outline"
                    onClick={onOpenDevelopers}
                  >
                    Open API &amp; MCP Docs
                  </button>
                </div>
              </div>
            )}

            {/* STEP 1: Union & Tier Selector */}
            {!minted && (
              <div className="v2-card" style={{ padding: 20, display: "flex", flexDirection: "column", gap: 14 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                  <h2 style={{ margin: 0, fontSize: "1.1rem", color: "var(--v2-navy)" }}>1. Choose Data Union &amp; Plan</h2>
                  <span style={{ fontSize: "0.72rem", fontFamily: "var(--v2-mono)", color: liveLoaded ? "#156d65" : "var(--v2-slate)" }}>
                    {liveLoaded ? "● Live Pricing" : "Standard Pricing"}
                  </span>
                </div>

                <label style={{ display: "grid", gap: 6, fontSize: "0.82rem", fontWeight: 600, color: "var(--v2-navy)" }}>
                  Data Union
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
                        {u.name} ({u.id})
                      </option>
                    ))}
                  </select>
                </label>

                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10 }}>
                  {plans.map((p) => {
                    const active = p.tier === selectedPlan.tier;
                    const badge =
                      p.tier === "24h"
                        ? "Save 20% vs PAYG"
                        : p.tier === "30d"
                        ? "Most Popular · 40% off"
                        : "2 mos free · ~64% off";
                    return (
                      <button
                        key={p.tier}
                        type="button"
                        onClick={() => {
                          setSelectedTier(p.tier);
                          setFiatTier(p.tier);
                        }}
                        style={{
                          textAlign: "left",
                          padding: 14,
                          borderRadius: 12,
                          cursor: "pointer",
                          background: active ? "#edf7f6" : "#fff",
                          border: active ? "2px solid #156d65" : "1px solid var(--v2-border)",
                          display: "flex",
                          flexDirection: "column",
                          gap: 5,
                        }}
                      >
                        <span style={{ fontSize: "0.66rem", fontWeight: 800, color: "#156d65", textTransform: "uppercase" }}>
                          {p.tier} · {formatDuration(p.durationSec)}
                        </span>
                        <strong style={{ fontSize: "1.35rem", color: "var(--v2-navy)" }}>
                          {formatUsdcExact(p.priceUsdc)} <span style={{ fontSize: "0.72rem", fontWeight: 600 }}>USDC</span>
                        </strong>
                        <span style={{ fontSize: "0.76rem", color: "var(--v2-slate)" }}>
                          {p.queryQuota.toLocaleString()} queries
                        </span>
                        <span style={{ fontSize: "0.68rem", color: "#156d65", fontWeight: 700 }}>{badge}</span>
                      </button>
                    );
                  })}
                </div>

                <div>
                  <button
                    type="button"
                    onClick={() => setShowAdvanced((v) => !v)}
                    style={{
                      background: "transparent",
                      border: "none",
                      padding: 0,
                      color: "#156d65",
                      fontWeight: 700,
                      fontSize: "0.8rem",
                      cursor: "pointer",
                    }}
                  >
                    {showAdvanced ? "▾ Hide optional webhook & agent key" : "▸ Optional: Delivery webhook URL or delegatable Ed25519 key"}
                  </button>
                  {showAdvanced && (
                    <div style={{ display: "grid", gap: 10, marginTop: 10, padding: 12, borderRadius: 10, background: "var(--v2-sand)", border: "1px solid var(--v2-border)" }}>
                      <label style={{ display: "grid", gap: 4, fontSize: "0.78rem", color: "var(--v2-navy)", fontWeight: 600 }}>
                        Webhook URL (optional HTTPS push target)
                        <input
                          type="url"
                          value={webhookUrl}
                          onChange={(e) => setWebhookUrl(e.target.value)}
                          placeholder="https://your-app.com/webhooks/ftdp"
                          style={{ padding: "8px 10px", borderRadius: 8, border: "1px solid var(--v2-border)", background: "#fff", fontSize: "0.84rem" }}
                        />
                      </label>
                      <label style={{ display: "grid", gap: 4, fontSize: "0.78rem", color: "var(--v2-navy)", fontWeight: 600 }}>
                        Agent Holder Public Key (optional Ed25519 for delegation)
                        <input
                          type="text"
                          value={holderPublicKey}
                          onChange={(e) => setHolderPublicKey(e.target.value)}
                          placeholder="did:key:z... or hex public key"
                          style={{ padding: "8px 10px", borderRadius: 8, border: "1px solid var(--v2-border)", background: "#fff", fontSize: "0.84rem" }}
                        />
                      </label>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* STEP 2 & 3: Payment Method Tabs (Enterprise Card/Invoice vs Instant USDC x402) */}
            {!minted && (
              <div className="v2-card" style={{ padding: 20, display: "flex", flexDirection: "column", gap: 14 }}>
                <div
                  role="tablist"
                  aria-label="Payment method"
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
                    gap: 8,
                    padding: 4,
                    borderRadius: 12,
                    background: "var(--v2-sand)",
                    border: "1px solid var(--v2-border)",
                  }}
                >
                  <button
                    type="button"
                    role="tab"
                    id="checkout-tab-fiat"
                    aria-selected={paymentMethod === "fiat"}
                    aria-controls="checkout-panel-fiat"
                    onClick={() => setPaymentMethod("fiat")}
                    style={{
                      padding: "10px 14px",
                      borderRadius: 9,
                      border: paymentMethod === "fiat" ? "2px solid var(--v2-navy)" : "1px solid transparent",
                      background: paymentMethod === "fiat" ? "var(--v2-navy)" : "transparent",
                      color: paymentMethod === "fiat" ? "#ffffff" : "var(--v2-navy)",
                      fontWeight: 700,
                      fontSize: "0.86rem",
                      cursor: "pointer",
                      textAlign: "center",
                    }}
                  >
                    Card / Invoice (Enterprise)
                  </button>
                  <button
                    type="button"
                    role="tab"
                    id="checkout-tab-usdc"
                    aria-selected={paymentMethod === "usdc"}
                    aria-controls="checkout-panel-usdc"
                    onClick={() => setPaymentMethod("usdc")}
                    style={{
                      padding: "10px 14px",
                      borderRadius: 9,
                      border: paymentMethod === "usdc" ? "2px solid #156d65" : "1px solid transparent",
                      background: paymentMethod === "usdc" ? "#156d65" : "transparent",
                      color: paymentMethod === "usdc" ? "#ffffff" : "var(--v2-navy)",
                      fontWeight: 700,
                      fontSize: "0.86rem",
                      cursor: "pointer",
                      textAlign: "center",
                    }}
                  >
                    Instant USDC (x402 / Agent)
                  </button>
                </div>

                {paymentMethod === "fiat" && (
                  <div
                    role="tabpanel"
                    id="checkout-panel-fiat"
                    aria-labelledby="checkout-tab-fiat"
                    style={{ display: "flex", flexDirection: "column", gap: 14 }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <h2 style={{ margin: 0, fontSize: "1.1rem", color: "var(--v2-navy)" }}>
                        2. Pay by Card, ACH, or Enterprise Invoice
                      </h2>
                      <span
                        style={{
                          fontSize: "0.72rem",
                          fontFamily: "var(--v2-mono)",
                          color: stripeStatus.checked
                            ? stripeReady
                              ? "#156d65"
                              : "#92400e"
                            : "var(--v2-slate)",
                        }}
                      >
                        {stripeStatus.checked
                          ? stripeReady
                            ? "● Stripe Ready"
                            : "○ Enabling Soon"
                          : "Checking status..."}
                      </span>
                    </div>

                    {(stripeUnavailable || (stripeStatus.checked && !stripeReady)) && (
                      <div
                        role="status"
                        style={{
                          padding: "12px 14px",
                          borderRadius: 10,
                          background: "#fffbeb",
                          border: "1px solid #f59e0b",
                          color: "#78350f",
                          fontSize: "0.86rem",
                          lineHeight: 1.5,
                          display: "flex",
                          flexDirection: "column",
                          gap: 10,
                        }}
                      >
                        <div>
                          <strong>Card / Invoice rollout in progress:</strong>{" "}
                          {fiatNotice ||
                            "Card/ACH Stripe checkout is being enabled — use Instant USDC right now or request an invoice for annual pilots."}
                        </div>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                          <button
                            type="button"
                            className="v2-btn v2-btn-primary v2-btn-sm"
                            onClick={() => setPaymentMethod("usdc")}
                          >
                            Switch to Instant USDC →
                          </button>
                          <a
                            href="https://github.com/COMMENTZRUS/fair-trade-data-protocol/issues/new?title=FTDP%20Enterprise%20Invoice%20Request"
                            target="_blank"
                            rel="noopener noreferrer"
                            className="v2-btn v2-btn-outline v2-btn-sm"
                          >
                            Request Annual Pilot Invoice ↗
                          </a>
                        </div>
                      </div>
                    )}

                    {fiatError && (
                      <div
                        role="alert"
                        style={{
                          padding: "10px 12px",
                          borderRadius: 9,
                          background: "#fef2f2",
                          border: "1px solid #fecaca",
                          color: "#991b1b",
                          fontSize: "0.84rem",
                        }}
                      >
                        {fiatError}
                      </div>
                    )}

                    {stripeCheckoutUrl && (
                      <div
                        style={{
                          padding: "12px 14px",
                          borderRadius: 10,
                          background: "#f0fdf4",
                          border: "1px solid #10b981",
                          color: "#064e3b",
                          fontSize: "0.86rem",
                          display: "flex",
                          flexWrap: "wrap",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: 10,
                        }}
                      >
                        <span>Your secure Stripe session is ready.</span>
                        <a
                          href={stripeCheckoutUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="v2-btn v2-btn-primary v2-btn-sm"
                        >
                          Open Stripe Checkout ↗
                        </a>
                      </div>
                    )}

                    <form onSubmit={(e) => void handleStartStripeCheckout(e)} style={{ display: "grid", gap: 12 }}>
                      <fieldset style={{ border: "none", padding: 0, margin: 0 }}>
                        <legend style={{ fontSize: "0.82rem", fontWeight: 700, color: "var(--v2-navy)", marginBottom: 8 }}>
                          Select Billing Tier
                        </legend>
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(145px, 1fr))", gap: 8 }}>
                          {fiatPlanOptions.map((opt) => {
                            const active = opt.tier === fiatTier;
                            const isInvoice = opt.tier === "enterprise-invoice";
                            return (
                              <button
                                key={opt.tier}
                                type="button"
                                onClick={() => {
                                  setFiatTier(opt.tier);
                                  if (opt.tier === "24h" || opt.tier === "30d" || opt.tier === "annual") {
                                    setSelectedTier(opt.tier);
                                  }
                                }}
                                aria-pressed={active}
                                style={{
                                  textAlign: "left",
                                  padding: 12,
                                  borderRadius: 10,
                                  cursor: "pointer",
                                  background: active ? "#edf7f6" : "#ffffff",
                                  border: active ? "2px solid #156d65" : "1px solid var(--v2-border)",
                                  display: "flex",
                                  flexDirection: "column",
                                  gap: 4,
                                }}
                              >
                                <span style={{ fontSize: "0.66rem", fontWeight: 800, color: "#156d65", textTransform: "uppercase" }}>
                                  {opt.tier}
                                </span>
                                <strong style={{ fontSize: "1.08rem", color: "var(--v2-navy)" }}>
                                  {isInvoice && opt.amountUsd <= 0
                                    ? "Custom Invoice"
                                    : `${formatUsdcExact(opt.amountUsd)} USD`}
                                </strong>
                                <span style={{ fontSize: "0.72rem", color: "var(--v2-slate)" }}>
                                  {opt.queryQuota > 0
                                    ? `${opt.queryQuota.toLocaleString()} queries`
                                    : "Net-30 / Annual Pilot"}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </fieldset>

                      <label style={{ display: "grid", gap: 5, fontSize: "0.82rem", fontWeight: 700, color: "var(--v2-navy)" }}>
                        Work Email (for receipt / invoice)
                        <input
                          type="email"
                          required
                          autoComplete="email"
                          value={customerEmail}
                          onChange={(e) => setCustomerEmail(e.target.value)}
                          placeholder="name@company.com"
                          style={{
                            padding: "10px 12px",
                            borderRadius: 9,
                            border: "1px solid var(--v2-border)",
                            background: "#ffffff",
                            color: "var(--v2-navy)",
                            fontSize: "0.9rem",
                          }}
                        />
                      </label>

                      <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
                        <button type="submit" className="v2-btn v2-btn-primary" disabled={fiatBusy}>
                          {fiatBusy
                            ? "Connecting to Stripe..."
                            : fiatTier === "enterprise-invoice"
                            ? "Continue to Enterprise Invoice →"
                            : "Continue to Card Checkout →"}
                        </button>
                        <span style={{ fontSize: "0.76rem", color: "var(--v2-slate)" }}>
                          Hosted HTTPS Stripe Checkout · Same 96.5% publisher / 3.5% Foundation split
                        </span>
                      </div>
                    </form>
                  </div>
                )}

                {paymentMethod === "usdc" && (
                  <div
                    role="tabpanel"
                    id="checkout-panel-usdc"
                    aria-labelledby="checkout-tab-usdc"
                    style={{ display: "flex", flexDirection: "column", gap: 14 }}
                  >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <h2 style={{ margin: 0, fontSize: "1.1rem", color: "var(--v2-navy)" }}>
                    2. Pay with Solana USDC (x402)
                  </h2>
                  <span style={{ fontSize: "0.74rem", color: "var(--v2-slate)" }}>
                    Mint <code>{truncateAddress(SOLANA_MAINNET_USDC_MINT, 6, 4)}</code>
                  </span>
                </div>

                {!isSignedIn ? (
                  <div style={{ padding: 14, borderRadius: 10, background: "var(--v2-sand)", border: "1px solid var(--v2-border)", display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
                    <div style={{ fontSize: "0.86rem", color: "var(--v2-navy)", maxWidth: 420 }}>
                      Sign in first so your minted subscription pass and <code>FTDP_CONSENT_V1</code> receipt are bound to your account.
                    </div>
                    <button type="button" className="v2-btn v2-btn-primary" onClick={onSignIn}>
                      Sign In to Continue →
                    </button>
                  </div>
                ) : !invoice ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    <p style={{ margin: 0, fontSize: "0.86rem", color: "var(--v2-slate)" }}>
                      Generate a single-use Solana Mainnet-Beta payment invoice locked to{" "}
                      <strong>{formatUsdcExact(selectedPlan.priceUsdc)} USDC</strong> for{" "}
                      <strong>{selectedPlan.label}</strong>. No credit card fees or recurring surprises.
                    </p>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
                      <button
                        type="button"
                        className="v2-btn v2-btn-primary"
                        disabled={invoiceBusy}
                        onClick={() => void handleGenerateInvoice()}
                      >
                        {invoiceBusy
                          ? "Generating Invoice..."
                          : `Generate ${formatUsdcExact(selectedPlan.priceUsdc)} USDC Invoice →`}
                      </button>
                      <span style={{ fontSize: "0.76rem", color: "var(--v2-slate)" }}>
                        Includes exact recipient, amount &amp; required SPL Memo
                      </span>
                    </div>
                  </div>
                ) : (
                  <div style={{ padding: 16, borderRadius: 12, background: "#0b2232", color: "#e2f1f8", display: "grid", gap: 12 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                      <strong style={{ color: "#fde68a", fontSize: "0.94rem" }}>
                        Send exactly {formatUsdcExact(invoice.requirements.amountUsdc)} USDC on Solana Mainnet-Beta
                      </strong>
                      <span
                        style={{
                          fontFamily: "var(--v2-mono)",
                          fontSize: "0.75rem",
                          padding: "3px 8px",
                          borderRadius: 999,
                          background: invoiceExpired ? "rgba(239,68,68,0.25)" : "rgba(16,185,129,0.22)",
                          color: invoiceExpired ? "#fecaca" : "#a7f3d0",
                        }}
                      >
                        {invoiceExpired ? "Invoice expired" : `Expires in ${formatCountdown(expiresRemainingSec)}`}
                      </span>
                    </div>

                    <div style={{ display: "grid", gap: 8, fontFamily: "var(--v2-mono)", fontSize: "0.76rem" }}>
                      {[
                        { label: "Amount (base units)", value: `${invoice.requirements.amountUsdc} USDC (${invoice.requirements.amountBaseUnits})`, copyVal: String(invoice.requirements.amountUsdc) },
                        { label: "Recipient Wallet", value: invoice.requirements.recipient, copyVal: invoice.requirements.recipient },
                        { label: "Required SPL Memo", value: invoice.requirements.memo, copyVal: invoice.requirements.memo },
                        { label: "USDC Mint", value: invoice.requirements.mint, copyVal: invoice.requirements.mint },
                      ].map((row) => (
                        <div
                          key={row.label}
                          style={{
                            display: "flex",
                            flexWrap: "wrap",
                            justifyContent: "space-between",
                            alignItems: "center",
                            gap: 8,
                            padding: "8px 10px",
                            borderRadius: 8,
                            background: "rgba(255,255,255,0.06)",
                          }}
                        >
                          <div style={{ minWidth: 0, flex: "1 1 220px" }}>
                            <div style={{ fontSize: "0.66rem", color: "#8ee0d6", marginBottom: 2 }}>{row.label}</div>
                            <code style={{ wordBreak: "break-all", color: "#fff" }}>{row.value}</code>
                          </div>
                          <button
                            type="button"
                            className="v2-btn v2-btn-glass v2-btn-sm"
                            onClick={() => handleCopy(row.label, row.copyVal)}
                          >
                            Copy
                          </button>
                        </div>
                      ))}
                    </div>

                    <div style={{ fontSize: "0.78rem", color: "rgba(220,238,248,0.82)", lineHeight: 1.45 }}>
                      Include the <strong>exact SPL Memo</strong> above in your transfer (supported natively in Phantom,
                      Solflare, Backpack, and `@ftdp/agent-sdk`). Wait until finalized on Solana, then paste the transaction signature below.
                    </div>

                    <div style={{ display: "grid", gap: 8 }}>
                      <label style={{ fontSize: "0.78rem", fontWeight: 700, color: "#8ee0d6" }}>
                        Finalized Solana Transaction Signature
                      </label>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                        <input
                          type="text"
                          value={txSignature}
                          onChange={(e) => setTxSignature(e.target.value)}
                          placeholder="Paste finalized Solana tx signature..."
                          style={{
                            flex: "1 1 260px",
                            padding: "9px 12px",
                            borderRadius: 8,
                            border: "1px solid rgba(142,224,214,0.4)",
                            background: "#071722",
                            color: "#fff",
                            fontSize: "0.84rem",
                            fontFamily: "var(--v2-mono)",
                          }}
                        />
                        <button
                          type="button"
                          className="v2-btn v2-btn-gold"
                          disabled={verifyBusy || invoiceExpired}
                          onClick={() => void handleVerifyAndMint()}
                        >
                          {verifyBusy ? "Verifying On-Chain..." : "Verify & Mint Pass →"}
                        </button>
                      </div>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
                        <button
                          type="button"
                          className="v2-btn v2-btn-glass v2-btn-sm"
                          disabled={invoiceBusy}
                          onClick={() => void handleGenerateInvoice()}
                        >
                          {invoiceBusy ? "Refreshing..." : "Refresh Invoice"}
                        </button>
                        {txSignature.trim().length >= 64 && (
                          <a
                            href={`https://solscan.io/tx/${encodeURIComponent(txSignature.trim())}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            style={{ color: "#8ee0d6", fontSize: "0.76rem", textDecoration: "underline" }}
                          >
                            Check tx on Solscan ↗
                          </a>
                        )}
                      </div>
                    </div>

                    <details style={{ marginTop: 2 }}>
                      <summary style={{ cursor: "pointer", fontSize: "0.74rem", color: "#94b8cc" }}>
                        Show raw x402 invoice JSON (for CLI / AI agents)
                      </summary>
                      <pre
                        style={{
                          margin: "8px 0 0",
                          padding: 10,
                          borderRadius: 8,
                          background: "#050f17",
                          color: "#bae6fd",
                          fontSize: "0.72rem",
                          overflowX: "auto",
                        }}
                      >
                        {JSON.stringify(invoice.rawBody, null, 2)}
                      </pre>
                    </details>
                  </div>
                )}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* RIGHT: Order Summary */}
          <aside className="v2-card" style={{ padding: 22, display: "flex", flexDirection: "column", gap: 14 }}>
            <div>
              <h2 style={{ margin: "4px 0 2px", fontSize: "1.18rem", color: "var(--v2-navy)" }}>
                {selectedUnion.name}
              </h2>
              <code style={{ fontSize: "0.74rem", color: "var(--v2-slate)" }}>{selectedUnion.id}</code>
            </div>

            <div style={{ display: "grid", gap: 8, paddingTop: 10, borderTop: "1px solid var(--v2-border)", fontSize: "0.86rem" }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                <span style={{ color: "var(--v2-slate)" }}>Plan</span>
                <strong style={{ color: "var(--v2-navy)" }}>
                  {paymentMethod === "fiat" ? selectedFiatPlan.label : selectedPlan.label}
                </strong>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                <span style={{ color: "var(--v2-slate)" }}>Duration</span>
                <strong style={{ color: "var(--v2-navy)" }}>
                  {isCustomEnterpriseInvoice
                    ? "Annual / Net-30"
                    : formatDuration(
                        (paymentMethod === "fiat" && selectedFiatPlan.durationSec) ||
                          selectedPlan.durationSec
                      )}
                </strong>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                <span style={{ color: "var(--v2-slate)" }}>Included Queries</span>
                <strong style={{ color: "var(--v2-navy)" }}>
                  {isCustomEnterpriseInvoice
                    ? "Custom SLA"
                    : (paymentMethod === "fiat" && selectedFiatPlan.queryQuota > 0
                        ? selectedFiatPlan.queryQuota
                        : selectedPlan.queryQuota
                      ).toLocaleString()}
                </strong>
              </div>
              {!isCustomEnterpriseInvoice && (
                <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                  <span style={{ color: "var(--v2-slate)" }}>Effective Rate</span>
                  <strong style={{ color: "#156d65" }}>${effectivePerQuery.toFixed(4)} / query</strong>
                </div>
              )}
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                <span style={{ color: "var(--v2-slate)" }}>Live Contributors</span>
                <strong style={{ color: "var(--v2-navy)" }}>{selectedUnion.contributorCount.toLocaleString()}</strong>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                <span style={{ color: "var(--v2-slate)" }}>Privacy Floor</span>
                <strong style={{ color: "#156d65" }}>k ≥ 20 · Zero PII</strong>
              </div>
            </div>

            <div style={{ padding: 12, borderRadius: 10, background: "var(--v2-sand)", border: "1px solid var(--v2-border)", fontSize: "0.8rem", display: "grid", gap: 5 }}>
              <div style={{ fontWeight: 700, color: "var(--v2-navy)" }}>Transparent Fair Trade Split</div>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span style={{ color: "var(--v2-slate)" }}>Verified Contributors ({pubPct}%)</span>
                <strong style={{ color: "#156d65" }}>
                  {isCustomEnterpriseInvoice
                    ? `${pubPct}% of invoice`
                    : `$${pubAmount.toFixed(2)} ${paymentMethod === "fiat" ? "USD" : "USDC"}`}
                </strong>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span style={{ color: "var(--v2-slate)" }}>Fair Trade Data Foundation ({protoPct}%)</span>
                <strong style={{ color: "var(--v2-navy)" }}>
                  {isCustomEnterpriseInvoice
                    ? `${protoPct}% of invoice`
                    : `$${protoAmount.toFixed(2)} ${paymentMethod === "fiat" ? "USD" : "USDC"}`}
                </strong>
              </div>
            </div>

            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", paddingTop: 10, borderTop: "2px solid var(--v2-border)" }}>
              <strong style={{ color: "var(--v2-navy)", fontSize: "0.95rem" }}>Total Due Today</strong>
              <strong style={{ color: "var(--v2-navy)", fontSize: isCustomEnterpriseInvoice ? "1.15rem" : "1.55rem" }}>
                {isCustomEnterpriseInvoice ? (
                  "Custom Invoice"
                ) : (
                  <>
                    {formatUsdcExact(effectiveAmount)}{" "}
                    <span style={{ fontSize: "0.82rem", color: "var(--v2-slate)" }}>
                      {paymentMethod === "fiat" ? "USD" : "USDC"}
                    </span>
                  </>
                )}
              </strong>
            </div>

            <ul style={{ margin: 0, paddingLeft: 18, fontSize: "0.78rem", color: "var(--v2-slate)", display: "grid", gap: 4 }}>
              <li>REST API + live Server-Sent Events (<code>?format=sse</code>)</li>
              <li>Signed <code>FTDP_CONSENT_V1</code> receipt + UCAN capability card</li>
              <li>Revocable anytime from My Active Subscription Passes</li>
              <li>One-time prepaid USDC — no auto-renewal charges</li>
            </ul>
          </aside>
        </div>
      </section>
    </div>
  );
}
