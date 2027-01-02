import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createFtdpServer } from "../server";
import { FtdpStore } from "../store";
import { ensureAgenticState } from "../agentic/agenticStore";
import { signJwt } from "../auth";
import { buildLegacySubscriptionPlansForUnion } from "../agentic/marketplace";
import { FiatRevenueLedgerEntry } from "../agentic/stripeUnionBilling";

const UNION_ID = "ftdp-panorama-behavioral-ad-union";

function signStripe(rawBody: string, secret: string, ts: number): string {
  const sig = crypto.createHmac("sha256", secret).update(`${ts}.${rawBody}`, "utf8").digest("hex");
  return `t=${ts},v1=${sig}`;
}

test("Stripe union billing fails closed with 503 when unconfigured", async () => {
  const prevKey = process.env.STRIPE_SECRET_KEY;
  const prevWh = process.env.STRIPE_WEBHOOK_SECRET;
  delete process.env.STRIPE_SECRET_KEY;
  delete process.env.STRIPE_WEBHOOK_SECRET;
  try {
    const store = new FtdpStore();
    const srv = createFtdpServer({ store });

    const statusRes = await srv.handleRequest("GET", "/v1/billing/stripe/status", {}, "", "127.0.0.1");
    assert.equal(statusRes.status, 200);
    const statusJson = JSON.parse(statusRes.body) as {
      stripeEnabled: boolean;
      stripeWebhookConfigured: boolean;
      paymentRails: string[];
      plans: Array<{ tier: string }>;
    };
    assert.equal(statusJson.stripeEnabled, false);
    assert.equal(statusJson.stripeWebhookConfigured, false);
    assert.deepEqual(statusJson.paymentRails, ["x402-usdc"]);
    assert.equal(statusJson.plans.length, 1);
    assert.equal(statusJson.plans[0].tier, "enterprise-invoice");

    const checkoutRes = await srv.handleRequest(
      "POST",
      "/v1/billing/stripe/checkout",
      { "content-type": "application/json" },
      JSON.stringify({ unionId: UNION_ID, tier: "30d", customerEmail: "buyer@example.com" }),
      "127.0.0.1"
    );
    assert.equal(checkoutRes.status, 503);
    const checkoutErr = JSON.parse(checkoutRes.body) as { error: string; message: string };
    assert.equal(checkoutErr.error, "stripe_not_configured");
    assert.ok(checkoutErr.message.length > 0);

    const webhookRes = await srv.handleRequest(
      "POST",
      "/v1/billing/stripe/webhook",
      { "content-type": "application/json" },
      JSON.stringify({ id: "evt_1" }),
      "127.0.0.1"
    );
    assert.equal(webhookRes.status, 503);
  } finally {
    if (prevKey === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = prevKey;
    if (prevWh === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
    else process.env.STRIPE_WEBHOOK_SECRET = prevWh;
  }
});

test("Stripe union billing: checkout validation, HMAC verification, idempotency, pass provisioning & fiat ledger split", async () => {
  const prevKey = process.env.STRIPE_SECRET_KEY;
  const prevWh = process.env.STRIPE_WEBHOOK_SECRET;
  const prevWeb = process.env.FTDP_WEB_URL;
  const webhookSecret = "whsec_union_billing_test_secret_999";
  process.env.STRIPE_SECRET_KEY = "sk_test_mock_union_key";
  process.env.STRIPE_WEBHOOK_SECRET = webhookSecret;
  process.env.FTDP_WEB_URL = "https://fairtradedata.org";

  try {
    const store = new FtdpStore();
    const ag = ensureAgenticState(store);
    const nowSec = 1_760_000_000;
    const jwtSecret = "union-stripe-jwt-secret-1234567890";
    const buyerPrivyId = "did:privy:union-buyer-1";
    const buyerJwt = signJwt(
      { sub: buyerPrivyId, privyUserId: buyerPrivyId, authProvider: "privy", iat: nowSec, exp: nowSec + 3600 },
      jwtSecret
    );
    const expected30d = buildLegacySubscriptionPlansForUnion(ag.unionCatalog[UNION_ID]).find((p) => p.tier === "30d")!;
    const expectedAnnual = buildLegacySubscriptionPlansForUnion(ag.unionCatalog[UNION_ID]).find((p) => p.tier === "annual")!;

    let lastStripeBody = "";
    const srv = createFtdpServer({
      store,
      apiKey: "union-op-key",
      jwtSecret,
      nowSec: () => nowSec,
      outboundFetchOpts: {
        fetchImpl: (async (url: string | URL, init?: RequestInit) => {
          assert.equal(String(url), "https://api.stripe.com/v1/checkout/sessions");
          lastStripeBody = String(init?.body || "");
          return new Response(
            JSON.stringify({
              id: "cs_test_union_001",
              url: "https://checkout.stripe.com/c/pay/cs_test_union_001",
            }),
            { status: 200 }
          );
        }) as typeof fetch,
      },
    });

    // Reject invalid plan / URL / email / missing buyer identity
    const badPlan = await srv.handleRequest(
      "POST",
      "/v1/billing/stripe/checkout",
      { "content-type": "application/json" },
      JSON.stringify({ unionId: UNION_ID, tier: "lifetime", customerEmail: "buyer@example.com" }),
      "127.0.0.1"
    );
    assert.equal(badPlan.status, 400);

    // Retired fixed passes return 410 Gone on checkout
    const retiredPlan = await srv.handleRequest(
      "POST",
      "/v1/billing/stripe/checkout",
      { "content-type": "application/json", authorization: `Bearer ${buyerJwt}` },
      JSON.stringify({ unionId: UNION_ID, tier: "30d", customerEmail: "buyer@example.com" }),
      "127.0.0.1"
    );
    assert.equal(retiredPlan.status, 410);
    assert.equal(JSON.parse(retiredPlan.body).error, "fixed_passes_retired");

    const badUrl = await srv.handleRequest(
      "POST",
      "/v1/billing/stripe/checkout",
      { "content-type": "application/json", authorization: `Bearer ${buyerJwt}` },
      JSON.stringify({ unionId: UNION_ID, tier: "enterprise-invoice", customerEmail: "buyer@example.com", successUrl: "https://evil.example/steal" }),
      "127.0.0.1"
    );
    assert.equal(badUrl.status, 400);
    assert.equal(JSON.parse(badUrl.body).error, "invalid_redirect_url");

    const badEmail = await srv.handleRequest(
      "POST",
      "/v1/billing/stripe/checkout",
      { "content-type": "application/json" },
      JSON.stringify({ unionId: UNION_ID, tier: "enterprise-invoice", customerEmail: "not-an-email" }),
      "127.0.0.1"
    );
    assert.equal(badEmail.status, 400);

    const noIdentity = await srv.handleRequest(
      "POST",
      "/v1/billing/stripe/checkout",
      { "content-type": "application/json" },
      JSON.stringify({ unionId: UNION_ID, tier: "enterprise-invoice" }),
      "127.0.0.1"
    );
    assert.equal(noIdentity.status, 400);

    const invoiceNoEmail = await srv.handleRequest(
      "POST",
      "/v1/billing/stripe/checkout",
      { "content-type": "application/json", authorization: `Bearer ${buyerJwt}` },
      JSON.stringify({ unionId: UNION_ID, tier: "enterprise-invoice" }),
      "127.0.0.1"
    );
    assert.equal(invoiceNoEmail.status, 400);

    // Valid checkout creation (enterprise-invoice)
    const okCheckout = await srv.handleRequest(
      "POST",
      "/v1/billing/stripe/checkout",
      { "content-type": "application/json", authorization: `Bearer ${buyerJwt}` },
      JSON.stringify({
        unionId: UNION_ID,
        tier: "enterprise-invoice",
        customerEmail: "buyer@example.com",
        successUrl: "https://fairtradedata.org/#unions?ok=1",
        cancelUrl: "https://fairtradedata.org/#unions?cancel=1",
      }),
      "127.0.0.1"
    );
    assert.equal(okCheckout.status, 200);
    const checkoutJson = JSON.parse(okCheckout.body) as {
      checkoutUrl: string;
      sessionId: string;
      tier: string;
      unionId: string;
      amountUsd: number;
      mode: string;
    };
    assert.equal(checkoutJson.checkoutUrl, "https://checkout.stripe.com/c/pay/cs_test_union_001");
    assert.equal(checkoutJson.sessionId, "cs_test_union_001");
    assert.equal(checkoutJson.tier, "enterprise-invoice");
    assert.equal(checkoutJson.unionId, UNION_ID);
    assert.equal(checkoutJson.amountUsd, expectedAnnual.priceUsdc);
    assert.equal(checkoutJson.mode, "enterprise-invoice");
    assert.equal(
      new URLSearchParams(lastStripeBody).get("line_items[0][price_data][unit_amount]"),
      String(expectedAnnual.priceUsdc * 100)
    );

    // Webhook rejects bad HMAC & stale timestamp
    const eventPayload = JSON.stringify({
      id: "evt_union_paid_1",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_test_union_001",
          payment_intent: "pi_union_001",
          payment_status: "paid",
          amount_total: expected30d.priceUsdc * 100,
          metadata: {
            product: "ftdp_data_union_pass",
            unionId: UNION_ID,
            tier: "30d",
            buyerActorId: buyerPrivyId,
            tenantId: buyerPrivyId,
          },
        },
      },
    });
    const badHmac = await srv.handleRequest(
      "POST",
      "/v1/billing/stripe/webhook",
      { "content-type": "application/json", "stripe-signature": `t=${nowSec},v1=${"0".repeat(64)}` },
      eventPayload,
      "127.0.0.1"
    );
    assert.equal(badHmac.status, 400);

    const staleSig = await srv.handleRequest(
      "POST",
      "/v1/billing/stripe/webhook",
      { "content-type": "application/json", "stripe-signature": signStripe(eventPayload, webhookSecret, nowSec - 600) },
      eventPayload,
      "127.0.0.1"
    );
    assert.equal(staleSig.status, 400);

    // Valid webhook provisions pass + separate fiat revenue ledger
    const whOk = await srv.handleRequest(
      "POST",
      "/v1/billing/stripe/webhook",
      { "content-type": "application/json", "stripe-signature": signStripe(eventPayload, webhookSecret, nowSec) },
      eventPayload,
      "127.0.0.1"
    );
    assert.equal(whOk.status, 200);
    const whBody = JSON.parse(whOk.body) as { provisioned: boolean; passId: string };
    assert.equal(whBody.provisioned, true);
    assert.ok(whBody.passId);

    // Replay same event.id -> idempotent duplicate
    const whReplay = await srv.handleRequest(
      "POST",
      "/v1/billing/stripe/webhook",
      { "content-type": "application/json", "stripe-signature": signStripe(eventPayload, webhookSecret, nowSec) },
      eventPayload,
      "127.0.0.1"
    );
    assert.equal(whReplay.status, 200);
    assert.equal(JSON.parse(whReplay.body).duplicate, true);

    // Separate event.id with SAME sessionId -> still deduplicated
    const dupSessionPayload = JSON.stringify({
      ...JSON.parse(eventPayload),
      id: "evt_union_paid_2",
    });
    const whDupSess = await srv.handleRequest(
      "POST",
      "/v1/billing/stripe/webhook",
      { "content-type": "application/json", "stripe-signature": signStripe(dupSessionPayload, webhookSecret, nowSec) },
      dupSessionPayload,
      "127.0.0.1"
    );
    assert.equal(whDupSess.status, 200);
    assert.equal(JSON.parse(whDupSess.body).duplicate, true);

    // Check fiat ledger separation & exact 95% / 5% split
    const fiatLedger = (ag as unknown as { fiatRevenueLedger: FiatRevenueLedgerEntry[] }).fiatRevenueLedger;
    assert.equal(fiatLedger.length, 1);
    assert.equal(fiatLedger[0].grossAmountUsd, expected30d.priceUsdc);
    assert.deepEqual(fiatLedger[0].splitBps, { publishers: 9500, protocol: 500 });
    assert.equal(
      Number((fiatLedger[0].publishersShareUsd + fiatLedger[0].protocolShareUsd).toFixed(6)),
      expected30d.priceUsdc
    );
    assert.equal(fiatLedger[0].settlementStatus, "pending_batch_usdc");
    assert.equal(ag.unionCatalog[UNION_ID].stats.totalUsdc, 0, "Fiat USD must stay separate from on-chain USDC stats");

    // Signed-in buyer immediately has export access parity with x402 passes!
    const expRes = await srv.handleRequest(
      "GET",
      `/v1/exports/unions/${UNION_ID}/data.ndjson`,
      { authorization: `Bearer ${buyerJwt}` },
      "",
      "127.0.0.1"
    );
    assert.equal(expRes.status, 200);

    // Refund revokes pass & marks fiat entry refunded
    const refundPayload = JSON.stringify({
      id: "evt_union_refund_1",
      type: "charge.refunded",
      data: { object: { payment_intent: "pi_union_001" } },
    });
    const refundRes = await srv.handleRequest(
      "POST",
      "/v1/billing/stripe/webhook",
      { "content-type": "application/json", "stripe-signature": signStripe(refundPayload, webhookSecret, nowSec) },
      refundPayload,
      "127.0.0.1"
    );
    assert.equal(refundRes.status, 200);
    assert.equal(fiatLedger[0].settlementStatus, "refunded");
    assert.equal(ag.subscriptionPasses?.[whBody.passId]?.status, "revoked");
  } finally {
    if (prevKey === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = prevKey;
    if (prevWh === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
    else process.env.STRIPE_WEBHOOK_SECRET = prevWh;
    if (prevWeb === undefined) delete process.env.FTDP_WEB_URL;
    else process.env.FTDP_WEB_URL = prevWeb;
  }
});
