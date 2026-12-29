import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { createFtdpServer } from "../server";
import { FtdpStore } from "../store";
import { ensureAgenticState } from "../agentic/agenticStore";
import { signJwt } from "../auth";
import { PiiEnvelopeCrypto } from "../piiCrypto";

function signStripeWebhook(rawBody: string, secret: string, timestamp: number): string {
  const sig = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`, "utf8")
    .digest("hex");
  return `t=${timestamp},v1=${sig}`;
}

test("Stripe Compliance SaaS checkout, confirm, billing portal, and HMAC webhook lifecycle", async () => {
  const prevKey = process.env.STRIPE_SECRET_KEY;
  const prevWh = process.env.STRIPE_WEBHOOK_SECRET;
  const prevGrowthPrice = process.env.STRIPE_PRICE_GROWTH_ID;
  const prevEntPrice = process.env.STRIPE_PRICE_ENTERPRISE_ID;
  const prevWebUrl = process.env.FTDP_WEB_URL;

  const webhookSecret = "whsec_test_unit_secret_123456";
  process.env.STRIPE_SECRET_KEY = "rk_test_mock_not_a_real_key";
  process.env.STRIPE_WEBHOOK_SECRET = webhookSecret;
  delete process.env.STRIPE_PRICE_GROWTH_ID;
  delete process.env.STRIPE_PRICE_ENTERPRISE_ID;
  process.env.FTDP_WEB_URL = "https://fairtradedata.org";

  try {
    const store = new FtdpStore();
    ensureAgenticState(store);
    const jwtSecret = "stripe-billing-jwt-secret-1234567890";
    const nowSec = Math.floor(Date.now() / 1000);
    const ownerPrivyId = "did:privy:stripe-owner-1";
    const ownerJwt = signJwt(
      {
        sub: ownerPrivyId,
        privyUserId: ownerPrivyId,
        authProvider: "privy",
        wallet: "0x4444444444444444444444444444444444444444",
        iat: nowSec,
        exp: nowSec + 3600,
      },
      jwtSecret
    );

    const depId = "dep_stripe_test_1";
    store.state.deployments[depId] = {
      id: depId,
      organizationId: "org_stripe_1",
      name: "stripe-demo.example",
      adminAddress: "0x4444444444444444444444444444444444444444",
      ownerEmail: "billing@stripe-demo.example",
      ownerPrivyId,
      flags: [],
      createdAt: nowSec,
    } as any;

    const stripeCalls: Array<{ url: string; method: string; body: string; idempotencyKey: string; hasSignal: boolean }> = [];
    const srv = createFtdpServer({
      store,
      apiKey: "stripe-op-key",
      jwtSecret,
      piiCrypto: new PiiEnvelopeCrypto("stripe-billing-pii-key-32-bytes!!"),
      nowSec: () => nowSec,
      outboundFetchOpts: {
        lookupAll: async () => [{ address: "93.184.216.34", family: 4 as const }],
        fetchImpl: (async (url: string | URL, init?: RequestInit) => {
          const urlStr = String(url);
          const method = init?.method || "GET";
          const body = typeof init?.body === "string" ? init.body : "";
          const reqHeaders = new Headers(init?.headers);
          stripeCalls.push({
            url: urlStr,
            method,
            body,
            idempotencyKey: reqHeaders.get("idempotency-key") || "",
            hasSignal: Boolean(init?.signal),
          });

          if (urlStr === "https://api.stripe.com/v1/checkout/sessions" && method === "POST") {
            return new Response(
              JSON.stringify({
                id: "cs_test_a1b2c3d4",
                url: "https://checkout.stripe.com/c/pay/cs_test_a1b2c3d4",
              }),
              { status: 200 }
            );
          }

          if (urlStr.endsWith("/expire") && method === "POST") {
            return new Response(JSON.stringify({ id: "cs_test_expired", status: "expired" }), { status: 200 });
          }

          if (urlStr.startsWith("https://api.stripe.com/v1/checkout/sessions/cs_test_wrong_dep")) {
            return new Response(
              JSON.stringify({
                id: "cs_test_wrong_dep",
                mode: "subscription",
                status: "complete",
                payment_status: "paid",
                customer: "cus_other123",
                subscription: "sub_other123",
                metadata: { deploymentId: "dep_someone_else", planId: "growth-usdc" },
              }),
              { status: 200 }
            );
          }

          if (urlStr.startsWith("https://api.stripe.com/v1/checkout/sessions/cs_test_a1b2c3d4")) {
            return new Response(
              JSON.stringify({
                id: "cs_test_a1b2c3d4",
                mode: "subscription",
                status: "complete",
                payment_status: "paid",
                amount_total: 9900,
                customer: "cus_growth123",
                subscription: {
                  id: "sub_growth123",
                  status: "active",
                  items: { data: [{ current_period_end: nowSec + 31 * 86_400 }] },
                },
                metadata: {
                  deploymentId: depId,
                  planId: "growth-usdc",
                  buyerActorId: ownerPrivyId,
                  tenantId: ownerPrivyId,
                },
              }),
              { status: 200 }
            );
          }

          if (urlStr.startsWith("https://api.stripe.com/v1/checkout/sessions/cs_test_bad_mode")) {
            return new Response(
              JSON.stringify({
                id: "cs_test_bad_mode",
                mode: "payment",
                status: "complete",
                payment_status: "paid",
                metadata: { deploymentId: depId, planId: "growth-usdc" },
              }),
              { status: 200 }
            );
          }

          if (urlStr.startsWith("https://api.stripe.com/v1/checkout/sessions/cs_test_promo_zero")) {
            return new Response(
              JSON.stringify({
                id: "cs_test_promo_zero",
                mode: "subscription",
                status: "complete",
                payment_status: "no_payment_required",
                amount_total: 0,
                customer: "cus_promo123",
                subscription: {
                  id: "sub_promo123",
                  status: "active",
                  items: { data: [{ current_period_end: nowSec + 365 * 86_400 }] },
                },
                metadata: {
                  deploymentId: depId,
                  planId: "growth-usdc",
                  billingInterval: "year",
                  buyerActorId: ownerPrivyId,
                  tenantId: ownerPrivyId,
                },
              }),
              { status: 200 }
            );
          }

          if (urlStr === "https://api.stripe.com/v1/billing_portal/sessions" && method === "POST") {
            return new Response(
              JSON.stringify({
                id: "bps_test_1",
                url: "https://billing.stripe.com/p/session/test_1",
              }),
              { status: 200 }
            );
          }

          return new Response(JSON.stringify({ error: { message: "Unexpected call" } }), { status: 404 });
        }) as typeof fetch,
      },
    });

    const call = (method: string, path: string, headers: Record<string, string> = {}, body?: unknown) => {
      const lowerHeaders: Record<string, string> = {};
      for (const [k, v] of Object.entries(headers)) lowerHeaders[k.toLowerCase()] = v;
      return srv.handleRequest(
        method,
        path,
        { host: "api.fairtradedata.org", ...(body ? { "content-type": "application/json" } : {}), ...lowerHeaders },
        typeof body === "string" ? body : body ? JSON.stringify(body) : "",
        "127.0.0.1"
      );
    };

    // 1. /v1/compliance/tiers reports Stripe enabled alongside USDC x402
    const tiersRes = await call("GET", "/v1/compliance/tiers");
    assert.equal(tiersRes.status, 200);
    const tiersJson = JSON.parse(tiersRes.body);
    assert.equal(tiersJson.stripeEnabled, true);
    assert.equal(tiersJson.stripeWebhookConfigured, true);
    assert.deepEqual(tiersJson.paymentRails, ["stripe", "x402-usdc"]);

    // 2. Checkout creates monthly Growth session ($99 = 9900 cents) and ignores untrusted Origin
    const checkoutRes = await call(
      "POST",
      `/v1/compliance/deployments/${depId}/stripe/checkout`,
      { Authorization: `Bearer ${ownerJwt}`, Origin: "https://evil-phish.example" },
      { planId: "growth-usdc" }
    );
    assert.equal(checkoutRes.status, 200);
    const checkoutJson = JSON.parse(checkoutRes.body);
    assert.equal(checkoutJson.sessionId, "cs_test_a1b2c3d4");
    assert.equal(checkoutJson.checkoutUrl, "https://checkout.stripe.com/c/pay/cs_test_a1b2c3d4");

    const form = new URLSearchParams(stripeCalls[0].body);
    assert.equal(form.get("mode"), "subscription");
    assert.equal(form.get("line_items[0][price_data][unit_amount]"), "9900");
    assert.equal(form.get("line_items[0][price_data][recurring][interval]"), "month");
    assert.equal(form.get("success_url"), "https://fairtradedata.org/?stripe_session_id={CHECKOUT_SESSION_ID}#compliance");
    assert.equal(form.get("cancel_url"), "https://fairtradedata.org/?stripe_canceled=1#compliance");
    assert.equal(form.get("metadata[deploymentId]"), depId);
    assert.equal(form.get("subscription_data[metadata][deploymentId]"), depId);

    // 3. Reject cross-deployment session hijack
    const mismatchRes = await call(
      "POST",
      `/v1/compliance/deployments/${depId}/stripe/confirm`,
      { Authorization: `Bearer ${ownerJwt}` },
      { sessionId: "cs_test_wrong_dep" }
    );
    assert.equal(mismatchRes.status, 403);

    // 4. Confirm activates plan and sets paymentRail: "stripe"; replay is idempotent
    const confirm1 = await call(
      "POST",
      `/v1/compliance/deployments/${depId}/stripe/confirm`,
      { Authorization: `Bearer ${ownerJwt}` },
      { sessionId: "cs_test_a1b2c3d4" }
    );
    assert.equal(confirm1.status, 201);
    const confirm1Json = JSON.parse(confirm1.body);
    assert.equal(confirm1Json.activated, true);
    assert.equal(confirm1Json.duplicate, false);
    assert.equal(confirm1Json.subscription.paymentRail, "stripe");
    assert.equal(confirm1Json.planStatus.activePlan.id, "growth-usdc");
    assert.equal(confirm1Json.planStatus.subscription.stripeManaged, true);

    const confirm2 = await call(
      "POST",
      `/v1/compliance/deployments/${depId}/stripe/confirm`,
      { Authorization: `Bearer ${ownerJwt}` },
      { sessionId: "cs_test_a1b2c3d4" }
    );
    assert.equal(confirm2.status, 200);
    assert.equal(JSON.parse(confirm2.body).duplicate, true);

    // 5. Webhook rejects missing, forged, and stale signatures
    const invoiceRenewalBody = JSON.stringify({
      id: "evt_inv_paid_1",
      type: "invoice.paid",
      data: {
        object: {
          id: "in_growth_month2",
          customer: "cus_growth123",
          amount_paid: 9900,
          parent: {
            subscription_details: {
              subscription: "sub_growth123",
              metadata: { deploymentId: depId, planId: "growth-usdc" },
            },
          },
          lines: {
            data: [{ period: { end: nowSec + 62 * 86_400 } }],
          },
        },
      },
    });
    assert.equal(
      (await call("POST", "/v1/compliance/stripe/webhook", {}, invoiceRenewalBody)).status,
      400
    );
    assert.equal(
      (await call("POST", "/v1/compliance/stripe/webhook", { "Stripe-Signature": `t=${nowSec},v1=${"0".repeat(64)}` }, invoiceRenewalBody)).status,
      400
    );
    assert.equal(
      (await call("POST", "/v1/compliance/stripe/webhook", { "Stripe-Signature": signStripeWebhook(invoiceRenewalBody, webhookSecret, nowSec - 600) }, invoiceRenewalBody)).status,
      400
    );

    // 6. Valid webhook extends expiry on invoice.paid & deduplicates replay
    const wh1 = await call(
      "POST",
      "/v1/compliance/stripe/webhook",
      { "Stripe-Signature": signStripeWebhook(invoiceRenewalBody, webhookSecret, nowSec) },
      invoiceRenewalBody
    );
    assert.equal(wh1.status, 200);
    const planAfterRenewal = JSON.parse(
      (await call("GET", `/v1/compliance/deployments/${depId}/plan`, { Authorization: `Bearer ${ownerJwt}` })).body
    );
    assert.equal(planAfterRenewal.subscription.expiresAt, nowSec + 62 * 86_400);

    const whReplay = await call(
      "POST",
      "/v1/compliance/stripe/webhook",
      { "Stripe-Signature": signStripeWebhook(invoiceRenewalBody, webhookSecret, nowSec) },
      invoiceRenewalBody
    );
    assert.equal(whReplay.status, 200);
    assert.equal(JSON.parse(whReplay.body).duplicate, true);

    // 7. Billing Portal session succeeds using saved Stripe customer ID
    const portalRes = await call(
      "POST",
      `/v1/compliance/deployments/${depId}/stripe/portal`,
      { Authorization: `Bearer ${ownerJwt}` }
    );
    assert.equal(portalRes.status, 200);
    assert.equal(JSON.parse(portalRes.body).portalUrl, "https://billing.stripe.com/p/session/test_1");

    // 8. customer.subscription.deleted expires the subscription back to free-community
    const cancelBody = JSON.stringify({
      id: "evt_sub_deleted_1",
      type: "customer.subscription.deleted",
      data: { object: { id: "sub_growth123", status: "canceled" } },
    });
    const cancelRes = await call(
      "POST",
      "/v1/compliance/stripe/webhook",
      { "Stripe-Signature": signStripeWebhook(cancelBody, webhookSecret, nowSec) },
      cancelBody
    );
    assert.equal(cancelRes.status, 200);
    const planAfterCancel = JSON.parse(
      (await call("GET", `/v1/compliance/deployments/${depId}/plan`, { Authorization: `Bearer ${ownerJwt}` })).body
    );
    assert.equal(planAfterCancel.activePlan.id, "free-community");

    // 9. Annual (15% off) Stripe Checkout & Solana USDC invoice math
    const annualStripeRes = await call(
      "POST",
      `/v1/compliance/deployments/${depId}/stripe/checkout`,
      { Authorization: `Bearer ${ownerJwt}` },
      { planId: "growth-usdc", billingInterval: "year" }
    );
    assert.equal(annualStripeRes.status, 200);
    const annualStripeJson = JSON.parse(annualStripeRes.body);
    assert.equal(annualStripeJson.billingInterval, "year");
    assert.equal(annualStripeJson.amountUsd, 1009.8);
    assert.equal(annualStripeJson.discountPct, 15);
    assert.equal(annualStripeJson.savingsUsd, 178.2);
    const annualForm = new URLSearchParams(stripeCalls[stripeCalls.length - 1].body);
    assert.equal(annualForm.get("line_items[0][price_data][unit_amount]"), "100980");
    assert.equal(annualForm.get("line_items[0][price_data][recurring][interval]"), "year");
    assert.equal(annualForm.get("metadata[billingInterval]"), "year");

    const annualEntStripeRes = await call(
      "POST",
      `/v1/compliance/deployments/${depId}/stripe/checkout`,
      { Authorization: `Bearer ${ownerJwt}` },
      { planId: "enterprise-usdc", billingInterval: "year" }
    );
    assert.equal(annualEntStripeRes.status, 200);
    assert.equal(JSON.parse(annualEntStripeRes.body).amountUsd, 6109.8);
    const annualEntForm = new URLSearchParams(stripeCalls[stripeCalls.length - 1].body);
    assert.equal(annualEntForm.get("line_items[0][price_data][unit_amount]"), "610980");

    const badIntervalRes = await call(
      "POST",
      `/v1/compliance/deployments/${depId}/stripe/checkout`,
      { Authorization: `Bearer ${ownerJwt}` },
      { planId: "growth-usdc", billingInterval: "decade" }
    );
    assert.equal(badIntervalRes.status, 400);

    const annualUsdcChallenge = await call(
      "POST",
      `/v1/compliance/deployments/${depId}/subscribe`,
      { Authorization: `Bearer ${ownerJwt}` },
      { planId: "growth-usdc", billingInterval: "year" }
    );
    assert.equal(annualUsdcChallenge.status, 402);
    const annualUsdcJson = JSON.parse(annualUsdcChallenge.body);
    assert.equal(annualUsdcJson.billingInterval, "year");
    assert.equal(annualUsdcJson.paymentRequirements.amountUsdc, 1009.8);
    assert.equal(annualUsdcJson.paymentRequirements.amountBaseUnits, "1009800000");
    assert.equal(tiersJson.plans.find((p: any) => p.id === "growth-usdc").priceAnnualUsdc, 1009.8);
    assert.equal(tiersJson.plans.find((p: any) => p.id === "enterprise-usdc").priceAnnualUsdc, 6109.8);

    // 10. Regression: reject non-subscription mode in confirm
    const badModeRes = await call(
      "POST",
      `/v1/compliance/deployments/${depId}/stripe/confirm`,
      { Authorization: `Bearer ${ownerJwt}` },
      { sessionId: "cs_test_bad_mode" }
    );
    assert.equal(badModeRes.status, 400);

    // 11. Regression: Order B — initial invoice.paid arrives BEFORE checkout.session.completed (with empty {} parent metadata + $0 promo)
    const ag = ensureAgenticState(store);
    const ledgerCountBeforePromo = ag.ledger.length;
    const invPromoBody = JSON.stringify({
      id: "evt_inv_promo_init",
      type: "invoice.paid",
      data: {
        object: {
          id: "in_promo_init_1",
          billing_reason: "subscription_create",
          customer: "cus_promo123",
          amount_paid: 0,
          parent: {
            subscription_details: {
              subscription: "sub_promo123",
              metadata: {},
            },
          },
          subscription_details: {
            metadata: { deploymentId: depId, planId: "growth-usdc", billingInterval: "year" },
          },
          lines: { data: [{ period: { end: nowSec + 365 * 86_400 } }] },
        },
      },
    });
    const promoInvRes = await call(
      "POST",
      "/v1/compliance/stripe/webhook",
      { "Stripe-Signature": signStripeWebhook(invPromoBody, webhookSecret, nowSec) },
      invPromoBody
    );
    assert.equal(promoInvRes.status, 200);
    assert.equal(ag.ledger.length, ledgerCountBeforePromo + 1);
    assert.equal(ag.ledger[ag.ledger.length - 1].amountUsdc, 0, "$0 promo invoice must log $0 (not fake retail price)");

    // Checkout event arrives second for same sub_promo123 — must NOT create duplicate sub, double ledger, or stack 1yr -> 2yr
    const csPromoBody = JSON.stringify({
      id: "evt_cs_promo_after_inv",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_test_promo_zero",
          mode: "subscription",
          payment_status: "no_payment_required",
          amount_total: 0,
          customer: "cus_promo123",
          subscription: "sub_promo123",
          metadata: { deploymentId: depId, planId: "growth-usdc", billingInterval: "year" },
        },
      },
    });
    assert.equal(
      (
        await call(
          "POST",
          "/v1/compliance/stripe/webhook",
          { "Stripe-Signature": signStripeWebhook(csPromoBody, webhookSecret, nowSec) },
          csPromoBody
        )
      ).status,
      200
    );
    assert.equal(ag.ledger.length, ledgerCountBeforePromo + 1, "Checkout after initial invoice must not double-log ledger");
    const promoSubs = Object.values(ag.complianceSubscriptions || {}).filter((s) => s.stripeSubscriptionId === "sub_promo123");
    assert.equal(promoSubs.length, 1, "Must keep exactly 1 subscription record");
    assert.equal(promoSubs[0].expiresAt, nowSec + 365 * 86_400, "Must NOT stack 1yr -> 2yr");

    // Active Stripe sub blocks creating a duplicate checkout session (409)
    const dupCheckoutRes = await call(
      "POST",
      `/v1/compliance/deployments/${depId}/stripe/checkout`,
      { Authorization: `Bearer ${ownerJwt}` },
      { planId: "enterprise-usdc" }
    );
    assert.equal(dupCheckoutRes.status, 409);

    // Dual USDC + Stripe sub: USDC sub expiring later still exposes hasActiveStripeSubscription + hasStripeCustomer
    ag.complianceSubscriptions!["csub_usdc_longer"] = {
      subscriptionId: "csub_usdc_longer",
      deploymentId: depId,
      planId: "enterprise-usdc",
      buyerActorId: ownerPrivyId,
      tenantId: ownerPrivyId,
      priceUsdc: 6109.8,
      billingInterval: "year",
      txSignature: "ValidSolTxLonger111111111111111111111111111111111111111111111111",
      receiptId: "rcpt_longer",
      status: "active",
      createdAt: nowSec,
      expiresAt: nowSec + 400 * 86_400,
      paymentRail: "usdc",
    };
    const dualPlan = JSON.parse(
      (await call("GET", `/v1/compliance/deployments/${depId}/plan`, { Authorization: `Bearer ${ownerJwt}` })).body
    );
    assert.equal(dualPlan.activePlan.id, "enterprise-usdc");
    assert.equal(dualPlan.subscription.stripeManaged, false);
    assert.equal(dualPlan.hasActiveStripeSubscription, true);
    assert.equal(dualPlan.hasStripeCustomer, true);

    // past_due sync marks Stripe record past_due while keeping Billing Portal discoverable
    const pastDueBody = JSON.stringify({
      id: "evt_sub_past_due",
      type: "customer.subscription.updated",
      data: {
        object: {
          id: "sub_promo123",
          status: "past_due",
          items: { data: [{ current_period_end: nowSec + 365 * 86_400 }] },
        },
      },
    });
    assert.equal(
      (
        await call(
          "POST",
          "/v1/compliance/stripe/webhook",
          { "Stripe-Signature": signStripeWebhook(pastDueBody, webhookSecret, nowSec) },
          pastDueBody
        )
      ).status,
      200
    );
    assert.equal(promoSubs[0].status, "past_due");
    const pastDuePlan = JSON.parse(
      (await call("GET", `/v1/compliance/deployments/${depId}/plan`, { Authorization: `Bearer ${ownerJwt}` })).body
    );
    assert.equal(pastDuePlan.hasActiveStripeSubscription, true);

    // Plan upgrade via customer.subscription.updated (Stripe 2025+ items.data[0].current_period_end)
    const upgradeBody = JSON.stringify({
      id: "evt_sub_upgraded",
      type: "customer.subscription.updated",
      data: {
        object: {
          id: "sub_promo123",
          status: "active",
          metadata: { planId: "enterprise-usdc", billingInterval: "year" },
          items: { data: [{ current_period_end: nowSec + 370 * 86_400 }] },
        },
      },
    });
    await call(
      "POST",
      "/v1/compliance/stripe/webhook",
      { "Stripe-Signature": signStripeWebhook(upgradeBody, webhookSecret, nowSec) },
      upgradeBody
    );
    assert.equal(promoSubs[0].status, "active");
    assert.equal(promoSubs[0].planId, "enterprise-usdc");
    assert.equal(promoSubs[0].expiresAt, nowSec + 370 * 86_400);

    // Missing STRIPE_WEBHOOK_SECRET fails closed on checkout (503)
    delete process.env.STRIPE_WEBHOOK_SECRET;
    delete ag.complianceSubscriptions!["csub_usdc_longer"];
    promoSubs[0].status = "expired";
    const noWhRes = await call(
      "POST",
      `/v1/compliance/deployments/${depId}/stripe/checkout`,
      { Authorization: `Bearer ${ownerJwt}` },
      { planId: "growth-usdc" }
    );
    assert.equal(noWhRes.status, 503);
    assert.ok(!noWhRes.body.includes("STRIPE_WEBHOOK_SECRET"), "503 response must not leak env var names");
    assert.ok(!noWhRes.body.includes("STRIPE_SECRET_KEY"), "503 response must not leak env var names");
    process.env.STRIPE_WEBHOOK_SECRET = webhookSecret;

    // Regression: Idempotency-Key namespacing, AbortSignal timeout & two-tab session reuse/expire
    const depId2 = "dep_stripe_test_2";
    store.state.deployments[depId2] = {
      id: depId2,
      organizationId: "org_stripe_2",
      name: "stripe-demo-2.example",
      adminAddress: "0x4444444444444444444444444444444444444444",
      ownerEmail: "billing2@stripe-demo.example",
      ownerPrivyId,
      flags: [],
      createdAt: nowSec,
    } as any;
    const prevCsCount = stripeCalls.length;
    const csTab1 = await call(
      "POST",
      `/v1/compliance/deployments/${depId}/stripe/checkout`,
      { Authorization: `Bearer ${ownerJwt}`, "Idempotency-Key": "shared-caller-key" },
      { planId: "growth-usdc", billingInterval: "month" }
    );
    assert.equal(csTab1.status, 200);
    const csTab1Call = stripeCalls
      .slice(prevCsCount)
      .find((c) => c.url === "https://api.stripe.com/v1/checkout/sessions" && c.method === "POST")!;
    assert.ok(csTab1Call, "Expected POST /v1/checkout/sessions call");
    assert.equal(csTab1Call.hasSignal, true, "Outbound Stripe API call must pass AbortSignal timeout");
    assert.notEqual(csTab1Call.idempotencyKey, "shared-caller-key", "Caller Idempotency-Key must be namespaced/hashed");

    // Two-tab duplicate click with same plan/interval reuses pending open session without hitting Stripe again
    const callsAfterTab1 = stripeCalls.length;
    const csTab2 = await call(
      "POST",
      `/v1/compliance/deployments/${depId}/stripe/checkout`,
      { Authorization: `Bearer ${ownerJwt}`, "Idempotency-Key": "shared-caller-key" },
      { planId: "growth-usdc", billingInterval: "month" }
    );
    assert.equal(csTab2.status, 200);
    assert.equal(JSON.parse(csTab2.body).reused, true);
    assert.equal(stripeCalls.length, callsAfterTab1, "Reused open session must not create a duplicate Stripe Checkout Session");

    // Switching plan expires prior open session before creating a new one
    const csSwitch = await call(
      "POST",
      `/v1/compliance/deployments/${depId}/stripe/checkout`,
      { Authorization: `Bearer ${ownerJwt}`, "Idempotency-Key": "shared-caller-key" },
      { planId: "enterprise-usdc", billingInterval: "year" }
    );
    assert.equal(csSwitch.status, 200);
    assert.ok(stripeCalls.slice(callsAfterTab1).some((c) => c.url.endsWith("/expire") && c.method === "POST"));

    // Different deployment supplying the same caller Idempotency-Key gets a different hashed key
    const csDep2 = await call(
      "POST",
      `/v1/compliance/deployments/${depId2}/stripe/checkout`,
      { Authorization: `Bearer ${ownerJwt}`, "Idempotency-Key": "shared-caller-key" },
      { planId: "growth-usdc", billingInterval: "month" }
    );
    assert.equal(csDep2.status, 200);
    const csDep2Call = stripeCalls[stripeCalls.length - 1];
    assert.notEqual(csDep2Call.idempotencyKey, csTab1Call.idempotencyKey, "Distinct deployments must not collide on Idempotency-Key");

    // Regression: invoice.paid after upgrade preserves enterprise-usdc & annual interval over stale metadata
    process.env.STRIPE_PRICE_ENTERPRISE_ANNUAL_ID = "price_ent_annual_test";
    const invAfterUpgradeBody = JSON.stringify({
      id: "evt_inv_after_upgrade",
      type: "invoice.paid",
      data: {
        object: {
          id: "in_after_upgrade_1",
          billing_reason: "subscription_cycle",
          customer: "cus_promo123",
          amount_paid: 610980,
          parent: {
            subscription_details: {
              subscription: "sub_promo123",
              metadata: { deploymentId: depId, planId: "growth-usdc", billingInterval: "month" },
            },
          },
          lines: {
            data: [
              {
                amount: 610980,
                price: { id: "price_ent_annual_test", recurring: { interval: "year" } },
                period: { start: nowSec + 370 * 86_400, end: nowSec + 735 * 86_400 },
              },
            ],
          },
        },
      },
    });
    assert.equal(
      (
        await call(
          "POST",
          "/v1/compliance/stripe/webhook",
          { "Stripe-Signature": signStripeWebhook(invAfterUpgradeBody, webhookSecret, nowSec) },
          invAfterUpgradeBody
        )
      ).status,
      200
    );
    assert.equal(promoSubs[0].planId, "enterprise-usdc", "invoice.paid must not downgrade upgraded subscription");
    assert.equal(promoSubs[0].billingInterval, "year");
    delete process.env.STRIPE_PRICE_ENTERPRISE_ANNUAL_ID;

    // Also verify fallback to existing subscription plan/interval when invoice line lacks price.id
    const invNoPriceBody = JSON.stringify({
      id: "evt_inv_no_price_after_upgrade",
      type: "invoice.paid",
      data: {
        object: {
          id: "in_after_upgrade_2",
          billing_reason: "subscription_cycle",
          customer: "cus_promo123",
          amount_paid: 610980,
          parent: {
            subscription_details: {
              subscription: "sub_promo123",
              metadata: { deploymentId: depId, planId: "growth-usdc", billingInterval: "month" },
            },
          },
          lines: {
            data: [{ period: { start: nowSec + 735 * 86_400, end: nowSec + 1100 * 86_400 } }],
          },
        },
      },
    });
    await call(
      "POST",
      "/v1/compliance/stripe/webhook",
      { "Stripe-Signature": signStripeWebhook(invNoPriceBody, webhookSecret, nowSec) },
      invNoPriceBody
    );
    assert.equal(promoSubs[0].planId, "enterprise-usdc", "invoice.paid without price.id must prefer existing planId over stale meta");
    assert.equal(promoSubs[0].billingInterval, "year");

    // Regression: partial refund keeps active; full refund & dispute pause subscription
    const partialRefundBody = JSON.stringify({
      id: "evt_charge_partial_refund",
      type: "charge.refunded",
      data: {
        object: {
          id: "ch_partial_1",
          invoice: "in_after_upgrade_2",
          customer: "cus_promo123",
          refunded: false,
          amount: 610980,
          amount_refunded: 5000,
        },
      },
    });
    await call(
      "POST",
      "/v1/compliance/stripe/webhook",
      { "Stripe-Signature": signStripeWebhook(partialRefundBody, webhookSecret, nowSec) },
      partialRefundBody
    );
    assert.equal(promoSubs[0].status, "active");
    assert.equal(promoSubs[0].stripeStatus, "partially_refunded");

    const fullRefundBody = JSON.stringify({
      id: "evt_charge_full_refund",
      type: "charge.refunded",
      data: {
        object: {
          id: "ch_full_1",
          invoice: "in_after_upgrade_2",
          customer: "cus_promo123",
          refunded: true,
          amount: 610980,
          amount_refunded: 610980,
        },
      },
    });
    await call(
      "POST",
      "/v1/compliance/stripe/webhook",
      { "Stripe-Signature": signStripeWebhook(fullRefundBody, webhookSecret, nowSec) },
      fullRefundBody
    );
    assert.equal(promoSubs[0].status, "paused");
    assert.equal(promoSubs[0].stripeStatus, "refunded");

    promoSubs[0].status = "active";
    promoSubs[0].stripeStatus = "active";
    const disputeBody = JSON.stringify({
      id: "evt_charge_dispute_1",
      type: "charge.dispute.created",
      data: {
        object: {
          id: "dp_test_1",
          customer: "cus_promo123",
          metadata: { deploymentId: depId },
        },
      },
    });
    await call(
      "POST",
      "/v1/compliance/stripe/webhook",
      { "Stripe-Signature": signStripeWebhook(disputeBody, webhookSecret, nowSec) },
      disputeBody
    );
    assert.equal(promoSubs[0].status, "paused");
    assert.equal(promoSubs[0].stripeStatus, "disputed");

    // Regression: out-of-order invoice.paid after customer.subscription.deleted must NOT resurrect canceled sub
    const delPromoBody = JSON.stringify({
      id: "evt_sub_promo_deleted",
      type: "customer.subscription.deleted",
      data: { object: { id: "sub_promo123", status: "canceled" } },
    });
    await call(
      "POST",
      "/v1/compliance/stripe/webhook",
      { "Stripe-Signature": signStripeWebhook(delPromoBody, webhookSecret, nowSec) },
      delPromoBody
    );
    assert.equal(promoSubs[0].status, "expired");
    assert.equal(promoSubs[0].stripeStatus, "canceled");

    const lateInvBody = JSON.stringify({
      id: "evt_late_inv_after_cancel",
      type: "invoice.paid",
      data: {
        object: {
          id: "in_late_after_cancel",
          billing_reason: "subscription_cycle",
          customer: "cus_promo123",
          amount_paid: 9900,
          parent: {
            subscription_details: {
              subscription: "sub_promo123",
              metadata: { deploymentId: depId, planId: "growth-usdc" },
            },
          },
          lines: {
            data: [{ period: { start: nowSec - 10, end: nowSec + 30 * 86_400 } }],
          },
        },
      },
    });
    await call(
      "POST",
      "/v1/compliance/stripe/webhook",
      { "Stripe-Signature": signStripeWebhook(lateInvBody, webhookSecret, nowSec) },
      lateInvBody
    );
    assert.equal(promoSubs[0].status, "expired", "Late invoice.paid must not resurrect canceled subscription");
    assert.equal(promoSubs[0].stripeStatus, "canceled");

    // Regression: Billing Portal prefers ag.stripeCustomerIds[depId] over older expired subscription customerId
    ag.stripeCustomerIds![depId] = "cus_currentProfile123";
    promoSubs[0].stripeCustomerId = "cus_staleExpired123";
    const portalPrefRes = await call(
      "POST",
      `/v1/compliance/deployments/${depId}/stripe/portal`,
      { Authorization: `Bearer ${ownerJwt}` }
    );
    assert.equal(portalPrefRes.status, 200);
    assert.equal(JSON.parse(portalPrefRes.body).customerId, "cus_currentProfile123");

    // 12. Regression: Order A — confirm checkout FIRST, then initial invoice.paid arrives -> deduped cleanly
    const ledgerCountBeforeA = ag.ledger.length;
    promoSubs[0].stripeStatus = "active";
    const csInitRes = await call(
      "POST",
      `/v1/compliance/deployments/${depId}/stripe/confirm`,
      { Authorization: `Bearer ${ownerJwt}` },
      { sessionId: "cs_test_promo_zero" }
    );
    assert.ok(csInitRes.status === 200 || csInitRes.status === 201);
    const invDupA = JSON.stringify({
      id: "evt_inv_dup_order_a",
      type: "invoice.paid",
      data: {
        object: {
          id: "in_order_a_dup",
          billing_reason: "subscription_create",
          customer: "cus_promo123",
          amount_paid: 0,
          parent: { subscription_details: { subscription: "sub_promo123", metadata: { deploymentId: depId, planId: "growth-usdc" } } },
          lines: { data: [{ period: { end: nowSec + 365 * 86_400 } }] },
        },
      },
    });
    await call(
      "POST",
      "/v1/compliance/stripe/webhook",
      { "Stripe-Signature": signStripeWebhook(invDupA, webhookSecret, nowSec) },
      invDupA
    );
    assert.equal(ag.ledger.length, ledgerCountBeforeA, "Initial invoice replay must not double-log ledger");
  } finally {
    if (prevKey === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = prevKey;
    if (prevWh === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
    else process.env.STRIPE_WEBHOOK_SECRET = prevWh;
    if (prevGrowthPrice === undefined) delete process.env.STRIPE_PRICE_GROWTH_ID;
    else process.env.STRIPE_PRICE_GROWTH_ID = prevGrowthPrice;
    if (prevEntPrice === undefined) delete process.env.STRIPE_PRICE_ENTERPRISE_ID;
    else process.env.STRIPE_PRICE_ENTERPRISE_ID = prevEntPrice;
    if (prevWebUrl === undefined) delete process.env.FTDP_WEB_URL;
    else process.env.FTDP_WEB_URL = prevWebUrl;
  }
});

test("Stripe billing security: CORS origin ignored for redirects, refunded sub not resurrected, sibling deployment protected", async () => {
  const { handleStripeWebhookEvent, resolveSafePortalBaseUrl } = await import("../agentic/stripeBilling");
  const prevCors = process.env.FTDP_CORS_ORIGIN;
  const prevRedirect = process.env.FTDP_STRIPE_REDIRECT_ORIGINS;
  const prevWeb = process.env.FTDP_WEB_URL;
  const prevWh = process.env.STRIPE_WEBHOOK_SECRET;
  const whSecret = "whsec_sec_regression_123456";
  process.env.FTDP_WEB_URL = "https://fairtradedata.org";
  process.env.FTDP_CORS_ORIGIN = "https://partner-not-redirect.example";
  delete process.env.FTDP_STRIPE_REDIRECT_ORIGINS;
  process.env.STRIPE_WEBHOOK_SECRET = whSecret;
  try {
    assert.equal(resolveSafePortalBaseUrl("https://partner-not-redirect.example"), "https://fairtradedata.org");
    process.env.FTDP_STRIPE_REDIRECT_ORIGINS = "https://billing.fairtradedata.org";
    assert.equal(resolveSafePortalBaseUrl("https://billing.fairtradedata.org"), "https://billing.fairtradedata.org");

    const store = new FtdpStore();
    const ag = ensureAgenticState(store);
    const nowSec = Math.floor(Date.now() / 1000);
    ag.complianceSubscriptions = {
      sub_a: {
        subscriptionId: "sub_a",
        deploymentId: "dep_a",
        planId: "growth-usdc",
        status: "active",
        paymentRail: "stripe",
        stripeCustomerId: "cus_shared",
        stripeSubscriptionId: "sub_stripe_a",
        stripeStatus: "active",
        actorId: "a",
        tenantId: "t",
        amountUsd: 99,
        receiptQuotaPerMonth: 100000,
        expiresAt: nowSec + 86_400 * 30,
        createdAt: nowSec,
      } as any,
      sub_b: {
        subscriptionId: "sub_b",
        deploymentId: "dep_b",
        planId: "growth-usdc",
        status: "active",
        paymentRail: "stripe",
        stripeCustomerId: "cus_shared",
        stripeSubscriptionId: "sub_stripe_b",
        stripeStatus: "active",
        actorId: "b",
        tenantId: "t",
        amountUsd: 99,
        receiptQuotaPerMonth: 100000,
        expiresAt: nowSec + 86_400 * 30,
        createdAt: nowSec,
      } as any,
    };

    const sendEvent = (bodyObj: Record<string, unknown>) => {
      const raw = JSON.stringify(bodyObj);
      return handleStripeWebhookEvent({
        store,
        rawBody: raw,
        headers: { "stripe-signature": signStripeWebhook(raw, whSecret, nowSec) },
        nowSec,
        signingSecret: "test-sign-secret",
      });
    };

    // Unscoped charge refund without invoice/subscription/deploymentId must NOT pause sibling subs
    sendEvent({ id: "evt_unscoped_ref", type: "charge.refunded", data: { object: { customer: "cus_shared", refunded: true } } });
    assert.equal(ag.complianceSubscriptions.sub_a.status, "active");
    assert.equal(ag.complianceSubscriptions.sub_b.status, "active");

    // Scoped refund pauses ONLY sub_a
    sendEvent({ id: "evt_scoped_ref", type: "charge.refunded", data: { object: { subscription: "sub_stripe_a", customer: "cus_shared", refunded: true } } });
    assert.equal(ag.complianceSubscriptions.sub_a.status, "paused");
    assert.equal(ag.complianceSubscriptions.sub_a.stripeStatus, "refunded");
    assert.equal(ag.complianceSubscriptions.sub_b.status, "active");

    // Stale active subscription.updated for same period must NOT resurrect refunded sub_a
    sendEvent({
      id: "evt_resurrect",
      type: "customer.subscription.updated",
      data: { object: { id: "sub_stripe_a", status: "active", current_period_end: nowSec + 86_400 * 15 } },
    });
    assert.equal(ag.complianceSubscriptions.sub_a.status, "paused");
    assert.equal(ag.complianceSubscriptions.sub_a.stripeStatus, "refunded");
  } finally {
    if (prevCors === undefined) delete process.env.FTDP_CORS_ORIGIN;
    else process.env.FTDP_CORS_ORIGIN = prevCors;
    if (prevRedirect === undefined) delete process.env.FTDP_STRIPE_REDIRECT_ORIGINS;
    else process.env.FTDP_STRIPE_REDIRECT_ORIGINS = prevRedirect;
    if (prevWeb === undefined) delete process.env.FTDP_WEB_URL;
    else process.env.FTDP_WEB_URL = prevWeb;
    if (prevWh === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
    else process.env.STRIPE_WEBHOOK_SECRET = prevWh;
  }
});
