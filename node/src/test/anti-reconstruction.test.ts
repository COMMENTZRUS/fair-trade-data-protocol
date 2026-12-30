import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { ethers } from "ethers";
import { createFtdpServer } from "../server";
import { FtdpStore } from "../store";
import { ensureAgenticState } from "../agentic/agenticStore";
import {
  createDeterministicByteStream,
  DEFAULT_DP_DELTA,
  epsilonDeltaToRho,
  rhoToEpsilon,
  sampleDiscreteGaussian,
} from "../agentic/privacyMath";
import { buildZeroPiiCohortPayload, handleX402UnionQuery } from "../agentic/x402";
import { buildLightNodeNetworkHealth, ingestPassportBatchSignals } from "../agentic/passport";
import { PublisherSybilLimiter } from "../agentic/piiGuard";

function sha256Hex(v: string): string {
  return crypto.createHash("sha256").update(v, "utf8").digest("hex");
}

function makeRows(prefix: string, count: number, start = 0) {
  const rows = [];
  for (let i = start; i < start + count; i++) {
    rows.push({
      keyHash: sha256Hex(`${prefix}:${i}`),
      segment: "outdoor-runners",
      topic: "running-shoes",
      converted: i % 2 === 0,
      revenueUsdc: 100,
      dwellSeconds: 45,
      scrollPct: 80,
      returning: i % 3 === 0,
    });
  }
  return rows;
}

async function createAgentKey(
  fetchImpl: typeof fetch,
  apiKey: string,
  name: string,
  tenantId: string
): Promise<string> {
  const res = await fetchImpl("http://ftdp.local/v1/agents/keys", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-api-key": apiKey },
    body: JSON.stringify({
      name,
      tenantId,
      scopes: ["read:catalog", "query:union", "write:signals", "manage:union"],
    }),
  });
  assert.equal(res.status, 201);
  const body = (await res.json()) as { key?: string; apiKey?: string };
  return (body.key || body.apiKey)!;
}

test("privacyMath: exact Discrete Gaussian mean, variance, determinism, and zCDP round-trip", () => {
  // 1. zCDP conversion round-trip
  for (const eps of [0.25, 0.5, 1.0, 2.0, 3.0]) {
    const rho = epsilonDeltaToRho(eps, DEFAULT_DP_DELTA);
    assert.ok(rho > 0);
    const back = rhoToEpsilon(rho, DEFAULT_DP_DELTA);
    assert.ok(Math.abs(back - eps) < 1e-6, `Expected round-trip ${eps}, got ${back}`);
  }

  // 2. Determinism from HMAC DRBG
  const s1 = createDeterministicByteStream("test-secret-1", "ctx-a");
  const s2 = createDeterministicByteStream("test-secret-1", "ctx-a");
  const s3 = createDeterministicByteStream("test-secret-1", "ctx-b");
  const d1 = Array.from({ length: 15 }, () => sampleDiscreteGaussian(25, s1));
  const d2 = Array.from({ length: 15 }, () => sampleDiscreteGaussian(25, s2));
  const d3 = Array.from({ length: 15 }, () => sampleDiscreteGaussian(25, s3));
  assert.deepEqual(d1, d2);
  assert.notDeepEqual(d1, d3);

  // 3. Empirical mean ≈ 0 and variance ≈ sigma^2 = 25
  const rng = createDeterministicByteStream("stat-secret", "mean-var-check");
  const n = 2000;
  let sum = 0;
  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const z = sampleDiscreteGaussian(25, rng);
    assert.ok(Number.isInteger(z), "Discrete Gaussian sample must be an integer");
    sum += z;
    sumSq += z * z;
  }
  const mean = sum / n;
  const variance = sumSq / n - mean * mean;
  assert.ok(Math.abs(mean) < 0.7, `Expected mean near 0, got ${mean}`);
  assert.ok(variance > 18 && variance < 34, `Expected variance near 25, got ${variance}`);

  // 4. High-sensitivity smoke check (sigma^2 = 2e9) runs fast and stays integer-valued
  const hiStart = Date.now();
  const hiSamples = Array.from({ length: 20 }, () => sampleDiscreteGaussian(2e9, rng));
  assert.ok(Date.now() - hiStart < 1000, "High-sensitivity sampling must stay well under 1s");
  assert.ok(hiSamples.every((z) => Number.isInteger(z)));
});

test("x402 strict anti-reconstruction: frozen hourly epoch, 50-query determinism, exact topic slug, and contribution clamp", async () => {
  const store = new FtdpStore();
  ensureAgenticState(store);
  const depId = "dep_anti_recon_x402";
  const unionId = "ftdp-panorama-behavioral-ad-union";
  store.state.deployments[depId] = {
    id: depId,
    name: "Anti-Recon Site",
    ownerAddress: "0x000000000000000000000000000000000000dEaD",
    allowedOrigins: ["https://example.org"],
    optInSchema: [],
    createdAt: 1700000000,
    updatedAt: 1700000000,
  } as any;
  store.state.unions[unionId] = {
    id: unionId,
    name: "Panorama Behavioral",
    deploymentIds: [depId],
    createdAt: 1700000000,
    updatedAt: 1700000000,
  } as any;

  const baseSec = 1735000000;
  const recs: any[] = [];
  // 24 distinct users on running-shoes (survives k=20), 1 prolific user with 10 events clamped to 3
  for (let u = 0; u < 24; u++) {
    const eventsForUser = u === 0 ? 10 : 1;
    for (let e = 0; e < eventsForUser; e++) {
      recs.push({
        meta: {
          recordId: `r_${u}_${e}`,
          uidHash: `0x${sha256Hex(`user:${u}`)}`,
          timestamp: baseSec + e,
          deploymentId: depId,
        },
        flags: "1",
        anon: {
          topic: "running-shoes",
          event: "page_view",
          trafficChannel: "organic",
          deviceClass: "desktop",
          region: "US",
          activeReadSeconds: 60,
        },
      });
    }
  }
  // 15 users on mid-cohort (must be suppressed under new k=20 floor!)
  for (let u = 50; u < 65; u++) {
    recs.push({
      meta: {
        recordId: `mid_${u}`,
        uidHash: `0x${sha256Hex(`user:${u}`)}`,
        timestamp: baseSec,
        deploymentId: depId,
      },
      flags: "1",
      anon: { topic: "small-cohort", event: "mid_event" },
    });
  }
  // 2 users on rare-topic (must be suppressed in strict mode)
  for (let u = 100; u < 102; u++) {
    recs.push({
      meta: {
        recordId: `rare_${u}`,
        uidHash: `0x${sha256Hex(`user:${u}`)}`,
        timestamp: baseSec,
        deploymentId: depId,
      },
      flags: "1",
      anon: { topic: "rare-topic", event: "rare_event" },
    });
  }
  store.state.anonRecords[depId] = recs;

  // Standard mode: exact topic match (no substring "running" -> "running-shoes") + cap 10 -> 3 (23*1 + 3 = 26)
  const stdSub = buildZeroPiiCohortPayload(store, unionId, "running", {
    nowSec: baseSec,
    antiReconstructionStrict: false,
  });
  assert.equal(stdSub.totalConsentedSignals, 0, "Substring topic probe must not match running-shoes");

  const stdExact = buildZeroPiiCohortPayload(store, unionId, "running-shoes", {
    nowSec: baseSec,
    antiReconstructionStrict: false,
  });
  assert.equal(stdExact.totalConsentedSignals, 26, "User contribution clamp must cap user 0 from 10 down to 3");
  assert.equal(stdExact.privacyGuarantees.antiReconstructionMode, "standard");

  // Strict mode: 50 repeated queries return byte-identical frozen epoch snapshot with quantized freshness
  const first = buildZeroPiiCohortPayload(store, unionId, undefined, {
    nowSec: baseSec,
    antiReconstructionStrict: true,
  });
  assert.equal(first.privacyGuarantees.antiReconstructionMode, "strict");
  assert.equal(first.privacyGuarantees.mechanism, "discrete-gaussian-zcdp");
  assert.equal(first.privacyGuarantees.kThreshold, 20);
  assert.equal(first.freshnessTimestamp, Math.floor(baseSec / 3600) * 3600);
  assert.ok(first.privacyGuarantees.suppressedBuckets >= 2, "Small (<20) and rare buckets must be suppressed");
  assert.ok(!first.topCategories.some((c) => c.category === "rare-topic"), "rare-topic must never appear");
  assert.ok(!first.topCategories.some((c) => c.category === "small-cohort"), "small-cohort (15 < 20) must be suppressed");

  // Cross-epoch rolling 7-day budget blocks patient hour-over-hour averaging after 6 distinct epochs
  const { checkAndConsumeCrossEpochBudget } = await import("../agentic/x402");
  for (let h = 0; h < 6; h++) {
    const draw = checkAndConsumeCrossEpochBudget(store, {
      unionId,
      topicFilter: "running-shoes",
      buyerKey: "patient-attacker",
      nowSec: baseSec + h * 3600,
      strict: true,
    });
    assert.equal(draw.allowed, true);
    // Repeat query inside the same hour costs zero extra budget
    const repeat = checkAndConsumeCrossEpochBudget(store, {
      unionId,
      topicFilter: "running-shoes",
      buyerKey: "patient-attacker",
      nowSec: baseSec + h * 3600 + 120,
      strict: true,
    });
    assert.equal(repeat.allowed, true);
    assert.equal(repeat.distinctEpochsUsed, h + 1);
  }
  const blockedHour7 = checkAndConsumeCrossEpochBudget(store, {
    unionId,
    topicFilter: "running-shoes",
    buyerKey: "patient-attacker",
    nowSec: baseSec + 6 * 3600,
    strict: true,
  });
  assert.equal(blockedHour7.allowed, false);
  assert.equal(blockedHour7.error, "cross_epoch_privacy_budget_exhausted");
  // After 7-day rolling window expires, budget resets cleanly
  const afterWindow = checkAndConsumeCrossEpochBudget(store, {
    unionId,
    topicFilter: "running-shoes",
    buyerKey: "patient-attacker",
    nowSec: baseSec + 7 * 86_400 + 60,
    strict: true,
  });
  assert.equal(afterWindow.allowed, true);

  for (let i = 0; i < 49; i++) {
    const again = buildZeroPiiCohortPayload(store, unionId, undefined, {
      nowSec: baseSec + i,
      antiReconstructionStrict: true,
    });
    assert.deepEqual(again, first, `Repeated query #${i + 2} must return identical frozen snapshot`);
  }

  // Invalid topic filter slug rejected with 400 invalid_topic_filter
  const invalidRes = await handleX402UnionQuery({
    store,
    unionId,
    topicFilter: "running.*",
    headers: {},
    agentKey: null,
    actorId: "actor-test",
    nowSec: baseSec,
    signingSecret: "test-secret",
    antiReconstructionStrict: true,
  });
  assert.equal(invalidRes.status, 400);
  assert.equal(invalidRes.body.error, "invalid_topic_filter");
});

test("/v1/compute/jobs strict mode enforces k>=10, Discrete Gaussian DP, and hourly rho budget 429", async () => {
  const store = new FtdpStore();
  const apiKey = "ftdp_op_compute_anti_recon";
  const nowSec = 1735000000;
  const srv = createFtdpServer({
    store,
    apiKey,
    jwtSecret: "jwt-compute-anti-recon",
    antiReconstructionStrict: true,
    nowSec: () => nowSec,
  });

  const smallDep = ethers.keccak256(ethers.toUtf8Bytes("dep_small_compute"));
  const largeDep = ethers.keccak256(ethers.toUtf8Bytes("dep_large_compute"));
  const grantee = "0x00000000000000000000000000000000000000AA";
  store.state.deployments[smallDep] = {
    id: smallDep,
    name: "Small",
    ownerAddress: grantee,
    allowedOrigins: ["https://small.example"],
    optInSchema: [],
    createdAt: nowSec,
    updatedAt: nowSec,
  } as any;
  store.state.deployments[largeDep] = {
    id: largeDep,
    name: "Large",
    ownerAddress: grantee,
    allowedOrigins: ["https://large.example"],
    optInSchema: [],
    createdAt: nowSec,
    updatedAt: nowSec,
  } as any;

  store.state.anonRecords[smallDep] = Array.from({ length: 4 }, (_, i) => ({
    meta: { recordId: `s_${i}`, uidHash: `0x${sha256Hex(`su:${i}`)}`, timestamp: nowSec, deploymentId: smallDep },
    flags: "1",
    anon: { topic: "finance", score: 5 },
  })) as any;

  store.state.anonRecords[largeDep] = Array.from({ length: 25 }, (_, i) => ({
    meta: { recordId: `l_${i}`, uidHash: `0x${sha256Hex(`lu:${i}`)}`, timestamp: nowSec, deploymentId: largeDep },
    flags: "1",
    anon: { topic: "finance", score: 4 },
  })) as any;

  // Small cohort (<20 users) suppressed
  const smallRes = await srv.fetchImpl("http://ftdp.local/v1/compute/jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-api-key": apiKey },
    body: JSON.stringify({ deploymentId: smallDep, granteeAddress: grantee, algorithm: "topic_counts" }),
  });
  assert.equal(smallRes.status, 200);
  const smallJson = (await smallRes.json()) as any;
  assert.equal(smallJson.result.suppressed, true);
  assert.equal(smallJson.result.eligibleRecords, 0);

  // Large cohort returns Discrete Gaussian zCDP result, then exhausts hourly budget with 429
  let hit429 = false;
  for (let i = 0; i < 40; i++) {
    const res = await srv.fetchImpl("http://ftdp.local/v1/compute/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-ftdp-api-key": apiKey },
      body: JSON.stringify({ deploymentId: largeDep, granteeAddress: grantee, algorithm: "topic_counts" }),
    });
    if (i === 0) {
      assert.equal(res.status, 200);
      const j = (await res.json()) as any;
      assert.equal(j.result.privacyGuarantees.mechanism, "discrete-gaussian-zcdp");
      assert.ok(j.result.privacyGuarantees.rhoSpent > 0);
    } else if (res.status === 429) {
      const j = (await res.json()) as any;
      assert.equal(j.error, "compute_privacy_budget_exhausted");
      hit429 = true;
      break;
    }
  }
  assert.equal(hit429, true, "Expected hourly compute zCDP budget exhaustion to return 429");
});

test("Clean Rooms: auto hashingSalt, Discrete Gaussian zCDP, delta-probe 409, per-key odometer 429 & DP downgrade 403", async () => {
  const store = new FtdpStore();
  const apiKey = "ftdp_op_dcr_anti_recon";
  const srv = createFtdpServer({
    store,
    apiKey,
    jwtSecret: "jwt-dcr-anti-recon",
  });
  const fetchImpl = srv.fetchImpl;
  const keyA = await createAgentKey(fetchImpl, apiKey, "Partner A", "org_a");
  const keyB = await createAgentKey(fetchImpl, apiKey, "Partner B", "org_b");

  // Helper to create room + invite partner B
  async function createAndPairRoom(opts: {
    name: string;
    dp: boolean;
    maxBudget: number;
    epsPerQuery: number;
    rowsA: any[];
    rowsB: any[];
  }) {
    const createRes = await fetchImpl("http://ftdp.local/v1/clean-rooms", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${keyA}` },
      body: JSON.stringify({
        name: opts.name,
        complianceProfile: "Custom-MSA",
        minCohortSize: 10,
        differentialPrivacyEnabled: opts.dp,
        epsilonPerQuery: opts.epsPerQuery,
        maxEpsilonBudget: opts.maxBudget,
        pricePerQueryUsdc: 10,
      }),
    });
    assert.equal(createRes.status, 201);
    const created = ((await createRes.json()) as { data: any }).data;
    assert.match(created.hashingSalt || "", /^ftdp_salt_[a-f0-9]{32}$/, "Room must auto-generate 256-bit hashingSalt");

    const invRes = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${created.id}/invites`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${keyA}` },
      body: JSON.stringify({ role: "contributor" }),
    });
    assert.equal(invRes.status, 201);
    const invCode = ((await invRes.json()) as { inviteCode: string }).inviteCode;

    const joinRes = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${created.id}/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${keyB}` },
      body: JSON.stringify({ inviteCode: invCode }),
    });
    assert.equal(joinRes.status, 200);

    const dsARes = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${created.id}/datasets`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${keyA}` },
      body: JSON.stringify({ name: "Cohort A", hashedRows: opts.rowsA }),
    });
    assert.equal(dsARes.status, 201);

    const dsBRes = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${created.id}/datasets`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${keyB}` },
      body: JSON.stringify({ name: "Cohort B", hashedRows: opts.rowsB }),
    });
    assert.equal(dsBRes.status, 201);

    return created;
  }

  const rowsA100 = makeRows("shared-key", 100);
  const rowsA99 = rowsA100.slice(0, 99);
  const rowsB100 = makeRows("shared-key", 100);
  const rowsB99 = makeRows("shared-key", 99, 1);

  // 1. Room 1: discrete-gaussian-zcdp + delta-probe 409 rejection + exhaust budget (2 x 0.5 = 1.0)
  const room1 = await createAndPairRoom({
    name: "Odometer Room 1",
    dp: true,
    maxBudget: 1.0,
    epsPerQuery: 0.5,
    rowsA: rowsA100,
    rowsB: rowsB100,
  });

  // Near-duplicate re-upload by same partner -> 409 delta_probe_rejected
  const probeRes = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${room1.id}/datasets`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${keyA}` },
    body: JSON.stringify({ name: "Delta Probe 99", hashedRows: rowsA99 }),
  });
  assert.equal(probeRes.status, 409);
  const probeJson = (await probeRes.json()) as any;
  assert.match(probeJson.error || "", /delta_probe_rejected/i);

  // Padded re-upload (drop 1 target row + add 150 dummy rows to evade Jaccard < 0.90) -> 409 padded_reupload_rejected
  const paddedRows = [...rowsA99, ...makeRows("dummy-pad", 150)];
  const padRes = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${room1.id}/datasets`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${keyA}` },
    body: JSON.stringify({ name: "Padded Probe 249", hashedRows: paddedRows }),
  });
  assert.equal(padRes.status, 409);
  const padJson = (await padRes.json()) as any;
  assert.match(padJson.error || "", /padded_reupload_rejected/i);

  for (let i = 0; i < 2; i++) {
    const runRes = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${room1.id}/jobs`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${keyA}` },
      body: JSON.stringify({ algorithm: "audience_overlap" }),
    });
    assert.equal(runRes.status, 200);
    const runJson = (await runRes.json()) as any;
    assert.equal(runJson.data.differentialPrivacy.mechanism, "discrete-gaussian-zcdp");
    assert.equal(runJson.data.differentialPrivacy.delta, DEFAULT_DP_DELTA);
    assert.ok(runJson.data.differentialPrivacy.rhoSpent > 0);
  }

  // 2. Room 2: brand new room with 1-row perturbation on BOTH sides (fresh Merkle roots) -> 429 individual_privacy_budget_exhausted
  const room2 = await createAndPairRoom({
    name: "Odometer Room 2",
    dp: true,
    maxBudget: 1.0,
    epsPerQuery: 0.5,
    rowsA: rowsA99,
    rowsB: rowsB99,
  });
  const exhaustRes = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${room2.id}/jobs`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${keyA}` },
    body: JSON.stringify({ algorithm: "audience_overlap" }),
  });
  assert.equal(exhaustRes.status, 429);
  const exhaustJson = (await exhaustRes.json()) as any;
  assert.match(exhaustJson.error || "", /individual_privacy_budget_exhausted/i);

  // 3. Room 3: brand new non-DP room with overlapping keys (fresh Merkle roots) -> 403 dp_downgrade_forbidden
  const room3 = await createAndPairRoom({
    name: "Downgrade Attempt Room",
    dp: false,
    maxBudget: 1.0,
    epsPerQuery: 0.5,
    rowsA: rowsA99,
    rowsB: rowsB99,
  });
  const downRes = await fetchImpl(`http://ftdp.local/v1/clean-rooms/${room3.id}/jobs`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${keyA}` },
    body: JSON.stringify({ algorithm: "audience_overlap" }),
  });
  assert.equal(downRes.status, 403);
  const downJson = (await downRes.json()) as any;
  assert.match(downJson.error || "", /dp_downgrade_forbidden/i);
});

test("Passport batch-signals tracks edge-ldp-krr privacyMode and validates edgeEpsilon", () => {
  const store = new FtdpStore();
  ensureAgenticState(store);
  const limiter = new PublisherSybilLimiter(1000, 60_000);
  const nowSec = 1735000000;

  const badMode = ingestPassportBatchSignals({
    store,
    sybilLimiter: limiter,
    nowSec,
    rawBody: {
      nodeId: "node_abcdef1234567890",
      unionIds: ["ftdp-panorama-behavioral-ad-union"],
      consentGranted: true,
      piiFields: 0,
      privacyMode: "weak-mode",
      items: [{ topic: "running-shoes", count: 2 }],
    },
  });
  assert.equal(badMode.ok, false);
  assert.equal(badMode.status, 400);

  const badEps = ingestPassportBatchSignals({
    store,
    sybilLimiter: limiter,
    nowSec,
    rawBody: {
      nodeId: "node_abcdef1234567890",
      unionIds: ["ftdp-panorama-behavioral-ad-union"],
      consentGranted: true,
      piiFields: 0,
      privacyMode: "edge-ldp-krr",
      edgeEpsilon: 99,
      items: [{ topic: "running-shoes", count: 2 }],
    },
  });
  assert.equal(badEps.ok, false);
  assert.equal(badEps.status, 400);

  const okRes = ingestPassportBatchSignals({
    store,
    sybilLimiter: limiter,
    nowSec,
    rawBody: {
      nodeId: "node_abcdef1234567890",
      unionIds: ["ftdp-panorama-behavioral-ad-union"],
      consentGranted: true,
      piiFields: 0,
      privacyMode: "edge-ldp-krr",
      edgeEpsilon: 3.0,
      items: [{ topic: "running-shoes", count: 2 }],
    },
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.status, 201);
  assert.equal(okRes.payload.privacyMode, "edge-ldp-krr");

  const health = buildLightNodeNetworkHealth(store, nowSec);
  assert.equal(health.edgeDpProtectedBatches, 1);
});

test("Public context-pack, chat, and free sample use frozen daily snapshots without triggering cross-epoch 429 lockout", async () => {
  const store = new FtdpStore();
  let mockNowSec = Math.floor(1798502400 / 86_400) * 86_400 + 3600; // 01:00 UTC
  const srv = createFtdpServer({
    store,
    apiKey: "ftdp_op_public_daily",
    jwtSecret: "jwt-public-daily",
    antiReconstructionStrict: true,
    nowSec: () => mockNowSec,
  });

  let firstSampleSnapshot: unknown;
  for (let hour = 0; hour < 10; hour++) {
    mockNowSec = Math.floor(1798502400 / 86_400) * 86_400 + (hour + 1) * 3600;
    const packRes = await srv.handleRequest(
      "GET",
      "/v1/unions/ftdp-panorama-behavioral-ad-union/context-pack",
      { host: "ftdp-node-production.up.railway.app" },
      "",
      "203.0.113.42"
    );
    assert.equal(packRes.status, 200, `context-pack must never 429 at hour ${hour}`);

    const sampleRes = await srv.handleRequest(
      "GET",
      "/v1/x402/unions/ftdp-panorama-behavioral-ad-union/sample",
      { host: "ftdp-node-production.up.railway.app" },
      "",
      "203.0.113.42"
    );
    assert.equal(sampleRes.status, 200, `free sample must never 429 at hour ${hour}`);
    const sampleJson = JSON.parse(sampleRes.body) as { preview: { privacyGuarantees: { epochDurationSec: number } } };
    assert.equal(sampleJson.preview.privacyGuarantees.epochDurationSec, 86_400);
    if (hour === 0) firstSampleSnapshot = sampleJson.preview;
    else assert.deepEqual(sampleJson.preview, firstSampleSnapshot, "Same UTC day must serve identical frozen sample snapshot");

    const chatRes = await srv.handleRequest(
      "POST",
      "/v1/unions/ftdp-panorama-behavioral-ad-union/chat",
      { host: "ftdp-node-production.up.railway.app", "content-type": "application/json" },
      JSON.stringify({ message: "What is inside this union?" }),
      "203.0.113.42"
    );
    assert.equal(chatRes.status, 200, `public chat must never cross-epoch 429 at hour ${hour}`);
  }
});
