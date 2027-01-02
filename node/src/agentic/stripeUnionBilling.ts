import crypto from "crypto";
import { ethers } from "ethers";
import { FtdpStore } from "../store";
import {
  appendLedger,
  ensureAgenticState,
  pruneAgenticMap,
  recordKyaEvent,
  resolveCanonicalUnionId,
} from "./agenticStore";
import {
  buildLegacySubscriptionPlansForUnion,
  MAX_SUBSCRIPTION_PASSES,
  SubscriptionPassRecord,
  SubscriptionTier,
  UNION_ENTERPRISE_CONTACT_EMAIL,
} from "./marketplace";
import { mintNodeCapabilityForGrant } from "./accessControl";
import { computeSchemaHash, issueConsentReceipt } from "./receipts";
import {
  isStripeConfigured,
  isStripeWebhookConfigured,
  resolveSafePortalBaseUrl,
  StripeFetchLike,
  verifyStripeWebhookSignature,
} from "./stripeBilling";
import { computeUnionConsentRoot, getContributorCountForUnion } from "./x402";

export type UnionStripeTier = SubscriptionTier | "enterprise-invoice";

export interface FiatRevenueLedgerEntry {
  id: string;
  timestamp: number;
  source: "stripe";
  stripeEventId: string;
  stripeSessionId: string;
  stripePaymentIntentId?: string;
  unionId: string;
  tier: UnionStripeTier;
  buyerActorId: string;
  passId: string;
  receiptId: string;
  currency: "USD";
  grossAmountUsd: number;
  splitBps: { publishers: 9500; protocol: 500 };
  publishersShareUsd: number;
  protocolShareUsd: number;
  settlementStatus: "pending_batch_usdc" | "settled_usdc" | "refunded" | "disputed";
}

interface UnionStripeStateFields {
  fiatRevenueLedger?: FiatRevenueLedgerEntry[];
  unionStripeProcessedEvents?: Record<string, number>;
  unionStripeProcessedRefs?: Record<string, number>;
}

const STRIPE_API_BASE = "https://api.stripe.com/v1";
const STRIPE_API_TIMEOUT_MS = 10_000;
const VALID_UNION_STRIPE_TIERS = new Set<UnionStripeTier>(["24h", "30d", "annual", "enterprise-invoice"]);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_STRIPE_EVENTS = 5_000;
const MAX_STRIPE_REFS = 5_000;
const MAX_FIAT_LEDGER_ENTRIES = 5_000;
const MAX_RECEIPTS = 5_000;
const DEFAULT_UNION_ID = "ftdp-panorama-behavioral-ad-union";

export const UNION_FIAT_SPLIT_BPS = { publishers: 9500 as const, protocol: 500 as const };

function getStripeSecretKey(): string {
  return (process.env.STRIPE_SECRET_KEY || "").trim();
}

function getStripeWebhookSecret(): string {
  return (process.env.STRIPE_WEBHOOK_SECRET || "").trim();
}

function normalizeHeaderValue(value: string | string[] | undefined): string {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value) && typeof value[0] === "string") return value[0].trim();
  return "";
}

function isSafeStripeHostUrl(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" && (parsed.hostname === "stripe.com" || parsed.hostname.endsWith(".stripe.com"));
  } catch {
    return false;
  }
}

function isProdRuntime(): boolean {
  return (
    (process.env.NODE_ENV || "").toLowerCase() === "production" ||
    Boolean(process.env.RAILWAY_ENVIRONMENT) ||
    process.env.FTDP_REQUIRE_AUTH === "true"
  );
}

function buildAllowedRedirectOrigins(originHeader?: string): Set<string> {
  const safeDefault = resolveSafePortalBaseUrl(originHeader);
  const allowed = new Set<string>([
    safeDefault,
    "https://fairtradedata.org",
    "https://www.fairtradedata.org",
    "https://fairtradedata.xyz",
  ]);
  const extra = (process.env.FTDP_STRIPE_REDIRECT_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const raw of extra) {
    if (raw === "*") continue;
    try {
      const parsed = new URL(raw);
      const isDevLocal =
        !isProdRuntime() &&
        parsed.protocol === "http:" &&
        (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1");
      if (parsed.protocol === "https:" || isDevLocal) {
        allowed.add(parsed.origin);
      }
    } catch {
      // ignore invalid origin
    }
  }
  return allowed;
}

export function validateUnionCheckoutRedirectUrl(
  raw: unknown,
  originHeader?: string
): { ok: true; url: string } | { ok: false; error: string } {
  if (typeof raw !== "string" || !raw.trim()) {
    return { ok: false, error: "Redirect URL must be a non-empty string" };
  }
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Malformed redirect URL" };
  }
  const isDevLocal =
    !isProdRuntime() &&
    parsed.protocol === "http:" &&
    (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1");
  if (parsed.protocol !== "https:" && !isDevLocal) {
    return { ok: false, error: "Redirect URL must use https://" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "Redirect URL must not contain credentials" };
  }
  const allowed = buildAllowedRedirectOrigins(originHeader);
  if (!allowed.has(parsed.origin) && !isDevLocal) {
    return { ok: false, error: `Redirect origin "${parsed.origin}" is not allowlisted` };
  }
  return { ok: true, url: parsed.toString() };
}

function getStripeState(store: FtdpStore): ReturnType<typeof ensureAgenticState> & UnionStripeStateFields {
  const ag = ensureAgenticState(store) as ReturnType<typeof ensureAgenticState> & UnionStripeStateFields;
  if (!Array.isArray(ag.fiatRevenueLedger)) ag.fiatRevenueLedger = [];
  if (!ag.unionStripeProcessedEvents) ag.unionStripeProcessedEvents = {};
  if (!ag.unionStripeProcessedRefs) ag.unionStripeProcessedRefs = {};
  return ag;
}

export function buildUnionStripePlans(store: FtdpStore, rawUnionId?: string) {
  const ag = ensureAgenticState(store);
  const canonical = resolveCanonicalUnionId(rawUnionId || DEFAULT_UNION_ID);
  const profile =
    (Object.hasOwn(ag.unionCatalog, canonical) ? ag.unionCatalog[canonical] : undefined) ||
    ag.unionCatalog[DEFAULT_UNION_ID] ||
    Object.values(ag.unionCatalog)[0];
  if (!profile) return { unionId: canonical, plans: [] };

  const basePlans = buildLegacySubscriptionPlansForUnion(profile);
  const annualPlan = basePlans.find((p) => p.tier === "annual");
  return {
    unionId: profile.id,
    plans: [
      {
        tier: "enterprise-invoice" as UnionStripeTier,
        label: "Enterprise Custom Invoice",
        durationSec: annualPlan?.durationSec ?? 86_400 * 365,
        amountUsd: annualPlan?.priceUsdc ?? 2_250,
        priceUsdc: annualPlan?.priceUsdc ?? 2_250,
        queryQuota: annualPlan?.queryQuota ?? 25_000,
        mode: "enterprise-invoice" as const,
        invoiceEnabled: true,
        splitBps: { ...UNION_FIAT_SPLIT_BPS },
      },
    ],
  };
}

/**
 * Public status descriptor for Stripe Data Union card/invoice billing.
 * Exposes zero secrets.
 */
export function getUnionStripeStatus(store: FtdpStore, rawUnionId?: string) {
  const stripeEnabled = isStripeConfigured();
  const stripeWebhookConfigured = isStripeWebhookConfigured();
  const ready = stripeEnabled && stripeWebhookConfigured;
  const planBundle = buildUnionStripePlans(store, rawUnionId);
  return {
    stripeEnabled,
    stripeWebhookConfigured,
    fixedPassesRetired: true,
    pricingModel: "pay-per-query-and-enterprise",
    enterpriseContactEmail: UNION_ENTERPRISE_CONTACT_EMAIL,
    paymentRails: ready ? ["stripe-invoice", "x402-usdc"] : ["x402-usdc"],
    splitBps: { ...UNION_FIAT_SPLIT_BPS },
    unionId: planBundle.unionId,
    plans: planBundle.plans,
  };
}

async function stripePostForm(params: {
  path: string;
  body: URLSearchParams;
  idempotencyKey: string;
  fetchImpl?: StripeFetchLike;
}): Promise<{ ok: boolean; status: number; json: Record<string, unknown> }> {
  const fn = params.fetchImpl || globalThis.fetch;
  const signal = AbortSignal.timeout(STRIPE_API_TIMEOUT_MS);
  const res = await fn(`${STRIPE_API_BASE}${params.path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${getStripeSecretKey()}`,
      "Content-Type": "application/x-www-form-urlencoded",
      "Idempotency-Key": params.idempotencyKey,
    },
    body: params.body.toString(),
    signal,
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

/**
 * Creates a Stripe Checkout session for an Enterprise Custom Invoice (fixed 24h / 30d / annual passes retired).
 * Fails closed with 503 if STRIPE_SECRET_KEY or STRIPE_WEBHOOK_SECRET is missing.
 */
export async function createUnionStripeCheckout(params: {
  store: FtdpStore;
  input: Record<string, unknown>;
  headers: Record<string, string | string[] | undefined>;
  actorId: string;
  tenantId: string;
  isAuthenticatedUser: boolean;
  nowSec: number;
  fetchImpl?: StripeFetchLike;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const { store, input, headers, actorId, tenantId, isAuthenticatedUser, nowSec, fetchImpl } = params;

  if (!isStripeConfigured() || !isStripeWebhookConfigured()) {
    return {
      status: 503,
      body: {
        error: "stripe_not_configured",
        message: "Stripe card checkout is not configured on this node. Use x402 USDC or configure STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET.",
      },
    };
  }

  const ag = getStripeState(store);
  if (ag.killSwitch.active) {
    return {
      status: 503,
      body: {
        error: "agentic_kill_switch_active",
        message: "Data Union checkout is paused by operator kill switch.",
      },
    };
  }

  const rawUnionId = typeof input.unionId === "string" ? input.unionId.trim() : "";
  if (!rawUnionId) {
    return { status: 400, body: { error: "missing_union_id", message: "unionId is required" } };
  }
  const unionId = resolveCanonicalUnionId(rawUnionId);
  const profile = Object.hasOwn(ag.unionCatalog, unionId) ? ag.unionCatalog[unionId] : undefined;
  if (!profile) {
    return { status: 404, body: { error: "union_not_found", message: `Data Union "${rawUnionId}" not found` } };
  }

  const tierRaw = typeof input.tier === "string" ? input.tier.trim().toLowerCase() : "";
  if (tierRaw === "24h" || tierRaw === "30d" || tierRaw === "annual") {
    return {
      status: 410,
      body: {
        error: "fixed_passes_retired",
        message: `Fixed-duration passes (24h, 30d, annual) have been retired. Use Pay-Per-Query (HTTP x402, $${profile.pricePerQueryUsdc} USDC/query) or select enterprise-invoice / contact ${UNION_ENTERPRISE_CONTACT_EMAIL}.`,
        enterpriseContactEmail: UNION_ENTERPRISE_CONTACT_EMAIL,
      },
    };
  }
  if (tierRaw !== "enterprise-invoice") {
    return {
      status: 400,
      body: {
        error: "invalid_plan",
        message: "tier must be enterprise-invoice (fixed passes have been retired; use x402 pay-per-query for on-demand access)",
      },
    };
  }
  const tier = tierRaw as UnionStripeTier;

  const customerEmailRaw = typeof input.customerEmail === "string" ? input.customerEmail.trim().toLowerCase() : "";
  if (customerEmailRaw && !EMAIL_RE.test(customerEmailRaw)) {
    return { status: 400, body: { error: "invalid_email", message: "customerEmail must be a valid email address" } };
  }
  if (!isAuthenticatedUser && !customerEmailRaw) {
    return {
      status: 400,
      body: {
        error: "buyer_identity_required",
        message: "Sign in or provide a valid customerEmail to create a checkout session.",
      },
    };
  }
  if (tier === "enterprise-invoice" && !customerEmailRaw) {
    return {
      status: 400,
      body: {
        error: "invoice_email_required",
        message: "A valid customerEmail is required for enterprise-invoice checkout.",
      },
    };
  }

  const originHeader = normalizeHeaderValue(headers["origin"]);
  const basePortalUrl = resolveSafePortalBaseUrl(originHeader);
  let successUrl = `${basePortalUrl}/#unions?unionId=${encodeURIComponent(unionId)}&checkout=success&session_id={CHECKOUT_SESSION_ID}`;
  let cancelUrl = `${basePortalUrl}/#unions?unionId=${encodeURIComponent(unionId)}&checkout=canceled`;

  if (input.successUrl !== undefined && input.successUrl !== "") {
    const checked = validateUnionCheckoutRedirectUrl(input.successUrl, originHeader);
    if (!checked.ok) {
      return { status: 400, body: { error: "invalid_redirect_url", message: `successUrl: ${checked.error}` } };
    }
    successUrl = checked.url;
  }
  if (input.cancelUrl !== undefined && input.cancelUrl !== "") {
    const checked = validateUnionCheckoutRedirectUrl(input.cancelUrl, originHeader);
    if (!checked.ok) {
      return { status: 400, body: { error: "invalid_redirect_url", message: `cancelUrl: ${checked.error}` } };
    }
    cancelUrl = checked.url;
  }

  const planBundle = buildUnionStripePlans(store, unionId);
  const selectedPlan = planBundle.plans.find((p) => p.tier === tier)!;
  const amountUsd = selectedPlan.amountUsd;
  const amountCents = Math.max(100, Math.round(amountUsd * 100));
  const emailHash = customerEmailRaw
    ? crypto.createHash("sha256").update(customerEmailRaw, "utf8").digest("hex").slice(0, 24)
    : "";
  const effectiveBuyerActorId = isAuthenticatedUser ? actorId : `stripe-email:${emailHash}`;
  const effectiveTenantId = isAuthenticatedUser ? tenantId : effectiveBuyerActorId;
  const checkoutMode = tier === "enterprise-invoice" ? "enterprise-invoice" : "payment";

  const form = new URLSearchParams();
  form.set("mode", "payment");
  form.set("allow_promotion_codes", "true");
  form.set("client_reference_id", `${unionId}:${tier}`);
  form.set("success_url", successUrl);
  form.set("cancel_url", cancelUrl);
  form.set("line_items[0][quantity]", "1");
  form.set("line_items[0][price_data][currency]", "usd");
  form.set("line_items[0][price_data][unit_amount]", String(amountCents));
  form.set("line_items[0][price_data][product_data][name]", `FTDP ${profile.name} — ${selectedPlan.label}`);
  form.set(
    "line_items[0][price_data][product_data][description]",
    `Zero-PII Data Union pass (${selectedPlan.queryQuota.toLocaleString("en-US")} queries) · 95% publishers / 5% protocol`
  );
  if (tier === "enterprise-invoice") {
    form.set("invoice_creation[enabled]", "true");
    form.set("metadata[billingType]", "enterprise-invoice");
  }
  if (customerEmailRaw) {
    form.set("customer_email", customerEmailRaw);
  }
  form.set("metadata[product]", "ftdp_data_union_pass");
  form.set("metadata[unionId]", unionId);
  form.set("metadata[tier]", tier);
  form.set("metadata[buyerActorId]", effectiveBuyerActorId);
  form.set("metadata[tenantId]", effectiveTenantId);
  if (emailHash) form.set("metadata[customerEmailHash]", emailHash);

  const callerIdem = normalizeHeaderValue(headers["idempotency-key"]).slice(0, 128);
  const idempotencyKey = crypto
    .createHash("sha256")
    .update(
      callerIdem
        ? `ftdp-union-cs:${unionId}:${tier}:${effectiveBuyerActorId}:${callerIdem}`
        : `ftdp-union-cs:${unionId}:${tier}:${effectiveBuyerActorId}:${Math.floor(nowSec / 60)}`,
      "utf8"
    )
    .digest("hex");

  try {
    const res = await stripePostForm({
      path: "/checkout/sessions",
      body: form,
      idempotencyKey,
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
    const sessionId = typeof res.json.id === "string" ? res.json.id.trim() : "";
    const checkoutUrl = typeof res.json.url === "string" ? res.json.url.trim() : "";
    if (!sessionId || !isSafeStripeHostUrl(checkoutUrl)) {
      return {
        status: 502,
        body: {
          error: "stripe_checkout_invalid_response",
          message: "Stripe did not return a valid HTTPS checkout URL.",
        },
      };
    }
    return {
      status: 200,
      body: {
        checkoutUrl,
        sessionId,
        tier,
        unionId,
        amountUsd,
        mode: checkoutMode,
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

function hashToken(raw: string): string {
  return crypto.createHash("sha256").update(raw, "utf8").digest("hex");
}

function extractStringId(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (value && typeof value === "object" && typeof (value as { id?: unknown }).id === "string") {
    return (value as { id: string }).id.trim();
  }
  return "";
}

/**
 * Verifies Stripe-Signature HMAC-SHA256 on raw webhook body, prevents replay,
 * idempotently provisions a Data Union pass with parity to x402 USDC passes,
 * and logs fiat revenue separately in `agentic.fiatRevenueLedger` (95% / 5% split).
 */
export function handleUnionStripeWebhookEvent(params: {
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
      body: {
        error: "stripe_webhook_not_configured",
        message: "Stripe webhook secret is not configured on this node.",
      },
    };
  }

  const sigHeader = normalizeHeaderValue(headers["stripe-signature"]);
  const verified = verifyStripeWebhookSignature({
    rawBody,
    signatureHeader: sigHeader,
    webhookSecret,
    nowSec,
    toleranceSec: 300,
  });
  if (!verified.valid) {
    return {
      status: 400,
      body: { error: "invalid_stripe_signature", reason: verified.reason },
    };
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

  const ag = getStripeState(store);
  const processedEvents = ag.unionStripeProcessedEvents!;
  const processedRefs = ag.unionStripeProcessedRefs!;

  if (Object.hasOwn(processedEvents, eventId)) {
    return { status: 200, body: { received: true, duplicate: true, eventId, type: eventType } };
  }

  if (eventType === "checkout.session.completed") {
    const paymentStatus = typeof obj.payment_status === "string" ? obj.payment_status : "";
    const metadata = obj.metadata && typeof obj.metadata === "object" ? (obj.metadata as Record<string, unknown>) : {};
    const product = typeof metadata.product === "string" ? metadata.product.trim() : "";
    const rawUnionId = typeof metadata.unionId === "string" ? metadata.unionId.trim() : "";
    const tierRaw = typeof metadata.tier === "string" ? metadata.tier.trim().toLowerCase() : "";
    const sessionId = typeof obj.id === "string" ? obj.id.trim() : "";
    const paymentIntentId = extractStringId(obj.payment_intent);

    if (
      product === "ftdp_data_union_pass" &&
      (paymentStatus === "paid" || paymentStatus === "no_payment_required") &&
      rawUnionId &&
      VALID_UNION_STRIPE_TIERS.has(tierRaw as UnionStripeTier) &&
      sessionId
    ) {
      const unionId = resolveCanonicalUnionId(rawUnionId);
      const profile = Object.hasOwn(ag.unionCatalog, unionId) ? ag.unionCatalog[unionId] : undefined;
      if (!profile) {
        return { status: 404, body: { error: "union_not_found", unionId } };
      }

      const txRef = `stripe:cs:${sessionId}`;
      const intentRef = paymentIntentId ? `stripe:pi:${paymentIntentId}` : "";
      if (Object.hasOwn(processedRefs, txRef) || (intentRef && Object.hasOwn(processedRefs, intentRef))) {
        processedEvents[eventId] = nowSec;
        pruneAgenticMap(processedEvents, MAX_STRIPE_EVENTS, (ts) => ts);
        store.persist();
        return { status: 200, body: { received: true, duplicate: true, eventId, type: eventType, sessionId } };
      }

      const tier = tierRaw as UnionStripeTier;
      const passTier: SubscriptionTier = tier === "enterprise-invoice" ? "annual" : tier;
      const plan = buildLegacySubscriptionPlansForUnion(profile).find((p) => p.tier === passTier)!;
      const paidUsd =
        typeof obj.amount_total === "number" && Number.isFinite(obj.amount_total) && obj.amount_total >= 0
          ? Number((obj.amount_total / 100).toFixed(2))
          : plan.priceUsdc;
      const publishersShareUsd = Number(((paidUsd * UNION_FIAT_SPLIT_BPS.publishers) / 10_000).toFixed(6));
      const protocolShareUsd = Number((paidUsd - publishersShareUsd).toFixed(6));

      const buyerActorId =
        typeof metadata.buyerActorId === "string" && metadata.buyerActorId.trim()
          ? metadata.buyerActorId.trim().slice(0, 128)
          : `stripe:${sessionId}`;
      const tenantId =
        typeof metadata.tenantId === "string" && metadata.tenantId.trim()
          ? metadata.tenantId.trim().slice(0, 128)
          : buyerActorId;

      const passId = `sub_${crypto.randomBytes(8).toString("hex")}`;
      const rawToken = `ftdp_sub_${crypto.randomBytes(24).toString("hex")}`;
      const tokenHash = hashToken(rawToken);
      const accessPermissionGrantId = ethers.keccak256(
        ethers.toUtf8Bytes(`ftdp:sub-pass:stripe:${passId}:${unionId}:${buyerActorId}`)
      );

      const receipt = issueConsentReceipt({
        unionId,
        contributorCount: getContributorCountForUnion(store, unionId),
        consentRoot: computeUnionConsentRoot(store, unionId),
        schemaHash: computeSchemaHash(profile.schema),
        timestamp: nowSec,
        licenseType: "x402_query",
        signingSecret,
        buyerActorId,
        amountUsdc: 0, // Fiat settlement tracked separately in agentic.fiatRevenueLedger
      });
      ag.receipts[receipt.receiptId] = receipt;
      pruneAgenticMap(ag.receipts, MAX_RECEIPTS, (r) => r.timestamp);

      const passRecord: SubscriptionPassRecord = {
        passId,
        tokenHash,
        tokenPrefix: rawToken.slice(0, 16),
        unionId,
        tier: passTier,
        buyerActorId,
        tenantId,
        priceUsdc: 0,
        publisherShareUsdc: 0,
        protocolFeeUsdc: 0,
        txSignature: txRef,
        receiptId: receipt.receiptId,
        accessPermissionGrantId,
        queryQuota: plan.queryQuota,
        queriesUsed: 0,
        status: "active",
        createdAt: nowSec,
        expiresAt: nowSec + plan.durationSec,
      };
      if (!ag.subscriptionPasses) ag.subscriptionPasses = {};
      ag.subscriptionPasses[passId] = passRecord;
      pruneAgenticMap(ag.subscriptionPasses, MAX_SUBSCRIPTION_PASSES, (p) => p.createdAt);

      const cap = mintNodeCapabilityForGrant({
        store,
        signingSecret,
        ownerActorId: buyerActorId,
        res: `union:${unionId}`,
        act: ["read", "query", "stream"],
        maxReads: plan.queryQuota,
        expiresAt: passRecord.expiresAt,
        nowSec,
        passId,
      });
      passRecord.capabilityId = cap.payload.id;
      passRecord.capabilityRevHash = cap.payload.revHash.toLowerCase();

      const fiatEntry: FiatRevenueLedgerEntry = {
        id: `fiat_${crypto.randomBytes(8).toString("hex")}`,
        timestamp: nowSec,
        source: "stripe",
        stripeEventId: eventId,
        stripeSessionId: sessionId,
        ...(paymentIntentId ? { stripePaymentIntentId: paymentIntentId } : {}),
        unionId,
        tier,
        buyerActorId,
        passId,
        receiptId: receipt.receiptId,
        currency: "USD",
        grossAmountUsd: paidUsd,
        splitBps: { ...UNION_FIAT_SPLIT_BPS },
        publishersShareUsd,
        protocolShareUsd,
        settlementStatus: "pending_batch_usdc",
      };
      ag.fiatRevenueLedger!.push(fiatEntry);
      if (ag.fiatRevenueLedger!.length > MAX_FIAT_LEDGER_ENTRIES) {
        ag.fiatRevenueLedger = ag.fiatRevenueLedger!.slice(-MAX_FIAT_LEDGER_ENTRIES);
      }

      processedRefs[txRef] = nowSec;
      if (intentRef) processedRefs[intentRef] = nowSec;
      pruneAgenticMap(processedRefs, MAX_STRIPE_REFS, (ts) => ts);

      recordKyaEvent(store, buyerActorId, { settledQueries: 1, settledUsdc: 0 }, nowSec);
      appendLedger(store, {
        timestamp: nowSec,
        kind: "subscription_pass_minted",
        unionId,
        actorId: buyerActorId,
        amountUsdc: 0,
        publisherShareUsdc: 0,
        protocolFeeUsdc: 0,
        receiptId: receipt.receiptId,
        txSignature: txRef,
        summary: `Provisioned ${tier} Stripe pass ${passId} on ${unionId} ($${paidUsd} USD fiat recorded separately: 95% publishers / 5% protocol pending batch USDC settlement)`,
      });

      processedEvents[eventId] = nowSec;
      pruneAgenticMap(processedEvents, MAX_STRIPE_EVENTS, (ts) => ts);
      store.persist();

      return {
        status: 200,
        body: {
          received: true,
          provisioned: true,
          eventId,
          type: eventType,
          passId,
          unionId,
          tier,
          fiatLedgerId: fiatEntry.id,
          receiptId: receipt.receiptId,
        },
      };
    }
  } else if (eventType === "charge.refunded" || eventType === "charge.dispute.created") {
    const paymentIntentId = extractStringId(obj.payment_intent);
    if (paymentIntentId) {
      const nextStatus = eventType === "charge.refunded" ? "refunded" : "disputed";
      let updated = false;
      for (const entry of ag.fiatRevenueLedger!) {
        if (entry.stripePaymentIntentId === paymentIntentId) {
          entry.settlementStatus = nextStatus;
          const pass = ag.subscriptionPasses?.[entry.passId];
          if (pass) pass.status = "revoked";
          updated = true;
        }
      }
      if (updated) store.persist();
    }
  }

  processedEvents[eventId] = nowSec;
  pruneAgenticMap(processedEvents, MAX_STRIPE_EVENTS, (ts) => ts);
  store.persist();

  return { status: 200, body: { received: true, eventId, type: eventType } };
}
