import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { createFtdpServer } from "../server";
import { FtdpStore } from "../store";
import { PiiEnvelopeCrypto } from "../piiCrypto";
import { buildUnionAudienceBrief, syncAudienceBriefsToWebhooks } from "../agentic/audienceBriefSync";
import { verifyWebhookSignature } from "../agentic/webhooks";

test("Audience-Brief Sync: enforces k>=20 floor, signs HMAC webhooks, dedupes briefHash & blocks SSRF", async () => {
  const store = new FtdpStore();
  const piiCrypto = new PiiEnvelopeCrypto("audience-brief-test-master-key-32b!");
  const delivered: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
  const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];
  const mockFetch: typeof fetch = async (url, init) => {
    const hdrs: Record<string, string> = {};
    if (init?.headers && typeof init.headers === "object") {
      for (const [k, v] of Object.entries(init.headers as Record<string, string>)) {
        hdrs[k.toLowerCase()] = String(v);
      }
    }
    delivered.push({ url: String(url), headers: hdrs, body: String(init?.body || "") });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  const srv = createFtdpServer({
    store,
    apiKey: "brief-op-key",
    jwtSecret: "brief-jwt-secret",
    piiCrypto,
    outboundFetchOpts: { lookupAll: publicLookup, fetchImpl: mockFetch },
  });
  const call = (method: string, path: string, headers: Record<string, string> = {}, body?: unknown) =>
    srv.handleRequest(
      method,
      path,
      { host: "api.fairtradedata.org", ...(body ? { "content-type": "application/json" } : {}), ...headers },
      body ? JSON.stringify(body) : "",
      "198.51.100.12"
    );
  const opAuth = { "x-ftdp-api-key": "brief-op-key" };

  // 1. Register Panorama webhook for union.audience_brief_updated
  const webhookSecret = "whsec_panorama_brief_test_secret_123456";
  const whRes = await call("POST", "/v1/webhooks", opAuth, {
    url: "https://panorama.example/webhooks/ftdp-brief",
    events: ["union.audience_brief_updated"],
    secret: webhookSecret,
  });
  assert.equal(whRes.status, 201);

  // 2. Non-operator cannot trigger sync; invalid region rejected on GET
  assert.equal((await call("POST", "/v1/retargeting/audience-brief/sync", {}, {})).status, 401);
  assert.equal((await call("GET", "/v1/retargeting/audience-brief?region=90210")).status, 400);

  // 3. Sparse union (<20 contributors) yields 0 cohorts & skips dispatch without force
  const sparseRes = await call("GET", "/v1/retargeting/audience-brief?unionId=ftdp-panorama-behavioral-ad-union");
  assert.equal(sparseRes.status, 200);
  const sparseBrief = JSON.parse(sparseRes.body);
  assert.equal(sparseBrief.schema, "ftdp-audience-brief.v1");
  assert.equal(sparseBrief.kThreshold, 20);
  assert.equal(sparseBrief.piiFields, 0);
  assert.equal(sparseBrief.emailsExposed, 0);
  assert.equal(sparseBrief.cohorts.length, 0);

  const sparseSync = await call("POST", "/v1/retargeting/audience-brief/sync", opAuth, {
    unionId: "ftdp-panorama-behavioral-ad-union",
  });
  assert.equal(sparseSync.status, 200);
  assert.equal(JSON.parse(sparseSync.body).results[0].skippedReason, "below_k_threshold");
  assert.equal(delivered.length, 0);

  // 4. Seed 22 distinct contributors -> sync delivers signed HMAC webhook
  for (let i = 1; i <= 22; i++) {
    const nodeId = `node_bf${i.toString(16).padStart(14, "0")}`;
    const unionIds = ["ftdp-panorama-behavioral-ad-union"];
    const items = [{ topic: "streetwear", count: 2, intentChannel: "shopping", intentStage: "comparison" }];
    const batchCommitment = `0x${crypto
      .createHash("sha256")
      .update(JSON.stringify({ nodeId, unionIds, items }), "utf8")
      .digest("hex")}`;
    const r = await srv.handleRequest(
      "POST",
      "/v1/passport/batch-signals",
      { host: "api.fairtradedata.org", "content-type": "application/json" },
      JSON.stringify({
        nodeId,
        unionId: unionIds[0],
        unionIds,
        batchCommitment,
        consentGranted: true,
        piiFields: 0,
        extensionVersion: "3.13.0",
        privacyMode: "standard",
        items,
      }),
      `198.51.100.${i}`
    );
    assert.equal(r.status, 201, `Seed ${i} failed: ${r.body}`);
  }

  const built = buildUnionAudienceBrief({
    store,
    unionId: "ftdp-panorama-behavioral-ad-union",
    nowSec: Math.floor(Date.now() / 1000),
  });
  assert.equal(built.ok, true);
  if (built.ok) {
    assert.ok(built.brief.cohorts.length >= 1);
    assert.equal(built.brief.piiFields, 0);
    assert.equal(built.brief.emailsExposed, 0);
    assert.match(built.brief.briefHash, /^0x[0-9a-f]{64}$/);
  }

  const firstSync = await call("POST", "/v1/retargeting/audience-brief/sync", opAuth, {
    unionId: "ftdp-panorama-behavioral-ad-union",
  });
  assert.equal(firstSync.status, 200);
  assert.equal(JSON.parse(firstSync.body).syncedCount, 1);
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].headers["x-ftdp-event"], "union.audience_brief_updated");
  assert.equal(
    verifyWebhookSignature(
      webhookSecret,
      Number(delivered[0].headers["x-ftdp-timestamp"]),
      delivered[0].body,
      delivered[0].headers["x-ftdp-signature"]
    ),
    true
  );

  // 5. Repeat sync without force deduplicates unchanged briefHash
  const secondSync = await call("POST", "/v1/retargeting/audience-brief/sync", opAuth, {
    unionId: "ftdp-panorama-behavioral-ad-union",
  });
  assert.equal(secondSync.status, 200);
  assert.equal(JSON.parse(secondSync.body).results[0].skippedReason, "unchanged");
  assert.equal(delivered.length, 1);

  // 6. force: true re-delivers cleanly
  const forcedSync = await call("POST", "/v1/retargeting/audience-brief/sync", opAuth, {
    unionId: "ftdp-panorama-behavioral-ad-union",
    force: true,
  });
  assert.equal(forcedSync.status, 200);
  assert.equal(delivered.length, 2);

  // 7. Direct Panorama env webhook blocks private SSRF destinations
  const ssrfOut = await syncAudienceBriefsToWebhooks({
    store,
    unionIds: ["ftdp-panorama-behavioral-ad-union"],
    force: true,
    nowSec: Math.floor(Date.now() / 1000),
    piiCrypto,
    directWebhookUrl: "https://127.0.0.1/internal",
    directWebhookSecret: "direct_secret_at_least_16_chars",
    fetchOpts: { lookupAll: async () => [{ address: "127.0.0.1", family: 4 }], fetchImpl: mockFetch },
  });
  assert.equal(ssrfOut.results[0].directPanoramaDelivery?.delivered, false);
  assert.match(String(ssrfOut.results[0].directPanoramaDelivery?.error), /safety policy/i);

  // 8. Zero-delivery sync must NOT cache briefHash so later-added subscribers still receive the brief
  const store2 = new FtdpStore();
  const srv2 = createFtdpServer({ store: store2, apiKey: "brief-op-key", jwtSecret: "brief-jwt-secret", piiCrypto });
  try {
    for (let i = 1; i <= 22; i++) {
      const nodeId = `node_ad${i.toString(16).padStart(14, "0")}`;
      const unionIds = ["ftdp-panorama-behavioral-ad-union"];
      const items = [{ topic: "streetwear", count: 2, intentChannel: "ecommerce", intentStage: "comparison" }];
      const batchCommitment = `0x${crypto
        .createHash("sha256")
        .update(JSON.stringify({ nodeId, unionIds, items }), "utf8")
        .digest("hex")}`;
      const r = await srv2.handleRequest(
        "POST",
        "/v1/passport/batch-signals",
        { host: "api.fairtradedata.org", "content-type": "application/json" },
        JSON.stringify({
          nodeId,
          unionId: unionIds[0],
          unionIds,
          batchCommitment,
          consentGranted: true,
          piiFields: 0,
          extensionVersion: "3.13.0",
          privacyMode: "standard",
          items,
        }),
        `198.51.100.${i}`
      );
      assert.equal(r.status, 201);
    }
    const zeroDeliv = await syncAudienceBriefsToWebhooks({
      store: store2,
      unionIds: ["ftdp-panorama-behavioral-ad-union"],
      nowSec: Math.floor(Date.now() / 1000),
      piiCrypto,
      fetchOpts: { lookupAll: publicLookup, fetchImpl: mockFetch },
    });
    assert.equal(zeroDeliv.results[0].webhookDeliveries.length, 0);
    const directDeliveredCount = delivered.length;
    const afterSub = await syncAudienceBriefsToWebhooks({
      store: store2,
      unionIds: ["ftdp-panorama-behavioral-ad-union"],
      nowSec: Math.floor(Date.now() / 1000),
      piiCrypto,
      directWebhookUrl: "https://panorama.example/webhooks/later-added",
      directWebhookSecret: "direct_secret_at_least_16_chars",
      fetchOpts: { lookupAll: publicLookup, fetchImpl: mockFetch },
    });
    assert.equal(afterSub.results[0].skippedReason, undefined);
    assert.equal(afterSub.results[0].directPanoramaDelivery?.delivered, true);
    assert.equal(delivered.length, directDeliveredCount + 1);
  } finally {
    srv2.server.close();
    store2.close();
  }
});
