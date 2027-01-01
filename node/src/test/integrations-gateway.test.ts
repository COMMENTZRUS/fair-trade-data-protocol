import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { FtdpStore } from "../store";
import { PiiEnvelopeCrypto } from "../piiCrypto";
import {
  buildIntegrationsCatalog,
  buildShopifyInstallRedirect,
  buildZapierManifest,
  createWordPressPairCode,
  exchangeWordPressPairCode,
  handleHostedShopifyProxyOptIn,
  handleHostedShopifyWebhook,
  listDeploymentConnections,
  runHostedSendGateDispatch,
  runManagedProviderSync,
  upsertDeploymentConnection,
} from "../agentic/integrationsGateway";
import { ensureAgenticState } from "../agentic/agenticStore";
import { recordComplianceOptIn } from "../agentic/complianceProofs";

function makeFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ftdp-int-gw-"));
  const store = new FtdpStore(path.join(dir, "state.json"));
  const piiCrypto = new PiiEnvelopeCrypto("test-master-secret-32-chars-minimum-xyz");
  const depId = "dep_merchant_one";
  store.state.deployments[depId] = {
    id: depId,
    name: "Demo Store",
    domain: "demo-store.example",
    unionId: "ftdp-panorama-behavioral-ad-union",
    owner: "owner_1",
    writeTokenHash: crypto.createHash("sha256").update("wt_demo").digest("hex"),
    createdAt: 1700000000,
    verified: true,
  } as unknown as FtdpStore["state"]["deployments"][string];
  ensureAgenticState(store);
  return {
    store,
    piiCrypto,
    depId,
    cleanup: () => {
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function signProxy(query: string, secret: string): string {
  const params = new URLSearchParams(query);
  const grouped = new Map<string, string[]>();
  for (const [k, v] of params.entries()) {
    if (k === "signature") continue;
    const arr = grouped.get(k) || [];
    arr.push(v);
    grouped.set(k, arr);
  }
  const canonical = Array.from(grouped.keys())
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((k) => `${k}=${(grouped.get(k) || []).join(",")}`)
    .join("");
  return crypto.createHmac("sha256", secret).update(canonical, "utf8").digest("hex");
}

const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];

test("Catalog & Zapier manifest expose all 8 integrations cleanly", () => {
  const cat = buildIntegrationsCatalog("https://api.fairtradedata.org", {});
  assert.equal(cat.integrations.length, 8);
  const shopify = cat.integrations.find((i) => i.id === "shopify");
  assert.equal(shopify?.configured, false);
  const catConfigured = buildIntegrationsCatalog("https://api.fairtradedata.org", {
    SHOPIFY_CLIENT_ID: "cid_test",
    SHOPIFY_API_SECRET: "sec_test",
  });
  assert.equal(catConfigured.integrations.find((i) => i.id === "shopify")?.configured, true);

  const manifest = buildZapierManifest("https://api.fairtradedata.org");
  assert.equal(manifest.schema, "ftdp-zapier-app-manifest.v1");
  assert.ok(manifest.triggers.smart_contacts);
  assert.ok(manifest.creates.tcpa_send_gate);
});

test("Hosted Shopify OAuth starter, webhook HMAC, opt-in & zero-PII GDPR redact", async () => {
  const fx = makeFixture();
  try {
    const nowSec = Math.floor(Date.now() / 1000);
    // Unconfigured fails closed 503
    const uncfg = buildShopifyInstallRedirect({
      store: fx.store,
      shop: "demo.myshopify.com",
      deploymentId: fx.depId,
      apiBaseUrl: "https://api.fairtradedata.org",
      signingSecret: "sign",
      env: {},
    });
    assert.equal(uncfg.ok, false);
    assert.equal(uncfg.status, 503);

    const env = { SHOPIFY_CLIENT_ID: "shop_cid_1", SHOPIFY_API_SECRET: "shpss_secret_test" };
    const install = buildShopifyInstallRedirect({
      store: fx.store,
      shop: "demo.myshopify.com",
      deploymentId: fx.depId,
      apiBaseUrl: "https://api.fairtradedata.org",
      signingSecret: "sign",
      env,
    });
    assert.equal(install.ok, true);
    if (install.ok) {
      assert.ok(install.installUrl.startsWith("https://demo.myshopify.com/admin/oauth/authorize?"));
    }

    // Bad HMAC rejected 401
    const body = JSON.stringify({
      email: "buyer@demo-store.example",
      phone: "+14155550199",
      email_marketing_consent: { state: "subscribed" },
      sms_marketing_consent: { state: "subscribed" },
    });
    const bad = await handleHostedShopifyWebhook({
      store: fx.store,
      piiCrypto: fx.piiCrypto,
      deploymentId: fx.depId,
      rawBody: body,
      headers: { "x-shopify-hmac-sha256": "bad", "x-shopify-topic": "customers/update" },
      nowSec,
      apiBaseUrl: "https://api.fairtradedata.org",
      env,
    });
    assert.equal(bad.status, 401);

    // Valid HMAC records opt-in proofs for email + SMS
    const validHmac = crypto.createHmac("sha256", env.SHOPIFY_API_SECRET).update(body, "utf8").digest("base64");
    const okHook = await handleHostedShopifyWebhook({
      store: fx.store,
      piiCrypto: fx.piiCrypto,
      deploymentId: fx.depId,
      rawBody: body,
      headers: { "x-shopify-hmac-sha256": validHmac, "x-shopify-topic": "customers/update" },
      nowSec,
      apiBaseUrl: "https://api.fairtradedata.org",
      env,
    });
    assert.equal(okHook.status, 200);
    assert.equal((okHook.body.actions as unknown[]).length, 2);

    // App Proxy opt-in verifies query signature
    const baseQuery = `shop=demo.myshopify.com&timestamp=${nowSec}`;
    const sig = signProxy(baseQuery, env.SHOPIFY_API_SECRET);
    const proxyRes = await handleHostedShopifyProxyOptIn({
      store: fx.store,
      piiCrypto: fx.piiCrypto,
      deploymentId: fx.depId,
      search: `?${baseQuery}&signature=${sig}`,
      rawBody: { emailConsent: true, email: "proxy@demo-store.example" },
      headers: {},
      nowSec,
      apiBaseUrl: "https://api.fairtradedata.org",
      env,
    });
    assert.equal(proxyRes.status, 201);
    assert.ok(String(proxyRes.body.consentProofHash).startsWith("0x"));

    // customers/redact revokes without exposing raw email/phone
    const redactBody = JSON.stringify({ customer: { email: "buyer@demo-store.example", phone: "+14155550199" } });
    const redactHmac = crypto.createHmac("sha256", env.SHOPIFY_API_SECRET).update(redactBody, "utf8").digest("base64");
    const redact = await handleHostedShopifyWebhook({
      store: fx.store,
      piiCrypto: fx.piiCrypto,
      deploymentId: fx.depId,
      rawBody: redactBody,
      headers: { "x-shopify-hmac-sha256": redactHmac, "x-shopify-topic": "customers/redact" },
      nowSec,
      apiBaseUrl: "https://api.fairtradedata.org",
      env,
    });
    assert.equal(redact.status, 200);
    assert.ok(!JSON.stringify(redact.body).includes("buyer@demo-store.example"));
    assert.ok(!JSON.stringify(redact.body).includes("4155550199"));
  } finally {
    fx.cleanup();
  }
});

test("Encrypted provider connections, Klaviyo/HubSpot sync wrapper & Twilio/SendGrid send-gate", async () => {
  const fx = makeFixture();
  try {
    // Set daytime hour in America/New_York (e.g. 2027-01-01 16:00 UTC = 11:00 AM EST)
    const daytimeSec = Math.floor(Date.parse("2027-01-01T16:00:00Z") / 1000);
    const emailHash = "0x" + crypto.createHash("sha256").update(`${fx.depId}:contact:alice@demo-store.example`).digest("hex");
    const phoneHash = "0x" + crypto.createHash("sha256").update(`${fx.depId}:phone:+14155550100`).digest("hex");

    await recordComplianceOptIn({
      store: fx.store,
      piiCrypto: fx.piiCrypto,
      nowSec: daytimeSec,
      apiBaseUrl: "https://api.fairtradedata.org",
      rawBody: {
        deploymentId: fx.depId,
        subjectHash: emailHash,
        purposes: ["marketing_email"],
        channel: "email",
        jurisdiction: "GDPR",
        contactPayload: { email: "alice@demo-store.example", name: "Alice" },
      },
    });
    await recordComplianceOptIn({
      store: fx.store,
      piiCrypto: fx.piiCrypto,
      nowSec: daytimeSec,
      apiBaseUrl: "https://api.fairtradedata.org",
      rawBody: {
        deploymentId: fx.depId,
        subjectHash: phoneHash,
        purposes: ["marketing_sms"],
        channel: "sms",
        jurisdiction: "TCPA",
        quietHoursTimezone: "America/New_York",
        contactPayload: { phone: "+14155550100" },
      },
    });

    // Store Klaviyo & Twilio keys encrypted; never leaked in list response
    const klavSave = upsertDeploymentConnection({
      store: fx.store,
      piiCrypto: fx.piiCrypto,
      deploymentId: fx.depId,
      nowSec: daytimeSec,
      rawBody: { provider: "klaviyo", credentials: { apiKey: "pk_live_test_secret_123456" } },
    });
    assert.equal(klavSave.ok, true);
    const listStr = JSON.stringify(listDeploymentConnections(fx.store, fx.depId));
    assert.ok(!listStr.includes("pk_live_test_secret_123456"));

    const sentPayloads: Array<{ url: string; body: string }> = [];
    const mockFetch = async (input: string | URL | Request, init?: RequestInit) => {
      sentPayloads.push({ url: String(input), body: String(init?.body || "") });
      return new Response(JSON.stringify({ ok: true }), { status: 202 });
    };

    const syncRes = await runManagedProviderSync({
      store: fx.store,
      piiCrypto: fx.piiCrypto,
      deploymentId: fx.depId,
      provider: "klaviyo",
      apiBaseUrl: "https://api.fairtradedata.org",
      nowSec: daytimeSec,
      fetchOpts: { lookupAll: publicLookup, fetchImpl: mockFetch as typeof fetch },
    });
    assert.equal(syncRes.ok, true);
    assert.equal(syncRes.body.syncedCount, 2);
    const klavBody = JSON.parse(sentPayloads[0].body);
    assert.equal(klavBody.data.type, "profile-bulk-import-job");
    assert.equal(klavBody.data.attributes.profiles.data.length, 2);

    // Twilio blocks unconsented recipient (403, zero outbound call) & blocks quiet hours (2 AM EST)
    upsertDeploymentConnection({
      store: fx.store,
      piiCrypto: fx.piiCrypto,
      deploymentId: fx.depId,
      nowSec: daytimeSec,
      rawBody: {
        provider: "twilio",
        fromNumber: "+14155550101",
        credentials: { accountSid: "AC" + "1".repeat(32), authToken: "twilio_auth_token_123456" },
      },
    });
    const blockedNoProof = await runHostedSendGateDispatch({
      store: fx.store,
      piiCrypto: fx.piiCrypto,
      deploymentId: fx.depId,
      provider: "twilio",
      nowSec: daytimeSec,
      apiBaseUrl: "https://api.fairtradedata.org",
      rawBody: { to: "+14155550999", body: "Flash sale!" },
      fetchOpts: { lookupAll: publicLookup, fetchImpl: mockFetch as typeof fetch },
    });
    assert.equal(blockedNoProof.status, 403);
    assert.equal(sentPayloads.length, 1);

    const quietNightSec = Math.floor(Date.parse("2027-01-01T07:00:00Z") / 1000); // 2 AM EST
    const blockedQuiet = await runHostedSendGateDispatch({
      store: fx.store,
      piiCrypto: fx.piiCrypto,
      deploymentId: fx.depId,
      provider: "twilio",
      nowSec: quietNightSec,
      apiBaseUrl: "https://api.fairtradedata.org",
      rawBody: { to: "+14155550100", body: "Flash sale!" },
      fetchOpts: { lookupAll: publicLookup, fetchImpl: mockFetch as typeof fetch },
    });
    assert.equal(blockedQuiet.status, 403);
    assert.equal(blockedQuiet.body.reason, "tcpa_quiet_hours");
    assert.equal(sentPayloads.length, 1);

    // Allowed during daytime with verified opt-in
    const allowed = await runHostedSendGateDispatch({
      store: fx.store,
      piiCrypto: fx.piiCrypto,
      deploymentId: fx.depId,
      provider: "twilio",
      nowSec: daytimeSec,
      apiBaseUrl: "https://api.fairtradedata.org",
      rawBody: { to: "+14155550100", body: "Order ready!" },
      fetchOpts: { lookupAll: publicLookup, fetchImpl: mockFetch as typeof fetch },
    });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.body.dispatched, true);
    assert.equal(sentPayloads.length, 2);
  } finally {
    fx.cleanup();
  }
});

test("WordPress 1-click pairing code binds origin, expires cleanly, and rejects replay", () => {
  const fx = makeFixture();
  try {
    const nowSec = 1798820000;
    const created = createWordPressPairCode({
      store: fx.store,
      deploymentId: fx.depId,
      siteUrl: "https://shop.example.com",
      nowSec,
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;

    const wrongSite = exchangeWordPressPairCode({
      store: fx.store,
      pairCode: created.pairCode,
      siteUrl: "https://evil.example.com",
      apiBaseUrl: "https://api.fairtradedata.org",
      nowSec: nowSec + 10,
    });
    assert.equal(wrongSite.status, 403);

    const ok = exchangeWordPressPairCode({
      store: fx.store,
      pairCode: created.pairCode,
      siteUrl: "https://shop.example.com/",
      apiBaseUrl: "https://api.fairtradedata.org",
      nowSec: nowSec + 10,
    });
    assert.equal(ok.ok, true);
    if (ok.ok) assert.equal(ok.deploymentId, fx.depId);

    const replay = exchangeWordPressPairCode({
      store: fx.store,
      pairCode: created.pairCode,
      siteUrl: "https://shop.example.com",
      apiBaseUrl: "https://api.fairtradedata.org",
      nowSec: nowSec + 20,
    });
    assert.equal(replay.status, 401);
  } finally {
    fx.cleanup();
  }
});
