import crypto from "crypto";
import { FtdpStore } from "../store";
import {
  appendLedger,
  ensureAgenticState,
  pruneAgenticMap,
  recordKyaEvent,
} from "./agenticStore";
import {
  BillingInterval,
  COMPLIANCE_SAAS_PLANS,
  CompliancePlanId,
  ComplianceSubscriptionRecord,
  computeCompliancePlanPricing,
  getActiveComplianceSubscription,
  getCompliancePlanStatus,
  parseBillingInterval,
} from "./complianceBilling";
import { computeSchemaHash, issueConsentReceipt } from "./receipts";

export type StripePaidPlanId = Exclude<CompliancePlanId, "free-community">;
export type StripeFetchLike = typeof fetch;

const STRIPE_API_BASE = "https://api.stripe.com/v1";
const PAID_PLAN_IDS = new Set<string>(["growth-usdc", "enterprise-usdc"]);
const MAX_STRIPE_EVENTS = 5_000;
const MAX_STRIPE_REFS = 5_000;
const MAX_COMPLIANCE_SUBSCRIPTIONS = 2_000;
const WEBHOOK_TOLERANCE_SEC = 300;
const SESSION_ID_RE = /^cs_(test|live)_[A-Za-z0-9_]+$/;
const CUSTOMER_ID_RE = /^cus_[A-Za-z0-9]+$/;
const SUB_ID_RE = /^sub_[A-Za-z0-9]+$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function getStripeSecretKey(): string {
  return (process.env.STRIPE_SECRET_KEY || "").trim();
}

function getStripeWebhookSecret(): string {
  return (process.env.STRIPE_WEBHOOK_SECRET || "").trim();
}

export function isStripeConfigured(): boolean {
  const key = getStripeSecretKey();
  return key.startsWith("sk_") || key.startsWith("rk_");
}

export function isStripeWebhookConfigured(): boolean {
  return getStripeWebhookSecret().length > 0;
}

function resolveConfiguredStripePriceId(planId: StripePaidPlanId, billingInterval: BillingInterval): string {
  if (billingInterval === "year") {
    return planId === "growth-usdc"
      ? (process.env.STRIPE_PRICE_GROWTH_ANNUAL_ID || "").trim()
      : (process.env.STRIPE_PRICE_ENTERPRISE_ANNUAL_ID || "").trim();
  }
  if (planId === "growth-usdc") {
    return (process.env.STRIPE_PRICE_GROWTH_ID || "").trim();
  }
  return (process.env.STRIPE_PRICE_ENTERPRISE_ID || "").trim();
}

export function resolveSafePortalBaseUrl(originHeader?: string): string {
  const envBase = (process.env.FTDP_WEB_URL || "https://fairtradedata.org").trim().replace(/\/+$/, "");
  const allowedOrigins = new Set<string>([
    "https://fairtradedata.org",
    "https://www.fairtradedata.org",
    "https://fairtradedata.xyz",
  ]);
  try {
    allowedOrigins.add(new URL(envBase).origin);
  } catch {
    // ignore malformed env value
  }
  const extraOrigins = (process.env.FTDP_CORS_ORIGIN || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const raw of extraOrigins) {
    if (raw === "*") continue;
    try {
      allowedOrigins.add(new URL(raw).origin);
    } catch {
      // ignore invalid origin
    }
  }

  if (originHeader) {
    try {
      const parsed = new URL(originHeader.trim());
      if (allowedOrigins.has(parsed.origin)) {
        return parsed.origin;
      }
      const isProd = (process.env.NODE_ENV || "").toLowerCase() === "production" || Boolean(process.env.RAILWAY_ENVIRONMENT);
      if (
        !isProd &&
        parsed.protocol === "http:" &&
        (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
      ) {
        return parsed.origin;
      }
    } catch {
      // ignore invalid Origin header
    }
  }

  return envBase || "https://fairtradedata.org";
}

function normalizeHeaderValue(value: string | string[] | undefined): string {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value) && typeof value[0] === "string") return value[0].trim();
  return "";
}

export function verifyStripeWebhookSignature(params: {
  rawBody: string;
  signatureHeader: string;
  webhookSecret: string;
  nowSec: number;
  toleranceSec?: number;
}): { valid: true; timestamp: number } | { valid: false; reason: string } {
  const { rawBody, signatureHeader, webhookSecret, nowSec, toleranceSec = WEBHOOK_TOLERANCE_SEC } = params;
  if (!webhookSecret) return { valid: false, reason: "webhook_secret_missing" };
  if (!signatureHeader) return { valid: false, reason: "signature_header_missing" };

  let timestamp = 0;
  const signatures: string[] = [];
  for (const part of signatureHeader.split(",")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key === "t" && /^\d+$/.test(val)) {
      timestamp = Number(val);
    } else if (key === "v1" && /^[0-9a-fA-F]{64}$/.test(val)) {
      signatures.push(val.toLowerCase());
    }
  }

  if (!timestamp || signatures.length === 0) {
    return { valid: false, reason: "signature_header_malformed" };
  }
  if (Math.abs(nowSec - timestamp) > toleranceSec) {
    return { valid: false, reason: "signature_timestamp_out_of_tolerance" };
  }

  const expectedHex = crypto
    .createHmac("sha256", webhookSecret)
    .update(`${timestamp}.${rawBody}`, "utf8")
    .digest("hex");
  const expectedBuf = Buffer.from(expectedHex, "hex");

  for (const sigHex of signatures) {
    const actualBuf = Buffer.from(sigHex, "hex");
    if (actualBuf.length === expectedBuf.length && crypto.timingSafeEqual(actualBuf, expectedBuf)) {
      return { valid: true, timestamp };
    }
  }

  return { valid: false, reason: "signature_mismatch" };
}

async function stripeRequest(params: {
  path: string;
  method: "GET" | "POST";
  body?: URLSearchParams;
  fetchImpl?: StripeFetchLike;
}): Promise<{ ok: boolean; status: number; json: Record<string, unknown> }> {
  const secretKey = getStripeSecretKey();
  const fn = params.fetchImpl || globalThis.fetch;
  const res = await fn(`${STRIPE_API_BASE}${params.path}`, {
    method: params.method,
    headers: {
      Authorization: `Bearer ${secretKey}`,
      ...(params.method === "POST" ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
    },
    ...(params.method === "POST" && params.body ? { body: params.body.toString() } : {}),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, status: res.status, json };
}

function getStripeErrorMessage(json: Record<string, unknown>, fallback: string): string {
  const errObj = json.error;
  if (errObj && typeof errObj === "object" && typeof (errObj as { message?: unknown }).message === "string") {
    return (errObj as { message: string }).message;
  }
  return fallback;
}

function extractStringId(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (value && typeof value === "object" && typeof (value as { id?: unknown }).id === "string") {
    return (value as { id: string }).id.trim();
  }
  return "";
}

function findSubscriptionByStripeId(
  store: FtdpStore,
  stripeSubscriptionId: string
): ComplianceSubscriptionRecord | null {
  if (!stripeSubscriptionId) return null;
  const ag = ensureAgenticState(store);
  const matches = Object.values(ag.complianceSubscriptions || {}).filter(
    (s) => s.stripeSubscriptionId === stripeSubscriptionId
  );
  if (matches.length === 0) return null;
  matches.sort((a, b) => b.expiresAt - a.expiresAt || b.createdAt - a.createdAt);
  return matches[0];
}

function activateSubscriptionFromStripe(params: {
  store: FtdpStore;
  deploymentId: string;
  planId: StripePaidPlanId;
  actorId: string;
  tenantId: string;
  stripeCustomerId?: string;
  stripeSubscriptionId?: string;
  stripeSessionId?: string;
  stripeInvoiceId?: string;
  billingInterval?: BillingInterval;
  periodEndSec?: number;
  amountUsd?: number;
  nowSec: number;
  signingSecret: string;
}): { activated: true; duplicate: boolean; subscription: ComplianceSubscriptionRecord; receipt?: Record<string, unknown> } {
  const {
    store,
    deploymentId,
    planId,
    actorId,
    tenantId,
    stripeCustomerId,
    stripeSubscriptionId,
    stripeSessionId,
    stripeInvoiceId,
    billingInterval = "month",
    periodEndSec,
    amountUsd,
    nowSec,
    signingSecret,
  } = params;

  const ag = ensureAgenticState(store);
  if (!ag.complianceSubscriptions) ag.complianceSubscriptions = {};
  if (!ag.stripeCustomerIds) ag.stripeCustomerIds = {};
  if (!ag.stripeProcessedRefs) ag.stripeProcessedRefs = {};

  if (stripeCustomerId && CUSTOMER_ID_RE.test(stripeCustomerId)) {
    ag.stripeCustomerIds[deploymentId] = stripeCustomerId;
  }

  const txRef = stripeInvoiceId
    ? `stripe:inv:${stripeInvoiceId}`
    : stripeSessionId
    ? `stripe:cs:${stripeSessionId}`
    : `stripe:sub:${stripeSubscriptionId || deploymentId}:${periodEndSec || nowSec}`;

  // Deduplicate if both checkout confirm and webhook fire for the same payment reference
  const existingByRef = Object.values(ag.complianceSubscriptions).find(
    (s) => s.txSignature === txRef || (stripeSessionId && s.stripeSessionId === stripeSessionId && !stripeInvoiceId)
  );
  if (existingByRef) {
    if (stripeCustomerId && !existingByRef.stripeCustomerId) existingByRef.stripeCustomerId = stripeCustomerId;
    if (stripeSubscriptionId && !existingByRef.stripeSubscriptionId) existingByRef.stripeSubscriptionId = stripeSubscriptionId;
    if (periodEndSec && periodEndSec > existingByRef.expiresAt) existingByRef.expiresAt = periodEndSec;
    store.persist();
    return { activated: true, duplicate: true, subscription: existingByRef };
  }

  // If invoice renewal arrives for an existing subscription already activated via checkout.session.completed,
  // update that record in place when the same period end matches instead of creating a duplicate active entry.
  const existingBySub = stripeSubscriptionId ? findSubscriptionByStripeId(store, stripeSubscriptionId) : null;
  if (
    existingBySub &&
    stripeInvoiceId &&
    Object.hasOwn(ag.stripeProcessedRefs, txRef)
  ) {
    return { activated: true, duplicate: true, subscription: existingBySub };
  }

  const plan = COMPLIANCE_SAAS_PLANS[planId];
  const pricing = computeCompliancePlanPricing(planId, billingInterval);
  const paidAmount = typeof amountUsd === "number" && amountUsd > 0 ? amountUsd : pricing.amountUsd;
  const activeSamePlan = getActiveComplianceSubscription(store, deploymentId, nowSec);
  const stackedExpiry = (activeSamePlan && activeSamePlan.planId === planId ? activeSamePlan.expiresAt : nowSec) + pricing.durationSec;
  const expiresAt =
    typeof periodEndSec === "number" && periodEndSec > nowSec
      ? Math.max(periodEndSec, existingBySub && existingBySub.expiresAt > nowSec ? existingBySub.expiresAt : 0)
      : stackedExpiry;

  const receipt = issueConsentReceipt({
    unionId: `compliance:${deploymentId}`,
    contributorCount: 1,
    consentRoot: `0x${crypto.createHash("sha256").update(`ftdp:cplan:stripe:${deploymentId}:${planId}:${billingInterval}:${txRef}`).digest("hex")}`,
    schemaHash: computeSchemaHash({
      planId,
      deploymentId,
      paymentRail: "stripe",
      billingInterval,
      amountUsd: String(pricing.amountUsd),
    }),
    timestamp: nowSec,
    licenseType: "x402_query",
    signingSecret,
    buyerActorId: actorId,
    amountUsdc: paidAmount,
  });
  ag.receipts[receipt.receiptId] = receipt;

  let subRecord: ComplianceSubscriptionRecord;
  if (existingBySub && stripeInvoiceId && existingBySub.planId === planId) {
    existingBySub.status = "active";
    existingBySub.expiresAt = expiresAt;
    existingBySub.billingInterval = billingInterval;
    existingBySub.stripeInvoiceId = stripeInvoiceId;
    if (stripeCustomerId) existingBySub.stripeCustomerId = stripeCustomerId;
    existingBySub.receiptId = receipt.receiptId;
    existingBySub.txSignature = txRef;
    existingBySub.priceUsdc = paidAmount;
    subRecord = existingBySub;
  } else {
    const subscriptionId = `csub_${crypto.randomBytes(8).toString("hex")}`;
    subRecord = {
      subscriptionId,
      deploymentId,
      planId,
      buyerActorId: actorId,
      tenantId,
      priceUsdc: paidAmount,
      billingInterval,
      txSignature: txRef,
      receiptId: receipt.receiptId,
      status: "active",
      createdAt: nowSec,
      expiresAt,
      paymentRail: "stripe",
      ...(stripeCustomerId ? { stripeCustomerId } : {}),
      ...(stripeSubscriptionId ? { stripeSubscriptionId } : {}),
      ...(stripeSessionId ? { stripeSessionId } : {}),
      ...(stripeInvoiceId ? { stripeInvoiceId } : {}),
    };
    ag.complianceSubscriptions[subscriptionId] = subRecord;
    pruneAgenticMap(ag.complianceSubscriptions, MAX_COMPLIANCE_SUBSCRIPTIONS, (s) => s.createdAt);
  }

  ag.stripeProcessedRefs[txRef] = nowSec;
  if (stripeSessionId) ag.stripeProcessedRefs[`stripe:cs:${stripeSessionId}`] = nowSec;
  pruneAgenticMap(ag.stripeProcessedRefs, MAX_STRIPE_REFS, (ts) => ts);

  recordKyaEvent(store, actorId, { settledQueries: 1, settledUsdc: paidAmount }, nowSec);
  appendLedger(store, {
    timestamp: nowSec,
    kind: "compliance_plan_activated",
    unionId: "compliance-saas",
    actorId,
    amountUsdc: paidAmount,
    publisherShareUsdc: 0,
    protocolFeeUsdc: paidAmount,
    receiptId: receipt.receiptId,
    txSignature: txRef,
    summary: `Activated ${plan.name} on ${deploymentId} ($${paidAmount} USD via Stripe / ${billingInterval === "year" ? "annual · 15% off" : "monthly"})`,
  });
  store.persist();

  return { activated: true, duplicate: false, subscription: subRecord, receipt: receipt as unknown as Record<string, unknown> };
}

export async function createStripeCheckoutSession(params: {
  store: FtdpStore;
  deploymentId: string;
  input: Record<string, unknown>;
  headers: Record<string, string | string[] | undefined>;
  actorId: string;
  tenantId: string;
  buyerEmail?: string;
  fetchImpl?: StripeFetchLike;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const { store, deploymentId, input, headers, actorId, tenantId, buyerEmail, fetchImpl } = params;
  if (!isStripeConfigured()) {
    return {
      status: 503,
      body: {
        error: "stripe_not_configured",
        message: "Stripe card checkout is not configured on this node. Set STRIPE_SECRET_KEY in Railway.",
      },
    };
  }
  if (!deploymentId || !store.state.deployments[deploymentId]) {
    return { status: 404, body: { error: "Deployment not found" } };
  }
  const ag = ensureAgenticState(store);
  if (ag.killSwitch.active) {
    return {
      status: 503,
      body: { error: "agentic_kill_switch_active", message: "Compliance plan checkout paused by operator kill switch" },
    };
  }

  const planIdRaw = typeof input.planId === "string" ? input.planId.trim().toLowerCase() : "";
  if (!PAID_PLAN_IDS.has(planIdRaw)) {
    return {
      status: 400,
      body: { error: "invalid_plan", message: "planId must be one of: growth-usdc, enterprise-usdc" },
    };
  }
  const parsedInterval = parseBillingInterval(input.billingInterval);
  if (!parsedInterval.ok) {
    return {
      status: 400,
      body: { error: "invalid_billing_interval", message: "billingInterval must be month or year" },
    };
  }
  const billingInterval = parsedInterval.interval;
  const planId = planIdRaw as StripePaidPlanId;
  const plan = COMPLIANCE_SAAS_PLANS[planId];
  const pricing = computeCompliancePlanPricing(planId, billingInterval);
  const originHeader = normalizeHeaderValue(headers["origin"]);
  const baseUrl = resolveSafePortalBaseUrl(originHeader);
  const priceId = resolveConfiguredStripePriceId(planId, billingInterval);

  const form = new URLSearchParams();
  form.set("mode", "subscription");
  form.set("allow_promotion_codes", "true");
  form.set("client_reference_id", deploymentId);
  form.set("success_url", `${baseUrl}/?stripe_session_id={CHECKOUT_SESSION_ID}#compliance`);
  form.set("cancel_url", `${baseUrl}/?stripe_canceled=1#compliance`);
  form.set("line_items[0][quantity]", "1");

  if (priceId) {
    form.set("line_items[0][price]", priceId);
  } else {
    form.set("line_items[0][price_data][currency]", "usd");
    form.set("line_items[0][price_data][unit_amount]", String(pricing.amountCents));
    form.set("line_items[0][price_data][recurring][interval]", billingInterval);
    form.set(
      "line_items[0][price_data][product_data][name]",
      billingInterval === "year" ? `FTDP ${plan.name} (Annual — 15% Off)` : `FTDP ${plan.name}`
    );
    form.set(
      "line_items[0][price_data][product_data][description]",
      `${plan.receiptsIncluded.toLocaleString()} consent records/mo · ${plan.monthlyBlindEmailsIncluded.toLocaleString()} Blind Email Relay sends/mo`
    );
  }

  const existingCustomerId = ag.stripeCustomerIds?.[deploymentId] || "";
  if (existingCustomerId && CUSTOMER_ID_RE.test(existingCustomerId)) {
    form.set("customer", existingCustomerId);
  } else if (buyerEmail && EMAIL_RE.test(buyerEmail.trim())) {
    form.set("customer_email", buyerEmail.trim());
  }

  form.set("metadata[deploymentId]", deploymentId);
  form.set("metadata[planId]", planId);
  form.set("metadata[billingInterval]", billingInterval);
  form.set("metadata[buyerActorId]", actorId);
  form.set("metadata[tenantId]", tenantId);
  form.set("subscription_data[metadata][deploymentId]", deploymentId);
  form.set("subscription_data[metadata][planId]", planId);
  form.set("subscription_data[metadata][billingInterval]", billingInterval);
  form.set("subscription_data[metadata][buyerActorId]", actorId);
  form.set("subscription_data[metadata][tenantId]", tenantId);

  try {
    const res = await stripeRequest({
      path: "/checkout/sessions",
      method: "POST",
      body: form,
      fetchImpl,
    });
    if (!res.ok) {
      return {
        status: 502,
        body: {
          error: "stripe_checkout_failed",
          message: getStripeErrorMessage(res.json, `Stripe returned HTTP ${res.status}`),
        },
      };
    }
    const sessionId = typeof res.json.id === "string" ? res.json.id : "";
    const checkoutUrl = typeof res.json.url === "string" ? res.json.url : "";
    if (!sessionId || !checkoutUrl) {
      return {
        status: 502,
        body: { error: "stripe_checkout_invalid_response", message: "Stripe did not return a checkout URL" },
      };
    }
    return {
      status: 200,
      body: {
        sessionId,
        checkoutUrl,
        deploymentId,
        planId,
        billingInterval,
        amountUsd: pricing.amountUsd,
        discountPct: pricing.discountPct,
        savingsUsd: pricing.savingsUsd,
        paymentRail: "stripe",
      },
    };
  } catch (err) {
    return {
      status: 502,
      body: {
        error: "stripe_network_error",
        message: err instanceof Error ? err.message : "Failed to reach Stripe API",
      },
    };
  }
}

export async function confirmStripeCheckoutSession(params: {
  store: FtdpStore;
  deploymentId: string;
  input: Record<string, unknown>;
  actorId: string;
  tenantId: string;
  nowSec: number;
  signingSecret: string;
  fetchImpl?: StripeFetchLike;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const { store, deploymentId, input, actorId, tenantId, nowSec, signingSecret, fetchImpl } = params;
  if (!isStripeConfigured()) {
    return { status: 503, body: { error: "stripe_not_configured" } };
  }
  if (!deploymentId || !store.state.deployments[deploymentId]) {
    return { status: 404, body: { error: "Deployment not found" } };
  }
  const sessionId = typeof input.sessionId === "string" ? input.sessionId.trim() : "";
  if (!SESSION_ID_RE.test(sessionId)) {
    return { status: 400, body: { error: "invalid_session_id", message: "Expected a valid Stripe Checkout sessionId (cs_...)" } };
  }

  try {
    const res = await stripeRequest({
      path: `/checkout/sessions/${encodeURIComponent(sessionId)}?expand[]=subscription`,
      method: "GET",
      fetchImpl,
    });
    if (!res.ok) {
      return {
        status: 502,
        body: {
          error: "stripe_lookup_failed",
          message: getStripeErrorMessage(res.json, `Stripe returned HTTP ${res.status}`),
        },
      };
    }

    const metadata = (res.json.metadata && typeof res.json.metadata === "object"
      ? (res.json.metadata as Record<string, unknown>)
      : {});
    const metaDeploymentId = typeof metadata.deploymentId === "string" ? metadata.deploymentId.trim() : "";
    const metaPlanId = typeof metadata.planId === "string" ? metadata.planId.trim().toLowerCase() : "";
    if (metaDeploymentId !== deploymentId) {
      return {
        status: 403,
        body: { error: "stripe_deployment_mismatch", message: "Checkout session does not belong to this deployment" },
      };
    }
    if (!PAID_PLAN_IDS.has(metaPlanId)) {
      return { status: 400, body: { error: "stripe_invalid_plan" } };
    }

    const paymentStatus = typeof res.json.payment_status === "string" ? res.json.payment_status : "";
    const subObj =
      res.json.subscription && typeof res.json.subscription === "object"
        ? (res.json.subscription as Record<string, unknown>)
        : null;
    const subStatus = typeof subObj?.status === "string" ? subObj.status : "";
    const paid =
      paymentStatus === "paid" ||
      paymentStatus === "no_payment_required" ||
      subStatus === "active" ||
      subStatus === "trialing";
    if (!paid) {
      return {
        status: 402,
        body: {
          error: "stripe_payment_incomplete",
          message: `Checkout session payment status is "${paymentStatus || "unpaid"}"`,
        },
      };
    }

    const stripeCustomerId = extractStringId(res.json.customer);
    const stripeSubscriptionId = extractStringId(res.json.subscription);
    const periodEndSec =
      typeof subObj?.current_period_end === "number" ? Math.floor(subObj.current_period_end) : undefined;
    const amountUsd =
      typeof res.json.amount_total === "number" && res.json.amount_total > 0
        ? Number((res.json.amount_total / 100).toFixed(2))
        : undefined;

    const metaInterval = parseBillingInterval(metadata.billingInterval);
    const billingInterval: BillingInterval = metaInterval.ok ? metaInterval.interval : "month";
    const activated = activateSubscriptionFromStripe({
      store,
      deploymentId,
      planId: metaPlanId as StripePaidPlanId,
      actorId: typeof metadata.buyerActorId === "string" && metadata.buyerActorId ? metadata.buyerActorId : actorId,
      tenantId: typeof metadata.tenantId === "string" && metadata.tenantId ? metadata.tenantId : tenantId,
      stripeCustomerId: CUSTOMER_ID_RE.test(stripeCustomerId) ? stripeCustomerId : undefined,
      stripeSubscriptionId: SUB_ID_RE.test(stripeSubscriptionId) ? stripeSubscriptionId : undefined,
      stripeSessionId: sessionId,
      billingInterval,
      periodEndSec,
      amountUsd,
      nowSec,
      signingSecret,
    });

    return {
      status: activated.duplicate ? 200 : 201,
      body: {
        activated: true,
        duplicate: activated.duplicate,
        subscription: activated.subscription,
        planStatus: getCompliancePlanStatus(store, deploymentId, nowSec),
        ...(activated.receipt ? { receipt: activated.receipt } : {}),
      },
    };
  } catch (err) {
    return {
      status: 502,
      body: {
        error: "stripe_network_error",
        message: err instanceof Error ? err.message : "Failed to verify Stripe session",
      },
    };
  }
}

export async function createStripeBillingPortalSession(params: {
  store: FtdpStore;
  deploymentId: string;
  headers: Record<string, string | string[] | undefined>;
  nowSec: number;
  fetchImpl?: StripeFetchLike;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const { store, deploymentId, headers, nowSec, fetchImpl } = params;
  if (!isStripeConfigured()) {
    return { status: 503, body: { error: "stripe_not_configured" } };
  }
  if (!deploymentId || !store.state.deployments[deploymentId]) {
    return { status: 404, body: { error: "Deployment not found" } };
  }
  const ag = ensureAgenticState(store);
  const active = getActiveComplianceSubscription(store, deploymentId, nowSec);
  const customerId = active?.stripeCustomerId || ag.stripeCustomerIds?.[deploymentId] || "";
  if (!customerId || !CUSTOMER_ID_RE.test(customerId)) {
    return {
      status: 404,
      body: { error: "stripe_customer_not_found", message: "No Stripe billing profile found for this site yet" },
    };
  }
  const baseUrl = resolveSafePortalBaseUrl(normalizeHeaderValue(headers["origin"]));
  const form = new URLSearchParams();
  form.set("customer", customerId);
  form.set("return_url", `${baseUrl}/#compliance`);

  try {
    const res = await stripeRequest({
      path: "/billing_portal/sessions",
      method: "POST",
      body: form,
      fetchImpl,
    });
    if (!res.ok) {
      return {
        status: 502,
        body: {
          error: "stripe_portal_failed",
          message: getStripeErrorMessage(res.json, `Stripe returned HTTP ${res.status}`),
        },
      };
    }
    const portalUrl = typeof res.json.url === "string" ? res.json.url : "";
    if (!portalUrl) {
      return { status: 502, body: { error: "stripe_portal_invalid_response" } };
    }
    return { status: 200, body: { portalUrl, customerId } };
  } catch (err) {
    return {
      status: 502,
      body: {
        error: "stripe_network_error",
        message: err instanceof Error ? err.message : "Failed to open Stripe Billing Portal",
      },
    };
  }
}

export function handleStripeWebhookEvent(params: {
  store: FtdpStore;
  rawBody: string;
  headers: Record<string, string | string[] | undefined>;
  nowSec: number;
  signingSecret: string;
}): { status: number; body: Record<string, unknown> } {
  const { store, rawBody, headers, nowSec, signingSecret } = params;
  const webhookSecret = getStripeWebhookSecret();
  if (!webhookSecret) {
    return {
      status: 503,
      body: { error: "stripe_webhook_not_configured", message: "Set STRIPE_WEBHOOK_SECRET in Railway" },
    };
  }
  const sigHeader = normalizeHeaderValue(headers["stripe-signature"]);
  const verified = verifyStripeWebhookSignature({
    rawBody,
    signatureHeader: sigHeader,
    webhookSecret,
    nowSec,
  });
  if (!verified.valid) {
    return { status: 400, body: { error: "invalid_stripe_signature", reason: verified.reason } };
  }

  let event: { id?: string; type?: string; data?: { object?: Record<string, unknown> } };
  try {
    event = JSON.parse(rawBody) as typeof event;
  } catch {
    return { status: 400, body: { error: "invalid_json" } };
  }

  const eventId = typeof event.id === "string" ? event.id.trim() : "";
  const eventType = typeof event.type === "string" ? event.type.trim() : "";
  const obj = event.data?.object;
  if (!eventId || !eventType || !obj || typeof obj !== "object") {
    return { status: 400, body: { error: "malformed_stripe_event" } };
  }

  const ag = ensureAgenticState(store);
  if (!ag.stripeProcessedEvents) ag.stripeProcessedEvents = {};
  if (Object.hasOwn(ag.stripeProcessedEvents, eventId)) {
    return { status: 200, body: { received: true, duplicate: true, eventId, type: eventType } };
  }

  if (eventType === "checkout.session.completed") {
    const mode = typeof obj.mode === "string" ? obj.mode : "";
    const paymentStatus = typeof obj.payment_status === "string" ? obj.payment_status : "";
    const metadata = obj.metadata && typeof obj.metadata === "object" ? (obj.metadata as Record<string, unknown>) : {};
    const depId = typeof metadata.deploymentId === "string" ? metadata.deploymentId.trim() : "";
    const planId = typeof metadata.planId === "string" ? metadata.planId.trim().toLowerCase() : "";
    if (
      mode === "subscription" &&
      (paymentStatus === "paid" || paymentStatus === "no_payment_required") &&
      depId &&
      store.state.deployments[depId] &&
      PAID_PLAN_IDS.has(planId)
    ) {
      const metaInterval = parseBillingInterval(metadata.billingInterval);
      const billingInterval: BillingInterval = metaInterval.ok ? metaInterval.interval : "month";
      activateSubscriptionFromStripe({
        store,
        deploymentId: depId,
        planId: planId as StripePaidPlanId,
        actorId: typeof metadata.buyerActorId === "string" && metadata.buyerActorId ? metadata.buyerActorId : `stripe:${depId}`,
        tenantId: typeof metadata.tenantId === "string" && metadata.tenantId ? metadata.tenantId : `stripe:${depId}`,
        stripeCustomerId: CUSTOMER_ID_RE.test(extractStringId(obj.customer)) ? extractStringId(obj.customer) : undefined,
        stripeSubscriptionId: SUB_ID_RE.test(extractStringId(obj.subscription)) ? extractStringId(obj.subscription) : undefined,
        stripeSessionId: typeof obj.id === "string" ? obj.id : undefined,
        billingInterval,
        amountUsd:
          typeof obj.amount_total === "number" && obj.amount_total > 0
            ? Number((obj.amount_total / 100).toFixed(2))
            : undefined,
        nowSec,
        signingSecret,
      });
    }
  } else if (eventType === "invoice.paid") {
    const invoiceId = typeof obj.id === "string" ? obj.id.trim() : "";
    const customerId = extractStringId(obj.customer);
    const parent = obj.parent && typeof obj.parent === "object" ? (obj.parent as Record<string, unknown>) : null;
    const parentSubDetails =
      parent?.subscription_details && typeof parent.subscription_details === "object"
        ? (parent.subscription_details as Record<string, unknown>)
        : null;
    const legacySubDetails =
      obj.subscription_details && typeof obj.subscription_details === "object"
        ? (obj.subscription_details as Record<string, unknown>)
        : null;
    const subId = extractStringId(obj.subscription) || extractStringId(parentSubDetails?.subscription);
    const existing = findSubscriptionByStripeId(store, subId);
    const linesArr =
      obj.lines && typeof obj.lines === "object" && Array.isArray((obj.lines as { data?: unknown[] }).data)
        ? ((obj.lines as { data: Array<Record<string, unknown>> }).data)
        : [];
    const firstLine = linesArr[0] || null;
    const lineMeta = firstLine?.metadata && typeof firstLine.metadata === "object" ? (firstLine.metadata as Record<string, unknown>) : {};
    const meta =
      (parentSubDetails?.metadata && typeof parentSubDetails.metadata === "object"
        ? (parentSubDetails.metadata as Record<string, unknown>)
        : null) ||
      (legacySubDetails?.metadata && typeof legacySubDetails.metadata === "object"
        ? (legacySubDetails.metadata as Record<string, unknown>)
        : null) ||
      lineMeta;

    const depId = existing?.deploymentId || (typeof meta.deploymentId === "string" ? meta.deploymentId.trim() : "");
    const planIdRaw = existing?.planId || (typeof meta.planId === "string" ? meta.planId.trim().toLowerCase() : "");
    const linePeriodEnd =
      firstLine?.period && typeof firstLine.period === "object" && typeof (firstLine.period as { end?: unknown }).end === "number"
        ? Math.floor((firstLine.period as { end: number }).end)
        : undefined;
    const amountUsd =
      typeof obj.amount_paid === "number" && obj.amount_paid > 0
        ? Number((obj.amount_paid / 100).toFixed(2))
        : undefined;

    if (depId && store.state.deployments[depId] && PAID_PLAN_IDS.has(planIdRaw)) {
      const metaInterval = parseBillingInterval(meta.billingInterval);
      const billingInterval: BillingInterval = existing?.billingInterval || (metaInterval.ok ? metaInterval.interval : "month");
      activateSubscriptionFromStripe({
        store,
        deploymentId: depId,
        planId: planIdRaw as StripePaidPlanId,
        actorId: existing?.buyerActorId || (typeof meta.buyerActorId === "string" && meta.buyerActorId ? meta.buyerActorId : `stripe:${depId}`),
        tenantId: existing?.tenantId || (typeof meta.tenantId === "string" && meta.tenantId ? meta.tenantId : `stripe:${depId}`),
        stripeCustomerId: CUSTOMER_ID_RE.test(customerId) ? customerId : existing?.stripeCustomerId,
        stripeSubscriptionId: SUB_ID_RE.test(subId) ? subId : undefined,
        stripeInvoiceId: invoiceId || undefined,
        billingInterval,
        periodEndSec: linePeriodEnd,
        amountUsd,
        nowSec,
        signingSecret,
      });
    }
  } else if (eventType === "customer.subscription.deleted" || eventType === "customer.subscription.updated") {
    const subId = extractStringId(obj.id);
    const subStatus = typeof obj.status === "string" ? obj.status : "";
    const periodEnd = typeof obj.current_period_end === "number" ? Math.floor(obj.current_period_end) : undefined;
    const existing = findSubscriptionByStripeId(store, subId);
    if (existing) {
      if (
        eventType === "customer.subscription.deleted" ||
        subStatus === "canceled" ||
        subStatus === "unpaid" ||
        subStatus === "incomplete_expired"
      ) {
        existing.status = "expired";
        existing.expiresAt = Math.min(existing.expiresAt, nowSec);
      } else if (subStatus === "active" || subStatus === "trialing") {
        existing.status = "active";
        if (periodEnd && periodEnd > nowSec) {
          existing.expiresAt = periodEnd;
        }
      }
      store.persist();
    }
  }

  ag.stripeProcessedEvents[eventId] = nowSec;
  pruneAgenticMap(ag.stripeProcessedEvents, MAX_STRIPE_EVENTS, (ts) => ts);
  store.persist();

  return { status: 200, body: { received: true, eventId, type: eventType } };
}
