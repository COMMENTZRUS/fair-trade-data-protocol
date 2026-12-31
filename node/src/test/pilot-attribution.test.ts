import test from "node:test";
import assert from "node:assert/strict";
import { createFtdpServer } from "../server";
import { FtdpStore } from "../store";
import { ensureAgenticState, issueScopedAgentKey, recordKyaEvent } from "../agentic/agenticStore";
import { signJwt } from "../auth";

const UNION_ID = "ftdp-panorama-behavioral-ad-union";

test("Pilot attribution: non-fabricated default state & honest live telemetry", async () => {
  const store = new FtdpStore();
  const nowSec = 1_760_000_000;
  const srv = createFtdpServer({ store, apiKey: "pilot-op-key", nowSec: () => nowSec });

  const res = await srv.handleRequest("GET", "/v1/pilots/attribution", {}, "", "127.0.0.1");
  assert.equal(res.status, 200);
  const body = JSON.parse(res.body) as {
    piiFields: number;
    kThreshold: number;
    dataStatus: string;
    livePilotRows: unknown[];
    telemetry: {
      freshnessLagSec: number | null;
      totalSignals: number;
      activeContributors: number;
      kClearedUnions: number;
      piiRejections: number;
      botOrRateLimitRejections: number;
    };
    illustrativeTemplate: {
      isIllustrative: boolean;
      rows: Array<{ cohortSize: number | null; ftdpIntent: { ctr: number | null; cpaUsd: number | null } }>;
    };
  };
  assert.equal(body.piiFields, 0);
  assert.equal(body.kThreshold, 20);
  assert.equal(body.dataStatus, "awaiting_pilot_data");
  assert.deepEqual(body.livePilotRows, []);
  assert.equal(body.telemetry.freshnessLagSec, null);
  assert.equal(body.telemetry.totalSignals, 0);
  assert.equal(body.illustrativeTemplate.isIllustrative, true);
  assert.equal(body.illustrativeTemplate.rows[0].cohortSize, null);
  assert.equal(body.illustrativeTemplate.rows[0].ftdpIntent.ctr, null);
  assert.equal(body.illustrativeTemplate.rows[0].ftdpIntent.cpaUsd, null);

  // Add real records + KYA rejection counters -> telemetry reflects them honestly
  const ag = ensureAgenticState(store);
  const depId = "0x" + "55".repeat(32);
  store.state.unions[UNION_ID] = {
    id: UNION_ID,
    name: "Panorama",
    chainMode: "solana",
    kind: "ADMIN_CONTROLLED",
    deploymentIds: [depId],
    createdAt: nowSec - 1000,
  };
  store.state.anonRecords[depId] = Array.from({ length: 22 }, (_, i) => ({
    meta: {
      recordId: `prec_${i}`,
      deploymentId: depId,
      uidHash: `0x${i.toString(16).padStart(64, "c")}`,
      schemaVersion: "1.0.0",
      timestamp: nowSec - 120,
      source: "webSdk" as const,
    },
    flags: "1",
    anon: { topic: "running-shoes" },
  }));
  recordKyaEvent(store, "bad-actor", { policyViolations: 3, rateLimitHits: 2 }, nowSec);
  ag.publisherSignalCounts[UNION_ID] = { "pub-a": 10 };

  const res2 = await srv.handleRequest("GET", `/v1/pilots/attribution?unionId=${UNION_ID}`, {}, "", "127.0.0.1");
  assert.equal(res2.status, 200);
  const b2 = JSON.parse(res2.body) as typeof body;
  assert.equal(b2.telemetry.freshnessLagSec, 120);
  assert.equal(b2.telemetry.totalSignals, 22);
  assert.equal(b2.telemetry.kClearedUnions, 1);
  assert.equal(b2.telemetry.piiRejections, 3);
  assert.equal(b2.telemetry.botOrRateLimitRejections, 2);
  assert.equal(b2.dataStatus, "awaiting_pilot_data");
});

test("Pilot observations: operator auth, k>=20 fail-closed, zero-PII enforcement, and lift calculation", async () => {
  const store = new FtdpStore();
  const nowSec = 1_760_000_000;
  const jwtSecret = "pilot-jwt-secret-1234567890abcdef";
  const userJwt = signJwt(
    { sub: "did:privy:non-op", privyUserId: "did:privy:non-op", authProvider: "privy", iat: nowSec, exp: nowSec + 3600 },
    jwtSecret
  );
  const agentKey = issueScopedAgentKey(store, {
    name: "Pilot Key",
    scopes: ["manage:union"],
    tenantId: "tenant-p",
    ownerAddress: "owner-p",
    nowSec,
  });

  const srv = createFtdpServer({
    store,
    apiKey: "pilot-op-key",
    jwtSecret,
    nowSec: () => nowSec,
  });

  const validObs = {
    unionId: UNION_ID,
    campaignLabel: "Q1 Running Intent Pilot",
    region: "US",
    cohortSize: 45,
    ftdpIntent: { impressions: 10000, clicks: 400, conversions: 40, spendUsd: 800 },
    baselineContextual: { impressions: 10000, clicks: 200, conversions: 16, spendUsd: 800 },
    piiFields: 0,
  };

  // Auth gating
  const rUnauth = await srv.handleRequest(
    "POST",
    "/v1/admin/pilots/observations",
    { "content-type": "application/json" },
    JSON.stringify(validObs),
    "127.0.0.1"
  );
  assert.equal(rUnauth.status, 401);

  const rUser = await srv.handleRequest(
    "POST",
    "/v1/admin/pilots/observations",
    { "content-type": "application/json", authorization: `Bearer ${userJwt}` },
    JSON.stringify(validObs),
    "127.0.0.1"
  );
  assert.equal(rUser.status, 403);

  const rAgent = await srv.handleRequest(
    "POST",
    "/v1/admin/pilots/observations",
    { "content-type": "application/json", "x-ftdp-agent-key": agentKey.rawKey },
    JSON.stringify(validObs),
    "127.0.0.1"
  );
  assert.equal(rAgent.status, 403);

  // k < 20 rejected
  const rLowK = await srv.handleRequest(
    "POST",
    "/v1/admin/pilots/observations",
    { "content-type": "application/json", "x-ftdp-api-key": "pilot-op-key" },
    JSON.stringify({ ...validObs, cohortSize: 19 }),
    "127.0.0.1"
  );
  assert.equal(rLowK.status, 400);
  assert.equal(JSON.parse(rLowK.body).error, "k_anonymity_violation");

  // PII key / non-zero piiFields / email rejected
  const rPiiKey = await srv.handleRequest(
    "POST",
    "/v1/admin/pilots/observations",
    { "content-type": "application/json", "x-ftdp-api-key": "pilot-op-key" },
    JSON.stringify({ ...validObs, userEmail: "alice@example.com" }),
    "127.0.0.1"
  );
  assert.equal(rPiiKey.status, 400);
  assert.equal(JSON.parse(rPiiKey.body).error, "pii_forbidden");

  const rPiiLabel = await srv.handleRequest(
    "POST",
    "/v1/admin/pilots/observations",
    { "content-type": "application/json", "x-ftdp-api-key": "pilot-op-key" },
    JSON.stringify({ ...validObs, campaignLabel: "pilot alice@example.com" }),
    "127.0.0.1"
  );
  assert.equal(rPiiLabel.status, 400);

  // Valid operator ingest
  const rOk = await srv.handleRequest(
    "POST",
    "/v1/admin/pilots/observations",
    { "content-type": "application/json", "x-ftdp-api-key": "pilot-op-key" },
    JSON.stringify(validObs),
    "127.0.0.1"
  );
  assert.equal(rOk.status, 201);

  const publicRes = await srv.handleRequest("GET", `/v1/pilots/attribution?unionId=${UNION_ID}`, {}, "", "127.0.0.1");
  assert.equal(publicRes.status, 200);
  const pub = JSON.parse(publicRes.body) as {
    dataStatus: string;
    livePilotRows: Array<{
      cohortSize: number;
      ftdpIntent: { ctr: number; cvr: number; cpaUsd: number };
      baselineContextual: { ctr: number; cvr: number; cpaUsd: number };
      lift: { ctrDeltaPct: number; cvrDeltaPct: number; cpaDeltaPct: number };
    }>;
  };
  assert.equal(pub.dataStatus, "live_pilot_data");
  assert.equal(pub.livePilotRows.length, 1);
  assert.equal(pub.livePilotRows[0].ftdpIntent.ctr, 0.04);
  assert.equal(pub.livePilotRows[0].ftdpIntent.cvr, 0.1);
  assert.equal(pub.livePilotRows[0].ftdpIntent.cpaUsd, 20);
  assert.equal(pub.livePilotRows[0].baselineContextual.cpaUsd, 50);
  assert.equal(pub.livePilotRows[0].lift.ctrDeltaPct, 100);
  assert.equal(pub.livePilotRows[0].lift.cpaDeltaPct, -60);

  // Filtered to a different union -> awaiting_pilot_data
  const otherRes = await srv.handleRequest("GET", "/v1/pilots/attribution?unionId=du_ai_training_verified", {}, "", "127.0.0.1");
  assert.equal(otherRes.status, 200);
  assert.equal(JSON.parse(otherRes.body).dataStatus, "awaiting_pilot_data");
});
