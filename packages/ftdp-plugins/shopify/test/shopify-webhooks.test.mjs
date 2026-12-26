import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import {
  createShopifyComplianceServer,
  detectJurisdictionFromRequest,
  handleCustomerConsentSync,
  handleCustomerRedact,
  hashEmail,
  hashPhone,
  verifyShopifyAppProxySignature,
  verifyShopifyWebhookHmac,
} from "../app/server.mjs";

const SECRET = "shpss_test_secret_1234567890";
const DEP_ID = "dep_shop_test";

test("Shopify HMAC & App Proxy verification, consent sync, and zero-PII GDPR redact", async () => {
  const calls = [];
  const config = {
    shopifyApiSecret: SECRET,
    endpoint: "https://ftdp.example",
    deploymentId: DEP_ID,
    writeToken: "wt_test",
    fetchImpl: async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      if (url.endsWith("/opt-ins")) {
        return new Response(JSON.stringify({ saved: true, consent: { consentProofHash: "0x" + "aa".repeat(32) } }), { status: 201 });
      }
      return new Response(JSON.stringify({ revocationRecorded: true, revocationProofHash: "0x" + "bb".repeat(32) }), { status: 200 });
    },
  };

  // 1. Webhook HMAC check
  const sample = Buffer.from(JSON.stringify({ email: "buyer@shop.example" }));
  const validHmac = crypto.createHmac("sha256", SECRET).update(sample).digest("base64");
  assert.equal(verifyShopifyWebhookHmac(sample, validHmac, SECRET), true);
  assert.equal(verifyShopifyWebhookHmac(sample, "bad-hmac", SECRET), false);

  // 2. App Proxy signature check
  const baseQuery = "logged_in_customer_id=&path_prefix=%2Fapps%2Fftdp-compliance&shop=demo.myshopify.com&timestamp=1750000000";
  const sortedForSig = Array.from(new URLSearchParams(baseQuery).entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join("");
  const proxySig = crypto.createHmac("sha256", SECRET).update(sortedForSig).digest("hex");
  assert.equal(verifyShopifyAppProxySignature(`${baseQuery}&signature=${proxySig}`, SECRET), true);
  assert.equal(verifyShopifyAppProxySignature(`${baseQuery}&signature=deadbeef`, SECRET), false);

  // 3. customers/update: subscribed email + subscribed SMS
  const syncIn = await handleCustomerConsentSync(
    {
      email: "Buyer@Shop.Example",
      first_name: "Maya",
      phone: "(415) 555-0144",
      email_marketing_consent: { state: "subscribed" },
      sms_marketing_consent: { state: "subscribed" },
    },
    config
  );
  assert.equal(syncIn.length, 2);
  assert.equal(syncIn[0].subjectHash, hashEmail(DEP_ID, "buyer@shop.example"));
  assert.equal(syncIn[1].subjectHash, hashPhone(DEP_ID, "+14155550144"));

  // 4. customers/redact: zero raw emails/phones transmitted to FTDP
  const before = calls.length;
  const redactOut = await handleCustomerRedact(
    { customer: { email: "Buyer@Shop.Example", phone: "+14155550144" } },
    config
  );
  assert.equal(redactOut.length, 2);
  const sentRedact = JSON.stringify(calls.slice(before));
  assert.ok(!sentRedact.includes("buyer@shop.example"));
  assert.ok(!sentRedact.includes("4155550144"));

  // 5. Server rejects forged HMAC with 401
  const srv = createShopifyComplianceServer(config);
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  try {
    const port = srv.address().port;
    const forged = await fetch(`http://127.0.0.1:${port}/webhooks/shopify`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Shopify-Hmac-Sha256": "invalid" },
      body: JSON.stringify({}),
    });
    assert.equal(forged.status, 401);

    const health = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(health.status, 200);

    // 6. Edge region auto-tagging unit assertions (CDN headers, customer address, accept-language)
    assert.equal(detectJurisdictionFromRequest({ headers: { "cf-ipcountry": "DE" }, channel: "email" }).jurisdiction, "GDPR");
    assert.equal(
      detectJurisdictionFromRequest({ headers: { "x-vercel-ip-country": "US", "x-vercel-ip-country-region": "CA" }, channel: "email" }).jurisdiction,
      "CCPA"
    );
    assert.equal(detectJurisdictionFromRequest({ headers: { "cf-ipcountry": "US" }, channel: "sms" }).jurisdiction, "TCPA");
    assert.equal(
      detectJurisdictionFromRequest({ customer: { default_address: { country_code: "US", province_code: "CA" } }, channel: "email" }).jurisdiction,
      "CCPA"
    );
    assert.equal(detectJurisdictionFromRequest({ headers: { "accept-language": "fr-FR,fr;q=0.9" }, channel: "email" }).jurisdiction, "GDPR");

    // 7. Manifest includes EU_AI_ACT, GLOBAL & legalText endpoint; /proxy/legal-text & /proxy/opt-in auto-tag region
    const manRes = await fetch(`http://127.0.0.1:${port}/proxy/manifest?shop=demo.myshopify.com`);
    assert.equal(manRes.status, 200);
    const manJson = await manRes.json();
    assert.equal(manJson.schema, "ftdp-consent-manifest.v1");
    assert.ok(manJson.jurisdictions.includes("EU_AI_ACT"));
    assert.ok(manJson.endpoints.legalText.endsWith("/v1/compliance/legal-text"));

    const ltRes = await fetch(`http://127.0.0.1:${port}/proxy/legal-text?channel=email`, {
      headers: { "x-vercel-ip-country": "US", "x-vercel-ip-country-region": "CA" },
    });
    assert.equal(ltRes.status, 200);
    assert.equal(ltRes.headers.get("x-ftdp-detected-region"), "CCPA");
    const ltJson = await ltRes.json();
    assert.equal(ltJson.detected.jurisdiction, "CCPA");

    const beforeProxy = calls.length;
    const proxyOptIn = await fetch(`http://127.0.0.1:${port}/proxy/opt-in?${baseQuery}&signature=${proxySig}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "cf-ipcountry": "DE" },
      body: JSON.stringify({ email: "anna@berlin.example" }),
    });
    assert.equal(proxyOptIn.status, 201);
    assert.equal(proxyOptIn.headers.get("x-ftdp-detected-region"), "GDPR");
    assert.equal(calls[beforeProxy].body.jurisdiction, "GDPR");
    assert.equal(calls[beforeProxy].body.snippetVersion, "1.7.0");
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});
