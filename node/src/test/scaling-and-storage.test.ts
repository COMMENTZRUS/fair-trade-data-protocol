import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { ethers } from "ethers";
import { ConsentMerkleTree, hashUserId } from "@ftdp/sdk";
import { FtdpStore } from "../store";
import { createFtdpServer } from "../server";
import { PiiEnvelopeCrypto } from "../piiCrypto";
import { DualChainMeteringWorker } from "../workers";
import { broadcastSolanaModifySharesChunks, base58Encode } from "../agentic/solanaAnchor";
import { ensureAgenticState } from "../agentic/agenticStore";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function startTestServer(store: FtdpStore, opts?: { apiKey?: string; rateLimitPerMinute?: number; piiCrypto?: PiiEnvelopeCrypto; defraClient?: any }) {
  const { server } = createFtdpServer({
    store,
    apiKey: opts?.apiKey,
    jwtSecret: "test-jwt-secret-scaling-audit-1234567890",
    rateLimitPerMinute: opts?.rateLimitPerMinute ?? 600,
    piiCrypto: opts?.piiCrypto ?? new PiiEnvelopeCrypto(crypto.randomBytes(32).toString("hex")),
    defraClient: opts?.defraClient,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test("1. Auto-migration from legacy ftdp-state.json & ftdp-pii-vault.json preserves all data & Merkle root in segregated SQLite WAL", async () => {
  const dataDir = makeTempDir("ftdp-migrate-");
  const depId = "dep_legacy_1";
  const piiCrypto = new PiiEnvelopeCrypto(crypto.randomBytes(32).toString("hex"));
  const uid1 = hashUserId(depId, "alice");
  const uid2 = hashUserId(depId, "bob");
  const encPii = piiCrypto.encrypt(depId, { email: "alice@example.com" }, undefined, { recordId: "leg_r1", uidHash: uid1 });

  const legacyState = {
    organizations: {
      org_1: { id: "org_1", name: "Legacy Org", adminAddress: "0x0000000000000000000000000000000000000001", createdAt: 1700000000 },
    },
    deployments: {
      [depId]: {
        id: depId,
        organizationId: "org_1",
        name: "Legacy Site",
        adminAddress: "0x0000000000000000000000000000000000000001",
        flags: [{ bit: 0, name: "analytics", mask: "1", description: "analytics" }],
        createdAt: 1700000000,
      },
    },
    unions: {
      union_1: {
        id: "union_1",
        name: "Legacy Union",
        chainMode: "solana",
        kind: "ADMIN_CONTROLLED",
        deploymentIds: [depId],
        createdAt: 1700000000,
      },
    },
    userFlags: {
      [depId]: {
        [uid1.toLowerCase()]: "3",
        [uid2.toLowerCase()]: "1",
      },
    },
    anonRecords: {
      [depId]: [
        {
          meta: { recordId: "leg_r1", deploymentId: depId, uidHash: uid1, dataId: "d1", schemaVersion: "1.0.0", timestamp: 1700000100, source: "serverApi" },
          flags: "3",
          anon: { kind: "comment", targetUri: "https://example.com/p/1", body: "Great read!" },
        },
        {
          meta: { recordId: "leg_r2", deploymentId: depId, uidHash: uid2, dataId: "d1", schemaVersion: "1.0.0", timestamp: 1700000200, source: "serverApi" },
          flags: "1",
          anon: { kind: "rating", targetUri: "https://example.com/p/1", score: 5, maxScore: 5 },
        },
      ],
    },
    marketOffers: {},
    domains: {},
    acpGrants: {
      g1: { id: "g1", grantorDeploymentId: depId, granteeDeploymentId: "dep_b", buyerDid: "did:key:z1", docIds: ["doc1"], expires: 1900000000, revoked: false },
    },
    agentic: { customMarker: "preserved-123" },
  };
  const legacyPii = {
    piiRecords: {
      [depId]: [{ recordId: "leg_r1", deploymentId: depId, uidHash: uid1, pii: encPii, storedAt: 1700000100 }],
    },
  };

  const expectedRoot = new ConsentMerkleTree([
    { uidHash: uid1, flags: 3n },
    { uidHash: uid2, flags: 1n },
  ]).root;

  fs.writeFileSync(path.join(dataDir, "ftdp-state.json"), JSON.stringify(legacyState), "utf8");
  fs.writeFileSync(path.join(dataDir, "ftdp-pii-vault.json"), JSON.stringify(legacyPii), "utf8");

  const store = new FtdpStore(dataDir, { env: { FTDP_STORAGE_DRIVER: "sqlite" } });
  try {
    assert.equal(store.getStorageDriver(), "sqlite");
    assert.equal(store.migratedFromLegacy, true);
    assert.ok(fs.existsSync(path.join(dataDir, "ftdp-node.db")));
    assert.ok(fs.existsSync(path.join(dataDir, "ftdp-pii-vault.db")));
    assert.ok(fs.existsSync(path.join(dataDir, "ftdp-state.json.migrated.bak")));
    assert.ok(fs.existsSync(path.join(dataDir, "ftdp-pii-vault.json.migrated.bak")));
    assert.equal(fs.existsSync(path.join(dataDir, "ftdp-state.json")), false);
    assert.equal(fs.existsSync(path.join(dataDir, "ftdp-pii-vault.json")), false);

    assert.equal(store.state.organizations.org_1.name, "Legacy Org");
    assert.equal(store.state.deployments[depId].name, "Legacy Site");
    assert.equal(store.state.unions.union_1.name, "Legacy Union");
    assert.equal(store.state.acpGrants?.g1.buyerDid, "did:key:z1");
    assert.equal((store.state.agentic as { customMarker?: string })?.customMarker, "preserved-123");
    assert.equal(store.hasRecordId(depId, "leg_r1"), true);
    assert.equal(store.hasRecordId(depId, "missing"), false);
    assert.equal(store.buildConsentTree(depId).root, expectedRoot);

    // Physically segregated PII envelope decrypts cleanly with zero PII in anon_records
    const storedPii = store.getPiiRecordsByUid(depId, uid1)[0]?.pii as { piiCiphertext: string; kmsKeyVersion: string };
    const decrypted = piiCrypto.decrypt(depId, storedPii.piiCiphertext, storedPii.kmsKeyVersion, undefined, { recordId: "leg_r1", uidHash: uid1 });
    assert.deepEqual(decrypted, { email: "alice@example.com" });
    assert.equal(Object.keys(store.state.anonRecords).length, 0);
    assert.equal(Object.keys(store.piiVault.piiRecords).length, 0);
    assert.equal(JSON.stringify(store.getRecentAnonRecords(depId, { limit: 10 })).includes("alice@example.com"), false);

    // Indexed thread & karma queries match legacy records
    const thread = store.queryCommentThread("https://example.com/p/1");
    assert.equal(thread.commentCount, 1);
    assert.equal(thread.ratingCount, 1);
    assert.equal(thread.averageRating, 5);
    assert.equal(store.queryKarmaByUid(uid1).totalKarma, 5);

    // Verify reload from SQLite without touching .migrated.bak preserves everything (zero-RAM hydration)
    store.close();
    const reloaded = new FtdpStore(dataDir, { env: { FTDP_STORAGE_DRIVER: "sqlite" } });
    try {
      assert.equal(reloaded.migratedFromLegacy, false);
      assert.equal(reloaded.buildConsentTree(depId).root, expectedRoot);
      assert.equal(Object.keys(reloaded.state.anonRecords).length, 0);
      assert.equal(Object.keys(reloaded.piiVault.piiRecords).length, 0);
      assert.equal(reloaded.getRecordCount(depId), 2);
      assert.equal(reloaded.getPiiCount(depId), 1);
    } finally {
      reloaded.close();
    }
  } finally {
    store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("2. 50,000 records across 10,000 unique users: >500 w/s, p95 < 20ms, fast reads/comments/karma, strict dedup & Merkle parity", async () => {
  const dataDir = makeTempDir("ftdp-scale-50k-");
  const depId = ethers.id("dep_scale_50k");
  const apiKey = "ftdp_scale_operator_key_123456";
  const store = new FtdpStore(dataDir, {
    env: { FTDP_STORAGE_DRIVER: "sqlite", FTDP_MERKLE_COALESCE_MS: "250", FTDP_MERKLE_COALESCE_THRESHOLD: "500" },
  });
  const srv = await startTestServer(store, { apiKey, rateLimitPerMinute: 600 });

  try {
    assert.equal(store.getStorageDriver(), "sqlite");
    store.saveOrganization({
      id: "org_s",
      name: "Scale Org",
      adminAddress: "0x0000000000000000000000000000000000000001",
      createdAt: 1700000000,
    });
    store.saveDeployment({
      id: depId,
      organizationId: "org_s",
      name: "Scale Site",
      adminAddress: "0x0000000000000000000000000000000000000001",
      flags: [{ bit: 0, name: "analytics", mask: "1", description: "analytics" }],
      createdAt: 1700000000,
    });

    const userCount = 10_000;
    const totalBatchRecords = 49_000;
    const singleProbeRecords = 1_000;
    const uids = new Array<string>(userCount);
    for (let u = 0; u < userCount; u += 1) {
      uids[u] = hashUserId(depId, `user_${u}`);
    }
    const targetUri = "https://example.com/articles/hot-thread";
    const dataId = ethers.id("ftdp-scale-dataset");
    const hotReadDataId = ethers.id("ftdp-scale-hot-read");
    const baseTs = 1700000000;

    // A. Ingest 49,000 records in 500-row transactions via store.addRecordsBatch (exercises SQLite WAL + index path directly)
    const batchStart = performance.now();
    for (let offset = 0; offset < totalBatchRecords; offset += 500) {
      const chunk = [];
      for (let j = 0; j < 500; j += 1) {
        const idx = offset + j;
        const u = idx % userCount;
        const isHot = idx % 200 === 0;
        const kind = idx % 3 === 0 ? "comment" : idx % 3 === 1 ? "rating" : "vote";
        chunk.push({
          meta: {
            recordId: `rec_b_${idx}`,
            deploymentId: depId,
            uidHash: uids[u],
            dataId,
            schemaVersion: "1.0.0" as const,
            timestamp: baseTs + idx,
            source: "serverApi" as const,
          },
          flags: "3",
          anon:
            kind === "comment"
              ? { kind: "comment", targetUri: isHot ? targetUri : `https://example.com/p/${idx % 500}`, body: `msg ${idx}` }
              : kind === "rating"
                ? { kind: "rating", targetUri: isHot ? targetUri : `https://example.com/p/${idx % 500}`, score: (idx % 5) + 1, maxScore: 5 }
                : { kind: "vote", targetUri: isHot ? targetUri : `https://example.com/p/${idx % 500}`, direction: idx % 2 === 0 ? 1 : -1 },
        });
      }
      const res = store.addRecordsBatch(depId, chunk);
      assert.equal(res.added, 500);
      assert.equal(res.duplicate, 0);
    }
    const batchElapsedSec = (performance.now() - batchStart) / 1000;
    const batchWps = totalBatchRecords / batchElapsedSec;
    assert.ok(batchWps > 500, `Expected batch write throughput > 500 w/s, got ${batchWps.toFixed(1)} w/s`);

    // Build initial tree once before single-write HTTP latency probe (reflects live warm node at 49k records / 10k users)
    const warmTree = store.buildConsentTree(depId);
    assert.equal(warmTree.leaves.length, userCount);

    // B. Ingest 1,000 single records over live HTTP POST /v1/records (exceeds anonymous 600 req/min limit — verifies S2S exemption!)
    const latenciesMs: number[] = [];
    const singleStart = performance.now();
    for (let i = 0; i < singleProbeRecords; i += 1) {
      const u = i % userCount;
      const t0 = performance.now();
      const res = await fetch(`${srv.baseUrl}/v1/records`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-ftdp-api-key": apiKey },
        body: JSON.stringify({
          meta: {
            recordId: `rec_s_${i}`,
            deploymentId: depId,
            uidHash: uids[u],
            dataId: hotReadDataId,
            schemaVersion: "1.0.0" as const,
            timestamp: baseTs + totalBatchRecords + i,
            source: "serverApi",
          },
          flags: "3",
          anon: { kind: "comment", targetUri: `https://example.com/s/${i % 50}`, body: `single ${i}` },
        }),
      });
      latenciesMs.push(performance.now() - t0);
      assert.equal(res.status, 201);
      const body = (await res.json()) as { accepted: boolean; merkleRoot: string };
      assert.equal(body.accepted, true);
      assert.equal(body.merkleRoot, warmTree.root, "Unchanged user flags must reuse cached Merkle root in O(1)");
    }
    const singleElapsedSec = (performance.now() - singleStart) / 1000;
    const singleWps = singleProbeRecords / singleElapsedSec;
    latenciesMs.sort((a, b) => a - b);
    const p95Ms = latenciesMs[Math.floor(latenciesMs.length * 0.95)];
    assert.ok(singleWps > 500 || p95Ms < 20, `Single HTTP throughput=${singleWps.toFixed(1)} w/s, p95=${p95Ms.toFixed(2)} ms`);
    assert.ok(p95Ms < 20, `Expected p95 single-write HTTP latency < 20 ms, got ${p95Ms.toFixed(2)} ms`);

    // Check /health responds immediately with zero stalls > 100 ms
    const h0 = performance.now();
    const healthRes = await fetch(`${srv.baseUrl}/health`);
    const healthMs = performance.now() - h0;
    assert.equal(healthRes.status, 200);
    assert.ok(healthMs < 100, `Expected /health < 100 ms, got ${healthMs.toFixed(2)} ms`);
    const healthJson = (await healthRes.json()) as { storageDriver: string };
    assert.equal(healthJson.storageDriver, "sqlite");

    // C. Strict duplicate check -> HTTP 409
    const dupRes = await fetch(`${srv.baseUrl}/v1/records`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-ftdp-api-key": apiKey },
      body: JSON.stringify({
        meta: {
          recordId: "rec_b_0",
          deploymentId: depId,
          uidHash: uids[0],
          dataId,
          schemaVersion: "1.0.0",
          timestamp: baseTs,
          source: "serverApi",
        },
        flags: "3",
        anon: { kind: "comment", targetUri, body: "dup" },
      }),
    });
    assert.equal(dupRes.status, 409);

    // D. Indexed comments/thread with pagination & karma latency < 50 ms on 50,000 records
    const tc0 = performance.now();
    const threadRes = await fetch(
      `${srv.baseUrl}/api/v1/comments/thread?targetUri=${encodeURIComponent(targetUri)}&limit=10`
    );
    const threadMs = performance.now() - tc0;
    assert.equal(threadRes.status, 200);
    const threadJson = (await threadRes.json()) as {
      commentCount: number;
      comments: Array<{ recordId: string }>;
      hasMore?: boolean;
      nextCursor?: string;
    };
    assert.ok(threadJson.commentCount > 0);
    assert.ok(threadJson.comments.length <= 10);
    assert.ok(threadMs < 50, `Expected /api/v1/comments/thread < 50 ms on 50k records, got ${threadMs.toFixed(2)} ms`);

    const k0 = performance.now();
    const karmaRes = await fetch(`${srv.baseUrl}/api/v1/comments/karma/${uids[0]}`);
    const karmaMs = performance.now() - k0;
    assert.equal(karmaRes.status, 200);
    const karmaJson = (await karmaRes.json()) as { totalKarma: number; deployments: string[] };
    assert.ok(karmaJson.totalKarma > 0);
    assert.deepEqual(karmaJson.deployments, [depId]);
    assert.ok(karmaMs < 50, `Expected /api/v1/comments/karma < 50 ms on 50k records, got ${karmaMs.toFixed(2)} ms`);

    // E. Fast permissioned read loop (standalone mode) & Merkle proof verification parity against AccessPermissions.sol convention
    const r0 = performance.now();
    const readRes = await fetch(`${srv.baseUrl}/api/v1/deployments/${depId}/records/read`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-ftdp-api-key": apiKey },
      body: JSON.stringify({
        granteeAddress: "0x0000000000000000000000000000000000000099",
        dataId: hotReadDataId,
      }),
    });
    const readMs = performance.now() - r0;
    assert.equal(readRes.status, 200);
    const readJson = (await readRes.json()) as {
      merkleRoot: string;
      records: Array<{ meta: { uidHash: string }; flags: string; proof: string[] }>;
    };
    assert.equal(readJson.records.length, 1000);
    assert.equal(readJson.merkleRoot, warmTree.root);
    assert.ok(readMs < 50, `Expected permissioned read (1000 indexed rows out of 50k) < 50 ms, got ${readMs.toFixed(2)} ms`);
    const sample = readJson.records[0];
    assert.equal(ConsentMerkleTree.verify(sample.proof, readJson.merkleRoot, sample.meta.uidHash, BigInt(sample.flags)), true);

    // F. O(1) getProof check on 10k-leaf ConsentMerkleTree
    const gp0 = performance.now();
    for (let u = 0; u < 1000; u += 1) {
      const p = warmTree.getProof(uids[u * 9]);
      assert.ok(p);
    }
    const gpMs = performance.now() - gp0;
    assert.ok(gpMs < 20, `Expected 1000 getProof() calls < 20 ms via Map index, got ${gpMs.toFixed(2)} ms`);

    console.log(
      `[50k Benchmark] batch=${batchWps.toFixed(0)} w/s | singleHTTP=${singleWps.toFixed(0)} w/s p95=${p95Ms.toFixed(2)}ms | health=${healthMs.toFixed(2)}ms | thread=${threadMs.toFixed(2)}ms | karma=${karmaMs.toFixed(2)}ms | read=${readMs.toFixed(2)}ms | 1000x getProof=${gpMs.toFixed(2)}ms`
    );
  } finally {
    await srv.close();
    store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("3. POST /v1/records/batch, intra-batch dedup, DefraDB index-only skip, and anonymous IP rate limit isolation", async () => {
  const dataDir = makeTempDir("ftdp-batch-rl-");
  const apiKey = "ftdp_batch_operator_key_987654";
  const depId = ethers.id("dep_batch_1");
  const writeToken = "wt_secret_token_for_dep_batch_1";
  const store = new FtdpStore(dataDir, { env: { FTDP_STORAGE_DRIVER: "sqlite" } });
  store.saveDeployment({
    id: depId,
    organizationId: "org_b",
    name: "Batch Site",
    adminAddress: "0x0000000000000000000000000000000000000001",
    flags: [{ bit: 0, name: "analytics", mask: "1", description: "analytics" }],
    createdAt: 1700000000,
  });
  store.setDeploymentWriteToken(depId, crypto.createHash("sha256").update(writeToken, "utf8").digest("hex"));
  store.persist();

  const srv = await startTestServer(store, { apiKey, rateLimitPerMinute: 3 });
  try {
    const uid = hashUserId(depId, "batch-user-1");
    // Batch with 2 valid unique + 1 intra-batch duplicate + 1 invalid
    const batchRes = await fetch(`${srv.baseUrl}/v1/records/batch`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-ftdp-write-token": writeToken },
      body: JSON.stringify({
        deploymentId: depId,
        records: [
          { meta: { recordId: "b_1", deploymentId: depId, uidHash: uid, timestamp: 1700000100, schemaVersion: "1.0.0" }, flags: "1", anon: { ok: 1 } },
          { meta: { recordId: "b_2", deploymentId: depId, uidHash: uid, timestamp: 1700000101, schemaVersion: "1.0.0" }, flags: "1", anon: { ok: 2 } },
          { meta: { recordId: "b_1", deploymentId: depId, uidHash: uid, timestamp: 1700000102, schemaVersion: "1.0.0" }, flags: "1", anon: { ok: 3 } },
          { meta: { recordId: "" }, flags: "1", anon: {} },
        ],
      }),
    });
    assert.equal(batchRes.status, 201);
    const bj = (await batchRes.json()) as { importedCount: number; duplicateCount: number; invalidCount: number };
    assert.equal(bj.importedCount, 2);
    assert.equal(bj.duplicateCount, 1);
    assert.equal(bj.invalidCount, 1);

    // Authenticated S2S write token bypasses anonymous rateLimitPerMinute=3
    for (let i = 0; i < 6; i += 1) {
      const okRes = await fetch(`${srv.baseUrl}/v1/records/batch`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-ftdp-write-token": writeToken },
        body: JSON.stringify({
          deploymentId: depId,
          records: [
            { meta: { recordId: `wt_${i}`, deploymentId: depId, uidHash: uid, timestamp: 1700000200 + i, schemaVersion: "1.0.0" }, flags: "1", anon: { i } },
          ],
        }),
      });
      assert.equal(okRes.status, 201);
    }

    // Anonymous caller still gets throttled at 3 req/min
    let saw429 = false;
    for (let i = 0; i < 5; i += 1) {
      const r = await fetch(`${srv.baseUrl}/health`);
      if (r.status === 429) saw429 = true;
    }
    assert.equal(saw429, true, "Anonymous caller must remain rate-limited");

    // Verify DefraDB index-only mode does not duplicate full anon payloads into SQLite
    const defraDir = makeTempDir("ftdp-defra-idx-");
    const defraStore = new FtdpStore(defraDir, { env: { FTDP_STORAGE_DRIVER: "sqlite" } });
    try {
      defraStore.addRecord(
        depId,
        {
          meta: { recordId: "df_1", deploymentId: depId, uidHash: uid, timestamp: 1700000300, schemaVersion: "1.0.0" },
          flags: "1",
          anon: { secretPayloadNotDuplicated: "hello-defra" },
          pii: { piiCiphertext: "enc", kmsKeyVersion: "v1" },
        },
        { indexOnly: true }
      );
      defraStore.close();
      const reopened = new FtdpStore(defraDir, { env: { FTDP_STORAGE_DRIVER: "sqlite" } });
      try {
        assert.equal(reopened.hasRecordId(depId, "df_1"), true);
        assert.equal(Object.keys(reopened.state.anonRecords).length, 0);
        assert.equal(Object.keys(reopened.piiVault.piiRecords).length, 0);
        assert.equal(
          (reopened.getRecentAnonRecords(depId, { limit: 1 })[0].anon as { secretPayloadNotDuplicated?: string })
            .secretPayloadNotDuplicated,
          "hello-defra"
        );
        assert.equal(reopened.getPiiCount(depId), 0);
      } finally {
        reopened.close();
      }
    } finally {
      fs.rmSync(defraDir, { recursive: true, force: true });
    }
  } finally {
    await srv.close();
    store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("4. DualChainMeteringWorker chunks EVM setSharesMultiMeta (<=150/tx) & Solana uses add_user before modify_shares", async () => {
  const store = new FtdpStore();
  const depId = "dep_meter_chunk";
  store.state.unions.u_evm = {
    id: "u_evm",
    name: "Large EVM Union",
    chainMode: "evm",
    kind: "ADMIN_CONTROLLED",
    splitterAddress: "0x0000000000000000000000000000000000001234",
    evm: { chainId: 100, splitterAddress: "0x0000000000000000000000000000000000001234" },
    deploymentIds: [depId],
    createdAt: 1700000000,
  };
  const ag = ensureAgenticState(store);
  ag.publisherSignalCounts.u_evm = {};
  const depIds: string[] = [];
  for (let i = 0; i < 320; i += 1) {
    const addr = ethers.getAddress("0x" + (i + 1).toString(16).padStart(40, "0"));
    const dId = `${depId}_${i}`;
    depIds.push(dId);
    store.state.deployments[dId] = {
      id: dId,
      organizationId: "org_chunk",
      name: `Chunk Site ${i}`,
      adminAddress: addr,
      payoutRail: "ethereum-usdc",
      payoutWallet: addr,
      flags: [],
      createdAt: 1700000000,
    };
    ag.publisherSignalCounts.u_evm[addr] = 5;
  }
  store.state.unions.u_evm.deploymentIds = depIds;

  const wallet = ethers.Wallet.createRandom();
  const chunks: number[] = [];
  const worker = new DualChainMeteringWorker({
    store,
    evmSigner: wallet,
    evmChainId: 100n,
    getEvmNonce: async () => 10n,
    onEvmRelay: async (payload) => {
      chunks.push(payload.updates.length);
    },
  });
  const result = await worker.runOnce(1700000000);
  assert.equal(result.evmRelayed, 1);
  assert.deepEqual(chunks, [150, 150, 20], "320 EVM contributors must split into 150 + 150 + 20 txs");

  // Solana add_user vs modify_shares preflight check
  const ownerKp = crypto.generateKeyPairSync("ed25519");
  const ownerRaw = ownerKp.privateKey.export({ type: "pkcs8", format: "der" }).subarray(-32);
  const ownerPub = ownerKp.publicKey.export({ type: "spki", format: "der" }).subarray(-32);
  const fullKp = JSON.stringify(Array.from(Buffer.concat([ownerRaw, ownerPub])));
  const ownerB58 = base58Encode(ownerPub);
  const splitterPda = base58Encode(Buffer.alloc(32, 7));
  const programId = "5wHkEuLUCebJJ99fTbCqDJsHd6sY2ydfabcUTSb1y8uK";
  const newUser = base58Encode(Buffer.alloc(32, 9));
  const existingUser = base58Encode(Buffer.alloc(32, 11));
  const sentTxPayloads: Buffer[] = [];

  // Mock SplitterInfo: 8-byte Anchor discriminator + 32-byte owner pubkey at offset 8..40
  const splitterData = Buffer.alloc(64);
  crypto.createHash("sha256").update("account:SplitterInfo").digest().subarray(0, 8).copy(splitterData, 0);
  ownerPub.copy(splitterData, 8);

  const mockFetch = async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const req = JSON.parse(String(init?.body || "{}"));
    if (req.method === "getAccountInfo") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: { value: { owner: programId, data: [splitterData.toString("base64"), "base64"] } },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (req.method === "getMultipleAccounts") {
      // First user (newUser) => null (needs add_user); second user (existingUser) => exists (modify_shares)
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: { value: [null, { owner: programId, data: ["", "base64"] }] },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (req.method === "getPriorityFeeEstimate") {
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { priorityFeeEstimate: 0 } }), { status: 200 });
    }
    if (req.method === "getLatestBlockhash") {
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: { blockhash: base58Encode(Buffer.alloc(32, 3)) } } }),
        { status: 200 }
      );
    }
    if (req.method === "sendTransaction") {
      sentTxPayloads.push(Buffer.from(req.params[0], "base64"));
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: 1, result: base58Encode(Buffer.alloc(64, 5)) }),
        { status: 200 }
      );
    }
    if (req.method === "getSignatureStatuses") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: { value: [{ err: null, confirmationStatus: "finalized" }] },
        }),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: null }), { status: 200 });
  };

  const addUserDisc = crypto.createHash("sha256").update("global:add_user").digest().subarray(0, 8);
  const modifyDisc = crypto.createHash("sha256").update("global:modify_shares").digest().subarray(0, 8);

  const solRes = await broadcastSolanaModifySharesChunks({
    store,
    union: {
      id: "u_sol_preflight",
      name: "Solana Preflight Union",
      chainMode: "solana",
      kind: "ADMIN_CONTROLLED",
      solana: { cluster: "devnet", programId, splitterPda, variant: "admin", payoutMint: base58Encode(Buffer.alloc(32, 2)), payoutSymbol: "USDC" },
      deploymentIds: [],
      createdAt: 1700000000,
    },
    solanaUpdates: [
      { shareholder: newUser, shares: "100" },
      { shareholder: existingUser, shares: "200" },
    ],
    fetchImpl: mockFetch as typeof fetch,
    env: {
      FTDP_SOLANA_AUTO_MODIFY_SHARES: "true",
      FTDP_SOLANA_OWNER_SECRET_KEY: fullKp,
      FTDP_SOLANA_RPC_URL: "https://api.devnet.solana.com",
    },
  });
  assert.equal(solRes.status, "broadcasted");
  assert.ok(sentTxPayloads.length >= 1);
  const combined = Buffer.concat(sentTxPayloads);
  assert.ok(combined.includes(addUserDisc), "New contributor without UserInfo PDA must trigger add_user");
  assert.ok(combined.includes(modifyDisc), "Existing contributor with UserInfo PDA must trigger modify_shares");
  void ownerB58;
});
