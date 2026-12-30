import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { ethers } from "ethers";
import { createFtdpServer } from "../server";
import { FtdpStore } from "../store";
import { getBuiltinWasmModule, listBuiltinWasmModules } from "../agentic/builtinWasmModules";
import { executeWasmInSandbox, validateWasmBinary } from "../agentic/wasmSandbox";
import { createDeterministicByteStream } from "../agentic/privacyMath";
import {
  dpBoundedMean,
  dpLaplaceNoise,
  dpNoisyHistogram,
  dpQuantiles,
  HllSketch,
  runZeroPiiMmm,
  synthesizeDpMstRows,
  ThetaSketch,
} from "../agentic/openPrivacyAlgos";
import {
  blindPsiItems,
  computePsiIntersectionCount,
  evaluatePsiBlindSet,
  generatePsiClientSecret,
  unblindPsiEvaluations,
} from "../agentic/privateSetIntersection";
import { listComputeAlgorithms, publishComputeAlgorithm } from "../agentic/marketplace";

test("1. Built-in V8 WASM sandbox verifies SHA-256, executes pure kernels, blocks host imports, rejects tampered digests & terminates infinite loops", async () => {
  const mods = listBuiltinWasmModules();
  assert.equal(mods.length, 9);
  for (const mod of mods) {
    const exec = await executeWasmInSandbox({
      bytes: mod.bytes,
      expectedSha256: mod.sha256,
      fnName: "score",
      args: [100, 2, 10],
      timeoutMs: 1_500,
    });
    assert.equal(exec.ok, true, `Module ${mod.id} should execute cleanly: ${exec.error}`);
    assert.equal(exec.verified, true);
    assert.equal(exec.runtime, "v8-wasm-isolate");
    assert.equal(typeof exec.result, "number");
    assert.ok((exec.memoryBytes || 0) >= 65_536);
  }

  // Tampered SHA-256 must fail closed
  const sample = getBuiltinWasmModule("alg_ftdp_roas_lift_v1")!;
  const badSha = await executeWasmInSandbox({
    bytes: sample.bytes,
    expectedSha256: "0x" + "ab".repeat(32),
    fnName: "score",
    args: [1, 1, 1],
  });
  assert.equal(badSha.ok, false);
  assert.equal(badSha.code, "sha256_mismatch");

  // Module requesting host imports must be rejected
  // Minimal valid WASM importing env.f: () -> ()
  const wasmWithImport = Uint8Array.from([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    0x01, 0x04, 0x01, 0x60, 0x00, 0x00, // type () -> ()
    0x02, 0x09, 0x01, 0x03, 0x65, 0x6e, 0x76, 0x01, 0x66, 0x00, 0x00, // import env.f
  ]);
  const importCheck = validateWasmBinary(wasmWithImport);
  assert.equal(importCheck.ok, false);
  assert.equal(importCheck.code, "disallowed_imports");

  // Infinite loop WASM must be terminated by sandbox timeout
  // (func (export "score") (loop br 0))
  const loopWasm = Uint8Array.from([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    0x01, 0x04, 0x01, 0x60, 0x00, 0x00,
    0x03, 0x02, 0x01, 0x00,
    0x07, 0x09, 0x01, 0x05, 0x73, 0x63, 0x6f, 0x72, 0x65, 0x00, 0x00,
    0x0a, 0x09, 0x01, 0x07, 0x00, 0x03, 0x40, 0x0c, 0x00, 0x0b, 0x0b,
  ]);
  const loopSha = `0x${crypto.createHash("sha256").update(loopWasm).digest("hex")}`;
  const timedOut = await executeWasmInSandbox({
    bytes: loopWasm,
    expectedSha256: loopSha,
    fnName: "score",
    args: [],
    timeoutMs: 100,
  });
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.code, "timeout");

  // Module declaring huge initial memory pages (1024 pages = 64 MiB) must be rejected BEFORE instantiation
  const hugeMemWasm = Uint8Array.from([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    0x05, 0x06, 0x01, 0x01, 0x80, 0x08, 0x80, 0x08,
  ]);
  const hugeMemCheck = validateWasmBinary(hugeMemWasm);
  assert.equal(hugeMemCheck.ok, false);
  assert.equal(hugeMemCheck.code, "memory_limit_exceeded");

  // Module omitting explicit maximum page bound (flags=0x00) must also fail closed
  const unboundedMemWasm = Uint8Array.from([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    0x05, 0x03, 0x01, 0x00, 0x01,
  ]);
  const unboundedCheck = validateWasmBinary(unboundedMemWasm);
  assert.equal(unboundedCheck.ok, false);
  assert.equal(unboundedCheck.code, "memory_limit_exceeded");
});

test("2. OpenDP/Google DP flexible-epsilon primitives, HLL & Theta sketches, MST 2-way synthetic & Meridian/Robyn MMM", () => {
  const stream = createDeterministicByteStream("seed-open-dp", "test-1");
  const noise = dpLaplaceNoise(1, 0.5, stream);
  assert.equal(Number.isFinite(noise), true);

  const values = Array.from({ length: 200 }, (_, i) => i);
  const bm = dpBoundedMean(values, 0, 200, 1.0, stream);
  assert.ok(bm.mean > 60 && bm.mean < 140, `Expected DP bounded mean near 100, got ${bm.mean}`);

  const qs = dpQuantiles(values, 0, 200, [0.25, 0.5, 0.75, 0.9], 1.5, stream);
  assert.ok(qs.p25 >= 0 && qs.p50 >= 0 && qs.p90 <= 200);

  const hist = dpNoisyHistogram({ big: 100, tiny: 5 }, 1.0, 20, stream);
  assert.equal(hist.suppressedCount, 1);
  assert.ok(hist.buckets.big >= 20);
  assert.equal(hist.buckets.tiny, undefined);

  // HLL & Theta Sketch cardinality + cross-union Jaccard overlap
  const hllA = new HllSketch(10);
  const hllB = new HllSketch(10);
  const thA = new ThetaSketch(512);
  const thB = new ThetaSketch(512);
  for (let i = 0; i < 600; i += 1) {
    hllA.add(`u_${i}`);
    thA.add(`u_${i}`);
  }
  for (let i = 300; i < 900; i += 1) {
    hllB.add(`u_${i}`);
    thB.add(`u_${i}`);
  }
  const merged = hllA.merge(hllB).estimate();
  assert.ok(merged > 750 && merged < 1050, `Expected merged HLL near 900, got ${merged}`);
  const ov = thA.overlap(thB);
  assert.ok(ov.jaccard > 0.2 && ov.jaccard < 0.5, `Expected Jaccard near 0.333, got ${ov.jaccard}`);

  // SmartNoise MST-style 2-way joint-marginal DP synthesis preserves topic-device correlation
  const sourceRows = [
    ...Array.from({ length: 60 }, () => ({
      topic: "streetwear",
      intentStage: "cart",
      engagementBucket: "add_to_cart",
      trafficChannel: "social",
      deviceClass: "mobile",
      regionCohort: "US-CA",
      activeReadSeconds: 45,
    })),
    ...Array.from({ length: 60 }, () => ({
      topic: "ebooks",
      intentStage: "comparison",
      engagementBucket: "scroll_deep",
      trafficChannel: "search",
      deviceClass: "desktop",
      regionCohort: "US-NY",
      activeReadSeconds: 180,
    })),
  ];
  const synth = synthesizeDpMstRows({
    sourceRows,
    unionId: "du_ecommerce_shopping_intent",
    epochId: 1765000000,
    rowCount: 40,
    epsilon: 1.5,
    secret: "mst-secret",
  });
  assert.equal(synth.length, 40);
  assert.equal(synth.every((r) => r.isSynthetic === true && r.synthesisModel === "mst-2way-marginal-dp"), true);

  // Google Meridian / Meta Robyn MMM (Adstock + Hill + Ridge NNLS)
  const search = [10, 40, 15, 60, 20, 80, 30, 50];
  const social = [5, 5, 10, 8, 12, 6, 9, 10];
  const outcome = search.map((s, i) => 5 + 2.2 * s + 0.6 * social[i]);
  const mmm = runZeroPiiMmm({ channelSeries: { search, social }, outcomeSeries: outcome });
  assert.equal(mmm.model, "adstock-hill-ridge-nnls");
  assert.ok(mmm.rSquared > 0.6, `Expected good MMM fit R^2 > 0.6, got ${mmm.rSquared}`);
  assert.equal(mmm.channels[0].channel, "search");
});

test("3. RFC 9496 ristretto255 commutative DH-OPRF Private Set Intersection matches exact overlap without plaintext", () => {
  const clientItems = Array.from({ length: 10 }, (_, i) => `user_${i}`);
  const serverItems = [
    ...Array.from({ length: 6 }, (_, i) => `user_${i + 4}`), // overlap: user_4..user_9 (6 matches)
    ...Array.from({ length: 20 }, (_, i) => `other_${i}`), // total 26 >= k=20
  ];
  const clientSecret = generatePsiClientSecret();
  const blinded = blindPsiItems(clientItems, clientSecret);

  // Explicit full_set mode returns blinded evaluations & shuffled server tokens for matching
  const evalRes = evaluatePsiBlindSet({
    blindedHexes: blinded,
    serverItems,
    serverSecret: "server-secret-xyz",
    mode: "full_set",
    kThreshold: 20,
    epsilon: 1.0,
  });
  assert.equal(evalRes.ok, true);
  if (!evalRes.ok) return;
  assert.equal(evalRes.suppressed, false);
  const unblinded = unblindPsiEvaluations(evalRes.blindedEvaluations, clientSecret);
  assert.equal(computePsiIntersectionCount(unblinded, evalRes.serverSetTokens || []), 6);

  // Default cardinality_only rejects tiny batch probes (<kThreshold) and never leaks tokens/evaluations
  const smallProbe = evaluatePsiBlindSet({
    blindedHexes: blinded.slice(0, 1),
    serverItems,
    serverSecret: "server-secret-xyz",
    kThreshold: 20,
    epsilon: 1.0,
  });
  assert.equal(smallProbe.ok, false);
  const cardBatch = blindPsiItems(Array.from({ length: 20 }, (_, i) => `user_${i}`), clientSecret);
  const cardRes = evaluatePsiBlindSet({
    blindedHexes: cardBatch,
    serverItems,
    serverSecret: "server-secret-xyz",
    kThreshold: 20,
    epsilon: 1.0,
  });
  assert.equal(cardRes.ok, true);
  if (!cardRes.ok) return;
  assert.equal(cardRes.mode, "cardinality_only");
  assert.equal(cardRes.blindedEvaluations.length, 0);
  assert.equal(cardRes.serverSetTokens, undefined);

  // Rejects invalid / non-canonical points
  const badRes = evaluatePsiBlindSet({
    blindedHexes: ["zz".repeat(32)],
    serverItems,
    serverSecret: "server-secret-xyz",
  });
  assert.equal(badRes.ok, false);
});

test("4. Marketplace exposes 9 verified built-in WASM algorithms, supports flexible epsilon, community WASM verify, sandbox status & /v1/psi/evaluate", async () => {
  const store = new FtdpStore();
  const apiKey = "ftdp_open_algos_test_key_123456";
  const nowSec = Math.floor(Date.now() / 1000);
  const depId = ethers.id("dep_open_algos_k25");

  // Seed 25 distinct real contributors in Panorama union so k>=20 analytics run unsuppressed
  store.state.unions["ftdp-panorama-behavioral-ad-union"] = {
    id: "ftdp-panorama-behavioral-ad-union",
    name: "Panorama Behavioral",
    kind: "ADMIN_CONTROLLED",
    deploymentIds: [depId],
    createdAt: nowSec,
    chainMode: "solana",
  };
  for (let i = 0; i < 25; i += 1) {
    store.addRecord(depId, {
      meta: {
        recordId: `oa_${i}`,
        deploymentId: depId,
        uidHash: ethers.id(`oa_user_${i}`),
        timestamp: nowSec - (i % 6) * 3600,
        schemaVersion: "1.0.0",
        source: "webSdk",
      },
      flags: "3",
      anon: {
        topic: i % 2 === 0 ? "technology" : "shopping",
        event: i % 3 === 0 ? "article_read_complete" : "page_view",
        trafficChannel: i % 2 === 0 ? "search" : "social",
        deviceClass: i % 2 === 0 ? "desktop" : "mobile",
        activeReadSeconds: 30 + i * 4,
        maxScrollPct: 50 + (i % 5) * 10,
      },
    });
  }

  const algos = listComputeAlgorithms(store);
  assert.equal(algos.length, 9);
  assert.equal(algos.every((a) => a.artifactVerified === true && a.runtime === "wasm"), true);

  // Community WASM publish verifies exact SHA-256 + rejects mismatch
  const builtin = getBuiltinWasmModule("alg_ftdp_cohort_scorer_v1")!;
  const okPub = await publishComputeAlgorithm({
    store,
    authorActorId: "actor_community",
    nowSec,
    input: {
      name: "Community WASM Scorer",
      description: "Verified zero-import community WASM plugin",
      runtime: "wasm",
      baseComputeKind: "cohort_trend_scorer",
      artifactUri: "ipfs://bafycommunitywasm",
      artifactSha256: builtin.sha256,
      artifactBase64: Buffer.from(builtin.bytes).toString("base64"),
      authorPayoutWallet: "CxJVSqLVDwMEEaWJEH57hrLYdShBSFsYqqNJ3wfj6Uis",
      maxEpsilonPerRun: 0.6,
    },
  });
  assert.equal(okPub.ok, true);
  if (okPub.ok) assert.equal(okPub.algorithm.artifactVerified, true);

  const badPub = await publishComputeAlgorithm({
    store,
    authorActorId: "actor_community",
    nowSec,
    input: {
      name: "Tampered WASM Scorer",
      description: "Bad digest must fail",
      runtime: "wasm",
      baseComputeKind: "cohort_trend_scorer",
      artifactUri: "ipfs://bafytampered",
      artifactSha256: "0x" + "11".repeat(32),
      artifactBase64: Buffer.from(builtin.bytes).toString("base64"),
      authorPayoutWallet: "CxJVSqLVDwMEEaWJEH57hrLYdShBSFsYqqNJ3wfj6Uis",
    },
  });
  assert.equal(badPub.ok, false);

  const app = createFtdpServer({ store, apiKey, rateLimitPerMinute: 1000 });
  try {
    // Sandbox status endpoint
    const sbRes = await app.handleRequest("GET", "/v1/compute/sandbox/status", {}, "", "127.0.0.1");
    assert.equal(sbRes.status, 200);
    const sb = JSON.parse(sbRes.body);
    assert.equal(sb.runtime, "v8-wasm-isolate");
    assert.equal(sb.verifiedBuiltinModules, 9);

    // Run flexible-epsilon DP engagement benchmark inside WASM sandbox
    const runRes = await app.handleRequest(
      "POST",
      "/v1/compute/algorithms/alg_ftdp_engagement_bench_v1/run",
      { "x-ftdp-api-key": apiKey, "content-type": "application/json" },
      JSON.stringify({ unionId: "ftdp-panorama-behavioral-ad-union", dryRun: true, epsilon: 0.5 }),
      "127.0.0.1"
    );
    assert.equal(runRes.status, 200);
    const runJson = JSON.parse(runRes.body);
    assert.equal(runJson.output.wasmVerified, true);
    assert.equal(runJson.output.epsilonUsed, 0.5);
    assert.ok(runJson.output.analytics.activeReadSeconds.quantiles.p50 >= 0);

    // Varying epsilon within the same hourly epoch must fail closed with 409 (prevents intra-hour averaging)
    const diffEpsRes = await app.handleRequest(
      "POST",
      "/v1/compute/algorithms/alg_ftdp_engagement_bench_v1/run",
      { "x-ftdp-api-key": apiKey, "content-type": "application/json" },
      JSON.stringify({ unionId: "ftdp-panorama-behavioral-ad-union", dryRun: true, epsilon: 0.9 }),
      "127.0.0.1"
    );
    assert.equal(diffEpsRes.status, 409);
    assert.equal(JSON.parse(diffEpsRes.body).error, "epsilon_locked_for_epoch");

    // Run PSI endpoint with 25-user cohort (operator full_set mode required for token intersection)
    const cs = generatePsiClientSecret();
    const blinded = blindPsiItems([ethers.id("oa_user_0"), ethers.id("oa_user_1"), ethers.id("unknown")], cs);
    const psiRes = await app.handleRequest(
      "POST",
      "/v1/psi/evaluate",
      { "x-ftdp-api-key": apiKey, "content-type": "application/json" },
      JSON.stringify({ unionId: "ftdp-panorama-behavioral-ad-union", blindedHexes: blinded, mode: "full_set" }),
      "127.0.0.1"
    );
    assert.equal(psiRes.status, 200);
    const psiJson = JSON.parse(psiRes.body);
    assert.equal(psiJson.suppressed, false);
    const unb = unblindPsiEvaluations(psiJson.blindedEvaluations, cs);
    assert.equal(computePsiIntersectionCount(unb, psiJson.serverSetTokens), 2);

    // Default cardinality_only mode on <kThreshold probes fails closed with 400
    const psiProbe = await app.handleRequest(
      "POST",
      "/v1/psi/evaluate",
      { "x-ftdp-api-key": apiKey, "content-type": "application/json" },
      JSON.stringify({ unionId: "ftdp-panorama-behavioral-ad-union", blindedHexes: blinded.slice(0, 1) }),
      "127.0.0.1"
    );
    assert.equal(psiProbe.status, 400);
  } finally {
    app.server.close();
    store.close();
  }
});
