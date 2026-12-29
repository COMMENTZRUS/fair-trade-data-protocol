import test from "node:test";
import assert from "node:assert/strict";
import { createFtdpServer } from "../server";
import { FtdpStore } from "../store";
import { ensureAgenticState } from "../agentic/agenticStore";
import { computeLiveUnionJournal } from "../agentic/passport";
import { meterUnionContributions } from "../metering";
import { listX402Catalog } from "../agentic/x402";

function makeRecord(overrides?: {
  recordId?: string;
  deploymentId?: string;
  uidHash?: string;
  source?: string;
  timestamp?: number;
  anon?: Record<string, unknown>;
  pii?: Record<string, unknown>;
}) {
  return {
    meta: {
      recordId: overrides?.recordId ?? `rec-${Math.random().toString(16).slice(2)}`,
      deploymentId: overrides?.deploymentId ?? "0x" + "11".repeat(32),
      uidHash: overrides?.uidHash ?? "0x" + "22".repeat(32),
      schemaVersion: "1.0.0",
      timestamp: overrides?.timestamp ?? 1798580000,
      source: overrides?.source ?? "webSdk",
    },
    flags: "11",
    anon: overrides?.anon ?? {
      event: "page_view",
      path: "/shop/",
      host: "unstoppablecode.com",
      contributorSolanaWallet: "4s35d4zUFAv1kkRtP1rCE2cvoGW2Aca9W9aM4atRbBpU",
    },
    ...(overrides?.pii !== undefined ? { pii: overrides.pii } : {}),
  };
}

test("Public zero-PII webSdk telemetry: verified HTTPS origin accepted, enrolled, counted live without double-counting, PII/spoof/batch blocked", async () => {
  const prevEnv = {
    NODE_ENV: process.env.NODE_ENV,
    FTDP_ALLOW_LEGACY_ORIGIN_INGEST: process.env.FTDP_ALLOW_LEGACY_ORIGIN_INGEST,
    FTDP_PUBLIC_WEBSDK_RATE_LIMIT_PER_MIN: process.env.FTDP_PUBLIC_WEBSDK_RATE_LIMIT_PER_MIN,
  };
  process.env.NODE_ENV = "production";
  delete process.env.FTDP_ALLOW_LEGACY_ORIGIN_INGEST;
  process.env.FTDP_PUBLIC_WEBSDK_RATE_LIMIT_PER_MIN = "10";

  try {
    const depId = "0xc23082c9f333ba6346fa5fd950b934439e171832921c08697ad766498acd2221";
    const siteWallet = "4s35d4zUFAv1kkRtP1rCE2cvoGW2Aca9W9aM4atRbBpU";
    const attackerWallet = "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs";
    const apiKey = "prod-op-key-1234567890";

    const store = new FtdpStore();
    store.state.deployments[depId] = {
      id: depId,
      organizationId: "org-uc",
      name: "Unstoppable Code",
      adminAddress: siteWallet,
      payoutRail: "solana-usdc",
      payoutWallet: siteWallet,
      autoEnrollUnions: true,
      flags: [],
      createdAt: 1798500000,
    };
    store.state.domains = {
      [depId]: [
        {
          domain: "unstoppablecode.com",
          deploymentId: depId,
          txtHost: "_ftdp-verify.unstoppablecode.com",
          txtValue: "ftdp-verify=abc123",
          verified: true,
          createdAt: 1798500000,
          verifiedAt: 1798500010,
        },
      ],
    };

    const unionIds = [
      "ftdp-panorama-behavioral-ad-union",
      "du_ai_training_verified",
      "du_topnews_crypto_pulse",
      "du_ecommerce_shopping_intent",
      "du_ugc_creator_trends",
    ];
    for (const id of unionIds) {
      store.state.unions[id] = {
        id,
        name: id,
        kind: "ADMIN_CONTROLLED",
        splitterAddress: "0x" + "aa".repeat(20),
        deploymentIds: [],
        createdAt: 1798000000,
      };
    }

    const ag = ensureAgenticState(store);
    ag.unionCatalog["du_ecommerce_shopping_intent"].stats.signalCount = 10;
    ag.unionCatalog["du_ecommerce_shopping_intent"].stats.lastSignalAt = 1798570000;

    const srv = createFtdpServer({ store, apiKey, rateLimitPerMinute: 1000 });

    // 1. Verified HTTPS origin + zero-PII webSdk telemetry succeeds with 201 (no API key or write token needed)
    const ts1 = 1798581111;
    const okRes = await srv.handleRequest(
      "POST",
      "/v1/records",
      { origin: "https://unstoppablecode.com", "content-type": "application/json" },
      JSON.stringify(makeRecord({ recordId: "uc-ok-1", deploymentId: depId, timestamp: ts1 })),
      "198.51.100.10"
    );
    assert.equal(okRes.status, 201, okRes.body);
    assert.equal(JSON.parse(okRes.body).accepted, true);

    // Deployment auto-enrolled in its 4 matching canonical open unions (not UGC)
    assert.equal(store.state.unions["ftdp-panorama-behavioral-ad-union"].deploymentIds.includes(depId), true);
    assert.equal(store.state.unions["du_ai_training_verified"].deploymentIds.includes(depId), true);
    assert.equal(store.state.unions["du_topnews_crypto_pulse"].deploymentIds.includes(depId), true);
    assert.equal(store.state.unions["du_ecommerce_shopping_intent"].deploymentIds.includes(depId), true);
    assert.equal(store.state.unions["du_ugc_creator_trends"].deploymentIds.includes(depId), false);

    // Catalog endpoint reflects live combined count + freshness timestamp WITHOUT mutating raw agentic stats
    const catalog = listX402Catalog(store, ts1 + 5);
    const ecom = catalog.find((u) => u.id === "du_ecommerce_shopping_intent");
    assert.ok(ecom);
    assert.equal(ecom.stats.signalCount, 11);
    assert.equal(ecom.stats.lastSignalAt, ts1);
    assert.equal(ecom.freshnessTimestamp, ts1);
    // Raw profile.stats.signalCount stays 10 so ZK journal computation does NOT double-count
    assert.equal(ag.unionCatalog["du_ecommerce_shopping_intent"].stats.signalCount, 10);
    const liveJournal = computeLiveUnionJournal(store, ag.unionCatalog["du_ecommerce_shopping_intent"]);
    assert.equal(liveJournal.totalSignals, 11);

    // Metering counts exactly 1 record (no double-counting in publisherSignalCounts)
    assert.equal(Object.keys(ag.publisherSignalCounts["du_ecommerce_shopping_intent"] || {}).length, 0);
    const metered = meterUnionContributions(store, store.state.unions["du_ecommerce_shopping_intent"], {
      requiredFlags: 0n,
      weightPerRecord: 100n,
    });
    assert.equal(metered.totalConsentedRecords, 1);
    assert.equal(metered.shareTable.length, 1);
    assert.equal(metered.shareTable[0].shareholder, siteWallet);

    // 2. PII-bearing webSdk payload without auth MUST return 401
    const piiRes = await srv.handleRequest(
      "POST",
      "/v1/records",
      { origin: "https://unstoppablecode.com", "content-type": "application/json" },
      JSON.stringify(
        makeRecord({
          recordId: "uc-pii-blocked",
          deploymentId: depId,
          pii: { email: "visitor@example.com" },
        })
      ),
      "198.51.100.10"
    );
    assert.equal(piiRes.status, 401);

    // 3. Non-webSdk source without auth MUST return 401
    const nonWebSdkRes = await srv.handleRequest(
      "POST",
      "/v1/records",
      { origin: "https://unstoppablecode.com", "content-type": "application/json" },
      JSON.stringify(makeRecord({ recordId: "uc-srv-blocked", deploymentId: depId, source: "serverApi" })),
      "198.51.100.10"
    );
    assert.equal(nonWebSdkRes.status, 401);

    // 4. Unverified origin with zero-PII webSdk MUST return 401
    const unverifiedOriginRes = await srv.handleRequest(
      "POST",
      "/v1/records",
      { origin: "https://evil.example", "content-type": "application/json" },
      JSON.stringify(makeRecord({ recordId: "uc-evil-origin", deploymentId: depId })),
      "198.51.100.10"
    );
    assert.equal(unverifiedOriginRes.status, 401);

    // 5. Spoofed contributorSolanaWallet or contributorWallet mismatching dep.payoutWallet MUST return 403
    const spoofSolRes = await srv.handleRequest(
      "POST",
      "/v1/records",
      { origin: "https://unstoppablecode.com", "content-type": "application/json" },
      JSON.stringify(
        makeRecord({
          recordId: "uc-spoof-sol",
          deploymentId: depId,
          anon: { event: "page_view", contributorSolanaWallet: attackerWallet },
        })
      ),
      "198.51.100.10"
    );
    assert.equal(spoofSolRes.status, 403);

    const spoofEvmRes = await srv.handleRequest(
      "POST",
      "/v1/records",
      { origin: "https://unstoppablecode.com", "content-type": "application/json" },
      JSON.stringify(
        makeRecord({
          recordId: "uc-spoof-evm",
          deploymentId: depId,
          anon: { event: "page_view", contributorWallet: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" },
        })
      ),
      "198.51.100.10"
    );
    assert.equal(spoofEvmRes.status, 403);

    // 6. Unauthenticated batch ingest MUST remain 401
    const batchRes = await srv.handleRequest(
      "POST",
      "/v1/records/batch",
      { origin: "https://unstoppablecode.com", "content-type": "application/json" },
      JSON.stringify({ deploymentId: depId, records: [makeRecord({ recordId: "uc-batch-1", deploymentId: depId })] }),
      "198.51.100.10"
    );
    assert.equal(batchRes.status, 401);

    // 7. Authenticated serverApi record with PII still succeeds with 201
    const authRes = await srv.handleRequest(
      "POST",
      "/v1/records",
      { "x-ftdp-api-key": apiKey, "content-type": "application/json" },
      JSON.stringify(
        makeRecord({
          recordId: "uc-auth-pii",
          deploymentId: depId,
          source: "serverApi",
          timestamp: ts1 + 10,
          pii: { email: "verified@example.com" },
        })
      ),
      "198.51.100.10"
    );
    assert.equal(authRes.status, 201, authRes.body);

    // 8. Public webSdk rate limit returns 429 after 10 calls in 60s from same (deploymentId, ip)
    let saw429 = false;
    for (let i = 0; i < 12; i += 1) {
      const rlRes = await srv.handleRequest(
        "POST",
        "/v1/records",
        { origin: "https://unstoppablecode.com", "content-type": "application/json" },
        JSON.stringify(makeRecord({ recordId: `uc-rl-${i}`, deploymentId: depId, timestamp: ts1 + 20 + i })),
        "198.51.100.10"
      );
      if (rlRes.status === 429) {
        saw429 = true;
        break;
      }
      assert.equal(rlRes.status, 201);
    }
    assert.equal(saw429, true, "Expected 429 after exceeding FTDP_PUBLIC_WEBSDK_RATE_LIMIT_PER_MIN");
  } finally {
    if (prevEnv.NODE_ENV === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevEnv.NODE_ENV;
    if (prevEnv.FTDP_ALLOW_LEGACY_ORIGIN_INGEST === undefined) delete process.env.FTDP_ALLOW_LEGACY_ORIGIN_INGEST;
    else process.env.FTDP_ALLOW_LEGACY_ORIGIN_INGEST = prevEnv.FTDP_ALLOW_LEGACY_ORIGIN_INGEST;
    if (prevEnv.FTDP_PUBLIC_WEBSDK_RATE_LIMIT_PER_MIN === undefined) {
      delete process.env.FTDP_PUBLIC_WEBSDK_RATE_LIMIT_PER_MIN;
    } else {
      process.env.FTDP_PUBLIC_WEBSDK_RATE_LIMIT_PER_MIN = prevEnv.FTDP_PUBLIC_WEBSDK_RATE_LIMIT_PER_MIN;
    }
  }
});
