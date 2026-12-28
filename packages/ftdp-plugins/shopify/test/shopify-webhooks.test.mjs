import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import {
  createRevokeConfirmationToken,
  createShopifyComplianceServer,
  detectJurisdictionFromRequest,
  handleCustomerConsentSync,
  handleCustomerRedact,
  hashEmail,
  hashPhone,
  validateFtdpEndpoint,
  validateShopDomain,
  verifyShopifyAppProxySignature,
  verifyShopifyWebhookHmac,
} from "../app/server.mjs";

const SECRET = "shpss_test_secret_1234567890";
const DEP_ID = "dep_shop_test";

function signAppProxy(rawQuery, secret = SECRET) {
  const params = new URLSearchParams(rawQuery);
  const grouped = new Map();
  for (const [k, v] of params.entries()) {
    if (k === "signature") continue;
    const arr = grouped.get(k) || [];
    arr.push(v);
    grouped.set(k, arr);
  }
  const sorted = Array.from(grouped.keys())
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((k) => `${k}=${grouped.get(k).join(",")}`)
    .join("");
  return crypto.createHmac("sha256", secret).update(sorted).digest("hex");
}

test("Shopify HMAC & App Proxy verification, consent sync, and zero-PII GDPR redact", async () => {
  const calls = [];
  const requestedRevokes = [];
  const nowSec = Math.floor(Date.now() / 1000);
  const config = {
    shopifyApiSecret: SECRET,
    endpoint: "https://ftdp.example",
    deploymentId: DEP_ID,
    writeToken: "wt_test",
    nowSec,
    onRevokeConfirmationRequested: async (info) => {
      requestedRevokes.push(info);
    },
    fetchImpl: async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      if (url.endsWith("/opt-ins")) {
        return new Response(JSON.stringify({ saved: true, consent: { consentProofHash: "0x" + "aa".repeat(32) } }), { status: 201 });
      }
      if (url.endsWith("/signals")) {
        return new Response(JSON.stringify({ accepted: true }), { status: 202 });
      }
      return new Response(JSON.stringify({ revocationRecorded: true, revocationProofHash: "0x" + "bb".repeat(32) }), { status: 200 });
    },
  };

  // 1. Webhook HMAC check
  const sample = Buffer.from(JSON.stringify({ email: "buyer@shop.example" }));
  const validHmac = crypto.createHmac("sha256", SECRET).update(sample).digest("base64");
  assert.equal(verifyShopifyWebhookHmac(sample, validHmac, SECRET), true);
  assert.equal(verifyShopifyWebhookHmac(sample, "bad-hmac", SECRET), false);

  // 2. App Proxy signature check (fresh timestamp, duplicate keys comma-joined, stale rejected)
  const baseQuery = `logged_in_customer_id=&path_prefix=%2Fapps%2Fftdp-compliance&shop=demo.myshopify.com&timestamp=${nowSec}`;
  const proxySig = signAppProxy(baseQuery);
  assert.equal(verifyShopifyAppProxySignature(`${baseQuery}&signature=${proxySig}`, SECRET, { nowSec }), true);
  assert.equal(verifyShopifyAppProxySignature(`${baseQuery}&signature=deadbeef`, SECRET, { nowSec }), false);
  const staleQuery = `shop=demo.myshopify.com&timestamp=${nowSec - 600}`;
  assert.equal(verifyShopifyAppProxySignature(`${staleQuery}&signature=${signAppProxy(staleQuery)}`, SECRET, { nowSec }), false);
  const dupQuery = `shop=demo.myshopify.com&tag=alpha&tag=beta&timestamp=${nowSec}`;
  assert.equal(verifyShopifyAppProxySignature(`${dupQuery}&signature=${signAppProxy(dupQuery)}`, SECRET, { nowSec }), true);

  // 3. customers/update: subscribed email + subscribed SMS (phone inside contactPayload)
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
  assert.equal(calls[1].body.contactPayload?.phone, "+14155550144");
  assert.equal(calls[1].body.phone, undefined);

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

    // 7. Manifest validates ?shop= domain and includes EU_AI_ACT, GLOBAL & legalText endpoint
    const manRes = await fetch(`http://127.0.0.1:${port}/proxy/manifest?shop=demo.myshopify.com`);
    assert.equal(manRes.status, 200);
    const manJson = await manRes.json();
    assert.equal(manJson.schema, "ftdp-consent-manifest.v1");
    assert.equal(manJson.domain, "demo.myshopify.com");
    assert.ok(manJson.jurisdictions.includes("EU_AI_ACT"));
    assert.ok(manJson.endpoints.legalText.endsWith("/v1/compliance/legal-text"));

    const badManRes = await fetch(`http://127.0.0.1:${port}/proxy/manifest?shop=evil.example`);
    const badManJson = await badManRes.json();
    assert.equal(badManJson.domain, "store.myshopify.com");

    const ltRes = await fetch(`http://127.0.0.1:${port}/proxy/legal-text?channel=email`, {
      headers: { "x-vercel-ip-country": "US", "x-vercel-ip-country-region": "CA" },
    });
    assert.equal(ltRes.status, 200);
    assert.equal(ltRes.headers.get("x-ftdp-detected-region"), "CCPA");
    const ltJson = await ltRes.json();
    assert.equal(ltJson.detected.jurisdiction, "CCPA");

    // 8. /proxy/opt-in rejects missing emailConsent, succeeds when emailConsent === true & puts SMS phone in contactPayload
    const missingConsent = await fetch(`http://127.0.0.1:${port}/proxy/opt-in?${baseQuery}&signature=${proxySig}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "cf-ipcountry": "DE" },
      body: JSON.stringify({ email: "anna@berlin.example" }),
    });
    assert.equal(missingConsent.status, 400);

    const beforeProxy = calls.length;
    const proxyOptIn = await fetch(`http://127.0.0.1:${port}/proxy/opt-in?${baseQuery}&signature=${proxySig}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "cf-ipcountry": "DE" },
      body: JSON.stringify({ email: "anna@berlin.example", emailConsent: true, phone: "(415) 555-0199", smsConsent: true }),
    });
    assert.equal(proxyOptIn.status, 201);
    assert.equal(proxyOptIn.headers.get("x-ftdp-detected-region"), "GDPR");
    assert.equal(calls[beforeProxy].body.jurisdiction, "GDPR");
    assert.equal(calls[beforeProxy].body.snippetVersion, "1.7.0");
    assert.equal(calls[beforeProxy + 1].body.contactPayload?.phone, "+14155550199");

    // 9. /proxy/revoke requires ownership confirmation token (returns 202 without erasing; executes on valid single-use token)
    const beforeRevoke = calls.length;
    const unconfirmed = await fetch(`http://127.0.0.1:${port}/proxy/revoke?${baseQuery}&signature=${proxySig}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "anna@berlin.example" }),
    });
    assert.equal(unconfirmed.status, 202);
    assert.equal((await unconfirmed.json()).pendingConfirmation, true);
    assert.equal(calls.length, beforeRevoke);
    assert.equal(requestedRevokes.length, 1);

    const confirmToken = requestedRevokes[0].confirmToken || createRevokeConfirmationToken({
      subjectHash: hashEmail(DEP_ID, "anna@berlin.example"),
      secret: SECRET,
      nowSec,
    });
    const confirmed = await fetch(`http://127.0.0.1:${port}/proxy/revoke?${baseQuery}&signature=${proxySig}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmToken }),
    });
    assert.equal(confirmed.status, 200);
    assert.equal((await confirmed.json()).revoked, true);
    assert.equal(calls.length, beforeRevoke + 1);

    const replayed = await fetch(`http://127.0.0.1:${port}/proxy/revoke?${baseQuery}&signature=${proxySig}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmToken }),
    });
    assert.equal(replayed.status, 403);

    // 10. /proxy/pixel-signal forwards strictly zero-PII events server-side
    const pixelRes = await fetch(`http://127.0.0.1:${port}/proxy/pixel-signal?${baseQuery}&signature=${proxySig}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        unionId: "ftdp-panorama-behavioral-ad-union",
        category: "commerce_browse",
        engagementBucket: "view",
        consentGranted: true,
        piiFields: 0,
      }),
    });
    assert.equal(pixelRes.status, 202);
    assert.ok(calls[calls.length - 1].url.endsWith("/v1/unions/ftdp-panorama-behavioral-ad-union/signals"));

    // 11. customers/data_request & shop/redact return honest zero-PII responses
    const drBody = Buffer.from(JSON.stringify({ customer: { email: "anna@berlin.example" } }));
    const drHmac = crypto.createHmac("sha256", SECRET).update(drBody).digest("base64");
    const drRes = await fetch(`http://127.0.0.1:${port}/webhooks/shopify/compliance`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Shopify-Topic": "customers/data_request",
        "X-Shopify-Hmac-Sha256": drHmac,
      },
      body: drBody,
    });
    assert.equal(drRes.status, 200);
    const drJson = await drRes.json();
    assert.equal(drJson.storageModel, "zero_pii_proxy");
    assert.equal(drJson.localPiiStored, false);

    const srBody = Buffer.from(JSON.stringify({ shop_domain: "demo.myshopify.com" }));
    const srHmac = crypto.createHmac("sha256", SECRET).update(srBody).digest("base64");
    const srRes = await fetch(`http://127.0.0.1:${port}/webhooks/shopify/compliance`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Shopify-Topic": "shop/redact",
        "X-Shopify-Hmac-Sha256": srHmac,
      },
      body: srBody,
    });
    assert.equal(srRes.status, 200);
    assert.equal((await srRes.json()).clearedLocalState, true);

    // 12. Malformed JSON returns 400 without exposing raw parser errors
    const badJsonBody = Buffer.from("{bad-json");
    const badJsonHmac = crypto.createHmac("sha256", SECRET).update(badJsonBody).digest("base64");
    const badWh = await fetch(`http://127.0.0.1:${port}/webhooks/shopify`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Shopify-Topic": "customers/update", "X-Shopify-Hmac-Sha256": badJsonHmac },
      body: badJsonBody,
    });
    assert.equal(badWh.status, 400);
    assert.equal((await badWh.json()).error, "Invalid JSON payload");

    const badProxy = await fetch(`http://127.0.0.1:${port}/proxy/opt-in?${baseQuery}&signature=${proxySig}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{bad-json",
    });
    assert.equal(badProxy.status, 400);
    assert.equal((await badProxy.json()).error, "Invalid JSON payload");
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});

test("Shopify SSRF endpoint validation, dead shop domain fallback, 503 missing callback, and revoke token rollback", async () => {
  // SSRF blocks
  assert.equal(validateFtdpEndpoint("https://ftdp.example"), "https://ftdp.example");
  assert.equal(validateFtdpEndpoint("https://ftdp.example?foo=bar"), "");
  assert.equal(validateFtdpEndpoint("https://ftdp.example#frag"), "");
  assert.equal(validateFtdpEndpoint("https://10.0.0.1"), "");
  assert.equal(validateFtdpEndpoint("https://172.16.0.5"), "");
  assert.equal(validateFtdpEndpoint("https://192.168.1.1"), "");
  assert.equal(validateFtdpEndpoint("https://100.64.0.1"), "");
  assert.equal(validateFtdpEndpoint("https://169.254.169.254"), "");
  assert.equal(validateFtdpEndpoint("https://[::ffff:127.0.0.1]"), "");
  assert.equal(validateFtdpEndpoint("https://[0064:ff9b::1]"), "");
  assert.equal(validateFtdpEndpoint("https://[64:ff9b:1::1]"), "");
  assert.equal(validateFtdpEndpoint("https://[fc00::1]"), "");
  assert.equal(validateFtdpEndpoint("https://[fe80::1]"), "");
  assert.equal(validateFtdpEndpoint("https://[2002:7f00:1::]"), "");
  assert.equal(validateShopDomain("ok.myshopify.com", "invalid-configured-domain"), "ok.myshopify.com");

  const nowSec = Math.floor(Date.now() / 1000);
  const baseQuery = `shop=demo.myshopify.com&timestamp=${nowSec}`;
  const proxySig = signAppProxy(baseQuery);

  let revokeAttempt = 0;
  const srv = createShopifyComplianceServer({
    shopifyApiSecret: SECRET,
    endpoint: "https://ftdp.example",
    deploymentId: DEP_ID,
    writeToken: "wt_test",
    nowSec,
    fetchImpl: async () => {
      revokeAttempt += 1;
      if (revokeAttempt === 1) {
        return new Response(JSON.stringify({ error: "transient upstream" }), { status: 502 });
      }
      return new Response(JSON.stringify({ revocationRecorded: true, revocationProofHash: "0x" + "cc".repeat(32) }), { status: 200 });
    },
  });
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  try {
    const port = srv.address().port;
    // Unset onRevokeConfirmationRequested returns 503
    const missingCb = await fetch(`http://127.0.0.1:${port}/proxy/revoke?${baseQuery}&signature=${proxySig}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "buyer@shop.example" }),
    });
    assert.equal(missingCb.status, 503);

    // Transient 502 rolls back consumed one-time token so retry succeeds; subsequent replay is rejected with 403
    const token = createRevokeConfirmationToken({
      subjectHash: hashEmail(DEP_ID, "buyer@shop.example"),
      secret: SECRET,
      nowSec,
    });
    const first = await fetch(`http://127.0.0.1:${port}/proxy/revoke?${baseQuery}&signature=${proxySig}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmToken: token }),
    });
    assert.equal(first.status, 502);

    const retry = await fetch(`http://127.0.0.1:${port}/proxy/revoke?${baseQuery}&signature=${proxySig}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmToken: token }),
    });
    assert.equal(retry.status, 200);

    const replay = await fetch(`http://127.0.0.1:${port}/proxy/revoke?${baseQuery}&signature=${proxySig}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmToken: token }),
    });
    assert.equal(replay.status, 403);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});
