import crypto from "crypto";
import { FtdpStore } from "../store";
import {
  appendLedger,
  checkAndConsumeTenantCeiling,
  ensureAgenticState,
  recordKyaEvent,
  resolvePrimaryTreasuryRecipient,
  resolveUsdcMint,
} from "./agenticStore";
import { computeSchemaHash, issueConsentReceipt } from "./receipts";
import {
  encodePaymentRequirementsHeader,
  parseX402PaymentHeader,
  usdcToBaseUnits,
  verifySolanaSplX402Payment,
  X402_NONCE_TTL_MS,
  X402PaymentRequirements,
  X402PaymentVerifier,
} from "./x402";

export type CompliancePlanId = "free-community" | "growth-usdc" | "enterprise-usdc";
export type BillingInterval = "month" | "year";

export const ANNUAL_DISCOUNT_PCT = 15;
const PLAN_DURATION_SEC = 30 * 86_400;
const ANNUAL_DURATION_SEC = 365 * 86_400;

export function parseBillingInterval(raw: unknown): { ok: true; interval: BillingInterval } | { ok: false } {
  if (raw === undefined || raw === null || raw === "") return { ok: true, interval: "month" };
  if (typeof raw !== "string") return { ok: false };
  const norm = raw.trim().toLowerCase();
  if (norm === "month" || norm === "monthly") return { ok: true, interval: "month" };
  if (norm === "year" || norm === "annual" || norm === "yearly") return { ok: true, interval: "year" };
  return { ok: false };
}

export function computeCompliancePlanPricing(
  planId: Exclude<CompliancePlanId, "free-community">,
  billingInterval: BillingInterval
) {
  const plan = COMPLIANCE_SAAS_PLANS[planId];
  const isAnnual = billingInterval === "year";
  const amountUsd = isAnnual ? plan.priceAnnualUsdc : plan.priceMonthlyUsdc;
  return {
    planId,
    billingInterval,
    priceMonthlyUsdc: plan.priceMonthlyUsdc,
    amountUsd,
    amountCents: Math.round(amountUsd * 100),
    monthlyEquivalentUsd: isAnnual ? plan.monthlyEquivalentAnnualUsdc : plan.priceMonthlyUsdc,
    savingsUsd: isAnnual ? plan.annualSavingsUsdc : 0,
    discountPct: isAnnual ? ANNUAL_DISCOUNT_PCT : 0,
    durationSec: isAnnual ? ANNUAL_DURATION_SEC : PLAN_DURATION_SEC,
  };
}

export interface CompliancePlanSpec {
  id: CompliancePlanId;
  name: string;
  priceMonthlyUsdc: number;
  priceAnnualUsdc: number;
  monthlyEquivalentAnnualUsdc: number;
  annualSavingsUsdc: number;
  annualDiscountPct: number;
  durationSec: number;
  annualDurationSec: number;
  foreverFree: boolean;
  quotaPeriod: "year" | "month";
  receiptsIncluded: number;
  monthlyReceiptsIncluded: number;
  maxSubProcessors: number;
  monthlyBlindEmailsIncluded: number;
  features: string[];
}

export interface ComplianceSubscriptionRecord {
  subscriptionId: string;
  deploymentId: string;
  planId: Exclude<CompliancePlanId, "free-community">;
  buyerActorId: string;
  tenantId: string;
  priceUsdc: number;
  billingInterval?: BillingInterval;
  txSignature: string;
  receiptId: string;
  status: "active" | "expired" | "revoked" | "past_due" | "paused";
  createdAt: number;
  expiresAt: number;
  paymentRail?: "usdc" | "stripe";
  stripeCustomerId?: string;
  stripeSubscriptionId?: string;
  stripeSessionId?: string;
  stripeInvoiceId?: string;
  stripeInitialInvoiceId?: string;
  stripeStatus?: string;
}

export interface ComplianceUsageBucket {
  receiptsIssued: number;
  blindEmailsSent: number;
  updatedAt: number;
}

const MAX_COMPLIANCE_SUBSCRIPTIONS = 2_000;
const MAX_USAGE_BUCKETS = 10_000;
const MAX_X402_CHALLENGES = 5_000;

export const COMPLIANCE_SAAS_PLANS: Record<CompliancePlanId, CompliancePlanSpec> = {
  "free-community": {
    id: "free-community",
    name: "Community Free (Let's Encrypt Tier)",
    priceMonthlyUsdc: 0,
    priceAnnualUsdc: 0,
    monthlyEquivalentAnnualUsdc: 0,
    annualSavingsUsdc: 0,
    annualDiscountPct: 0,
    durationSec: PLAN_DURATION_SEC,
    annualDurationSec: ANNUAL_DURATION_SEC,
    foreverFree: true,
    quotaPeriod: "month",
    receiptsIncluded: 5_000,
    monthlyReceiptsIncluded: 5_000,
    maxSubProcessors: 3,
    monthlyBlindEmailsIncluded: 0,
    features: [
      "Up to 5,000 opt-ins / month",
      "/.well-known/ftdp-consent.json manifest & verifier",
      "Open-Loop Suppression feed (?format=suppression)",
      "All 8 merchant plugins & snippet v1.7.0",
      "Zero-email Quiet OfferBox campaigns",
    ],
  },
  "growth-usdc": {
    id: "growth-usdc",
    name: "Growth Compliance",
    priceMonthlyUsdc: 99,
    priceAnnualUsdc: 1009.8,
    monthlyEquivalentAnnualUsdc: 84.15,
    annualSavingsUsdc: 178.2,
    annualDiscountPct: ANNUAL_DISCOUNT_PCT,
    durationSec: PLAN_DURATION_SEC,
    annualDurationSec: ANNUAL_DURATION_SEC,
    foreverFree: false,
    quotaPeriod: "month",
    receiptsIncluded: 100_000,
    monthlyReceiptsIncluded: 100_000,
    maxSubProcessors: 10,
    monthlyBlindEmailsIncluded: 5_000,
    features: [
      "Up to 100,000 opt-ins / month",
      "Real-time Send-Gate API & quiet-hours enforcement",
      "BYO carrier / FCC RND timestamp gating",
      "Deletion Certificates (up to 10 sub-processors)",
      "5,000 managed Blind Email Relay sends / mo",
      "Signed HMAC CRM/ESP sync webhooks",
    ],
  },
  "enterprise-usdc": {
    id: "enterprise-usdc",
    name: "Enterprise & Regulatory",
    priceMonthlyUsdc: 599,
    priceAnnualUsdc: 6109.8,
    monthlyEquivalentAnnualUsdc: 509.15,
    annualSavingsUsdc: 1078.2,
    annualDiscountPct: ANNUAL_DISCOUNT_PCT,
    durationSec: PLAN_DURATION_SEC,
    annualDurationSec: ANNUAL_DURATION_SEC,
    foreverFree: false,
    quotaPeriod: "month",
    receiptsIncluded: 1_000_000,
    monthlyReceiptsIncluded: 1_000_000,
    maxSubProcessors: 50,
    monthlyBlindEmailsIncluded: 100_000,
    features: [
      "100,001+ opt-ins / month (1M included, custom available)",
      "100,000 managed Blind Email Relay sends / mo",
      "Deletion Certificates (up to 50 sub-processors)",
      "Groth16 + Arweave Turbo + Solana Memo audit packs",
      "EU AI Act Art. 53 training lineage certificates",
      "Federated DefraDB read/verify replica setup guide",
    ],
  },
};

const PAID_PLAN_IDS = new Set<string>(["growth-usdc", "enterprise-usdc"]);
const PLAN_RANK: Record<CompliancePlanId, number> = {
  "free-community": 0,
  "growth-usdc": 1,
  "enterprise-usdc": 2,
};

function currentMonthKey(nowSec: number): string {
  return new Date(nowSec * 1000).toISOString().slice(0, 7);
}

function currentYearKey(nowSec: number): string {
  return new Date(nowSec * 1000).toISOString().slice(0, 4);
}

function receiptPeriodKey(plan: CompliancePlanSpec, nowSec: number): string {
  return plan.quotaPeriod === "year" ? currentYearKey(nowSec) : currentMonthKey(nowSec);
}

export function resolveComplianceTreasuryRecipient(store: FtdpStore): string {
  const dedicated = (process.env.FTDP_COMPLIANCE_TREASURY_SOLANA || "").trim();
  if (dedicated) return dedicated;
  return resolvePrimaryTreasuryRecipient(store, "ftdp-panorama-behavioral-ad-union");
}

export function detectConfiguredRelayProvider(): "resend" | "sendgrid" | "webhook" | "offerbox-only" {
  const hasFrom = Boolean((process.env.FTDP_BLIND_RELAY_FROM || "").trim());
  if (hasFrom && (process.env.RESEND_API_KEY || "").trim()) return "resend";
  if (hasFrom && (process.env.SENDGRID_API_KEY || "").trim()) return "sendgrid";
  if ((process.env.FTDP_BLIND_EMAIL_WEBHOOK_URL || "").trim()) return "webhook";
  return "offerbox-only";
}

/**
 * Evicts expired/revoked subscriptions before active entries so active annual
 * subscriptions are never dropped under load.
 */
export function pruneComplianceSubscriptions(
  map: Record<string, ComplianceSubscriptionRecord>,
  maxEntries: number,
  nowSec: number
): void {
  const keys = Object.keys(map);
  if (keys.length <= maxEntries) return;
  const expiredOrInactive = keys
    .filter((k) => {
      const s = map[k];
      return !s || s.status === "expired" || s.status === "revoked" || (s.status === "active" && s.expiresAt <= nowSec);
    })
    .sort((a, b) => (map[a]?.expiresAt || map[a]?.createdAt || 0) - (map[b]?.expiresAt || map[b]?.createdAt || 0));
  for (const k of expiredOrInactive) {
    if (Object.keys(map).length <= maxEntries) return;
    delete map[k];
  }
  const remaining = Object.keys(map);
  if (remaining.length <= maxEntries) return;
  remaining.sort((a, b) => (map[a]?.expiresAt || 0) - (map[b]?.expiresAt || 0));
  for (const k of remaining) {
    if (Object.keys(map).length <= maxEntries) return;
    delete map[k];
  }
}

/**
 * Evicts closed historical period buckets before current month/year buckets so
 * live quota counters are never reset.
 */
function pruneComplianceUsageBuckets(
  map: Record<string, ComplianceUsageBucket>,
  maxEntries: number,
  nowSec: number
): void {
  const keys = Object.keys(map);
  if (keys.length <= maxEntries) return;
  const curMonth = currentMonthKey(nowSec);
  const curYear = currentYearKey(nowSec);
  const isHistoricalKey = (key: string): boolean => {
    const colon = key.lastIndexOf(":");
    const period = colon >= 0 ? key.slice(colon + 1) : "";
    if (/^\d{4}-\d{2}$/.test(period)) return period < curMonth;
    if (/^\d{4}$/.test(period)) return period < curYear;
    return true;
  };
  const historical = keys
    .filter(isHistoricalKey)
    .sort((a, b) => (map[a]?.updatedAt || 0) - (map[b]?.updatedAt || 0));
  for (const k of historical) {
    if (Object.keys(map).length <= maxEntries) return;
    delete map[k];
  }
  const remaining = Object.keys(map);
  if (remaining.length <= maxEntries) return;
  remaining.sort((a, b) => (map[a]?.updatedAt || 0) - (map[b]?.updatedAt || 0));
  for (const k of remaining) {
    if (Object.keys(map).length <= maxEntries) return;
    delete map[k];
  }
}

function pruneExpiredX402Challenges(
  challenges: Record<string, { expiresAtMs: number; createdAtMs: number; consumedAtMs?: number }>,
  nowMs: number
): void {
  for (const [nonce, ch] of Object.entries(challenges)) {
    if (!ch || nowMs > ch.expiresAtMs) {
      delete challenges[nonce];
    }
  }
  const keys = Object.keys(challenges);
  if (keys.length <= MAX_X402_CHALLENGES) return;
  const consumedFirst = keys
    .sort((a, b) => {
      const ca = challenges[a]?.consumedAtMs ? 0 : 1;
      const cb = challenges[b]?.consumedAtMs ? 0 : 1;
      if (ca !== cb) return ca - cb;
      return (challenges[a]?.createdAtMs || 0) - (challenges[b]?.createdAtMs || 0);
    });
  for (const k of consumedFirst) {
    if (Object.keys(challenges).length <= MAX_X402_CHALLENGES) return;
    delete challenges[k];
  }
}

export function getActiveComplianceSubscription(
  store: FtdpStore,
  deploymentId: string,
  nowSec: number
): ComplianceSubscriptionRecord | null {
  const ag = ensureAgenticState(store);
  const subs = Object.values(ag.complianceSubscriptions || {}).filter(
    (s) => s.deploymentId === deploymentId && s.status === "active" && s.expiresAt > nowSec
  );
  if (subs.length === 0) return null;
  subs.sort(
    (a, b) =>
      (Object.hasOwn(PLAN_RANK, b.planId) ? PLAN_RANK[b.planId] : 0) -
        (Object.hasOwn(PLAN_RANK, a.planId) ? PLAN_RANK[a.planId] : 0) ||
      b.expiresAt - a.expiresAt
  );
  return subs[0];
}

export function getCompliancePlanStatus(store: FtdpStore, deploymentId: string, nowSec: number) {
  const ag = ensureAgenticState(store);
  const allDepSubs = Object.values(ag.complianceSubscriptions || {}).filter(
    (s) => s.deploymentId === deploymentId
  );
  const activeSub = getActiveComplianceSubscription(store, deploymentId, nowSec);
  const activeOrRecoverableStripeSub =
    allDepSubs
      .filter(
        (s) =>
          Boolean(s.stripeSubscriptionId) &&
          s.status !== "expired" &&
          s.status !== "revoked" &&
          (s.expiresAt > nowSec || s.status === "past_due" || s.status === "paused")
      )
      .sort((a, b) => b.expiresAt - a.expiresAt || b.createdAt - a.createdAt)[0] || null;
  const hasActiveStripeSubscription = Boolean(activeOrRecoverableStripeSub);
  const savedStripeCustomerId =
    ag.stripeCustomerIds && Object.hasOwn(ag.stripeCustomerIds, deploymentId)
      ? ag.stripeCustomerIds[deploymentId]
      : "";
  const hasStripeCustomer =
    Boolean(savedStripeCustomerId) || allDepSubs.some((s) => Boolean(s.stripeCustomerId));

  const planId: CompliancePlanId = activeSub ? activeSub.planId : "free-community";
  const plan = COMPLIANCE_SAAS_PLANS[planId];
  const month = currentMonthKey(nowSec);
  const receiptPeriod = receiptPeriodKey(plan, nowSec);
  const receiptKey = `${deploymentId}:${receiptPeriod}`;
  const emailKey = `${deploymentId}:${month}`;
  const receiptUsage: ComplianceUsageBucket =
    ag.complianceUsage && Object.hasOwn(ag.complianceUsage, receiptKey)
      ? ag.complianceUsage[receiptKey]
      : { receiptsIssued: 0, blindEmailsSent: 0, updatedAt: 0 };
  const emailUsage: ComplianceUsageBucket =
    ag.complianceUsage && Object.hasOwn(ag.complianceUsage, emailKey)
      ? ag.complianceUsage[emailKey]
      : { receiptsIssued: 0, blindEmailsSent: 0, updatedAt: 0 };

  return {
    deploymentId,
    month,
    receiptPeriod,
    quotaPeriod: plan.quotaPeriod,
    activePlan: plan,
    hasActiveStripeSubscription,
    hasStripeCustomer,
    stripeSubscriptionStatus: activeOrRecoverableStripeSub?.stripeStatus || activeOrRecoverableStripeSub?.status || null,
    subscription: activeSub
      ? {
          subscriptionId: activeSub.subscriptionId,
          planId: activeSub.planId,
          priceUsdc: activeSub.priceUsdc,
          billingInterval: activeSub.billingInterval || "month",
          paymentRail: activeSub.paymentRail || "usdc",
          stripeManaged: Boolean(activeSub.stripeSubscriptionId),
          txSignature: activeSub.txSignature,
          receiptId: activeSub.receiptId,
          status: activeSub.status,
          createdAt: activeSub.createdAt,
          expiresAt: activeSub.expiresAt,
          expiresAtIso: new Date(activeSub.expiresAt * 1000).toISOString(),
        }
      : null,
    usage: {
      receiptsIssued: receiptUsage.receiptsIssued,
      receiptsRemaining: Math.max(0, plan.receiptsIncluded - receiptUsage.receiptsIssued),
      receiptsLimit: plan.receiptsIncluded,
      receiptPeriod: plan.quotaPeriod,
      blindEmailsSent: emailUsage.blindEmailsSent,
      blindEmailsRemaining: Math.max(0, plan.monthlyBlindEmailsIncluded - emailUsage.blindEmailsSent),
      blindEmailsLimit: plan.monthlyBlindEmailsIncluded,
      maxSubProcessors: plan.maxSubProcessors,
    },
    relayProvider: detectConfiguredRelayProvider(),
    currency: "USDC" as const,
    zeroTokensRequired: true as const,
  };
}

export function consumeComplianceReceiptQuota(
  store: FtdpStore,
  deploymentId: string,
  nowSec: number
):
  | { ok: true; planId: CompliancePlanId; receiptsIssued: number; receiptsLimit: number }
  | { ok: false; status: 402; error: string; message: string; planId: CompliancePlanId; receiptsIssued: number; receiptsLimit: number } {
  const status = getCompliancePlanStatus(store, deploymentId, nowSec);
  const periodLabel = status.quotaPeriod === "year" ? "Annual" : "Monthly";
  if (status.usage.receiptsIssued >= status.activePlan.receiptsIncluded) {
    return {
      ok: false,
      status: 402,
      error: "compliance_quota_exceeded",
      message: `${periodLabel} record quota reached (${status.usage.receiptsIssued}/${status.activePlan.receiptsIncluded}) on ${status.activePlan.name}. Upgrade to Growth ($99 USDC/mo) or Enterprise ($599 USDC/mo).`,
      planId: status.activePlan.id,
      receiptsIssued: status.usage.receiptsIssued,
      receiptsLimit: status.activePlan.receiptsIncluded,
    };
  }
  const ag = ensureAgenticState(store);
  if (!ag.complianceUsage) ag.complianceUsage = {};
  const usageKey = `${deploymentId}:${status.receiptPeriod}`;
  const bucket = Object.hasOwn(ag.complianceUsage, usageKey)
    ? ag.complianceUsage[usageKey]
    : { receiptsIssued: 0, blindEmailsSent: 0, updatedAt: nowSec };
  bucket.receiptsIssued += 1;
  bucket.updatedAt = nowSec;
  ag.complianceUsage[usageKey] = bucket;
  pruneComplianceUsageBuckets(ag.complianceUsage, MAX_USAGE_BUCKETS, nowSec);
  return {
    ok: true,
    planId: status.activePlan.id,
    receiptsIssued: bucket.receiptsIssued,
    receiptsLimit: status.activePlan.receiptsIncluded,
  };
}

export function checkAndReserveBlindEmailQuota(
  store: FtdpStore,
  deploymentId: string,
  count: number,
  nowSec: number
):
  | { ok: true; planId: CompliancePlanId; reserved: number; month: string }
  | { ok: false; status: 402; error: string; message: string; planId: CompliancePlanId; remaining: number } {
  const qty = Math.max(0, Math.floor(count));
  if (qty === 0) return { ok: true, planId: "free-community", reserved: 0, month: currentMonthKey(nowSec) };
  const status = getCompliancePlanStatus(store, deploymentId, nowSec);
  const remaining = Math.max(0, status.activePlan.monthlyBlindEmailsIncluded - status.usage.blindEmailsSent);
  if (qty > remaining) {
    return {
      ok: false,
      status: 402,
      error: "compliance_relay_quota_exceeded",
      message: `Managed Blind Email Relay requires Growth ($99 USDC/mo, 5k/mo) or Enterprise ($599 USDC/mo, 100k/mo). Remaining this month: ${remaining}.`,
      planId: status.activePlan.id,
      remaining,
    };
  }
  const ag = ensureAgenticState(store);
  if (!ag.complianceUsage) ag.complianceUsage = {};
  const usageKey = `${deploymentId}:${status.month}`;
  const bucket = Object.hasOwn(ag.complianceUsage, usageKey)
    ? ag.complianceUsage[usageKey]
    : { receiptsIssued: 0, blindEmailsSent: 0, updatedAt: nowSec };
  bucket.blindEmailsSent += qty;
  bucket.updatedAt = nowSec;
  ag.complianceUsage[usageKey] = bucket;
  pruneComplianceUsageBuckets(ag.complianceUsage, MAX_USAGE_BUCKETS, nowSec);
  return { ok: true, planId: status.activePlan.id, reserved: qty, month: status.month };
}

export function refundBlindEmailQuota(store: FtdpStore, deploymentId: string, month: string, count: number) {
  const qty = Math.max(0, Math.floor(count));
  if (qty === 0) return;
  const ag = ensureAgenticState(store);
  const usageKey = `${deploymentId}:${month}`;
  const bucket =
    ag.complianceUsage && Object.hasOwn(ag.complianceUsage, usageKey)
      ? ag.complianceUsage[usageKey]
      : undefined;
  if (bucket) {
    bucket.blindEmailsSent = Math.max(0, bucket.blindEmailsSent - qty);
  }
}

export async function mintOrChallengeCompliancePlan(params: {
  store: FtdpStore;
  deploymentId: string;
  input: Record<string, unknown>;
  headers: Record<string, string | string[] | undefined>;
  actorId: string;
  tenantId: string;
  nowSec: number;
  signingSecret: string;
  paymentVerifier?: X402PaymentVerifier;
  enforceAgentCeiling?: boolean;
}): Promise<{ status: number; extraHeaders?: Record<string, string>; body: Record<string, unknown> }> {
  const { store, deploymentId, input, headers, actorId, tenantId, nowSec, signingSecret, paymentVerifier, enforceAgentCeiling } = params;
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
  const planId = planIdRaw as Exclude<CompliancePlanId, "free-community">;
  const plan = COMPLIANCE_SAAS_PLANS[planId];
  const pricing = computeCompliancePlanPricing(planId, billingInterval);
  const resourceId = `${deploymentId}:${planId}:${billingInterval}`;

  const rawBodyProof =
    typeof input.paymentProof === "string"
      ? input.paymentProof.trim()
      : input.paymentProof && typeof input.paymentProof === "object"
      ? JSON.stringify(input.paymentProof)
      : "";
  const proof =
    parseX402PaymentHeader(headers) ||
    (rawBodyProof ? parseX402PaymentHeader({ "x-payment-proof": rawBodyProof }) : null);

  const nowMs = nowSec * 1000;
  if (!proof) {
    const nonce = `cplan_${crypto.randomBytes(8).toString("hex")}`;
    const recipient = resolveComplianceTreasuryRecipient(store);
    const mint = resolveUsdcMint();
    const amountBaseUnits = usdcToBaseUnits(pricing.amountUsd);
    const memo = `ftdp:cplan:${nonce}`;
    const expiresAtMs = nowMs + X402_NONCE_TTL_MS;

    ag.x402Challenges[nonce] = {
      nonce,
      unionId: "compliance-saas",
      recipient,
      mint,
      amountUsdc: pricing.amountUsd,
      amountBaseUnits,
      memo,
      expiresAtMs,
      createdAtMs: nowMs,
      buyerActorId: actorId,
      resourceKind: "compliance_plan",
      resourceId,
    };
    pruneExpiredX402Challenges(ag.x402Challenges, nowMs);
    store.persist();

    const requirements: X402PaymentRequirements = {
      scheme: "exact-solana-spl",
      network: "solana:mainnet-beta",
      mint,
      recipient,
      amountUsdc: pricing.amountUsd,
      amountRaw: amountBaseUnits,
      amountBaseUnits,
      nonce,
      memo,
      expiresAt: new Date(expiresAtMs).toISOString(),
      revenueSplit: {
        publishersPct: 0,
        protocolPct: 100,
      },
    };
    return {
      status: 402,
      extraHeaders: { "X-Payment-Requirements": encodePaymentRequirementsHeader(requirements) },
      body: {
        error: "payment_required",
        protocol: "x402",
        currency: "USDC",
        zeroTokensRequired: true,
        deploymentId,
        billingInterval,
        discountPct: pricing.discountPct,
        savingsUsd: pricing.savingsUsd,
        plan,
        paymentRequirements: requirements,
      },
    };
  }

  const challenge = Object.hasOwn(ag.x402Challenges, proof.nonce) ? ag.x402Challenges[proof.nonce] : undefined;
  const expectedBaseUnits = BigInt(usdcToBaseUnits(pricing.amountUsd));
  if (
    !challenge ||
    challenge.unionId !== "compliance-saas" ||
    !challenge.memo.startsWith("ftdp:cplan:") ||
    challenge.resourceKind !== "compliance_plan" ||
    challenge.resourceId !== resourceId ||
    BigInt(challenge.amountBaseUnits) < expectedBaseUnits
  ) {
    recordKyaEvent(store, actorId, { policyViolations: 1 }, nowSec);
    store.persist();
    return {
      status: 402,
      body: { error: "invalid_payment_nonce", message: "Unknown, underpaid, or mismatched compliance plan nonce" },
    };
  }
  if (challenge.buyerActorId && challenge.buyerActorId !== actorId) {
    return { status: 403, body: { error: "challenge_actor_mismatch" } };
  }
  if (challenge.consumedAtMs || Object.hasOwn(ag.x402ConsumedTxs, proof.txSignature)) {
    return { status: 409, body: { error: "tx_already_consumed", message: "Payment replay rejected" } };
  }
  if (nowMs > challenge.expiresAtMs) {
    return { status: 402, body: { error: "nonce_expired", message: "Invoice expired (15-min TTL); generate a new invoice" } };
  }

  // Enforce daily spend ceiling only for autonomous agent keys — never block a human owner paying $99 Growth or $599 Enterprise on-chain
  let reservedCeiling = false;
  if (enforceAgentCeiling) {
    const ceiling = checkAndConsumeTenantCeiling(store, {
      tenantId,
      spendUsdc: challenge.amountUsdc,
      queriesDelta: 1,
      nowSec,
      dryRun: false,
    });
    if (!ceiling.allowed) {
      return {
        status: 429,
        body: {
          error: "daily_ceiling_exceeded",
          message: ceiling.reason,
          remainingSpendUsdc: ceiling.remainingSpendUsdc,
          remainingQueries: ceiling.remainingQueries,
        },
      };
    }
    reservedCeiling = true;
  }
  const refundCeiling = () => {
    if (!reservedCeiling) return;
    const rec = Object.hasOwn(ag.tenantCeilings, tenantId) ? ag.tenantCeilings[tenantId] : undefined;
    const dayKey = new Date(nowSec * 1000).toISOString().slice(0, 10);
    const usage = rec?.dailyUsage && Object.hasOwn(rec.dailyUsage, dayKey) ? rec.dailyUsage[dayKey] : undefined;
    if (usage) {
      usage.spendUsdc = Math.max(0, Number((usage.spendUsdc - challenge.amountUsdc).toFixed(6)));
      usage.queries = Math.max(0, usage.queries - 1);
    }
  };

  const verified = paymentVerifier
    ? await paymentVerifier({ challenge, proof })
    : await verifySolanaSplX402Payment({ challenge, proof, signingSecret });
  if (!verified.verified) {
    refundCeiling();
    return {
      status: 402,
      body: { error: "payment_verification_failed", message: verified.reason || "Solana USDC payment verification failed" },
    };
  }
  if (challenge.consumedAtMs || Object.hasOwn(ag.x402ConsumedTxs, proof.txSignature)) {
    refundCeiling();
    return { status: 409, body: { error: "replay_detected" } };
  }
  challenge.consumedAtMs = nowMs;
  challenge.txSignature = proof.txSignature;
  ag.x402ConsumedTxs[proof.txSignature] = nowSec;

  // Stack 30 days (monthly) or 365 days (annual) cleanly when renewing the same active plan
  const existing = getActiveComplianceSubscription(store, deploymentId, nowSec);
  const baseExpiry = existing && existing.planId === planId ? existing.expiresAt : nowSec;
  const expiresAt = baseExpiry + pricing.durationSec;

  const receipt = issueConsentReceipt({
    unionId: `compliance:${deploymentId}`,
    contributorCount: 1,
    consentRoot: `0x${crypto.createHash("sha256").update(`ftdp:cplan:${deploymentId}:${planId}:${billingInterval}:${proof.txSignature}`).digest("hex")}`,
    schemaHash: computeSchemaHash({
      planId,
      deploymentId,
      billingInterval,
      amountUsdc: String(pricing.amountUsd),
    }),
    timestamp: nowSec,
    licenseType: "x402_query",
    signingSecret,
    buyerActorId: actorId,
    amountUsdc: challenge.amountUsdc,
  });
  ag.receipts[receipt.receiptId] = receipt;

  const subscriptionId = `csub_${crypto.randomBytes(8).toString("hex")}`;
  const subRecord: ComplianceSubscriptionRecord = {
    subscriptionId,
    deploymentId,
    planId,
    buyerActorId: actorId,
    tenantId,
    priceUsdc: challenge.amountUsdc,
    billingInterval,
    txSignature: proof.txSignature,
    receiptId: receipt.receiptId,
    status: "active",
    createdAt: nowSec,
    expiresAt,
  };
  if (!ag.complianceSubscriptions) ag.complianceSubscriptions = {};
  ag.complianceSubscriptions[subscriptionId] = subRecord;
  pruneComplianceSubscriptions(ag.complianceSubscriptions, MAX_COMPLIANCE_SUBSCRIPTIONS, nowSec);

  recordKyaEvent(store, actorId, { settledQueries: 1, settledUsdc: challenge.amountUsdc }, nowSec);
  appendLedger(store, {
    timestamp: nowSec,
    kind: "compliance_plan_activated",
    unionId: "compliance-saas",
    actorId,
    amountUsdc: challenge.amountUsdc,
    publisherShareUsdc: 0,
    protocolFeeUsdc: challenge.amountUsdc,
    receiptId: receipt.receiptId,
    txSignature: proof.txSignature,
    summary: `Activated ${plan.name} on ${deploymentId} ($${challenge.amountUsdc} USDC / ${billingInterval === "year" ? "365d · 15% off" : "30d"})`,
  });
  store.persist();

  return {
    status: 201,
    body: {
      activated: true,
      subscription: subRecord,
      planStatus: getCompliancePlanStatus(store, deploymentId, nowSec),
      receipt,
    },
  };
}
