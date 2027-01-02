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
  COMPLIANCE_CREDIT_PACKS,
  COMPLIANCE_SAAS_PLANS,
  ComplianceCreditPackId,
  CompliancePlanId,
  ComplianceSubscriptionRecord,
  computeCompliancePlanPricing,
  getComplianceCreditBalance,
  getCompliancePlanStatus,
  grantComplianceCredits,
  parseBillingInterval,
  pruneComplianceSubscriptions,
} from "./complianceBilling";
import { computeSchemaHash, issueConsentReceipt } from "./receipts";

export type StripePaidPlanId = Exclude<CompliancePlanId, "free-community">;
export type StripeFetchLike = typeof fetch;

const STRIPE_API_BASE = "https://api.stripe.com/v1";
const PAID_PLAN_IDS = new Set<string>(["growth-usdc", "enterprise-usdc"]);
const MAX_STRIPE_EVENTS = 5_000;
const MAX_STRIPE_REFS = 5_000;
const MAX_STRIPE_CUSTOMERS = 10_000;
const MAX_COMPLIANCE_SUBSCRIPTIONS = 2_000;
const MAX_PENDING_CHECKOUT_SESSIONS = 5_000;
const PENDING_CHECKOUT_TTL_SEC = 30 * 60;
const STRIPE_API_TIMEOUT_MS = 10_000;
const INITIAL_INVOICE_PERIOD_SLACK_SEC = 2 * 86_400;
const WEBHOOK_TOLERANCE_SEC = 300;
const SESSION_ID_RE = /^cs_(test|live)_[A-Za-z0-9_]+$/;
const CUSTOMER_ID_RE = /^cus_[A-Za-z0-9]+$/;
const SUB_ID_RE = /^sub_[A-Za-z0-9]+$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface PendingStripeCheckoutSession {
  sessionId: string;
  checkoutUrl: string;
  planId: StripePaidPlanId;
  billingInterval: BillingInterval;
  actorId: string;
  createdAtSec: number;
  expiresAtSec: number;
}

const pendingCheckoutSessionsByStore = new WeakMap<FtdpStore, Map<string, PendingStripeCheckoutSession>>();
const inFlightCheckoutByStore = new WeakMap<
  FtdpStore,
  Map<string, Promise<{ status: number; body: Record<string, unknown> }>>
>();

function getPendingCheckoutMap(store: FtdpStore): Map<string, PendingStripeCheckoutSession> {
  let map = pendingCheckoutSessionsByStore.get(store);
  if (!map) {
    map = new Map();
    pendingCheckoutSessionsByStore.set(store, map);
  }
  return map;
}

function getInFlightCheckoutMap(
  store: FtdpStore
): Map<string, Promise<{ status: number; body: Record<string, unknown> }>> {
  let map = inFlightCheckoutByStore.get(store);
  if (!map) {
    map = new Map();
    inFlightCheckoutByStore.set(store, map);
  }
  return map;
}

function clearPendingCheckoutSession(store: FtdpStore, deploymentId: string, sessionId?: string): void {
  const map = pendingCheckoutSessionsByStore.get(store);
  if (!map) return;
  const existing = map.get(deploymentId);
  if (!existing) return;
  if (!sessionId || existing.sessionId === sessionId) {
    map.delete(deploymentId);
  }
}

function prunePendingCheckoutSessions(map: Map<string, PendingStripeCheckoutSession>, nowSec: number): void {
  for (const [depId, entry] of map.entries()) {
    if (entry.expiresAtSec <= nowSec) map.delete(depId);
  }
  if (map.size <= MAX_PENDING_CHECKOUT_SESSIONS) return;
  const ordered = Array.from(map.entries()).sort((a, b) => a[1].createdAtSec - b[1].createdAtSec);
  for (const [depId] of ordered) {
    if (map.size <= MAX_PENDING_CHECKOUT_SESSIONS) break;
    map.delete(depId);
  }
}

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

function isSafeStripeHostUrl(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" && (parsed.hostname === "stripe.com" || parsed.hostname.endsWith(".stripe.com"));
  } catch {
    return false;
  }
}

function nonEmptyMetadata(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  return Object.keys(obj).length > 0 ? obj : null;
}

function extractSubscriptionPeriodEndSec(subObj: Record<string, unknown> | null | undefined): number | undefined {
  if (!subObj || typeof subObj !== "object") return undefined;
  if (typeof subObj.current_period_end === "number" && Number.isFinite(subObj.current_period_end) && subObj.current_period_end > 0) {
    return Math.floor(subObj.current_period_end);
  }
  // Stripe 2025-03-31.basil+ moved current_period_end onto items.data[0]
  const items = subObj.items && typeof subObj.items === "object" ? (subObj.items as { data?: unknown }) : null;
  if (items && Array.isArray(items.data) && items.data[0] && typeof items.data[0] === "object") {
    const firstItem = items.data[0] as { current_period_end?: unknown };
    if (typeof firstItem.current_period_end === "number" && Number.isFinite(firstItem.current_period_end) && firstItem.current_period_end > 0) {
      return Math.floor(firstItem.current_period_end);
    }
  }
  return undefined;
}

function resolvePlanAndIntervalFromPrice(
  priceRaw: unknown
): { planId?: StripePaidPlanId; billingInterval?: BillingInterval } {
  const result: { planId?: StripePaidPlanId; billingInterval?: BillingInterval } = {};
  const priceObj = priceRaw && typeof priceRaw === "object" ? (priceRaw as Record<string, unknown>) : null;
  const priceId = typeof priceRaw === "string"
    ? priceRaw.trim()
    : typeof priceObj?.id === "string"
    ? priceObj.id.trim()
    : "";
  if (priceId) {
    const map: Array<[string, StripePaidPlanId, BillingInterval]> = [
      [resolveConfiguredStripePriceId("growth-usdc", "month"), "growth-usdc", "month"],
      [resolveConfiguredStripePriceId("growth-usdc", "year"), "growth-usdc", "year"],
      [resolveConfiguredStripePriceId("enterprise-usdc", "month"), "enterprise-usdc", "month"],
      [resolveConfiguredStripePriceId("enterprise-usdc", "year"), "enterprise-usdc", "year"],
    ];
    for (const [configuredId, planId, interval] of map) {
      if (configuredId && configuredId === priceId) {
        result.planId = planId;
        result.billingInterval = interval;
        break;
      }
    }
  }
  const recurring = priceObj?.recurring && typeof priceObj.recurring === "object"
    ? (priceObj.recurring as { interval?: unknown })
    : null;
  if (recurring?.interval === "month" || recurring?.interval === "year") {
    result.billingInterval = recurring.interval;
  } else if (priceObj?.interval === "month" || priceObj?.interval === "year") {
    // Legacy Stripe invoice line `plan.interval`
    result.billingInterval = priceObj.interval;
  }
  return result;
}

function resolvePlanAndIntervalFromStripeSub(
  subObj: Record<string, unknown>
): { planId?: StripePaidPlanId; billingInterval?: BillingInterval } {
  const result: { planId?: StripePaidPlanId; billingInterval?: BillingInterval } = {};
  const meta = nonEmptyMetadata(subObj.metadata);
  if (meta && typeof meta.planId === "string") {
    const candidate = meta.planId.trim().toLowerCase();
    if (PAID_PLAN_IDS.has(candidate)) result.planId = candidate as StripePaidPlanId;
  }
  if (meta) {
    const parsedMetaInt = parseBillingInterval(meta.billingInterval);
    if (parsedMetaInt.ok && meta.billingInterval !== undefined && meta.billingInterval !== "") {
      result.billingInterval = parsedMetaInt.interval;
    }
  }
  const items = subObj.items && typeof subObj.items === "object" ? (subObj.items as { data?: unknown }) : null;
  const firstItem = items && Array.isArray(items.data) && items.data[0] && typeof items.data[0] === "object"
    ? (items.data[0] as Record<string, unknown>)
    : null;
  const fromPrice = resolvePlanAndIntervalFromPrice(firstItem?.price);
  if (fromPrice.planId) result.planId = fromPrice.planId;
  if (fromPrice.billingInterval) result.billingInterval = fromPrice.billingInterval;
  return result;
}

function resolvePlanAndIntervalFromInvoiceLines(
  linesArr: Array<Record<string, unknown>>
): { planId?: StripePaidPlanId; billingInterval?: BillingInterval; primaryLine: Record<string, unknown> | null } {
  if (linesArr.length === 0) return { primaryLine: null };
  // Prefer the newest non-proration positive line (or highest period.end line) so upgrades beat proration credits
  const scored = linesArr.map((line, idx) => {
    const amount = typeof line.amount === "number" ? line.amount : 0;
    const isProration = Boolean(line.proration);
    const periodEnd =
      line.period && typeof line.period === "object" && typeof (line.period as { end?: unknown }).end === "number"
        ? Math.floor((line.period as { end: number }).end)
        : 0;
    return { line, idx, amount, isProration, periodEnd };
  });
  scored.sort(
    (a, b) =>
      Number(a.isProration) - Number(b.isProration) ||
      Number(b.amount >= 0) - Number(a.amount >= 0) ||
      b.periodEnd - a.periodEnd ||
      b.idx - a.idx
  );
  const primaryLine = scored[0].line;
  for (const candidate of scored) {
    const line = candidate.line;
    const pricing = line.pricing && typeof line.pricing === "object" ? (line.pricing as Record<string, unknown>) : null;
    const priceDetails =
      pricing?.price_details && typeof pricing.price_details === "object"
        ? (pricing.price_details as Record<string, unknown>)
        : null;
    const fromPrice = resolvePlanAndIntervalFromPrice(line.price || priceDetails?.price || line.plan);
    if (fromPrice.planId || fromPrice.billingInterval) {
      return { ...fromPrice, primaryLine };
    }
  }
  return { primaryLine };
}

export function resolveSafePortalBaseUrl(originHeader?: string): string {
  const isProd =
    (process.env.NODE_ENV || "").toLowerCase() === "production" ||
    Boolean(process.env.RAILWAY_ENVIRONMENT) ||
    process.env.FTDP_REQUIRE_AUTH === "true";
  const isDevLocalhost = (parsed: URL): boolean =>
    !isProd &&
    parsed.protocol === "http:" &&
    (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1");

  const rawEnvBase = (process.env.FTDP_WEB_URL || "").trim().replace(/\/+$/, "");
  let safeEnvBase = "https://fairtradedata.org";
  if (rawEnvBase) {
    try {
      const parsedEnv = new URL(rawEnvBase);
      if (parsedEnv.protocol === "https:" || isDevLocalhost(parsedEnv)) {
        safeEnvBase = parsedEnv.origin;
      }
    } catch {
      // fall back to default HTTPS portal origin
    }
  }

  const allowedOrigins = new Set<string>([safeEnvBase]);
  if (safeEnvBase === "https://fairtradedata.org") {
    allowedOrigins.add("https://www.fairtradedata.org");
    allowedOrigins.add("https://fairtradedata.xyz");
  }
  const extraOrigins = (process.env.FTDP_STRIPE_REDIRECT_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const raw of extraOrigins) {
    if (raw === "*") continue;
    try {
      const parsedExtra = new URL(raw);
      if (parsedExtra.protocol === "https:" || isDevLocalhost(parsedExtra)) {
        allowedOrigins.add(parsedExtra.origin);
      }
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
      if (isDevLocalhost(parsed)) {
        return parsed.origin;
      }
    } catch {
      // ignore invalid Origin header
    }
  }

  return safeEnvBase;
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
  idempotencyKey?: string;
  signal?: AbortSignal;
  fetchImpl?: StripeFetchLike;
}): Promise<{ ok: boolean; status: number; json: Record<string, unknown> }> {
  const secretKey = getStripeSecretKey();
  const fn = params.fetchImpl || globalThis.fetch;
  const timeoutSignal = AbortSignal.timeout(STRIPE_API_TIMEOUT_MS);
  const signal =
    params.signal && typeof AbortSignal.any === "function"
      ? AbortSignal.any([params.signal, timeoutSignal])
      : timeoutSignal;
  const res = await fn(`${STRIPE_API_BASE}${params.path}`, {
    method: params.method,
    headers: {
      Authorization: `Bearer ${secretKey}`,
      ...(params.method === "POST" ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
      ...(params.idempotencyKey ? { "Idempotency-Key": params.idempotencyKey } : {}),
    },
    ...(params.method === "POST" && params.body ? { body: params.body.toString() } : {}),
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

function extractStringId(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (value && typeof value === "object" && typeof (value as { id?: unknown }).id === "string") {
    return (value as { id: string }).id.trim();
  }
  return "";
}

function findAllSubscriptionsByStripeId(
  store: FtdpStore,
  stripeSubscriptionId: string
): ComplianceSubscriptionRecord[] {
  if (!stripeSubscriptionId) return [];
  const ag = ensureAgenticState(store);
  const matches = Object.values(ag.complianceSubscriptions || {}).filter(
    (s) => s.stripeSubscriptionId === stripeSubscriptionId
  );
  matches.sort((a, b) => b.expiresAt - a.expiresAt || b.createdAt - a.createdAt);
  return matches;
}

function findSubscriptionByStripeId(
  store: FtdpStore,
  stripeSubscriptionId: string
): ComplianceSubscriptionRecord | null {
  return findAllSubscriptionsByStripeId(store, stripeSubscriptionId)[0] || null;
}

function pruneStripeCustomerIds(store: FtdpStore): void {
  const ag = ensureAgenticState(store);
  const map = ag.stripeCustomerIds;
  if (!map) return;
  const keys = Object.keys(map);
  if (keys.length <= MAX_STRIPE_CUSTOMERS) return;
  const activeDepIds = new Set(
    Object.values(ag.complianceSubscriptions || {})
      .filter((s) => Boolean(s.stripeSubscriptionId) && s.status !== "expired" && s.status !== "revoked")
      .map((s) => s.deploymentId)
  );
  for (const depId of keys) {
    if (Object.keys(map).length <= MAX_STRIPE_CUSTOMERS) return;
    if (!Object.hasOwn(store.state.deployments, depId) && !activeDepIds.has(depId)) {
      delete map[depId];
    }
  }
}

function isTerminalStripeStatus(status: string | undefined): boolean {
  return (
    status === "canceled" ||
    status === "unpaid" ||
    status === "incomplete_expired" ||
    status === "refunded" ||
    status === "disputed"
  );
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
  isInitialInvoice?: boolean;
  billingInterval?: BillingInterval;
  periodStartSec?: number;
  periodEndSec?: number;
  amountUsd?: number;
  nowSec: number;
  signingSecret: string;
}): { activated: boolean; duplicate: boolean; ignoredReason?: string; subscription: ComplianceSubscriptionRecord; receipt?: Record<string, unknown> } {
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
    isInitialInvoice = false,
    billingInterval = "month",
    periodStartSec,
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
    pruneStripeCustomerIds(store);
  }

  const invoiceRef = stripeInvoiceId ? `stripe:inv:${stripeInvoiceId}` : "";
  const sessionRef = stripeSessionId ? `stripe:cs:${stripeSessionId}` : "";
  const initSubRef = stripeSubscriptionId ? `stripe:sub-init:${stripeSubscriptionId}` : "";
  const txRef =
    invoiceRef ||
    sessionRef ||
    `stripe:sub:${stripeSubscriptionId || deploymentId}:${periodEndSec || nowSec}`;

  // 1. Exact payment reference dedup (session / invoice replay)
  const existingByRef = Object.values(ag.complianceSubscriptions).find(
    (s) =>
      s.txSignature === txRef ||
      (stripeSessionId && s.stripeSessionId === stripeSessionId) ||
      (stripeInvoiceId &&
        (s.stripeInvoiceId === stripeInvoiceId || s.stripeInitialInvoiceId === stripeInvoiceId))
  );
  if (existingByRef) {
    if (stripeCustomerId && !existingByRef.stripeCustomerId) existingByRef.stripeCustomerId = stripeCustomerId;
    if (stripeSubscriptionId && !existingByRef.stripeSubscriptionId) existingByRef.stripeSubscriptionId = stripeSubscriptionId;
    if (stripeSessionId && !existingByRef.stripeSessionId) existingByRef.stripeSessionId = stripeSessionId;
    if (stripeInvoiceId && !existingByRef.stripeInvoiceId) existingByRef.stripeInvoiceId = stripeInvoiceId;
    if (stripeInvoiceId && !existingByRef.stripeInitialInvoiceId && isInitialInvoice) {
      existingByRef.stripeInitialInvoiceId = stripeInvoiceId;
    }
    const periodStrictlyNewer =
      typeof periodStartSec === "number" && periodStartSec > existingByRef.expiresAt;
    if (
      periodEndSec &&
      periodEndSec > existingByRef.expiresAt &&
      (!isTerminalStripeStatus(existingByRef.stripeStatus) || periodStrictlyNewer)
    ) {
      existingByRef.expiresAt = periodEndSec;
    }
    ag.stripeProcessedRefs[txRef] = nowSec;
    if (sessionRef) ag.stripeProcessedRefs[sessionRef] = nowSec;
    if (invoiceRef) ag.stripeProcessedRefs[invoiceRef] = nowSec;
    if (initSubRef) ag.stripeProcessedRefs[initSubRef] = nowSec;
    clearPendingCheckoutSession(store, deploymentId, stripeSessionId);
    store.persist();
    return { activated: true, duplicate: true, subscription: existingByRef };
  }

  // 2. Deduplicate checkout.session.completed vs initial invoice.paid by stripeSubscriptionId
  const existingBySub = stripeSubscriptionId ? findSubscriptionByStripeId(store, stripeSubscriptionId) : null;
  if (existingBySub) {
    const isCanceledOrTerminal = isTerminalStripeStatus(existingBySub.stripeStatus);
    const periodStrictlyNewer =
      typeof periodStartSec === "number" && periodStartSec > existingBySub.expiresAt;
    // Never let an out-of-order late invoice.paid resurrect a canceled subscription
    if (stripeInvoiceId && isCanceledOrTerminal && !periodStrictlyNewer) {
      if (stripeCustomerId && !existingBySub.stripeCustomerId) existingBySub.stripeCustomerId = stripeCustomerId;
      ag.stripeProcessedRefs[txRef] = nowSec;
      if (invoiceRef) ag.stripeProcessedRefs[invoiceRef] = nowSec;
      pruneAgenticMap(ag.stripeProcessedRefs, MAX_STRIPE_REFS, (ts) => ts);
      store.persist();
      return {
        activated: false,
        duplicate: true,
        ignoredReason:
          existingBySub.stripeStatus === "refunded" || existingBySub.stripeStatus === "disputed"
            ? "subscription_refunded_or_disputed"
            : "subscription_canceled",
        subscription: existingBySub,
      };
    }

    const processedTxRef = Object.hasOwn(ag.stripeProcessedRefs, txRef);
    const isCheckoutForAlreadyActiveSub = Boolean(!stripeInvoiceId && stripeSessionId);
    const isDuplicateInitialInvoice = Boolean(
      stripeInvoiceId &&
        (isInitialInvoice ||
          (!existingBySub.stripeInitialInvoiceId &&
            !existingBySub.stripeInvoiceId &&
            (!periodEndSec || periodEndSec <= existingBySub.expiresAt + INITIAL_INVOICE_PERIOD_SLACK_SEC)))
    );

    if (processedTxRef || isCheckoutForAlreadyActiveSub || isDuplicateInitialInvoice) {
      if (stripeCustomerId && !existingBySub.stripeCustomerId) existingBySub.stripeCustomerId = stripeCustomerId;
      if (stripeSessionId && !existingBySub.stripeSessionId) existingBySub.stripeSessionId = stripeSessionId;
      if (stripeInvoiceId) {
        if (!existingBySub.stripeInitialInvoiceId) existingBySub.stripeInitialInvoiceId = stripeInvoiceId;
        if (!existingBySub.stripeInvoiceId) existingBySub.stripeInvoiceId = stripeInvoiceId;
      }
      if (
        periodEndSec &&
        periodEndSec > existingBySub.expiresAt &&
        (!isCanceledOrTerminal || periodStrictlyNewer)
      ) {
        existingBySub.expiresAt = periodEndSec;
      }
      ag.stripeProcessedRefs[txRef] = nowSec;
      if (sessionRef) ag.stripeProcessedRefs[sessionRef] = nowSec;
      if (invoiceRef) ag.stripeProcessedRefs[invoiceRef] = nowSec;
      if (initSubRef) ag.stripeProcessedRefs[initSubRef] = nowSec;
      pruneAgenticMap(ag.stripeProcessedRefs, MAX_STRIPE_REFS, (ts) => ts);
      clearPendingCheckoutSession(store, deploymentId, stripeSessionId);
      store.persist();
      return { activated: true, duplicate: true, subscription: existingBySub };
    }
  }

  const plan = COMPLIANCE_SAAS_PLANS[planId];
  const pricing = computeCompliancePlanPricing(planId, billingInterval);
  // Accept $0 promo/trial invoices verbatim instead of logging fake retail revenue
  const paidAmount =
    typeof amountUsd === "number" && Number.isFinite(amountUsd) && amountUsd >= 0
      ? amountUsd
      : pricing.amountUsd;
  const expiresAt =
    typeof periodEndSec === "number" && periodEndSec > nowSec
      ? Math.max(periodEndSec, existingBySub && existingBySub.expiresAt > nowSec ? existingBySub.expiresAt : 0)
      : existingBySub && existingBySub.expiresAt > nowSec
      ? existingBySub.expiresAt
      : nowSec + pricing.durationSec;

  const receipt = issueConsentReceipt({
    unionId: `compliance:${deploymentId}`,
    contributorCount: 1,
    consentRoot: `0x${crypto.createHash("sha256").update(`ftdp:cplan:stripe:${deploymentId}:${planId}:${billingInterval}:${txRef}`).digest("hex")}`,
    schemaHash: computeSchemaHash({
      planId,
      deploymentId,
      paymentRail: "stripe",
      billingInterval,
      amountUsd: String(paidAmount),
    }),
    timestamp: nowSec,
    licenseType: "x402_query",
    signingSecret,
    buyerActorId: actorId,
    amountUsdc: paidAmount,
  });
  ag.receipts[receipt.receiptId] = receipt;

  let subRecord: ComplianceSubscriptionRecord;
  if (existingBySub && stripeInvoiceId) {
    existingBySub.status = "active";
    existingBySub.stripeStatus = "active";
    existingBySub.planId = planId;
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
      stripeStatus: "active",
      createdAt: nowSec,
      expiresAt,
      paymentRail: "stripe",
      ...(stripeCustomerId ? { stripeCustomerId } : {}),
      ...(stripeSubscriptionId ? { stripeSubscriptionId } : {}),
      ...(stripeSessionId ? { stripeSessionId } : {}),
      ...(stripeInvoiceId ? { stripeInvoiceId, stripeInitialInvoiceId: stripeInvoiceId } : {}),
    };
    ag.complianceSubscriptions[subscriptionId] = subRecord;
    pruneComplianceSubscriptions(ag.complianceSubscriptions, MAX_COMPLIANCE_SUBSCRIPTIONS, nowSec);
  }

  ag.stripeProcessedRefs[txRef] = nowSec;
  if (sessionRef) ag.stripeProcessedRefs[sessionRef] = nowSec;
  if (invoiceRef) ag.stripeProcessedRefs[invoiceRef] = nowSec;
  if (initSubRef) ag.stripeProcessedRefs[initSubRef] = nowSec;
  pruneAgenticMap(ag.stripeProcessedRefs, MAX_STRIPE_REFS, (ts) => ts);
  clearPendingCheckoutSession(store, deploymentId, stripeSessionId);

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
  nowSec?: number;
  fetchImpl?: StripeFetchLike;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const { store, deploymentId, input, headers, actorId, tenantId, buyerEmail, fetchImpl } = params;
  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  if (!isStripeConfigured()) {
    return {
      status: 503,
      body: {
        error: "stripe_not_configured",
        message: "Card checkout is currently unavailable on this node.",
      },
    };
  }
  if (!isStripeWebhookConfigured()) {
    return {
      status: 503,
      body: {
        error: "stripe_webhook_not_configured",
        message: "Card checkout is temporarily unavailable while payment webhooks are being configured.",
      },
    };
  }
  if (!deploymentId || !Object.hasOwn(store.state.deployments, deploymentId)) {
    return { status: 404, body: { error: "Deployment not found" } };
  }
  const ag = ensureAgenticState(store);
  if (ag.killSwitch.active) {
    return {
      status: 503,
      body: { error: "agentic_kill_switch_active", message: "Compliance plan checkout paused by operator kill switch" },
    };
  }
  // Guard against creating duplicate active recurring Stripe subscriptions for the same deployment
  const activeStripeSub = Object.values(ag.complianceSubscriptions || {}).find(
    (s) =>
      s.deploymentId === deploymentId &&
      Boolean(s.stripeSubscriptionId) &&
      (s.status === "active" || s.status === "past_due" || s.status === "paused") &&
      (s.expiresAt > nowSec || s.status === "past_due" || s.status === "paused")
  );
  if (activeStripeSub) {
    return {
      status: 409,
      body: {
        error: "stripe_subscription_already_active",
        message: "This deployment already has an active Stripe subscription. Use Manage Billing / Cancel to change or cancel your plan.",
      },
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

  // Coalesce concurrent two-tab checkout requests for the same deployment
  const inFlightMap = getInFlightCheckoutMap(store);
  const existingInFlight = inFlightMap.get(deploymentId);
  if (existingInFlight) {
    return existingInFlight;
  }

  const run = (async (): Promise<{ status: number; body: Record<string, unknown> }> => {
    const pendingMap = getPendingCheckoutMap(store);
    prunePendingCheckoutSessions(pendingMap, nowSec);
    const pending = pendingMap.get(deploymentId);
    if (pending && pending.expiresAtSec > nowSec) {
      if (
        pending.planId === planId &&
        pending.billingInterval === billingInterval &&
        pending.actorId === actorId
      ) {
        return {
          status: 200,
          body: {
            sessionId: pending.sessionId,
            checkoutUrl: pending.checkoutUrl,
            deploymentId,
            planId,
            billingInterval,
            amountUsd: pricing.amountUsd,
            discountPct: pricing.discountPct,
            savingsUsd: pricing.savingsUsd,
            paymentRail: "stripe",
            reused: true,
          },
        };
      }
      // Best-effort expire prior open Checkout Session when switching plan/interval/actor
      if (SESSION_ID_RE.test(pending.sessionId)) {
        try {
          const expireRes = await stripeRequest({
            path: `/checkout/sessions/${encodeURIComponent(pending.sessionId)}/expire`,
            method: "POST",
            fetchImpl,
          });
          if (!expireRes.ok && expireRes.status === 400) {
            const msg = getStripeErrorMessage(expireRes.json, "").toLowerCase();
            if (msg.includes("complete") || msg.includes("paid")) {
              return {
                status: 409,
                body: {
                  error: "stripe_checkout_already_completed",
                  message: "A previous checkout session for this deployment was already completed. Refresh your plan status.",
                },
              };
            }
          }
        } catch {
          // Proceed cleanly if expire call encounters a transient error
        }
      }
      pendingMap.delete(deploymentId);
    }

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
        `${plan.receiptsIncluded.toLocaleString("en-US")} consent records/mo · ${plan.monthlyBlindEmailsIncluded.toLocaleString("en-US")} Blind Email Relay sends/mo`
      );
    }

    const existingCustomerId =
      ag.stripeCustomerIds && Object.hasOwn(ag.stripeCustomerIds, deploymentId)
        ? ag.stripeCustomerIds[deploymentId]
        : "";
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

    const callerIdem = normalizeHeaderValue(headers["idempotency-key"]).slice(0, 128);
    const idempotencyKey = callerIdem
      ? crypto
          .createHash("sha256")
          .update(`ftdp-cs:${deploymentId}:${actorId}:${callerIdem}`)
          .digest("hex")
      : crypto
          .createHash("sha256")
          .update(`ftdp-cs:${deploymentId}:${planId}:${billingInterval}:${actorId}:${Math.floor(nowSec / 60)}`)
          .digest("hex");

    try {
      const res = await stripeRequest({
        path: "/checkout/sessions",
        method: "POST",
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
      const sessionId = typeof res.json.id === "string" ? res.json.id : "";
      const checkoutUrl = typeof res.json.url === "string" ? res.json.url : "";
      if (!sessionId || !isSafeStripeHostUrl(checkoutUrl)) {
        return {
          status: 502,
          body: { error: "stripe_checkout_invalid_response", message: "Stripe did not return a valid checkout URL" },
        };
      }
      pendingMap.set(deploymentId, {
        sessionId,
        checkoutUrl,
        planId,
        billingInterval,
        actorId,
        createdAtSec: nowSec,
        expiresAtSec: nowSec + PENDING_CHECKOUT_TTL_SEC,
      });
      prunePendingCheckoutSessions(pendingMap, nowSec);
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
  })();

  inFlightMap.set(deploymentId, run);
  try {
    return await run;
  } finally {
    if (inFlightMap.get(deploymentId) === run) {
      inFlightMap.delete(deploymentId);
    }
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
  if (!deploymentId || !Object.hasOwn(store.state.deployments, deploymentId)) {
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

    const sessionMode = typeof res.json.mode === "string" ? res.json.mode : "";
    const sessionStatus = typeof res.json.status === "string" ? res.json.status : "";
    if (sessionMode !== "subscription" || sessionStatus !== "complete") {
      return {
        status: 400,
        body: {
          error: "stripe_session_invalid_state",
          message: `Checkout session must be a completed subscription (got mode="${sessionMode || "unknown"}", status="${sessionStatus || "unknown"}").`,
        },
      };
    }

    const paymentStatus = typeof res.json.payment_status === "string" ? res.json.payment_status : "";
    const subObj =
      res.json.subscription && typeof res.json.subscription === "object"
        ? (res.json.subscription as Record<string, unknown>)
        : null;
    const subStatus = typeof subObj?.status === "string" ? subObj.status : "";
    if (subStatus === "canceled" || subStatus === "unpaid" || subStatus === "incomplete_expired") {
      return {
        status: 409,
        body: {
          error: "stripe_subscription_ended",
          message: `Stripe subscription is no longer active (status="${subStatus}").`,
        },
      };
    }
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
    const stripeInvoiceId = extractStringId(res.json.invoice);
    const periodEndSec = extractSubscriptionPeriodEndSec(subObj);
    if (periodEndSec !== undefined && periodEndSec <= nowSec) {
      return {
        status: 409,
        body: {
          error: "stripe_subscription_ended",
          message: "Checkout session subscription billing period has already elapsed.",
        },
      };
    }
    const amountUsd =
      typeof res.json.amount_total === "number" && res.json.amount_total >= 0
        ? Number((res.json.amount_total / 100).toFixed(2))
        : undefined;

    const metaInterval = parseBillingInterval(metadata.billingInterval);
    const resolvedFromSub = subObj ? resolvePlanAndIntervalFromStripeSub(subObj) : {};
    const effectivePlanId: StripePaidPlanId = resolvedFromSub.planId || (metaPlanId as StripePaidPlanId);
    const billingInterval: BillingInterval =
      resolvedFromSub.billingInterval || (metaInterval.ok ? metaInterval.interval : "month");
    const activated = activateSubscriptionFromStripe({
      store,
      deploymentId,
      planId: effectivePlanId,
      actorId: typeof metadata.buyerActorId === "string" && metadata.buyerActorId ? metadata.buyerActorId : actorId,
      tenantId: typeof metadata.tenantId === "string" && metadata.tenantId ? metadata.tenantId : tenantId,
      stripeCustomerId: CUSTOMER_ID_RE.test(stripeCustomerId) ? stripeCustomerId : undefined,
      stripeSubscriptionId: SUB_ID_RE.test(stripeSubscriptionId) ? stripeSubscriptionId : undefined,
      stripeSessionId: sessionId,
      stripeInvoiceId: stripeInvoiceId || undefined,
      isInitialInvoice: Boolean(stripeInvoiceId),
      billingInterval,
      periodEndSec,
      amountUsd,
      nowSec,
      signingSecret,
    });

    return {
      status: activated.duplicate ? 200 : 201,
      body: {
        activated: activated.activated,
        duplicate: activated.duplicate,
        ...(activated.ignoredReason ? { ignoredReason: activated.ignoredReason } : {}),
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
  if (!deploymentId || !Object.hasOwn(store.state.deployments, deploymentId)) {
    return { status: 404, body: { error: "Deployment not found" } };
  }
  const ag = ensureAgenticState(store);
  const savedCustomerId =
    ag.stripeCustomerIds && Object.hasOwn(ag.stripeCustomerIds, deploymentId)
      ? ag.stripeCustomerIds[deploymentId]
      : "";
  const activeStripeSubWithCustomer = Object.values(ag.complianceSubscriptions || {})
    .filter(
      (s) =>
        s.deploymentId === deploymentId &&
        Boolean(s.stripeCustomerId) &&
        (s.status === "active" || s.status === "past_due" || s.status === "paused")
    )
    .sort((a, b) => b.expiresAt - a.expiresAt || b.createdAt - a.createdAt)[0];
  const fallbackStripeSubWithCustomer = Object.values(ag.complianceSubscriptions || {})
    .filter((s) => s.deploymentId === deploymentId && Boolean(s.stripeCustomerId))
    .sort((a, b) => b.expiresAt - a.expiresAt || b.createdAt - a.createdAt)[0];
  const customerId =
    (savedCustomerId && CUSTOMER_ID_RE.test(savedCustomerId) ? savedCustomerId : "") ||
    activeStripeSubWithCustomer?.stripeCustomerId ||
    fallbackStripeSubWithCustomer?.stripeCustomerId ||
    "";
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
    if (!isSafeStripeHostUrl(portalUrl)) {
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

function findMatchingSubscriptionsForChargeEvent(
  store: FtdpStore,
  obj: Record<string, unknown>
): ComplianceSubscriptionRecord[] {
  const ag = ensureAgenticState(store);
  const allSubs = Object.values(ag.complianceSubscriptions || {}).filter(
    (s) => s.paymentRail === "stripe" || Boolean(s.stripeSubscriptionId)
  );
  const invoiceId = extractStringId(obj.invoice);
  if (invoiceId) {
    const byInv = allSubs.filter(
      (s) => s.stripeInvoiceId === invoiceId || s.stripeInitialInvoiceId === invoiceId
    );
    if (byInv.length > 0) return byInv;
  }
  const subId = extractStringId(obj.subscription);
  if (subId) {
    const bySub = allSubs.filter((s) => s.stripeSubscriptionId === subId);
    if (bySub.length > 0) return bySub;
  }
  const meta = nonEmptyMetadata(obj.metadata);
  const metaDepId = typeof meta?.deploymentId === "string" ? meta.deploymentId.trim() : "";
  const customerId = extractStringId(obj.customer);
  // Require explicit deploymentId scoping when invoice/subscription IDs are absent
  // so a refund/dispute on one deployment never pauses unrelated sibling deployments.
  if (customerId && metaDepId) {
    const byCustomerAndDep = allSubs.filter(
      (s) =>
        s.stripeCustomerId === customerId &&
        s.deploymentId === metaDepId &&
        (s.status === "active" || s.status === "past_due")
    );
    if (byCustomerAndDep.length > 0) return byCustomerAndDep;
  }
  if (metaDepId) {
    return allSubs.filter(
      (s) => s.deploymentId === metaDepId && (s.status === "active" || s.status === "past_due")
    );
  }
  return [];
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
      body: { error: "stripe_webhook_not_configured", message: "Stripe webhooks are not configured on this node." },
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
      mode === "payment" &&
      paymentStatus === "paid" &&
      metadata.product === "ftdp_compliance_credits" &&
      depId &&
      Object.hasOwn(store.state.deployments, depId)
    ) {
      const packIdRaw = typeof metadata.packId === "string" ? metadata.packId.trim().toLowerCase() : "";
      const sessionId = typeof obj.id === "string" ? obj.id.trim() : "";
      if ((packIdRaw === "pack-200" || packIdRaw === "pack-2000") && sessionId) {
        activateCreditsFromStripe({
          store,
          deploymentId: depId,
          packId: packIdRaw as ComplianceCreditPackId,
          stripeSessionId: sessionId,
          stripeCustomerId: CUSTOMER_ID_RE.test(extractStringId(obj.customer)) ? extractStringId(obj.customer) : undefined,
          actorId: typeof metadata.buyerActorId === "string" && metadata.buyerActorId ? metadata.buyerActorId : `stripe:${depId}`,
          amountUsd:
            typeof obj.amount_total === "number" && obj.amount_total >= 0
              ? Number((obj.amount_total / 100).toFixed(2))
              : COMPLIANCE_CREDIT_PACKS[packIdRaw as ComplianceCreditPackId].amountUsd,
          nowSec,
          signingSecret,
        });
      }
    } else if (
      mode === "subscription" &&
      (paymentStatus === "paid" || paymentStatus === "no_payment_required") &&
      depId &&
      Object.hasOwn(store.state.deployments, depId) &&
      PAID_PLAN_IDS.has(planId)
    ) {
      const metaInterval = parseBillingInterval(metadata.billingInterval);
      const billingInterval: BillingInterval = metaInterval.ok ? metaInterval.interval : "month";
      const expandedSub =
        obj.subscription && typeof obj.subscription === "object"
          ? (obj.subscription as Record<string, unknown>)
          : null;
      const periodEndSec = extractSubscriptionPeriodEndSec(expandedSub);
      const invoiceId = extractStringId(obj.invoice);
      activateSubscriptionFromStripe({
        store,
        deploymentId: depId,
        planId: planId as StripePaidPlanId,
        actorId: typeof metadata.buyerActorId === "string" && metadata.buyerActorId ? metadata.buyerActorId : `stripe:${depId}`,
        tenantId: typeof metadata.tenantId === "string" && metadata.tenantId ? metadata.tenantId : `stripe:${depId}`,
        stripeCustomerId: CUSTOMER_ID_RE.test(extractStringId(obj.customer)) ? extractStringId(obj.customer) : undefined,
        stripeSubscriptionId: SUB_ID_RE.test(extractStringId(obj.subscription)) ? extractStringId(obj.subscription) : undefined,
        stripeSessionId: typeof obj.id === "string" ? obj.id : undefined,
        stripeInvoiceId: invoiceId || undefined,
        isInitialInvoice: Boolean(invoiceId),
        billingInterval,
        periodEndSec,
        amountUsd:
          typeof obj.amount_total === "number" && obj.amount_total >= 0
            ? Number((obj.amount_total / 100).toFixed(2))
            : undefined,
        nowSec,
        signingSecret,
      });
    }
  } else if (eventType === "checkout.session.expired") {
    const metadata = obj.metadata && typeof obj.metadata === "object" ? (obj.metadata as Record<string, unknown>) : {};
    const depId = typeof metadata.deploymentId === "string" ? metadata.deploymentId.trim() : "";
    const expiredSessionId = typeof obj.id === "string" ? obj.id.trim() : "";
    if (depId) {
      clearPendingCheckoutSession(store, depId, expiredSessionId || undefined);
    }
  } else if (eventType === "invoice.paid") {
    const invoiceId = typeof obj.id === "string" ? obj.id.trim() : "";
    const customerId = extractStringId(obj.customer);
    const billingReason = typeof obj.billing_reason === "string" ? obj.billing_reason.trim() : "";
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
    const fromLines = resolvePlanAndIntervalFromInvoiceLines(linesArr);
    const firstLine = fromLines.primaryLine;
    const meta =
      nonEmptyMetadata(parentSubDetails?.metadata) ||
      nonEmptyMetadata(legacySubDetails?.metadata) ||
      nonEmptyMetadata(firstLine?.metadata) ||
      {};

    const depId = existing?.deploymentId || (typeof meta.deploymentId === "string" ? meta.deploymentId.trim() : "");
    // Priority: invoice line price.id -> existing subscription -> metadata (new subscriptions only)
    const metaPlanRaw =
      typeof meta.planId === "string" && PAID_PLAN_IDS.has(meta.planId.trim().toLowerCase())
        ? meta.planId.trim().toLowerCase()
        : "";
    const planIdRaw = fromLines.planId || existing?.planId || metaPlanRaw || "";
    const linePeriodStart =
      firstLine?.period && typeof firstLine.period === "object" && typeof (firstLine.period as { start?: unknown }).start === "number"
        ? Math.floor((firstLine.period as { start: number }).start)
        : undefined;
    const linePeriodEnd =
      firstLine?.period && typeof firstLine.period === "object" && typeof (firstLine.period as { end?: unknown }).end === "number"
        ? Math.floor((firstLine.period as { end: number }).end)
        : undefined;
    const amountUsd =
      typeof obj.amount_paid === "number" && obj.amount_paid >= 0
        ? Number((obj.amount_paid / 100).toFixed(2))
        : undefined;

    if (depId && Object.hasOwn(store.state.deployments, depId) && PAID_PLAN_IDS.has(planIdRaw)) {
      const metaInterval = parseBillingInterval(meta.billingInterval);
      const billingInterval: BillingInterval =
        fromLines.billingInterval ||
        existing?.billingInterval ||
        (metaInterval.ok && meta.billingInterval !== undefined && meta.billingInterval !== ""
          ? metaInterval.interval
          : "month");
      activateSubscriptionFromStripe({
        store,
        deploymentId: depId,
        planId: planIdRaw as StripePaidPlanId,
        actorId: existing?.buyerActorId || (typeof meta.buyerActorId === "string" && meta.buyerActorId ? meta.buyerActorId : `stripe:${depId}`),
        tenantId: existing?.tenantId || (typeof meta.tenantId === "string" && meta.tenantId ? meta.tenantId : `stripe:${depId}`),
        stripeCustomerId: CUSTOMER_ID_RE.test(customerId) ? customerId : existing?.stripeCustomerId,
        stripeSubscriptionId: SUB_ID_RE.test(subId) ? subId : undefined,
        stripeInvoiceId: invoiceId || undefined,
        isInitialInvoice: billingReason === "subscription_create",
        billingInterval,
        periodStartSec: linePeriodStart,
        periodEndSec: linePeriodEnd,
        amountUsd,
        nowSec,
        signingSecret,
      });
    }
  } else if (eventType === "customer.subscription.deleted" || eventType === "customer.subscription.updated") {
    const subId = extractStringId(obj.id);
    const subStatus = typeof obj.status === "string" ? obj.status : "";
    const periodEnd = extractSubscriptionPeriodEndSec(obj);
    const resolvedPlan = resolvePlanAndIntervalFromStripeSub(obj);
    const matches = findAllSubscriptionsByStripeId(store, subId);
    if (matches.length > 0) {
      for (const rec of matches) {
        const prevStripeStatus = rec.stripeStatus;
        const isRefundedOrDisputed = prevStripeStatus === "refunded" || prevStripeStatus === "disputed";
        const periodStrictlyNewer = Boolean(periodEnd && periodEnd > rec.expiresAt);
        if (
          eventType !== "customer.subscription.deleted" &&
          isRefundedOrDisputed &&
          (subStatus === "active" || subStatus === "trialing") &&
          !periodStrictlyNewer
        ) {
          // Do not resurrect refunded/disputed subscriptions on stale active updates
          continue;
        }
        rec.stripeStatus = eventType === "customer.subscription.deleted" ? "canceled" : (subStatus || rec.stripeStatus);
        if (
          eventType === "customer.subscription.deleted" ||
          subStatus === "canceled" ||
          subStatus === "unpaid" ||
          subStatus === "incomplete_expired"
        ) {
          rec.status = "expired";
          rec.expiresAt = Math.min(rec.expiresAt, nowSec);
        } else if (subStatus === "past_due") {
          rec.status = "past_due";
        } else if (subStatus === "paused") {
          rec.status = "paused";
        } else if (subStatus === "active" || subStatus === "trialing") {
          rec.status = "active";
          if (periodEnd && periodEnd > nowSec) {
            rec.expiresAt = periodEnd;
          }
          if (resolvedPlan.planId) {
            rec.planId = resolvedPlan.planId;
          }
          if (resolvedPlan.billingInterval) {
            rec.billingInterval = resolvedPlan.billingInterval;
          }
        }
      }
      store.persist();
    }
  } else if (eventType === "charge.refunded") {
    const isPartialRefund =
      obj.refunded === false &&
      typeof obj.amount === "number" &&
      typeof obj.amount_refunded === "number" &&
      obj.amount_refunded < obj.amount;
    const matches = findMatchingSubscriptionsForChargeEvent(store, obj);
    if (matches.length > 0) {
      for (const rec of matches) {
        if (isPartialRefund) {
          rec.stripeStatus = "partially_refunded";
        } else {
          rec.status = "paused";
          rec.stripeStatus = "refunded";
        }
      }
      store.persist();
    }
  } else if (eventType === "charge.dispute.created") {
    const matches = findMatchingSubscriptionsForChargeEvent(store, obj);
    if (matches.length > 0) {
      for (const rec of matches) {
        rec.status = "paused";
        rec.stripeStatus = "disputed";
      }
      store.persist();
    }
  }

  ag.stripeProcessedEvents[eventId] = nowSec;
  pruneAgenticMap(ag.stripeProcessedEvents, MAX_STRIPE_EVENTS, (ts) => ts);
  store.persist();

  return { status: 200, body: { received: true, eventId, type: eventType } };
}

function activateCreditsFromStripe(params: {
  store: FtdpStore;
  deploymentId: string;
  packId: ComplianceCreditPackId;
  stripeSessionId: string;
  stripeCustomerId?: string;
  actorId: string;
  amountUsd: number;
  nowSec: number;
  signingSecret: string;
}): { credited: boolean; duplicate: boolean; balanceRecords: number; creditsAdded: number } {
  const { store, deploymentId, packId, stripeSessionId, stripeCustomerId, actorId, amountUsd, nowSec, signingSecret } = params;
  const ag = ensureAgenticState(store);
  if (!ag.stripeProcessedRefs) ag.stripeProcessedRefs = {};
  const txRef = `stripe:credit:cs:${stripeSessionId}`;
  if (Object.hasOwn(ag.stripeProcessedRefs, txRef)) {
    return {
      credited: true,
      duplicate: true,
      balanceRecords: getComplianceCreditBalance(store, deploymentId),
      creditsAdded: 0,
    };
  }
  const pack = COMPLIANCE_CREDIT_PACKS[packId];
  if (stripeCustomerId && CUSTOMER_ID_RE.test(stripeCustomerId)) {
    if (!ag.stripeCustomerIds) ag.stripeCustomerIds = {};
    ag.stripeCustomerIds[deploymentId] = stripeCustomerId;
    pruneAgenticMap(ag.stripeCustomerIds, MAX_STRIPE_CUSTOMERS, () => nowSec);
  }
  const receipt = issueConsentReceipt({
    unionId: `compliance-credits:${deploymentId}`,
    contributorCount: 1,
    consentRoot: `0x${crypto.createHash("sha256").update(`ftdp:ccrd:stripe:${deploymentId}:${packId}:${txRef}`).digest("hex")}`,
    schemaHash: computeSchemaHash({
      packId,
      deploymentId,
      paymentRail: "stripe",
      creditsIncluded: String(pack.recordsIncluded),
      amountUsd: String(amountUsd),
    }),
    timestamp: nowSec,
    licenseType: "x402_query",
    signingSecret,
    buyerActorId: actorId,
    amountUsdc: amountUsd,
  });
  ag.receipts[receipt.receiptId] = receipt;

  const granted = grantComplianceCredits({
    store,
    deploymentId,
    packId,
    credits: pack.recordsIncluded,
    amountUsd,
    paymentRail: "stripe",
    txRef,
    actorId,
    nowSec,
    receiptId: receipt.receiptId,
  });
  ag.stripeProcessedRefs[txRef] = nowSec;
  pruneAgenticMap(ag.stripeProcessedRefs, MAX_STRIPE_REFS, (ts) => ts);

  recordKyaEvent(store, actorId, { settledQueries: 1, settledUsdc: amountUsd }, nowSec);
  appendLedger(store, {
    timestamp: nowSec,
    kind: "compliance_plan_activated",
    unionId: "compliance-saas",
    actorId,
    amountUsdc: amountUsd,
    publisherShareUsdc: 0,
    protocolFeeUsdc: amountUsd,
    receiptId: receipt.receiptId,
    txSignature: txRef,
    summary: `Purchased ${pack.label} on ${deploymentId} (+${pack.recordsIncluded.toLocaleString("en-US")} records via Stripe)`,
  });
  store.persist();
  return {
    credited: true,
    duplicate: false,
    balanceRecords: granted.balanceRecords,
    creditsAdded: pack.recordsIncluded,
  };
}

/**
 * Creates a one-time Stripe Checkout session for a prepaid compliance record credit pack
 * ($200 = 20,000 records or $2,000 = 200,000 records). Fails closed with 503 if Stripe is unconfigured.
 */
export async function createStripeCreditCheckoutSession(params: {
  store: FtdpStore;
  deploymentId: string;
  input: Record<string, unknown>;
  headers: Record<string, string | string[] | undefined>;
  actorId: string;
  tenantId: string;
  buyerEmail?: string;
  nowSec?: number;
  fetchImpl?: StripeFetchLike;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const { store, deploymentId, input, headers, actorId, tenantId, buyerEmail, fetchImpl } = params;
  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  if (!isStripeConfigured()) {
    return {
      status: 503,
      body: { error: "stripe_not_configured", message: "Card checkout is currently unavailable on this node." },
    };
  }
  if (!isStripeWebhookConfigured()) {
    return {
      status: 503,
      body: {
        error: "stripe_webhook_not_configured",
        message: "Card checkout is temporarily unavailable while payment webhooks are being configured.",
      },
    };
  }
  if (!deploymentId || !Object.hasOwn(store.state.deployments, deploymentId)) {
    return { status: 404, body: { error: "Deployment not found" } };
  }
  const ag = ensureAgenticState(store);
  if (ag.killSwitch.active) {
    return {
      status: 503,
      body: { error: "agentic_kill_switch_active", message: "Compliance credit checkout paused by operator kill switch" },
    };
  }
  const packIdRaw = typeof input.packId === "string" ? input.packId.trim().toLowerCase() : "";
  if (packIdRaw !== "pack-200" && packIdRaw !== "pack-2000") {
    return {
      status: 400,
      body: { error: "invalid_pack", message: "packId must be one of: pack-200 ($200 / 20k records), pack-2000 ($2,000 / 200k records)" },
    };
  }
  const packId = packIdRaw as ComplianceCreditPackId;
  const pack = COMPLIANCE_CREDIT_PACKS[packId];
  const baseUrl = resolveSafePortalBaseUrl(normalizeHeaderValue(headers["origin"]));
  const successUrl = `${baseUrl}/compliance-proofs?stripe_credit_session_id={CHECKOUT_SESSION_ID}`;
  const cancelUrl = `${baseUrl}/compliance-proofs?stripe_canceled=1`;

  const form = new URLSearchParams();
  form.set("mode", "payment");
  form.set("success_url", successUrl);
  form.set("cancel_url", cancelUrl);
  form.set("client_reference_id", `${deploymentId}:${packId}`);
  form.set("line_items[0][quantity]", "1");
  form.set("line_items[0][price_data][currency]", "usd");
  form.set("line_items[0][price_data][unit_amount]", String(pack.amountCents));
  form.set("line_items[0][price_data][product_data][name]", `FTDP Compliance — ${pack.label}`);
  form.set(
    "line_items[0][price_data][product_data][description]",
    `${pack.recordsIncluded.toLocaleString("en-US")} prepaid consent records ($0.01/record). Applies after your first 50,000 free records and never expires.`
  );
  if (buyerEmail && EMAIL_RE.test(buyerEmail.trim().toLowerCase())) {
    form.set("customer_email", buyerEmail.trim().toLowerCase());
  }
  form.set("metadata[product]", "ftdp_compliance_credits");
  form.set("metadata[deploymentId]", deploymentId);
  form.set("metadata[packId]", packId);
  form.set("metadata[creditsIncluded]", String(pack.recordsIncluded));
  form.set("metadata[buyerActorId]", actorId);
  form.set("metadata[tenantId]", tenantId);

  const idempotencyKey = crypto
    .createHash("sha256")
    .update(`ftdp-cmp-credit:${deploymentId}:${packId}:${actorId}:${Math.floor(nowSec / 60)}`, "utf8")
    .digest("hex");

  try {
    const res = await stripeRequest({
      path: "/checkout/sessions",
      method: "POST",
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
    const sessionId = typeof res.json.id === "string" ? res.json.id : "";
    const checkoutUrl = typeof res.json.url === "string" ? res.json.url : "";
    if (!sessionId || !isSafeStripeHostUrl(checkoutUrl)) {
      return {
        status: 502,
        body: { error: "stripe_checkout_invalid_response", message: "Stripe did not return a valid checkout URL" },
      };
    }
    return {
      status: 200,
      body: {
        sessionId,
        checkoutUrl,
        deploymentId,
        packId,
        amountUsd: pack.amountUsd,
        recordsIncluded: pack.recordsIncluded,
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

export async function confirmStripeCreditCheckoutSession(params: {
  store: FtdpStore;
  deploymentId: string;
  input: Record<string, unknown>;
  actorId: string;
  nowSec: number;
  signingSecret: string;
  fetchImpl?: StripeFetchLike;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const { store, deploymentId, input, actorId, nowSec, signingSecret, fetchImpl } = params;
  if (!isStripeConfigured()) {
    return { status: 503, body: { error: "stripe_not_configured" } };
  }
  if (!deploymentId || !Object.hasOwn(store.state.deployments, deploymentId)) {
    return { status: 404, body: { error: "Deployment not found" } };
  }
  const sessionId = typeof input.sessionId === "string" ? input.sessionId.trim() : "";
  if (!SESSION_ID_RE.test(sessionId)) {
    return { status: 400, body: { error: "invalid_session_id", message: "Expected a valid Stripe Checkout sessionId (cs_...)" } };
  }
  try {
    const res = await stripeRequest({
      path: `/checkout/sessions/${encodeURIComponent(sessionId)}`,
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
    const metadata = res.json.metadata && typeof res.json.metadata === "object"
      ? (res.json.metadata as Record<string, unknown>)
      : {};
    if (metadata.product !== "ftdp_compliance_credits" || metadata.deploymentId !== deploymentId) {
      return { status: 403, body: { error: "stripe_deployment_mismatch" } };
    }
    const packIdRaw = typeof metadata.packId === "string" ? metadata.packId.trim().toLowerCase() : "";
    if (packIdRaw !== "pack-200" && packIdRaw !== "pack-2000") {
      return { status: 400, body: { error: "stripe_invalid_pack" } };
    }
    if (res.json.mode !== "payment" || res.json.status !== "complete" || res.json.payment_status !== "paid") {
      return { status: 400, body: { error: "stripe_payment_incomplete" } };
    }
    const pack = COMPLIANCE_CREDIT_PACKS[packIdRaw as ComplianceCreditPackId];
    const amountUsd =
      typeof res.json.amount_total === "number" && res.json.amount_total >= 0
        ? Number((res.json.amount_total / 100).toFixed(2))
        : pack.amountUsd;
    const customerId = extractStringId(res.json.customer);
    const out = activateCreditsFromStripe({
      store,
      deploymentId,
      packId: packIdRaw as ComplianceCreditPackId,
      stripeSessionId: sessionId,
      stripeCustomerId: CUSTOMER_ID_RE.test(customerId) ? customerId : undefined,
      actorId,
      amountUsd,
      nowSec,
      signingSecret,
    });
    return {
      status: 200,
      body: {
        ...out,
        planStatus: getCompliancePlanStatus(store, deploymentId, nowSec),
      },
    };
  } catch (err) {
    return {
      status: 502,
      body: {
        error: "stripe_network_error",
        message: err instanceof Error ? err.message : "Failed to verify Stripe credit session",
      },
    };
  }
}
