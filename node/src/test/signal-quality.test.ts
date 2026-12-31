import test from "node:test";
import assert from "node:assert/strict";
import { createFtdpServer } from "../server";
import { FtdpStore } from "../store";
import { signJwt } from "../auth";
import {
  computeQualityMultiplier,
  detectMeteringAnomalies,
  meterUnionContributions,
  QUALITY_MULTIPLIER_DEFAULT,
  QUALITY_MULTIPLIER_MAX,
  QUALITY_MULTIPLIER_MIN,
  setConversionLiftScore,
} from "../metering";

const UNION_ID = "ftdp-panorama-behavioral-ad-union";
const WALLET_A = "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui";
const WALLET_B = "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs";
const WALLET_C = "4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T";

function setupMeteringStore(nowSec: number) {
  const store = new FtdpStore();
  const depA = "0x" + "aa".repeat(32);
  const depB = "0x" + "bb".repeat(32);
  const depC = "0x" + "cc".repeat(32);
  store.state.deployments[depA] = {
    id: depA,
    organizationId: "org-a",
    name: "Pub A",
    adminAddress: WALLET_A,
    payoutRail: "solana-usdc",
    payoutWallet: WALLET_A,
    flags: [],
    createdAt: nowSec - 10_000,
  };
  store.state.deployments[depB] = {
    id: depB,
    organizationId: "org-b",
    name: "Pub B",
    adminAddress: WALLET_B,
    payoutRail: "solana-usdc",
    payoutWallet: WALLET_B,
    flags: [],
    createdAt: nowSec - 10_000,
  };
  store.state.deployments[depC] = {
    id: depC,
    organizationId: "org-c",
    name: "Pub C",
    adminAddress: WALLET_C,
    payoutRail: "solana-usdc",
    payoutWallet: WALLET_C,
    flags: [],
    createdAt: nowSec - 10_000,
  };
  store.state.unions[UNION_ID] = {
    id: UNION_ID,
    name: "Panorama",
    chainMode: "solana",
    kind: "ADMIN_CONTROLLED",
    deploymentIds: [depA, depB, depC],
    createdAt: nowSec - 10_000,
  };

  const makeRecs = (depId: string, wallet: string, count: number, tsFn: (i: number) => number, readFn: (i: number) => number) =>
    Array.from({ length: count }, (_, i) => ({
      meta: {
        recordId: `${depId}_${i}`,
        deploymentId: depId,
        uidHash: `0x${(i + 1).toString(16).padStart(64, depId.slice(2, 4))}`,
        schemaVersion: "1.0.0" as const,
        timestamp: tsFn(i),
        source: "webSdk" as const,
      },
      flags: "1",
      anon: {
        topic: "news",
        contributorSolanaWallet: wallet,
        activeReadSeconds: readFn(i),
      },
    }));

  // Dep A: normal human traffic spread across multiple hours with healthy read times
  store.state.anonRecords[depA] = makeRecs(depA, WALLET_A, 12, (i) => nowSec - (i * 1900 + (i % 3) * 137), () => 45);
  // Dep B: suspicious uniform 10s cadence + zero read seconds
  store.state.anonRecords[depB] = makeRecs(depB, WALLET_B, 12, (i) => nowSec - 1000 + i * 10, () => 0);
  // Dep C: duplicate burst + sudden hourly volume spike (12 events in same second, 2 earlier hours with 1 event each)
  store.state.anonRecords[depC] = [
    ...makeRecs(depC, WALLET_C, 12, () => nowSec - 50, () => 20),
    ...makeRecs(`${depC}_h1`, WALLET_C, 1, () => nowSec - 7200, () => 20).map((r) => ({ ...r, meta: { ...r.meta, deploymentId: depC } })),
    ...makeRecs(`${depC}_h2`, WALLET_C, 1, () => nowSec - 10800, () => 20).map((r) => ({ ...r, meta: { ...r.meta, deploymentId: depC } })),
  ];

  return { store, depA, depB, depC };
}

test("Signal quality multiplier: default 1.0x and strict bounds [0.25, 1.5]", () => {
  assert.equal(computeQualityMultiplier(), QUALITY_MULTIPLIER_DEFAULT);
  assert.equal(computeQualityMultiplier({}), QUALITY_MULTIPLIER_DEFAULT);

  const high = computeQualityMultiplier({
    verifiedDomain: true,
    readCompletionRatio: 1.0,
    revocationRatio: 0,
    repeatEpochs: 30,
    duplicateOrBurstFlag: false,
    conversionLiftScore: 1.0,
  });
  assert.equal(high, QUALITY_MULTIPLIER_MAX);

  const low = computeQualityMultiplier({
    verifiedDomain: false,
    readCompletionRatio: 0,
    revocationRatio: 0.9,
    repeatEpochs: 0,
    duplicateOrBurstFlag: true,
    conversionLiftScore: -1.0,
  });
  assert.equal(low, QUALITY_MULTIPLIER_MIN);
});

test("Signal quality weighting preserves 100% share sum invariance and Sybil water-fill caps", () => {
  const nowSec = 1_760_000_000;
  const { store, depA, depB } = setupMeteringStore(nowSec);
  const union = store.state.unions[UNION_ID];

  // Default metering leaves qualityMultiplier omitted & raw shares unchanged
  const baseline = meterUnionContributions(store, union, {
    requiredFlags: 1n,
    weightPerRecord: 100n,
  });
  assert.equal(baseline.shareTable.every((e) => e.qualityMultiplier === undefined), true);
  assert.equal(
    baseline.shareTable.reduce((acc, e) => acc + BigInt(e.shares), 0n),
    BigInt(baseline.totalShares)
  );

  // Quality weighting + conversion lift hook + water-fill Sybil cap (5000 bps = 50%)
  setConversionLiftScore(store, UNION_ID, depA, 0.9);
  setConversionLiftScore(store, UNION_ID, depB, -0.8);
  const weighted = meterUnionContributions(store, union, {
    requiredFlags: 1n,
    weightPerRecord: 100n,
    enableQualityWeighting: true,
    maxShareBpsPerDeployment: 5000,
    qualityTelemetryByEntity: {
      [depA]: { verifiedDomain: true, readCompletionRatio: 0.95, revocationRatio: 0, repeatEpochs: 10 },
      [depB]: { verifiedDomain: false, readCompletionRatio: 0.05, revocationRatio: 0.2, duplicateOrBurstFlag: true },
    },
  });

  const shareA = weighted.shareTable.find((e) => e.shareholder === WALLET_A)!;
  const shareB = weighted.shareTable.find((e) => e.shareholder === WALLET_B)!;
  assert.ok(shareA.qualityMultiplier! > 1.0);
  assert.ok(shareB.qualityMultiplier! < 1.0);
  assert.ok(shareA.qualityMultiplier! <= QUALITY_MULTIPLIER_MAX);
  assert.ok(shareB.qualityMultiplier! >= QUALITY_MULTIPLIER_MIN);
  assert.ok(BigInt(shareA.shares) > BigInt(shareB.shares));
  assert.ok(shareA.shareBps <= 5000, "Water-fill Sybil cap must still apply");
  assert.equal(
    weighted.shareTable.reduce((acc, e) => acc + BigInt(e.shares), 0n),
    BigInt(weighted.totalShares),
    "Exact share sum must remain 100% invariant"
  );
});

test("Metering anomalies: read-only detection flags & strict operator auth on /v1/admin/metering/anomalies", async () => {
  const nowSec = 1_760_000_000;
  const { store, depA, depB, depC } = setupMeteringStore(nowSec);
  const jwtSecret = "anom-jwt-secret-1234567890abcdef";
  const userJwt = signJwt(
    { sub: "did:privy:reader", privyUserId: "did:privy:reader", authProvider: "privy", iat: nowSec, exp: nowSec + 3600 },
    jwtSecret
  );

  // Direct detection does not drop or mutate any publisher records
  const before = meterUnionContributions(store, store.state.unions[UNION_ID], {
    requiredFlags: 1n,
    weightPerRecord: 100n,
  });
  const report = detectMeteringAnomalies(store, { unionId: UNION_ID, nowSec });
  const after = meterUnionContributions(store, store.state.unions[UNION_ID], {
    requiredFlags: 1n,
    weightPerRecord: 100n,
  });
  assert.equal(report.readOnly, true);
  assert.equal(report.publishersDropped, 0);
  assert.deepEqual(after, before);

  const flagsFor = (entityId: string) => report.anomalies.filter((a) => a.entityId === entityId).map((a) => a.flag);
  assert.deepEqual(flagsFor(depA), [], "Healthy publisher should not be flagged");
  assert.ok(flagsFor(depB).includes("uniform_inter_arrival"));
  assert.ok(flagsFor(depB).includes("abnormal_zero_read_ratio"));
  assert.ok(flagsFor(depC).includes("duplicate_burst"));
  assert.ok(flagsFor(depC).includes("sudden_volume_spike"));

  // HTTP endpoint operator auth check
  const srv = createFtdpServer({ store, apiKey: "anom-op-key", jwtSecret, nowSec: () => nowSec });
  const rUnauth = await srv.handleRequest("GET", "/v1/admin/metering/anomalies", {}, "", "127.0.0.1");
  assert.equal(rUnauth.status, 401);

  const rUser = await srv.handleRequest(
    "GET",
    "/v1/admin/metering/anomalies",
    { authorization: `Bearer ${userJwt}` },
    "",
    "127.0.0.1"
  );
  assert.equal(rUser.status, 403);

  const rOp = await srv.handleRequest(
    "GET",
    `/v1/admin/metering/anomalies?unionId=${UNION_ID}`,
    { "x-ftdp-api-key": "anom-op-key" },
    "",
    "127.0.0.1"
  );
  assert.equal(rOp.status, 200);
  const parsed = JSON.parse(rOp.body) as { anomalyCount: number; readOnly: boolean; publishersDropped: number };
  assert.equal(parsed.readOnly, true);
  assert.equal(parsed.publishersDropped, 0);
  assert.ok(parsed.anomalyCount >= 4);
});
