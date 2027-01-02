import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createFtdpServer } from "../server";
import { FtdpStore } from "../store";
import { ensureAgenticState, issueScopedAgentKey } from "../agentic/agenticStore";
import { signJwt } from "../auth";
import { mintOrChallengeSubscriptionPass, buildSubscriptionPlansForUnion } from "../agentic/marketplace";
import { escapeCsvCell } from "../agentic/warehouseExports";

const UNION_ID = "ftdp-panorama-behavioral-ad-union";

function seedUnionWithCohort(store: FtdpStore, nowSec: number) {
  const ag = ensureAgenticState(store);
  const depId = "0x" + "11".repeat(32);
  store.state.deployments[depId] = {
    id: depId,
    organizationId: "org-exp",
    name: "Export Publisher",
    adminAddress: "0x1111111111111111111111111111111111111111",
    flags: [],
    createdAt: nowSec - 7200,
  };
  store.state.unions[UNION_ID] = {
    id: UNION_ID,
    name: "Panorama Behavioral & Shopping Intent",
    chainMode: "solana",
    solana: {
      cluster: "mainnet-beta",
      programId: "5wHkEuLUCebJJ99fTbCqDJsHd6sY2ydfabcUTSb1y8uK",
      splitterPda: "CRQJwDUwACWJLPNTn6aP14RyprA69jiEXUJuGxuUDQdH",
      variant: "admin",
    },
    kind: "ADMIN_CONTROLLED",
    deploymentIds: [depId],
    createdAt: nowSec - 7200,
  };

  // 250 distinct users on topic "running-shoes" in US (passes k>=20 and survives zCDP noise reliably)
  // 5 distinct users on "rare-topic" in CA and 4 on "niche-topic" in DE (must be suppressed by k>=20!)
  const recs = [];
  for (let i = 0; i < 250; i++) {
    recs.push({
      meta: {
        recordId: `rec_rs_${i}`,
        deploymentId: depId,
        uidHash: `0x${i.toString(16).padStart(64, "a")}`,
        schemaVersion: "1.0.0" as const,
        timestamp: nowSec - 60,
        source: "webSdk" as const,
      },
      flags: "1",
      anon: {
        topic: "running-shoes",
        event: "article_read",
        trafficChannel: "organic",
        deviceClass: "desktop",
        region: "US",
        activeReadSeconds: 45,
      },
    });
  }
  for (let i = 0; i < 5; i++) {
    recs.push({
      meta: {
        recordId: `rec_rare_${i}`,
        deploymentId: depId,
        uidHash: `0x${i.toString(16).padStart(64, "b")}`,
        schemaVersion: "1.0.0" as const,
        timestamp: nowSec - 60,
        source: "webSdk" as const,
      },
      flags: "1",
      anon: {
        topic: "rare-topic",
        event: "page_view",
        trafficChannel: "direct",
        deviceClass: "mobile",
        region: "CA",
        activeReadSeconds: 10,
      },
    });
  }
  for (let i = 0; i < 4; i++) {
    recs.push({
      meta: {
        recordId: `rec_niche_${i}`,
        deploymentId: depId,
        uidHash: `0x${i.toString(16).padStart(64, "d")}`,
        schemaVersion: "1.0.0" as const,
        timestamp: nowSec - 60,
        source: "webSdk" as const,
      },
      flags: "1",
      anon: {
        topic: "niche-topic",
        event: "page_view",
        trafficChannel: "social",
        deviceClass: "tablet",
        region: "DE",
        activeReadSeconds: 15,
      },
    });
  }
  store.state.anonRecords[depId] = recs;
  return { depId, ag };
}

test("Track 1: CORS & FTDP_PUBLIC_API_URL=https://api.fairtradedata.org across discovery endpoints", async () => {
  const prevUrl = process.env.FTDP_PUBLIC_API_URL;
  process.env.FTDP_PUBLIC_API_URL = "https://api.fairtradedata.org/";
  try {
    const store = new FtdpStore();
    const srv = createFtdpServer({
      store,
      corsOrigin: "https://fairtradedata.org",
    });

    for (const origin of ["https://fairtradedata.org", "https://api.fairtradedata.org"]) {
      const r = await srv.handleRequest("OPTIONS", "/v1/exports/unions/test/manifest.json", { origin }, "", "127.0.0.1");
      assert.equal(r.status, 204);
      assert.equal(r.headers["Access-Control-Allow-Origin"], origin);
      assert.match(r.headers["Access-Control-Allow-Headers"], /x-ftdp-subscription-pass/i);
    }

    const agentRes = await srv.handleRequest("GET", "/.well-known/agent.json", { host: "internal:8080" }, "", "127.0.0.1");
    assert.equal(agentRes.status, 200);
    const agentJson = JSON.parse(agentRes.body) as { apiBaseUrl: string; openapiUrl: string; endpoints: { remoteMcp: string } };
    assert.equal(agentJson.apiBaseUrl, "https://api.fairtradedata.org");
    assert.equal(agentJson.openapiUrl, "https://api.fairtradedata.org/openapi.json");
    assert.equal(agentJson.endpoints.remoteMcp, "https://api.fairtradedata.org/mcp");

    const oapiRes = await srv.handleRequest("GET", "/openapi.json", { host: "internal:8080" }, "", "127.0.0.1");
    assert.equal(oapiRes.status, 200);
    const oapi = JSON.parse(oapiRes.body) as { servers: Array<{ url: string }> };
    assert.equal(oapi.servers[0].url, "https://api.fairtradedata.org");

    const llmsRes = await srv.handleRequest("GET", "/llms.txt", { host: "internal:8080" }, "", "127.0.0.1");
    assert.equal(llmsRes.status, 200);
    assert.ok(llmsRes.body.includes("https://api.fairtradedata.org/v1/x402/unions"));
  } finally {
    if (prevUrl === undefined) delete process.env.FTDP_PUBLIC_API_URL;
    else process.env.FTDP_PUBLIC_API_URL = prevUrl;
  }
});

test("Warehouse exports: fail-closed auth gating (401/403 vs active pass & query:union)", async () => {
  const store = new FtdpStore();
  const nowSec = 1_760_000_000;
  const jwtSecret = "exp-jwt-secret-1234567890abcdef";
  seedUnionWithCohort(store, nowSec);

  const readOnlyKey = issueScopedAgentKey(store, {
    name: "Read Only",
    scopes: ["read:catalog"],
    tenantId: "tenant-ro",
    ownerAddress: "owner-ro",
    nowSec,
  });
  const queryKey = issueScopedAgentKey(store, {
    name: "Query Key",
    scopes: ["query:union"],
    tenantId: "tenant-q",
    ownerAddress: "owner-q",
    nowSec,
  });
  const noPassJwt = signJwt(
    { sub: "did:privy:nopass", privyUserId: "did:privy:nopass", authProvider: "privy", iat: nowSec, exp: nowSec + 3600 },
    jwtSecret
  );

  const srv = createFtdpServer({
    store,
    apiKey: "exp-op-key",
    jwtSecret,
    nowSec: () => nowSec,
    antiReconstructionStrict: true,
    x402PaymentVerifier: async () => ({ verified: true, payer: "test-payer" }),
  });

  // Unauthenticated -> 401
  const rUnauth = await srv.handleRequest("GET", `/v1/exports/unions/${UNION_ID}/data.ndjson`, {}, "", "1.2.3.4");
  assert.equal(rUnauth.status, 401);

  // read:catalog alone without active pass -> 403
  const rRo = await srv.handleRequest(
    "GET",
    `/v1/exports/unions/${UNION_ID}/data.ndjson`,
    { "x-ftdp-agent-key": readOnlyKey.rawKey },
    "",
    "1.2.3.4"
  );
  assert.equal(rRo.status, 403);

  // Session without active pass -> 403
  const rSessNoPass = await srv.handleRequest(
    "GET",
    `/v1/exports/unions/${UNION_ID}/manifest.json`,
    { authorization: `Bearer ${noPassJwt}` },
    "",
    "1.2.3.4"
  );
  assert.equal(rSessNoPass.status, 403);

  // Bad pass token -> 401 even if caller also sends query key
  const rBadPass = await srv.handleRequest(
    "GET",
    `/v1/exports/unions/${UNION_ID}/data.ndjson`,
    { "x-ftdp-subscription-pass": "ftdp_sub_invalid", "x-ftdp-agent-key": queryKey.rawKey },
    "",
    "1.2.3.4"
  );
  assert.equal(rBadPass.status, 401);

  // Valid query:union key -> 200
  const rQuery = await srv.handleRequest(
    "GET",
    `/v1/exports/unions/${UNION_ID}/manifest.json`,
    { "x-ftdp-agent-key": queryKey.rawKey },
    "",
    "1.2.3.4"
  );
  assert.equal(rQuery.status, 200);
  const manifest = JSON.parse(rQuery.body) as Record<string, unknown>;
  assert.equal(manifest.piiFields, 0);
  assert.equal(manifest.kThreshold, 20);
  assert.equal(manifest.unionId, UNION_ID);

  // Verify new fixed pass mint returns 410, while a pre-existing active pass still authenticates exports!
  const ag = ensureAgenticState(store);
  const retiredCheck = await mintOrChallengeSubscriptionPass({
    store,
    input: { unionId: UNION_ID, tier: "24h" },
    headers: {},
    actorId: "tenant-ro",
    tenantId: "tenant-ro",
    nowSec,
    signingSecret: jwtSecret,
    paymentVerifier: async () => ({ verified: true }),
  });
  assert.equal(retiredCheck.status, 410);
  assert.equal(retiredCheck.body.error, "fixed_passes_retired");

  const passToken = "ftdp_sub_legacy_warehouse_test_token_001";
  const tokenHash = crypto.createHash("sha256").update(passToken, "utf8").digest("hex");
  if (!ag.subscriptionPasses) ag.subscriptionPasses = {};
  ag.subscriptionPasses["sub_legacy_wh_1"] = {
    passId: "sub_legacy_wh_1",
    tokenHash,
    tokenPrefix: passToken.slice(0, 16),
    unionId: UNION_ID,
    tier: "24h",
    buyerActorId: "tenant-ro",
    tenantId: "tenant-ro",
    priceUsdc: 20,
    publisherShareUsdc: 19,
    protocolFeeUsdc: 1,
    txSignature: "sig_legacy_pass_wh_1",
    receiptId: "rcpt_legacy_wh_1",
    accessPermissionGrantId: "0x" + "aa".repeat(32),
    queryQuota: 100,
    queriesUsed: 0,
    status: "active",
    createdAt: nowSec,
    expiresAt: nowSec + 86_400,
  };
  store.persist();

  const rPassOk = await srv.handleRequest(
    "GET",
    `/v1/exports/unions/${UNION_ID}/data.ndjson`,
    { "x-ftdp-subscription-pass": passToken },
    "",
    "1.2.3.4"
  );
  assert.equal(rPassOk.status, 200);

  const rRoWithPass = await srv.handleRequest(
    "GET",
    `/v1/exports/unions/${UNION_ID}/data.ndjson`,
    { "x-ftdp-agent-key": readOnlyKey.rawKey },
    "",
    "1.2.3.4"
  );
  assert.equal(rRoWithPass.status, 200);
});

test("Warehouse exports: zero PII, k>=20 suppression, deterministic epochs, region/sinceEpoch filters, CSV escaping", async () => {
  const store = new FtdpStore();
  const nowSec = 1_760_000_000;
  const epochId = Math.floor(nowSec / 3600);
  seedUnionWithCohort(store, nowSec);

  const srv = createFtdpServer({
    store,
    apiKey: "exp-op-key",
    nowSec: () => nowSec,
    antiReconstructionStrict: true,
  });

  const nd1 = await srv.handleRequest(
    "GET",
    `/v1/exports/unions/${UNION_ID}/data.ndjson`,
    { "x-ftdp-api-key": "exp-op-key" },
    "",
    "127.0.0.1"
  );
  const nd2 = await srv.handleRequest(
    "GET",
    `/v1/exports/unions/${UNION_ID}/data.ndjson`,
    { "x-ftdp-api-key": "exp-op-key" },
    "",
    "127.0.0.1"
  );
  assert.equal(nd1.status, 200);
  assert.equal(nd1.body, nd2.body, "Exports within the same hourly epoch must be deterministic");
  assert.equal(nd1.headers["X-FTDP-PII-Fields"], "0");
  assert.equal(nd1.headers["X-FTDP-K-Threshold"], "20");

  const rows = nd1.body
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  assert.ok(rows.length >= 2);
  for (const r of rows) {
    assert.equal(r.pii_fields, 0);
    assert.equal(r.k_threshold, 20);
    assert.equal(r.epoch_id, epochId);
    assert.notEqual(r.bucket_key, "rare-topic", "Sub-k=20 topic must be suppressed");
    assert.notEqual(r.bucket_key, "niche-topic", "Sub-k=20 topic must be suppressed");
    assert.notEqual(r.bucket_key, "CA", "Sub-k=20 region must be suppressed");
    assert.notEqual(r.bucket_key, "DE", "Sub-k=20 region must be suppressed");
    assert.ok(!JSON.stringify(r).includes("0xaaaaaaaa"));
  }
  assert.ok(rows.some((r) => r.record_type === "topic_metric" && r.bucket_key === "running-shoes"));

  // Future sinceEpoch -> 0 rows
  const futureRes = await srv.handleRequest(
    "GET",
    `/v1/exports/unions/${UNION_ID}/data.ndjson?sinceEpoch=${epochId + 5}`,
    { "x-ftdp-api-key": "exp-op-key" },
    "",
    "127.0.0.1"
  );
  assert.equal(futureRes.status, 200);
  assert.equal(futureRes.body, "");
  assert.equal(futureRes.headers["X-FTDP-Row-Count"], "0");

  // Invalid sinceEpoch / region -> 400
  const badEpoch = await srv.handleRequest(
    "GET",
    `/v1/exports/unions/${UNION_ID}/data.ndjson?sinceEpoch=abc`,
    { "x-ftdp-api-key": "exp-op-key" },
    "",
    "127.0.0.1"
  );
  assert.equal(badEpoch.status, 400);

  const badRegion = await srv.handleRequest(
    "GET",
    `/v1/exports/unions/${UNION_ID}/data.ndjson?region=90210`,
    { "x-ftdp-api-key": "exp-op-key" },
    "",
    "127.0.0.1"
  );
  assert.equal(badRegion.status, 400);

  // Region filter US succeeds; subregion US-CA rolls up without exposing small cohorts
  const regRes = await srv.handleRequest(
    "GET",
    `/v1/exports/unions/${UNION_ID}/data.ndjson?region=US`,
    { "x-ftdp-api-key": "exp-op-key" },
    "",
    "127.0.0.1"
  );
  assert.equal(regRes.status, 200);

  // CSV export matches RFC 4180 CRLF + header row
  const csvRes = await srv.handleRequest(
    "GET",
    `/v1/exports/unions/${UNION_ID}/data.csv`,
    { "x-ftdp-api-key": "exp-op-key" },
    "",
    "127.0.0.1"
  );
  assert.equal(csvRes.status, 200);
  assert.match(csvRes.headers["Content-Type"], /text\/csv/i);
  assert.ok(csvRes.body.includes("\r\n"));
  assert.ok(csvRes.body.startsWith("record_type,union_id,epoch_id,"));

  // Formula-injection neutralization unit checks
  assert.equal(escapeCsvCell("=CMD|' /C calc'!A0"), `"'=CMD|' /C calc'!A0"`);
  assert.equal(escapeCsvCell("+1+2"), `"'+1+2"`);
  assert.equal(escapeCsvCell("-42"), `"'-42"`);
  assert.equal(escapeCsvCell("@SUM(A1)"), `"'@SUM(A1)"`);
  assert.equal(escapeCsvCell('hello, "world"'), `"hello, ""world"""`);
  assert.equal(escapeCsvCell(0), "0");
});

test("Warehouse exports /push: SSRF rejection, HMAC X-FTDP-Signature-256, and zero plaintext secret/URL storage", async () => {
  const store = new FtdpStore();
  const nowSec = 1_760_000_000;
  seedUnionWithCohort(store, nowSec);

  const outboundCalls: Array<{ url: string; method: string; headers: Headers; body: string }> = [];
  const srv = createFtdpServer({
    store,
    apiKey: "exp-op-key",
    nowSec: () => nowSec,
    antiReconstructionStrict: true,
    outboundFetchOpts: {
      lookupAll: async (host) => {
        if (host === "rebind.example") return [{ address: "10.0.0.5", family: 4 as const }];
        return [{ address: "93.184.216.34", family: 4 as const }];
      },
      fetchImpl: (async (url: string | URL, init?: RequestInit) => {
        outboundCalls.push({
          url: String(url),
          method: init?.method || "POST",
          headers: new Headers(init?.headers),
          body: String(init?.body || ""),
        });
        return new Response("ok", { status: 200 });
      }) as typeof fetch,
    },
  });

  const blockedUrls = [
    "http://hooks.example.com/ingest",
    "https://localhost/ingest",
    "https://169.254.169.254/latest/meta-data/",
    "https://127.0.0.1/ingest",
    "https://rebind.example/ingest",
  ];
  for (const dest of blockedUrls) {
    const res = await srv.handleRequest(
      "POST",
      `/v1/exports/unions/${UNION_ID}/push`,
      { "x-ftdp-api-key": "exp-op-key", "content-type": "application/json" },
      JSON.stringify({ destinationUrl: dest }),
      "127.0.0.1"
    );
    assert.equal(res.status, 400, `Expected SSRF block for ${dest}`);
    const parsed = JSON.parse(res.body) as { error: string };
    assert.equal(parsed.error, "ssrf_blocked");
    assert.ok(!res.body.includes("meta-data"), "Must not echo raw sensitive destination URL");
  }
  assert.equal(outboundCalls.length, 0);

  // Valid signed webhook push + presigned PUT push
  const secretUrl = "https://s3.warehouse.example.com/bucket/export.csv?X-Amz-Signature=supersecret999";
  const secretKey = "whsec_super_secret_export_signing_key";
  const pushRes = await srv.handleRequest(
    "POST",
    `/v1/exports/unions/${UNION_ID}/push`,
    { "x-ftdp-api-key": "exp-op-key", "content-type": "application/json" },
    JSON.stringify({
      destinationUrl: secretUrl,
      format: "csv",
      method: "PUT",
      signingSecret: secretKey,
    }),
    "127.0.0.1"
  );
  assert.equal(pushRes.status, 200);
  const pushBody = JSON.parse(pushRes.body) as { delivered: boolean; destinationHash: string; piiFields: number };
  assert.equal(pushBody.delivered, true);
  assert.equal(pushBody.piiFields, 0);
  assert.match(pushBody.destinationHash, /^sha256:[0-9a-f]{64}$/);
  assert.equal(outboundCalls.length, 1);
  assert.equal(outboundCalls[0].method, "PUT");
  const expectedHmac =
    "sha256=" +
    crypto.createHmac("sha256", secretKey).update(outboundCalls[0].body, "utf8").digest("hex");
  assert.equal(outboundCalls[0].headers.get("x-ftdp-signature-256"), expectedHmac);

  // Verify neither destination URL/token nor signingSecret is persisted in plaintext
  const rawState = JSON.stringify(store.state);
  assert.ok(!rawState.includes("supersecret999"));
  assert.ok(!rawState.includes(secretKey));
  assert.ok(!rawState.includes("s3.warehouse.example.com"));
});
