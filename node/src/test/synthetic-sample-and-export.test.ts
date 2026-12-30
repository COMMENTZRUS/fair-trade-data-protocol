import test from "node:test";
import assert from "node:assert/strict";
import { createFtdpServer } from "../server";
import { FtdpStore } from "../store";
import { ensureAgenticState } from "../agentic/agenticStore";
import { ensureDefaultComputeAlgorithms } from "../agentic/marketplace";

test("Synthetic sample previews (all 5 unions) & k>=20 fail-closed paid dp_synthetic_export C2D algorithm", async () => {
  const prevFoundationWallet = process.env.FTDP_FOUNDATION_WALLET;
  process.env.FTDP_FOUNDATION_WALLET = "dga7yi2pqYoMghGa21GrikdGiHNXZirx9gKSHfGRFmr";
  try {
    const store = new FtdpStore();
    const ecomDepId = "0x" + "11".repeat(32);
    const sparseDepId = "0x" + "22".repeat(32);
    const nowSec = Math.floor(Date.now() / 1000);

    store.state.unions["du_ecommerce_shopping_intent"] = {
      id: "du_ecommerce_shopping_intent",
      name: "E-Commerce & Shopping Intent",
      kind: "ADMIN_CONTROLLED",
      deploymentIds: [ecomDepId],
      createdAt: nowSec - 86_400,
    };
    store.state.unions["du_ugc_creator_trends"] = {
      id: "du_ugc_creator_trends",
      name: "Creator & Community Trends",
      kind: "ADMIN_CONTROLLED",
      deploymentIds: [sparseDepId],
      createdAt: nowSec - 86_400,
    };

    ensureAgenticState(store);
    const algs = ensureDefaultComputeAlgorithms(store);
    assert.ok(algs.alg_ftdp_dp_synthetic_v1, "Expected curated dp_synthetic_export algorithm");
    assert.equal(algs.alg_ftdp_dp_synthetic_v1.pricePerRunUsdc, 10.0);
    assert.equal(algs.alg_ftdp_dp_synthetic_v1.minKFloor, 20);
    assert.equal(algs.alg_ftdp_dp_synthetic_v1.baseComputeKind, "dp_synthetic_export");
    assert.equal(algs.alg_ftdp_dp_synthetic_v1.authorPayoutWallet, "dga7yi2pqYoMghGa21GrikdGiHNXZirx9gKSHfGRFmr");

    // Sparse union: 15 real actors + 10 syntheticCohort backfills MUST STILL fail closed (< 20 real actors)
    for (let i = 0; i < 15; i += 1) {
      store.addRecord(sparseDepId, {
        meta: {
          recordId: `real-sparse-${i}`,
          deploymentId: sparseDepId,
          uidHash: "0x" + (i + 1).toString(16).padStart(64, "0"),
          schemaVersion: "1.0.0",
          timestamp: nowSec - 60,
          source: "webSdk",
        },
        flags: "11",
        anon: { topic: "creator-discussion", engagementBucket: "comment", trafficChannel: "direct", deviceClass: "desktop", region: "US" },
      });
    }
    for (let i = 0; i < 10; i += 1) {
      store.addRecord(sparseDepId, {
        meta: {
          recordId: `syn-backfill-${i}`,
          deploymentId: sparseDepId,
          uidHash: "0x" + (i + 100).toString(16).padStart(64, "0"),
          schemaVersion: "1.0.0",
          timestamp: nowSec - 50,
          source: "csvImport",
        },
        flags: "11",
        anon: { topic: "creator-discussion", engagementBucket: "comment", syntheticCohort: true },
      });
    }

    // Populated ecommerce union: 25 real distinct consented actors (>= k=20)
    for (let i = 0; i < 25; i += 1) {
      store.addRecord(ecomDepId, {
        meta: {
          recordId: `real-ecom-${i}`,
          deploymentId: ecomDepId,
          uidHash: "0x" + (i + 200).toString(16).padStart(64, "0"),
          schemaVersion: "1.0.0",
          timestamp: nowSec - 30,
          source: "webSdk",
        },
        flags: "11",
        anon: {
          topic: i % 2 === 0 ? "apparel" : "ebooks",
          engagementBucket: i % 3 === 0 ? "add_to_cart" : "browse",
          trafficChannel: i % 2 === 0 ? "search" : "direct",
          deviceClass: i % 2 === 0 ? "mobile" : "desktop",
          region: "US",
        },
      });
    }

    const srv = createFtdpServer({
      store,
      apiKey: "test-op-key-1234567890",
      x402PaymentVerifier: async () => ({ verified: true }),
    });

    // 1. Free sample endpoint returns backward-compatible k_anon_preview + labeled syntheticPreview for all 5 unions
    for (const uid of [
      "du_ecommerce_shopping_intent",
      "ftdp-panorama-behavioral-ad-union",
      "du_ai_training_verified",
      "du_topnews_crypto_pulse",
      "du_ugc_creator_trends",
    ]) {
      const sRes = await srv.handleRequest("GET", `/v1/x402/unions/${uid}/sample`, {}, "", "203.0.113.5");
      assert.equal(sRes.status, 200, `${uid}: ${sRes.body}`);
      const sBody = JSON.parse(sRes.body);
      assert.equal(sBody.sampleMode, "k_anon_preview");
      assert.equal(sBody.piiFields, 0);
      assert.equal(sBody.syntheticPreview.isSynthetic, true);
      assert.equal(sBody.syntheticPreview.syntheticCohort, true);
      assert.equal(sBody.syntheticPreview.dataOrigin, "sandbox_synthetic");
      assert.ok(sBody.syntheticPreview.rows.length >= 3);
      assert.equal(sBody.syntheticPreview.rows[0].isSynthetic, true);
      if (uid === "du_ecommerce_shopping_intent") {
        const stages = sBody.syntheticPreview.rows.map((r: Record<string, unknown>) => r.intentStage);
        assert.deepEqual(stages, ["discovery", "comparison", "cart", "research", "purchase"]);
      }
    }

    // 2. Sparse union (15 real + 10 syntheticCohort) MUST return 409 insufficient_real_contributors
    const sparseRun = await srv.handleRequest(
      "POST",
      "/v1/compute/algorithms/alg_ftdp_dp_synthetic_v1/run",
      { "content-type": "application/json" },
      JSON.stringify({ unionId: "du_ugc_creator_trends", dryRun: true, rowCount: 30 }),
      "203.0.113.6"
    );
    assert.equal(sparseRun.status, 409, sparseRun.body);
    assert.equal(JSON.parse(sparseRun.body).error, "insufficient_real_contributors");

    // 3. Real k>=20 union dry-run succeeds with deterministic DP-synthetic twin rows & provenance
    const preRecordCount = store.getRecordCount(ecomDepId);
    const run1 = await srv.handleRequest(
      "POST",
      "/v1/compute/algorithms/alg_ftdp_dp_synthetic_v1/run",
      { "content-type": "application/json" },
      JSON.stringify({ unionId: "du_ecommerce_shopping_intent", dryRun: true, rowCount: 30 }),
      "203.0.113.6"
    );
    assert.equal(run1.status, 200, run1.body);
    const j1 = JSON.parse(run1.body);
    assert.equal(j1.output.executionMode, "dp-synthetic-twin-export");
    assert.equal(j1.output.dataOrigin, "dp_synthetic");
    assert.equal(j1.output.isSynthetic, true);
    assert.equal(j1.output.syntheticCohort, true);
    assert.equal(j1.output.rowCount, 30);
    assert.equal(j1.output.provenance.minRealActorsGuaranteed, 20);
    assert.equal(j1.output.provenance.kThresholdSatisfied, true);
    assert.equal(j1.output.provenance.dpMechanism, "discrete_gaussian_zcdp");
    assert.equal(j1.output.provenance.dpEpsilon, 1.0);
    assert.equal(store.getRecordCount(ecomDepId), preRecordCount, "Must never write synthetic rows back into live anonRecords");

    // Zero raw uidHashes leaked into synthetic export
    const rawSampleUid = "0x" + (200).toString(16).padStart(64, "0");
    assert.equal(JSON.stringify(j1.output.syntheticRows).includes(rawSampleUid), false);

    // Deterministic within same epoch
    const run2 = await srv.handleRequest(
      "POST",
      "/v1/compute/algorithms/alg_ftdp_dp_synthetic_v1/run",
      { "content-type": "application/json" },
      JSON.stringify({ unionId: "du_ecommerce_shopping_intent", dryRun: true, rowCount: 30 }),
      "203.0.113.6"
    );
    assert.equal(run2.status, 200);
    assert.deepEqual(JSON.parse(run2.body).output.syntheticRows, j1.output.syntheticRows);

    // 4. Paid run without payment returns HTTP 402 ($10.00 USDC)
    const unpaid = await srv.handleRequest(
      "POST",
      "/v1/compute/algorithms/alg_ftdp_dp_synthetic_v1/run",
      { "content-type": "application/json" },
      JSON.stringify({ unionId: "du_ecommerce_shopping_intent", rowCount: 25 }),
      "203.0.113.6"
    );
    assert.equal(unpaid.status, 402);
    const challenge = JSON.parse(unpaid.body).accepts?.[0] || JSON.parse(unpaid.body).paymentRequirements;
    assert.equal(challenge.amountUsdc, 10);

    // 5. Paid run with verified mock payment settles 85% / 11.5% / 3.5% split & persists receipt
    const paid = await srv.handleRequest(
      "POST",
      "/v1/compute/algorithms/alg_ftdp_dp_synthetic_v1/run",
      {
        "content-type": "application/json",
        "x-payment": JSON.stringify({ nonce: challenge.nonce, txSignature: "5" + "A".repeat(87) }),
      },
      JSON.stringify({ unionId: "du_ecommerce_shopping_intent", rowCount: 25 }),
      "203.0.113.6"
    );
    assert.equal(paid.status, 200, paid.body);
    const pj = JSON.parse(paid.body);
    assert.equal(pj.receiptPersisted, true);
    assert.equal(pj.revenueSplitUsdc.grossUsdc, 10);
    assert.equal(pj.revenueSplitUsdc.dataOwnersUsdc, 8.5);
    assert.equal(pj.revenueSplitUsdc.algorithmAuthorUsdc, 1.15);
    assert.equal(pj.revenueSplitUsdc.protocolFeeUsdc, 0.35);
    assert.equal(pj.output.provenance.dataOrigin, "dp_synthetic");
  } finally {
    if (prevFoundationWallet === undefined) delete process.env.FTDP_FOUNDATION_WALLET;
    else process.env.FTDP_FOUNDATION_WALLET = prevFoundationWallet;
  }
});
