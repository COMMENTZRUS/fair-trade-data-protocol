import test from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import { ethers } from "ethers";
import { SOLANA_MAINNET_PROGRAMS, SOLANA_MAINNET_USDC_MINT, SolanaDataUnionClient } from "@ftdp/sdk";
import { FtdpStore } from "../store";
import { PiiEnvelopeCrypto } from "../piiCrypto";
import { createFtdpServer } from "../server";
import {
  CANONICAL_DATA_UNION_IDS,
  ensureAgenticState,
  resolveCanonicalUnionId,
} from "../agentic/agenticStore";
import { meterUnionContributions } from "../metering";
import {
  base58Encode,
  broadcastSolanaModifySharesChunks,
  buildSignedSolanaTxFromInstructions,
  chunkSolanaInstructions,
} from "../agentic/solanaAnchor";
import {
  computeNextDailySnapshotMs,
  getWallClockInZone,
  runDailyEpochSnapshotAndSettle,
  shouldRunDailySnapshot,
} from "../agentic/dailySnapshot";
import { computeLiveUnionJournal } from "../agentic/passport";

function makeSolPubkeyFromSeed(label: string): { pubkey: string; secretHex: string } {
  const seed = crypto.createHash("sha256").update(label, "utf8").digest();
  const pkcs8Prefix = Buffer.from("302e020100300506032b657004220420", "hex");
  const privKey = crypto.createPrivateKey({
    key: Buffer.concat([pkcs8Prefix, seed]),
    format: "der",
    type: "pkcs8",
  });
  const spki = crypto.createPublicKey(privKey).export({ format: "der", type: "spki" }) as Buffer;
  const pubBytes = spki.subarray(spki.length - 32);
  return {
    pubkey: base58Encode(pubBytes),
    secretHex: Buffer.concat([seed, pubBytes]).toString("hex"),
  };
}

function makeSolanaAdminUnion(id: string, name: string, deploymentIds: string[] = []) {
  return {
    id,
    name,
    chainMode: "solana" as const,
    solana: {
      cluster: "mainnet-beta" as const,
      programId: SOLANA_MAINNET_PROGRAMS.adminUnion.programId,
      splitterPda: "CRQJwDUwACWJLPNTn6aP14RyprA69jiEXUJuGxuUDQdH",
      variant: "admin" as const,
      payoutMint: SOLANA_MAINNET_USDC_MINT,
      payoutSymbol: "USDC",
    },
    kind: "ADMIN_CONTROLLED" as const,
    deploymentIds,
    createdAt: 1790000000,
  };
}

test("10 -> 4 Data Union consolidation migrates legacy signals, stats & deployments losslessly with silent aliases", async () => {
  const store = new FtdpStore();
  store.state.unions["ftdp-panorama-behavioral-ad-union"] = makeSolanaAdminUnion(
    "ftdp-panorama-behavioral-ad-union",
    "Panorama Behavioral & Shopping Intent",
    ["dep_existing"]
  );
  store.state.unions["split_du_verified_viewers"] = makeSolanaAdminUnion(
    "split_du_verified_viewers",
    "Legacy Verified Viewers",
    ["dep_legacy_viewers"]
  );
  store.state.unions["ftdp-spl-transfer-hook-union-mainnet"] = {
    ...makeSolanaAdminUnion("ftdp-spl-transfer-hook-union-mainnet", "SPL Hook", []),
    kind: "ERC20_SHARES" as const,
  };

  // Seed legacy pre-migration agentic state directly
  store.state.agentic = {
    agentKeys: {},
    x402Challenges: {},
    x402ConsumedTxs: {},
    unionCatalog: {
      du_web3_ctr_benchmarks: {
        id: "du_web3_ctr_benchmarks",
        name: "Legacy CTR",
        category: "adtech-benchmarks",
        description: "legacy",
        pricePerQueryUsdc: 0.025,
        minPriceUsdc: 0.005,
        maxPriceUsdc: 1,
        splitBps: { publishers: 9650, protocol: 350 },
        zeroPiiGuaranteed: true,
        schema: { topic: "string" },
        stats: { queriesCount: 3, totalUsdc: 0.075, publisherShareUsdc: 0.072375, protocolFeeUsdc: 0.002625, signalCount: 15, lastSignalAt: 1790000100 },
      },
      split_du_verified_viewers: {
        id: "split_du_verified_viewers",
        name: "Legacy Viewers",
        category: "data-union",
        description: "legacy",
        pricePerQueryUsdc: 0.02,
        minPriceUsdc: 0.004,
        maxPriceUsdc: 1,
        splitBps: { publishers: 9650, protocol: 350 },
        zeroPiiGuaranteed: true,
        schema: { topic: "string" },
        stats: { queriesCount: 2, totalUsdc: 0.04, publisherShareUsdc: 0.0386, protocolFeeUsdc: 0.0014, signalCount: 10, lastSignalAt: 1790000200 },
      },
    },
    signals: {
      du_web3_ctr_benchmarks: [
        { signalId: "s1", unionId: "du_web3_ctr_benchmarks", publisherId: "site-a.com", category: "clean-energy", engagementBucket: "click", consentGranted: true, piiFields: 0, receivedAt: 1790000100 },
      ],
    },
    publisherSignalCounts: {
      du_web3_ctr_benchmarks: { "site-a.com": 15 },
      split_du_verified_viewers: { "site-b.com": 10 },
    },
    receipts: {},
    stewards: {},
    killSwitch: { active: false },
    tenantCeilings: {},
    ledger: [],
    kya: {},
    rfds: {},
    webhooks: {},
  };

  const ag = ensureAgenticState(store);
  const catalogIds = Object.keys(ag.unionCatalog).sort();
  assert.deepEqual(catalogIds, [...CANONICAL_DATA_UNION_IDS].sort());
  assert.equal(catalogIds.length, 4);
  assert.equal(resolveCanonicalUnionId("split_du_verified_viewers"), "ftdp-panorama-behavioral-ad-union");
  assert.equal(resolveCanonicalUnionId("du_web3_ctr_benchmarks"), "ftdp-panorama-behavioral-ad-union");
  assert.equal(resolveCanonicalUnionId("topnews-pool"), "du_topnews_crypto_pulse");

  // Migrated signals, stats, publisher counts & enrolled deployments preserved
  assert.equal(ag.unionCatalog["ftdp-panorama-behavioral-ad-union"].stats.queriesCount, 5);
  assert.equal(ag.unionCatalog["ftdp-panorama-behavioral-ad-union"].stats.signalCount, 25);
  assert.equal(ag.signals["ftdp-panorama-behavioral-ad-union"]?.length, 1);
  assert.equal(ag.publisherSignalCounts["ftdp-panorama-behavioral-ad-union"]?.["site-a.com"], 15);
  assert.equal(ag.publisherSignalCounts["ftdp-panorama-behavioral-ad-union"]?.["site-b.com"], 10);
  assert.ok(store.state.unions["ftdp-panorama-behavioral-ad-union"].deploymentIds.includes("dep_legacy_viewers"));
  assert.equal(ag.unionCatalog["ftdp-spl-transfer-hook-union-mainnet"], undefined);
});

test("Unified proportional B2B MultiSplitter metering sums to 100% across snippet records + direct API signals & excludes consumer nodes", () => {
  const store = new FtdpStore();
  const depIds: string[] = [];
  const siteWallets: string[] = [];
  for (let i = 0; i < 10; i += 1) {
    const depId = `dep_site_${i}`;
    const wallet = makeSolPubkeyFromSeed(`site-${i}`).pubkey;
    depIds.push(depId);
    siteWallets.push(wallet);
    store.state.deployments[depId] = {
      id: depId,
      organizationId: `org_${i}`,
      name: `Site ${i}`,
      adminAddress: ethers.Wallet.createRandom().address,
      payoutWallet: wallet,
      payoutRail: "solana-usdc",
      flags: [],
      createdAt: 1790000000,
    };
    store.state.domains = store.state.domains || {};
    store.state.domains[depId] = [
      {
        domain: `site${i}.example.com`,
        deploymentId: depId,
        txtHost: `_ftdp-verify.site${i}.example.com`,
        txtValue: `ftdp-verify=tok_${i}`,
        verified: true,
        createdAt: 1790000000,
        verifiedAt: 1790000000,
      },
    ];
    // Source A: snippet anonRecords (10 records for site 0, 5 records for site 1..9 -> wait: total = 100)
    // Sites 0..9: give each site (i + 1) records via snippet OR direct API -> sum 1..10 = 55; double to 100 total cleanly:
    // Site 0 gets 40 (20 snippet + 20 API), Sites 1..8 get 5 each (40), Site 9 gets 20 (direct API) -> 100 total!
    const snippetCount = i === 0 ? 20 : i === 9 ? 0 : 5;
    store.state.anonRecords[depId] = Array.from({ length: snippetCount }, (_, j) => ({
      meta: {
        recordId: `rec_${i}_${j}`,
        deploymentId: depId,
        uidHash: `0x${crypto.createHash("sha256").update(`u_${i}_${j}`).digest("hex")}`,
        timestamp: 1790000000 + j,
        schemaVersion: "1.0.0",
      },
      flags: "1",
      anon: { topic: "clean-energy", event: "page_view" },
    }));
  }

  // Add 1 revoked record that must be excluded
  const revokedUid = `0x${crypto.createHash("sha256").update("revoked_user").digest("hex")}`;
  store.state.anonRecords["dep_site_0"].push({
    meta: {
      recordId: "rec_revoked",
      deploymentId: "dep_site_0",
      uidHash: revokedUid,
      timestamp: 1790000999,
      schemaVersion: "1.0.0",
    },
    flags: "1",
    anon: { topic: "clean-energy", event: "page_view" },
  });

  const union = makeSolanaAdminUnion("du_ai_training_verified", "Verified AI Training & RAG", depIds);
  store.state.unions[union.id] = union;

  const ag = ensureAgenticState(store);
  ag.forcedRevocations = [
    {
      id: "rev_1",
      unionId: union.id,
      userPubkeyHash: `0x${crypto.createHash("sha256").update("revoked").digest("hex")}`,
      consentHash: revokedUid,
      timestampIso: "2026-12-22T00:00:00Z",
      nonce: "0123456789abcdef",
      source: "api",
      ingestedAt: 1790000500,
    },
  ];
  // Source B: direct B2B API signals + consumer browser node signals (must get 0 share units!)
  ag.publisherSignalCounts[union.id] = {
    "site0.example.com": 20, // resolves via verified domain -> Site 0 total = 40 (40%)
    dep_site_9: 20, // resolves via deployment ID -> Site 9 total = 20 (20%)
    "b2b-node:deadbeef01234567": 999, // Living History consumer node -> 0 B2B shares
    "passport:abcdef0123456789": 500, // legacy consumer node -> 0 B2B shares
  };

  const metered = meterUnionContributions(store, union, { requiredFlags: 0n, weightPerRecord: 100n });
  assert.equal(metered.totalConsentedRecords, 100);
  assert.equal(metered.contributorCount, 10);
  assert.equal(metered.totalShares, "10000");

  const site0 = metered.shareTable.find((e) => e.shareholder === siteWallets[0]);
  const site9 = metered.shareTable.find((e) => e.shareholder === siteWallets[9]);
  assert.equal(site0?.sharePct, 40);
  assert.equal(site9?.sharePct, 20);
  const pctSum = metered.shareTable.reduce((acc, e) => acc + e.sharePct, 0);
  assert.equal(Math.round(pctSum * 1000) / 1000, 100);

  // ZK journal commits to the exact unified B2B shareTable
  const journal = computeLiveUnionJournal(store, ag.unionCatalog[union.id]);
  assert.equal(journal.totalShares, "10000");
  assert.equal(journal.shareTable.length, 10);
});

test("1,000-website scale: chunked Solana modify_shares txs fit <1232B MTU & delta-diff skips unchanged websites", async () => {
  const store = new FtdpStore();
  const ownerKp = makeSolPubkeyFromSeed("splitter-owner");
  const union = makeSolanaAdminUnion("ftdp-panorama-behavioral-ad-union", "Panorama Behavioral & Shopping Intent", []);
  store.state.unions[union.id] = union;

  const updates = Array.from({ length: 1000 }, (_, i) => ({
    shareholder: makeSolPubkeyFromSeed(`scale-site-${i}`).pubkey,
    shares: String((i + 1) * 100),
  }));

  const solClient = new SolanaDataUnionClient(union.solana!);
  const allIxs = solClient.buildAdminModifySharesInstructions(ownerKp.pubkey, updates);
  const chunks = chunkSolanaInstructions(allIxs, 4);
  assert.equal(chunks.length, 250);

  // Verify first and last chunk wire sizes stay safely below Solana's 1,232-byte MTU
  const fakeBlockhash = base58Encode(crypto.randomBytes(32));
  const firstTx = buildSignedSolanaTxFromInstructions({
    secretKeyRaw: ownerKp.secretHex,
    recentBlockhash: fakeBlockhash,
    instructions: chunks[0],
  });
  const lastTx = buildSignedSolanaTxFromInstructions({
    secretKeyRaw: ownerKp.secretHex,
    recentBlockhash: fakeBlockhash,
    instructions: chunks[chunks.length - 1],
  });
  assert.ok(firstTx.byteLength < 1232, `First tx too large: ${firstTx.byteLength}B`);
  assert.ok(lastTx.byteLength < 1232, `Last tx too large: ${lastTx.byteLength}B`);

  // Dry-run by default when FTDP_SOLANA_AUTO_MODIFY_SHARES is unset
  const dryRun = await broadcastSolanaModifySharesChunks({
    store,
    union,
    solanaUpdates: updates.slice(0, 8),
    env: {},
  });
  assert.equal(dryRun.status, "planned");
  assert.equal(dryRun.chunkCount, 2);

  // Mock live broadcast with matching owner, SplitterInfo discriminator, and confirmed getSignatureStatuses
  const ownerPubBytes = Buffer.from(ownerKp.secretHex, "hex").subarray(32, 64);
  const splitterDisc = crypto.createHash("sha256").update("account:SplitterInfo", "utf8").digest().subarray(0, 8);
  const mockAccountData = Buffer.concat([splitterDisc, ownerPubBytes, Buffer.alloc(32, 0)]);
  let sendCount = 0;
  const mockFetch = (async (_url: string, init?: RequestInit) => {
    const req = JSON.parse(String(init?.body || "{}"));
    if (req.method === "getAccountInfo") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: {
            value: {
              owner: union.solana!.programId,
              data: [mockAccountData.toString("base64"), "base64"],
            },
          },
        }),
        { status: 200 }
      );
    }
    if (req.method === "getLatestBlockhash") {
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: { blockhash: fakeBlockhash } } }),
        { status: 200 }
      );
    }
    if (req.method === "sendTransaction") {
      sendCount += 1;
      const fakeSig = base58Encode(Buffer.alloc(64, sendCount));
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 2, result: fakeSig }), { status: 200 });
    }
    if (req.method === "getSignatureStatuses") {
      const sigs = (req.params?.[0] || []) as string[];
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          result: { value: sigs.map(() => ({ confirmationStatus: "confirmed", err: null })) },
        }),
        { status: 200 }
      );
    }
    return new Response("{}", { status: 400 });
  }) as typeof fetch;

  const liveRes = await broadcastSolanaModifySharesChunks({
    store,
    union,
    solanaUpdates: updates.slice(0, 8),
    fetchImpl: mockFetch,
    env: {
      FTDP_SOLANA_AUTO_MODIFY_SHARES: "true",
      FTDP_SOLANA_OWNER_SECRET_KEY: ownerKp.secretHex,
    },
  });
  assert.equal(liveRes.status, "broadcasted");
  assert.equal(liveRes.chunkCount, 2);
  assert.equal(liveRes.txSignatures.length, 2);

  // Second run with identical shares MUST report "unchanged" and send 0 txs
  const secondRes = await broadcastSolanaModifySharesChunks({
    store,
    union,
    solanaUpdates: updates.slice(0, 8),
    fetchImpl: mockFetch,
    env: {
      FTDP_SOLANA_AUTO_MODIFY_SHARES: "true",
      FTDP_SOLANA_OWNER_SECRET_KEY: ownerKp.secretHex,
    },
  });
  assert.equal(secondRes.status, "unchanged");
  assert.equal(sendCount, 2);
});

test("Daily 3:00 AM Eastern Time (America/New_York) scheduler handles EST/EDT and endpoint proves all 4 unions", async () => {
  // EST winter date: 2026-12-22 02:59 EST == 07:59 UTC
  const estBefore = Date.UTC(2026, 11, 22, 7, 59, 0);
  const estAt = Date.UTC(2026, 11, 22, 8, 0, 0);
  const estAfter = Date.UTC(2026, 11, 22, 8, 5, 0);
  assert.equal(getWallClockInZone(estAt, "America/New_York").hour, 3);
  assert.equal(shouldRunDailySnapshot({ nowMs: estBefore, timeZone: "America/New_York", hour: 3, minute: 0 }), false);
  assert.equal(shouldRunDailySnapshot({ nowMs: estAt, timeZone: "America/New_York", hour: 3, minute: 0 }), true);
  assert.equal(
    shouldRunDailySnapshot({
      nowMs: estAfter,
      lastCompletedDayKey: "2026-12-22",
      timeZone: "America/New_York",
      hour: 3,
      minute: 0,
    }),
    false
  );
  const nextFromAfter = computeNextDailySnapshotMs({ nowMs: estAfter, timeZone: "America/New_York", hour: 3, minute: 0 });
  const nextWc = getWallClockInZone(nextFromAfter, "America/New_York");
  assert.equal(nextWc.dayKey, "2026-12-23");
  assert.equal(nextWc.hour, 3);
  assert.equal(nextWc.minute, 0);

  // EDT summer date: 2026-07-15 03:00 EDT == 07:00 UTC
  const edtAt = Date.UTC(2026, 6, 15, 7, 0, 0);
  assert.equal(getWallClockInZone(edtAt, "America/New_York").hour, 3);
  assert.equal(shouldRunDailySnapshot({ nowMs: edtAt, timeZone: "America/New_York", hour: 3, minute: 0 }), true);

  // End-to-end daily snapshot + HTTP endpoints (GET public, POST operator-gated)
  const store = new FtdpStore();
  for (const id of CANONICAL_DATA_UNION_IDS) {
    store.state.unions[id] = makeSolanaAdminUnion(id, id, []);
  }
  const snap = await runDailyEpochSnapshotAndSettle({
    store,
    nowSec: Math.floor(estAt / 1000),
    trigger: "manual",
    force: true,
    env: {},
  });
  assert.equal(snap.unionCount, 4);
  assert.equal(snap.provedCount, 4);
  assert.equal(snap.dayKey, "2026-12-22");
  assert.ok(snap.unions.every((u) => u.groth16Verified && u.piiFields === 0));

  const apiKey = "ftdp-test-operator-key-12345";
  const { server } = createFtdpServer({
    store,
    apiKey,
    jwtSecret: "test-jwt-secret-1234567890",
    piiCrypto: new PiiEnvelopeCrypto(),
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address() as { port: number };
  try {
    const getRes = await fetch(`http://127.0.0.1:${addr.port}/v1/epochs/daily`);
    assert.equal(getRes.status, 200);
    const getJson = (await getRes.json()) as {
      schedule: { label: string; timeZone: string; hour: number };
      snapshots: Array<{ unionCount: number }>;
    };
    assert.equal(getJson.schedule.timeZone, "America/New_York");
    assert.equal(getJson.schedule.hour, 3);
    assert.match(getJson.schedule.label, /03:00 AM ET/);
    assert.equal(getJson.snapshots.length, 1);
    assert.equal(getJson.snapshots[0].unionCount, 4);

    // Legacy alias x402 query resolves silently without 404
    const aliasRes = await fetch(`http://127.0.0.1:${addr.port}/v1/x402/unions/split_du_verified_viewers/query`);
    assert.equal(aliasRes.status, 402);

    // POST /v1/epochs/daily/run MUST reject unauthenticated callers
    const unauthPost = await fetch(`http://127.0.0.1:${addr.port}/v1/epochs/daily/run`, { method: "POST" });
    assert.equal(unauthPost.status, 401);

    // POST /v1/epochs/daily/run succeeds for operator
    const authPost = await fetch(`http://127.0.0.1:${addr.port}/v1/epochs/daily/run`, {
      method: "POST",
      headers: { "x-ftdp-api-key": apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ force: true }),
    });
    assert.equal(authPost.status, 200);
    const authJson = (await authPost.json()) as { ok: boolean; snapshot: { unionCount: number } };
    assert.equal(authJson.ok, true);
    assert.equal(authJson.snapshot.unionCount, 4);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
