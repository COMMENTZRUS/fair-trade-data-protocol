import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { createFtdpServer } from "../server";
import { FtdpStore } from "../store";
import { ensureAgenticState } from "../agentic/agenticStore";
import { signJwt } from "../auth";
import { PiiEnvelopeCrypto } from "../piiCrypto";

function contactHash(depId: string, email: string): string {
  return `0x${crypto
    .createHash("sha256")
    .update(`${depId}:contact:${email.trim().toLowerCase()}`, "utf8")
    .digest("hex")}`;
}

test("Compliance SaaS USDC x402 checkout, monthly receipt quota, renewal stacking & Resend relay", async () => {
  const prevResend = process.env.RESEND_API_KEY;
  const prevFrom = process.env.FTDP_BLIND_RELAY_FROM;
  const prevWebhook = process.env.FTDP_BLIND_EMAIL_WEBHOOK_URL;
  delete process.env.RESEND_API_KEY;
  delete process.env.FTDP_BLIND_RELAY_FROM;
  delete process.env.FTDP_BLIND_EMAIL_WEBHOOK_URL;

  const store = new FtdpStore();
  ensureAgenticState(store);
  const jwtSecret = "compliance-billing-jwt-secret-1234567890";
  const nowSec = Math.floor(Date.now() / 1000);
  const ownerPrivyId = "did:privy:compliance-saas-owner";
  const ownerJwt = signJwt(
    {
      sub: ownerPrivyId,
      privyUserId: ownerPrivyId,
      authProvider: "privy",
      wallet: "0x5555555555555555555555555555555555555555",
      iat: nowSec,
      exp: nowSec + 3600,
    },
    jwtSecret
  );

  const depId = "dep_saas_billing_1";
  store.state.deployments[depId] = {
    id: depId,
    organizationId: "org_saas_1",
    name: "saas-demo.example",
    adminAddress: "0x5555555555555555555555555555555555555555",
    ownerEmail: "owner@saas.example",
    ownerPrivyId,
    flags: [],
    createdAt: nowSec,
  } as any;

  const resendCalls: Array<{ url: string; body: unknown; auth: string }> = [];
  const srv = createFtdpServer({
    store,
    apiKey: "cmp-op-key",
    jwtSecret,
    piiCrypto: new PiiEnvelopeCrypto("compliance-billing-pii-key-32-bytes!"),
    nowSec: () => nowSec,
    x402PaymentVerifier: async ({ proof }) => ({
      verified: proof.txSignature.startsWith("ValidSolTx"),
      reason: "mocked verification",
    }),
    outboundFetchOpts: {
      lookupAll: async () => [{ address: "93.184.216.34", family: 4 as const }],
      fetchImpl: (async (url: string | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        resendCalls.push({
          url: String(url),
          body: init?.body ? JSON.parse(String(init.body)) : null,
          auth: headers.get("authorization") || "",
        });
        return new Response(JSON.stringify({ data: [{ id: "em_1" }] }), { status: 200 });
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
      body ? JSON.stringify(body) : "",
      "127.0.0.1"
    );
  };

  // 1. Public /v1/compliance/tiers exposes checkoutEnabled + 3 live plans
  const tiersRes = await call("GET", "/v1/compliance/tiers");
  assert.equal(tiersRes.status, 200);
  const tiersJson = JSON.parse(tiersRes.body);
  assert.equal(tiersJson.checkoutEnabled, true);
  assert.equal(tiersJson.paymentProtocol, "x402");
  assert.equal(tiersJson.plans.length, 3);
  assert.equal(tiersJson.relayProvider, "offerbox-only");

  // 2. Default plan is Pay-As-You-Go (free-community) with 50,000 one-time free records and 0 managed email relay sends
  const plan0Res = await call("GET", `/v1/compliance/deployments/${depId}/plan`, { Authorization: `Bearer ${ownerJwt}` });
  assert.equal(plan0Res.status, 200);
  const plan0 = JSON.parse(plan0Res.body);
  assert.equal(plan0.activePlan.id, "free-community");
  assert.equal(plan0.usage.receiptsLimit, 50_000);
  assert.equal(plan0.usage.receiptPeriod, "month");
  assert.equal(plan0.usage.blindEmailsLimit, 0);

  // 3. Enforce 50,000 one-time free allowance (HTTP 402 requiring $200 / $2,000 credit pack)
  const ag = ensureAgenticState(store);
  const monthKey = new Date(nowSec * 1000).toISOString().slice(0, 7);
  ag.complianceUsage = {
    [`${depId}:${monthKey}`]: { receiptsIssued: 50_000, blindEmailsSent: 0, updatedAt: nowSec },
  };
  const blockedOptIn = await call("POST", "/v1/compliance/opt-ins", { Authorization: `Bearer ${ownerJwt}` }, {
    deploymentId: depId,
    subjectHash: contactHash(depId, "blocked@example.com"),
    email: "blocked@example.com",
    purposes: ["marketing_email"],
    jurisdiction: "GDPR",
  });
  assert.equal(blockedOptIn.status, 402);
  assert.match(blockedOptIn.body, /One-time free allowance reached/);

  // 4. Request real x402 Solana USDC invoice for Growth ($99 USDC / 30d)
  const invRes = await call(
    "POST",
    `/v1/compliance/deployments/${depId}/subscribe`,
    { Authorization: `Bearer ${ownerJwt}` },
    { planId: "growth-usdc" }
  );
  assert.equal(invRes.status, 402);
  const inv = JSON.parse(invRes.body);
  assert.equal(inv.paymentRequirements.amountUsdc, 99);
  assert.equal(inv.paymentRequirements.amountBaseUnits, "99000000");
  assert.match(inv.paymentRequirements.memo, /^ftdp:cplan:/);
  assert.ok(invRes.headers["X-Payment-Requirements"] || invRes.headers["x-payment-requirements"]);

  // 5. Reject bad payment proof & activate on valid finalized txSignature
  const badPay = await call(
    "POST",
    `/v1/compliance/deployments/${depId}/subscribe`,
    { Authorization: `Bearer ${ownerJwt}` },
    {
      planId: "growth-usdc",
      paymentProof: {
        nonce: inv.paymentRequirements.nonce,
        txSignature: "BadSolTx11111111111111111111111111111111111111111111111111111111",
      },
    }
  );
  assert.equal(badPay.status, 402);

  const tx1 = "ValidSolTx11111111111111111111111111111111111111111111111111111111";
  const okPay = await call(
    "POST",
    `/v1/compliance/deployments/${depId}/subscribe`,
    { Authorization: `Bearer ${ownerJwt}` },
    { planId: "growth-usdc", paymentProof: { nonce: inv.paymentRequirements.nonce, txSignature: tx1 } }
  );
  assert.equal(okPay.status, 201);
  const okData = JSON.parse(okPay.body);
  assert.equal(okData.activated, true);
  assert.equal(okData.planStatus.activePlan.id, "growth-usdc");
  assert.equal(okData.planStatus.usage.receiptsLimit, 100_000);
  assert.equal(okData.planStatus.usage.blindEmailsLimit, 5_000);

  // Replay rejected with 409
  const replay = await call(
    "POST",
    `/v1/compliance/deployments/${depId}/subscribe`,
    { Authorization: `Bearer ${ownerJwt}` },
    { planId: "growth-usdc", paymentProof: { nonce: inv.paymentRequirements.nonce, txSignature: tx1 } }
  );
  assert.equal(replay.status, 409);

  // 6. Opt-in now succeeds immediately under Growth's 500k quota!
  const optRes = await call("POST", "/v1/compliance/opt-ins", { Authorization: `Bearer ${ownerJwt}` }, {
    deploymentId: depId,
    subjectHash: contactHash(depId, "alice@saas.example"),
    contactPayload: { email: "alice@saas.example" },
    purposes: ["marketing_email"],
    jurisdiction: "GDPR",
  });
  assert.equal(optRes.status, 201);

  // 7. Renewal stacks +30 days cleanly
  const inv2 = JSON.parse(
    (
      await call(
        "POST",
        `/v1/compliance/deployments/${depId}/subscribe`,
        { Authorization: `Bearer ${ownerJwt}` },
        { planId: "growth-usdc" }
      )
    ).body
  );
  const renewRes = await call(
    "POST",
    `/v1/compliance/deployments/${depId}/subscribe`,
    { Authorization: `Bearer ${ownerJwt}` },
    {
      planId: "growth-usdc",
      paymentProof: {
        nonce: inv2.paymentRequirements.nonce,
        txSignature: "ValidSolTx22222222222222222222222222222222222222222222222222222222",
      },
    }
  );
  assert.equal(renewRes.status, 201);
  const renewed = JSON.parse(renewRes.body);
  assert.ok(renewed.subscription.expiresAt >= okData.subscription.expiresAt + 30 * 86_400 - 5);

  // 8. Managed Resend Blind Email Relay dispatches zero-exposure emails & meters quota
  try {
    process.env.RESEND_API_KEY = "re_test_key_123";
    process.env.FTDP_BLIND_RELAY_FROM = "relay@fairtradedata.org";
    const sendRes = await call("POST", "/v1/compliance/blind-campaigns", { Authorization: `Bearer ${ownerJwt}` }, {
      deploymentId: depId,
      purpose: "marketing_email",
      kind: "blind_email",
      sponsorName: "FairTrade Demo",
      subject: "Zero-PII Launch",
      bodyText: "Sent without exposing your email address.",
    });
    assert.equal(sendRes.status, 201);
    assert.ok(!sendRes.body.includes("alice@saas.example"));
    const sendData = JSON.parse(sendRes.body);
    assert.equal(sendData.campaign.relayProvider, "resend");
    assert.equal(sendData.campaign.deliveredViaRelay, 1);
    assert.equal(sendData.campaign.emailsExposedToSender, 0);
    assert.equal(resendCalls.length, 1);
    assert.equal(resendCalls[0].url, "https://api.resend.com/emails/batch");
    assert.equal(resendCalls[0].auth, "Bearer re_test_key_123");

    const updatedPlan = JSON.parse(
      (await call("GET", `/v1/compliance/deployments/${depId}/plan`, { Authorization: `Bearer ${ownerJwt}` })).body
    );
    assert.equal(updatedPlan.usage.blindEmailsSent, 1);

    // 9. Regression: Webhook blind relay provider enforces quota & HMAC-signs payload when secret is set
    delete process.env.RESEND_API_KEY;
    delete process.env.FTDP_BLIND_RELAY_FROM;
    process.env.FTDP_BLIND_EMAIL_WEBHOOK_URL = "https://relay.example.org/hook";
    const prevWebhookSecret = process.env.FTDP_BLIND_EMAIL_WEBHOOK_SECRET;
    process.env.FTDP_BLIND_EMAIL_WEBHOOK_SECRET = "relay_hmac_test_secret_123";
    const freeDepId = "dep_saas_free_quota_check";
    store.state.deployments[freeDepId] = {
      id: freeDepId,
      organizationId: "org_free",
      name: "free-site.example",
      adminAddress: "0x5555555555555555555555555555555555555555",
      ownerPrivyId,
      flags: [],
      createdAt: nowSec,
    } as any;
    await call("POST", "/v1/compliance/opt-ins", { Authorization: `Bearer ${ownerJwt}` }, {
      deploymentId: freeDepId,
      subjectHash: contactHash(freeDepId, "freeuser@saas.example"),
      contactPayload: { email: "freeuser@saas.example" },
      purposes: ["marketing_email"],
      jurisdiction: "GDPR",
    });
    try {
      // Free tier has 0 email relay quota -> webhook provider MUST return 402
      const freeRelayRes = await call("POST", "/v1/compliance/blind-campaigns", { Authorization: `Bearer ${ownerJwt}` }, {
        deploymentId: freeDepId,
        purpose: "marketing_email",
        kind: "blind_email",
        sponsorName: "Free Co",
        subject: "Should Be Quota Blocked",
        bodyText: "Should not dispatch on free tier.",
      });
      assert.equal(freeRelayRes.status, 402);

      // Disallowed blind_email purpose rejected (400)
      const badPurposeRes = await call("POST", "/v1/compliance/blind-campaigns", { Authorization: `Bearer ${ownerJwt}` }, {
        deploymentId: depId,
        purpose: "analytics",
        kind: "blind_email",
        sponsorName: "Growth Co",
        subject: "Wrong Purpose",
        bodyText: "Analytics purpose cannot send blind_email.",
      });
      assert.equal(badPurposeRes.status, 400);

      // Paid Growth deployment sends via webhook relay with HMAC signature & increments quota
      const webhookCapture: Array<{ sig: string; ts: string; rawBody: string }> = [];
      const paidRelaySrv = createFtdpServer({
        store,
        apiKey: "cmp-op-key",
        jwtSecret,
        piiCrypto: new PiiEnvelopeCrypto("compliance-billing-pii-key-32-bytes!"),
        nowSec: () => nowSec,
        outboundFetchOpts: {
          lookupAll: async () => [{ address: "93.184.216.34", family: 4 as const }],
          fetchImpl: (async (_url: string | URL, init?: RequestInit) => {
            const h = new Headers(init?.headers);
            webhookCapture.push({
              sig: h.get("x-ftdp-signature") || "",
              ts: h.get("x-ftdp-timestamp") || "",
              rawBody: String(init?.body || ""),
            });
            return new Response(JSON.stringify({ ok: true }), { status: 200 });
          }) as typeof fetch,
        },
      });
      const paidRelayRes = await paidRelaySrv.handleRequest(
        "POST",
        "/v1/compliance/blind-campaigns",
        { host: "api.fairtradedata.org", "content-type": "application/json", authorization: `Bearer ${ownerJwt}` },
        JSON.stringify({
          deploymentId: depId,
          purpose: "marketing_email",
          kind: "blind_email",
          sponsorName: "FairTrade Demo",
          subject: "Signed Webhook Relay",
          bodyText: "Delivered with HMAC signature.",
        }),
        "127.0.0.1"
      );
      assert.equal(paidRelayRes.status, 201);
      assert.equal(webhookCapture.length, 1);
      const expectedSig =
        "sha256=" +
        crypto
          .createHmac("sha256", "relay_hmac_test_secret_123")
          .update(`${webhookCapture[0].ts}.${webhookCapture[0].rawBody}`, "utf8")
          .digest("hex");
      assert.equal(webhookCapture[0].sig, expectedSig);
      const planAfterHook = JSON.parse(
        (await call("GET", `/v1/compliance/deployments/${depId}/plan`, { Authorization: `Bearer ${ownerJwt}` })).body
      );
      assert.equal(planAfterHook.usage.blindEmailsSent, 2);
    } finally {
      if (prevWebhookSecret === undefined) delete process.env.FTDP_BLIND_EMAIL_WEBHOOK_SECRET;
      else process.env.FTDP_BLIND_EMAIL_WEBHOOK_SECRET = prevWebhookSecret;
    }
  } finally {
    if (prevResend === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = prevResend;
    if (prevFrom === undefined) delete process.env.FTDP_BLIND_RELAY_FROM;
    else process.env.FTDP_BLIND_RELAY_FROM = prevFrom;
    if (prevWebhook === undefined) delete process.env.FTDP_BLIND_EMAIL_WEBHOOK_URL;
    else process.env.FTDP_BLIND_EMAIL_WEBHOOK_URL = prevWebhook;
  }
});
