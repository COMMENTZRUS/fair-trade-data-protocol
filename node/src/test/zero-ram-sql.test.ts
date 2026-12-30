import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ethers } from "ethers";
import { ConsentMerkleTree, type DataUnionRecord, type FtdpRecord } from "@ftdp/sdk";
import { createFtdpServer } from "../server";
import { FtdpStore } from "../store";
import { PiiEnvelopeCrypto } from "../piiCrypto";
import { meterUnionContributions } from "../metering";
import { PostgresStorageBackend } from "../storageBackend";
import { listX402Catalog } from "../agentic/x402";
import { computeUnionQualitySla } from "../agentic/marketplace";
import { DefraClient } from "../defraClient";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmTempDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

function makeMockDefraClient(opts?: { failFirst?: number }) {
  const createdAnon: Array<{ recordId: string; deploymentId: string; docId: string }> = [];
  const createdPii: Array<{ recordId: string; deploymentId: string; piiCiphertext: string; docId: string }> = [];
  const consentUpserts: Array<{ deploymentId: string; uidHash: string; flags: string }> = [];
  const deletedDocs: Array<{ collection: string; docId: string }> = [];
  let remainingFailures = opts?.failFirst ?? 0;
  let seq = 0;

  const client = {
    async healthCheck() {
      return true;
    },
    async createAnonRecord(rec: Pick<FtdpRecord, "meta" | "flags" | "anon">) {
      if (remainingFailures > 0) {
        remainingFailures -= 1;
        throw new Error("Transient DefraDB outage");
      }
      seq += 1;
      const docId = `bae_anon_${seq}`;
      createdAnon.push({ recordId: rec.meta.recordId, deploymentId: rec.meta.deploymentId, docId });
      return { docId, cid: `cid_anon_${seq}` };
    },
    async createPiiVaultRecord(input: {
      recordId: string;
      deploymentId: string;
      uidHash: string;
      piiCiphertext: string;
      kmsKeyVersion: string;
      timestamp: number;
    }) {
      seq += 1;
      const docId = `bae_pii_${seq}`;
      createdPii.push({
        recordId: input.recordId,
        deploymentId: input.deploymentId,
        piiCiphertext: input.piiCiphertext,
        docId,
      });
      return { docId, cid: `cid_pii_${seq}` };
    },
    async upsertConsentState(input: { deploymentId: string; uidHash: string; flags: string; updatedAt: number }) {
      consentUpserts.push({ deploymentId: input.deploymentId, uidHash: input.uidHash, flags: input.flags });
      return { docId: `bae_consent_${seq}` };
    },
    async deleteDocument(collection: string, docId: string) {
      deletedDocs.push({ collection, docId });
    },
    async queryAnonRecords() {
      return [];
    },
    async expireGranteeGrant() {
      return 0;
    },
    async deleteDeploymentDocuments() {
      return 0;
    },
  } as unknown as DefraClient;

  return { client, createdAnon, createdPii, consentUpserts, deletedDocs };
}

test("1. Zero-RAM SQLite reload on 50,000+ records preserves full parity across counts, dedup, union catalog, metering, comments, karma, x402 sample, CSV export & reads", async () => {
  const dataDir = makeTempDir("ftdp-zero-ram-50k-");
  const depId = ethers.id("dep_zero_ram_50k");
  const unionId = "du_zero_ram_test";
  const apiKey = "ftdp_zero_ram_operator_key_123456";
  const payoutWallet = "0x1111111111111111111111111111111111111111";
  const piiCrypto = new PiiEnvelopeCrypto("11".repeat(32));
  const nowSec = Math.floor(Date.now() / 1000);
  const targetUri = "https://example.com/posts/zero-ram";
  const specialUid = ethers.id("special_user_001");
  const users = Array.from({ length: 25 }, (_, i) => ethers.id(`u_zero_ram_${i}`));

  try {
    let store = new FtdpStore(dataDir, { env: { FTDP_STORAGE_DRIVER: "sqlite" } });
    store.saveOrganization({
      id: "org_zr",
      name: "Zero RAM Org",
      adminAddress: payoutWallet,
      createdAt: nowSec,
    });
    store.saveDeployment({
      id: depId,
      organizationId: "org_zr",
      name: "Zero RAM Site",
      adminAddress: payoutWallet,
      payoutRail: "ethereum-usdc",
      payoutWallet,
      flags: [{ bit: 0, mask: "1", name: "Analytics", description: "Allow analytics" }],
      createdAt: nowSec,
    });
    const union: DataUnionRecord = {
      id: unionId,
      name: "Zero RAM Union",
      kind: "ADMIN_CONTROLLED",
      splitterAddress: payoutWallet,
      deploymentIds: [depId],
      createdAt: nowSec,
      chainMode: "evm",
    };
    store.saveUnion(union);

    // Insert 50,000 records in batches of 500 (including comments, ratings, votes, PII envelopes, and dirty record excluded from metering)
    const total = 50_000;
    for (let base = 0; base < total; base += 500) {
      const batch: FtdpRecord[] = [];
      for (let j = 0; j < 500; j += 1) {
        const idx = base + j;
        const uidHash = idx < 3 ? specialUid : users[idx % users.length];
        const recordId = `zr_${idx}`;
        const anon: Record<string, unknown> =
          idx === 0
            ? { kind: "comment", targetUri, body: "First zero-RAM comment", topic: "tech", event: "page_view" }
            : idx === 1
              ? { kind: "rating", targetUri, score: 5, maxScore: 5, topic: "tech", event: "page_view" }
              : idx === 2
                ? { kind: "vote", targetUri, direction: 1, topic: "tech", event: "page_view" }
                : idx === 3
                  ? { topic: "tech", leakedNote: "alice@example.com" } // flagged pii_clean = 0 at ingest
                  : { topic: "tech", event: "page_view", contributorWallet: payoutWallet };
        const encPii =
          idx === 0 || idx === 4
            ? (piiCrypto.encrypt(depId, { email: `user${idx}@example.com` }, undefined, { recordId, uidHash }) as unknown as Record<string, unknown>)
            : undefined;
        batch.push({
          meta: {
            recordId,
            deploymentId: depId,
            uidHash,
            timestamp: nowSec - 1000 + Math.floor(idx / 50),
            schemaVersion: "1.0.0",
            source: "webSdk",
          },
          flags: "3",
          anon,
          ...(encPii ? { pii: encPii } : {}),
        });
      }
      const res = store.addRecordsBatch(depId, batch);
      assert.equal(res.added, 500);
    }
    store.close();

    // Restart FtdpStore and verify ZERO record payloads are hydrated into RAM + fast boot
    const bootStart = performance.now();
    store = new FtdpStore(dataDir, { env: { FTDP_STORAGE_DRIVER: "sqlite" } });
    const bootMs = performance.now() - bootStart;
    assert.ok(bootMs < 200, `SQLite zero-RAM boot took ${bootMs.toFixed(1)}ms (expected < 200ms)`);
    assert.equal(Object.keys(store.state.anonRecords).length, 0);
    assert.equal(Object.keys(store.piiVault.piiRecords).length, 0);
    assert.equal(store.getRecordCount(depId), total);
    assert.equal(store.getPiiCount(depId), 2);

    const app = createFtdpServer({ store, apiKey, piiCrypto, rateLimitPerMinute: 100_000 });
    try {
      // Duplicate 409 check works strictly via SQL PK
      const dupRes = await app.handleRequest(
        "POST",
        "/v1/records",
        { "x-ftdp-api-key": apiKey, "content-type": "application/json" },
        JSON.stringify({
          meta: {
            recordId: "zr_0",
            deploymentId: depId,
            uidHash: specialUid,
            timestamp: nowSec,
            schemaVersion: "1.0.0",
            source: "webSdk",
          },
          flags: "3",
          anon: { topic: "tech" },
        }),
        "127.0.0.1"
      );
      assert.equal(dupRes.status, 409);

      // Comment thread & karma
      const threadRes = await app.handleRequest(
        "GET",
        `/api/v1/comments/thread?targetUri=${encodeURIComponent(targetUri)}`,
        {},
        "",
        "127.0.0.1"
      );
      assert.equal(threadRes.status, 200);
      const threadJson = JSON.parse(threadRes.body);
      assert.equal(threadJson.commentCount, 1);
      assert.equal(threadJson.ratingCount, 1);
      assert.equal(threadJson.averageRating, 5);
      assert.equal(threadJson.voteScore, 1);

      const karmaRes = await app.handleRequest("GET", `/api/v1/comments/karma/${specialUid}`, {}, "", "127.0.0.1");
      assert.equal(karmaRes.status, 200);
      assert.equal(JSON.parse(karmaRes.body).totalKarma, 9);

      // Metering excludes rows flagged pii_clean=0 by scanForRawPii (zr_0..zr_2 raw URL targetUri + zr_3 leaked email)
      const metered = meterUnionContributions(store, store.state.unions[unionId], {
        requiredFlags: 1n,
        weightPerRecord: 100n,
      });
      assert.equal(metered.totalConsentedRecords, total - 4);
      assert.equal(metered.contributorCount, 1);

      // x402 catalog & sample endpoint
      const catalog = listX402Catalog(store);
      assert.ok(catalog.length >= 1);
      const sampleRes = await app.handleRequest("GET", `/v1/x402/unions/${unionId}/sample`, {}, "", "127.0.0.1");
      assert.equal(sampleRes.status, 200);
      const sampleJson = JSON.parse(sampleRes.body);
      assert.ok(sampleJson.unionId === unionId);

      // Permissioned read with limit
      const readRes = await app.handleRequest(
        "POST",
        `/api/v1/deployments/${depId}/records/read`,
        { "x-ftdp-api-key": apiKey, "content-type": "application/json" },
        JSON.stringify({ granteeAddress: payoutWallet, requiredFlags: "1", limit: 25 }),
        "127.0.0.1"
      );
      assert.equal(readRes.status, 200);
      assert.equal(JSON.parse(readRes.body).records.length, 25);

      // CSV export streams all rows with hashed PII and zero raw emails
      const csvRes = await app.handleRequest(
        "GET",
        `/api/v1/deployments/${depId}/export/csv`,
        { "x-ftdp-api-key": apiKey },
        "",
        "127.0.0.1"
      );
      assert.equal(csvRes.status, 200);
      const lines = csvRes.body.trim().split(/\r?\n/);
      assert.equal(lines.length, total + 1);
      assert.equal(csvRes.body.includes("user0@example.com"), false);
      assert.equal(csvRes.body.includes("hashed_from_aes256_vault"), true);

      // RAM mirrors stayed empty after all reads & exports
      assert.equal(Object.keys(store.state.anonRecords).length, 0);
      assert.equal(Object.keys(store.piiVault.piiRecords).length, 0);
    } finally {
      app.server.close();
      store.close();
    }
  } finally {
    rmTempDir(dataDir);
  }
});

test("2. 100,000 records in SQLite WAL: boot < 200ms and flat RSS < 250MB after querying", () => {
  const dataDir = makeTempDir("ftdp-zero-ram-100k-");
  const depId = ethers.id("dep_zero_ram_100k");
  const nowSec = Math.floor(Date.now() / 1000);
  const uid = ethers.id("u_100k");
  try {
    let store = new FtdpStore(dataDir, { env: { FTDP_STORAGE_DRIVER: "sqlite" } });
    for (let base = 0; base < 100_000; base += 1000) {
      const batch: FtdpRecord[] = [];
      for (let j = 0; j < 1000; j += 1) {
        const idx = base + j;
        batch.push({
          meta: {
            recordId: `k_${idx}`,
            deploymentId: depId,
            uidHash: uid,
            timestamp: nowSec - 10_000 + Math.floor(idx / 10),
            schemaVersion: "1.0.0",
          },
          flags: "1",
          anon: { topic: "news", event: "page_view", seq: idx },
        });
      }
      store.addRecordsBatch(depId, batch);
    }
    store.close();

    // Measure cold-restart boot time and RSS in a clean Node process (mirrors Railway container boot without Test 1 heap noise)
    const storeModulePath = path.resolve(__dirname, "..", "store.js");
    const probeScript = [
      `const { FtdpStore } = require(${JSON.stringify(storeModulePath)});`,
      `const t0 = performance.now();`,
      `const s = new FtdpStore(${JSON.stringify(dataDir)}, { env: { FTDP_STORAGE_DRIVER: "sqlite" } });`,
      `const bootMs = performance.now() - t0;`,
      `const anonKeys = Object.keys(s.state.anonRecords).length;`,
      `const piiKeys = Object.keys(s.piiVault.piiRecords).length;`,
      `const count = s.getRecordCount(${JSON.stringify(depId)});`,
      `const recent = s.getRecentAnonRecords(${JSON.stringify(depId)}, { limit: 20 }).length;`,
      `const mem = process.memoryUsage();`,
      `s.close();`,
      `process.stdout.write(JSON.stringify({ bootMs, anonKeys, piiKeys, count, recent, rssMb: mem.rss / 1048576, heapUsedMb: mem.heapUsed / 1048576 }));`,
    ].join("\n");
    const rawOut = execFileSync(process.execPath, ["-e", probeScript], { encoding: "utf8" });
    const stats = JSON.parse(rawOut) as {
      bootMs: number;
      anonKeys: number;
      piiKeys: number;
      count: number;
      recent: number;
      rssMb: number;
      heapUsedMb: number;
    };
    assert.ok(stats.bootMs < 200, `100k SQLite zero-RAM boot took ${stats.bootMs.toFixed(1)}ms (expected < 200ms)`);
    assert.equal(stats.anonKeys, 0);
    assert.equal(stats.piiKeys, 0);
    assert.equal(stats.count, 100_000);
    assert.equal(stats.recent, 20);
    assert.ok(stats.rssMb < 250, `Expected cold-boot RSS < 250 MB after loading/querying 100k rows, got ${stats.rssMb.toFixed(1)} MB`);
    console.log(
      `[100k Zero-RAM SQLite] boot=${stats.bootMs.toFixed(1)}ms | rss=${stats.rssMb.toFixed(1)}MB | heapUsed=${stats.heapUsedMb.toFixed(1)}MB`
    );
  } finally {
    rmTempDir(dataDir);
  }
});

test("3. Off-thread worker Merkle rebuild with 25,000 unique users keeps /health < 50ms and matches synchronous root", async () => {
  const dataDir = makeTempDir("ftdp-merkle-worker-25k-");
  const depId = ethers.id("dep_merkle_25k");
  try {
    const store = new FtdpStore(dataDir, {
      env: { FTDP_STORAGE_DRIVER: "sqlite" },
      merkleWorkerThreshold: 10_000,
      merkleCoalesceMs: 10,
      merkleCoalesceThreshold: 1,
    });
    const entries: Array<{ uidHash: string; flags: bigint }> = [];
    store.state.userFlags[depId] = {};
    for (let i = 0; i < 25_000; i += 1) {
      const uidHash = ethers.id(`mw_user_${i}`).toLowerCase();
      store.state.userFlags[depId][uidHash] = "1";
      entries.push({ uidHash, flags: 1n });
    }
    const app = createFtdpServer({ store, apiKey: "ftdp_worker_key_123456" });
    try {
      // Seed initial cached tree synchronously once
      const initial = store.buildConsentTree(depId);
      assert.equal(initial.leaves.length, 25_000);

      // Flip 1 user's flags and trigger off-thread worker rebuild
      const flippedUid = entries[0].uidHash;
      entries[0].flags = 3n;
      store.setUserFlags(depId, flippedUid, "3");
      const summaryDuring = store.getMerkleSummary(depId);
      assert.equal(summaryDuring.stale, true);

      // Probe /health repeatedly while the worker builds the 25k-leaf tree
      let maxHealthMs = 0;
      const healthTimer = setInterval(async () => {
        const t0 = performance.now();
        const res = await app.handleRequest("GET", "/health", {}, "", "127.0.0.1");
        const elapsed = performance.now() - t0;
        if (elapsed > maxHealthMs) maxHealthMs = elapsed;
        assert.equal(res.status, 200);
      }, 5);
      await store.waitForMerkleIdle(depId);
      clearInterval(healthTimer);

      const expectedRoot = new ConsentMerkleTree(entries).root;
      assert.equal(store.getMerkleSummary(depId).root, expectedRoot);
      assert.ok(maxHealthMs < 50, `Expected /health max latency < 50ms during 25k worker rebuild, got ${maxHealthMs.toFixed(1)}ms`);
    } finally {
      app.server.close();
      store.close();
    }
  } finally {
    rmTempDir(dataDir);
  }
});

test("4. PostgresStorageBackend skips full-table hydration on initAsync and runs concurrent writeRecordsAsync in parallel with RETURNING dedup", async () => {
  const queries: string[] = [];
  let inFlightInserts = 0;
  let maxConcurrentInserts = 0;

  const mockPool = {
    async query(sql: string, values?: unknown[]) {
      queries.push(sql.trim().replace(/\s+/g, " "));
      if (/INSERT INTO anon_records/i.test(sql)) {
        inFlightInserts += 1;
        if (inFlightInserts > maxConcurrentInserts) maxConcurrentInserts = inFlightInserts;
        await new Promise((resolve) => setTimeout(resolve, 25));
        inFlightInserts -= 1;
        const depId = String(values?.[0] ?? "");
        const recId = String(values?.[1] ?? "");
        if (recId === "dup_rec") return { rows: [] };
        return { rows: [{ deployment_id: depId, record_id: recId }] };
      }
      if (/SELECT/i.test(sql)) return { rows: [] };
      return { rows: [] };
    },
    async end() {},
  };

  const pg = new PostgresStorageBackend("postgres://user:pass@localhost:5432/ftdp");
  // Inject mock pool directly without requiring a live Postgres daemon
  (pg as unknown as { mainPool: typeof mockPool; piiPool: typeof mockPool }).mainPool = mockPool;
  (pg as unknown as { mainPool: typeof mockPool; piiPool: typeof mockPool }).piiPool = mockPool;

  const state = { organizations: {}, deployments: {}, unions: {}, marketOffers: {}, anonRecords: {}, userFlags: {} };
  const piiVault = { piiRecords: {} };
  await pg.initAsync(state, piiVault);

  assert.equal(queries.some((q) => /SELECT .* FROM anon_records/i.test(q)), false, "Must never SELECT * FROM anon_records on boot");
  assert.equal(queries.some((q) => /SELECT .* FROM pii_records/i.test(q)), false, "Must never SELECT * FROM pii_records on boot");

  const mkEntry = (recordId: string) => ({
    deploymentId: "dep_pg",
    anon: {
      meta: {
        recordId,
        deploymentId: "dep_pg",
        uidHash: ethers.id("u1"),
        timestamp: 1700000000,
        schemaVersion: "1.0.0" as const,
      },
      flags: "1",
      anon: { topic: "tech" },
    },
    flagsChanged: false,
  });

  const [r1, r2] = await Promise.all([
    pg.writeRecordsAsync([mkEntry("new_rec")]),
    pg.writeRecordsAsync([mkEntry("dup_rec")]),
  ]);

  assert.equal(maxConcurrentInserts, 2, "Concurrent Postgres writeRecordsAsync calls must run in parallel, not serialized");
  assert.equal(r1.added, 1);
  assert.equal(r1.duplicate, 0);
  assert.equal(r2.added, 0);
  assert.equal(r2.duplicate, 1);
  pg.close();
});

test("5. DefraDB inline and outbox modes keep indexed SQLite anon_records intact (zero RAM on restart) while skipping local PII duplication", async () => {
  const inlineDir = makeTempDir("ftdp-defra-inline-");
  const outboxDir = makeTempDir("ftdp-defra-outbox-");
  const depId = ethers.id("dep_defra_zero_ram");
  const unionId = "du_defra_zr";
  const apiKey = "ftdp_defra_zr_key_123456";
  const payoutWallet = "0x2222222222222222222222222222222222222222";
  const targetUri = "https://example.com/defra-post";
  const uid = ethers.id("defra_user_1");
  const nowSec = Math.floor(Date.now() / 1000);
  const piiCrypto = new PiiEnvelopeCrypto("22".repeat(32));

  try {
    // --- A. Inline mode ---
    const defraInline = makeMockDefraClient();
    let store = new FtdpStore(inlineDir, { env: { FTDP_STORAGE_DRIVER: "sqlite" } });
    store.saveDeployment({
      id: depId,
      organizationId: "org_defra",
      name: "Defra Site",
      adminAddress: payoutWallet,
      payoutRail: "ethereum-usdc",
      payoutWallet,
      flags: [{ bit: 0, mask: "1", name: "Analytics", description: "Allow analytics" }],
      createdAt: nowSec,
    });
    store.saveUnion({
      id: unionId,
      name: "Defra Union",
      kind: "ADMIN_CONTROLLED",
      splitterAddress: payoutWallet,
      deploymentIds: [depId],
      createdAt: nowSec,
      chainMode: "evm",
    });

    const prevMode = process.env.FTDP_DEFRADB_SYNC_MODE;
    const prevCache = process.env.FTDP_LOCAL_PII_CACHE;
    delete process.env.FTDP_DEFRADB_SYNC_MODE;
    delete process.env.FTDP_LOCAL_PII_CACHE;

    let app = createFtdpServer({ store, apiKey, piiCrypto, defraClient: defraInline.client });
    try {
      const payloads = [
        {
          meta: { recordId: "df_c1", deploymentId: depId, uidHash: uid, timestamp: nowSec, schemaVersion: "1.0.0", source: "webSdk" },
          flags: "3",
          anon: { kind: "comment", targetUri, body: "Defra comment body", topic: "tech", event: "page_view", contributorWallet: payoutWallet },
          pii: { email: "defra-alice@example.com" },
        },
        {
          meta: { recordId: "df_r1", deploymentId: depId, uidHash: uid, timestamp: nowSec, schemaVersion: "1.0.0", source: "webSdk" },
          flags: "3",
          anon: { kind: "rating", targetUri, score: 4, maxScore: 5, topic: "tech", event: "page_view", contributorWallet: payoutWallet },
        },
        {
          meta: { recordId: "df_b1", deploymentId: depId, uidHash: uid, timestamp: nowSec, schemaVersion: "1.0.0", source: "webSdk" },
          flags: "3",
          anon: { topic: "tech", event: "page_view", contributorWallet: payoutWallet },
        },
      ];
      for (const p of payloads) {
        const res = await app.handleRequest(
          "POST",
          "/v1/records",
          { "x-ftdp-api-key": apiKey, "content-type": "application/json" },
          JSON.stringify(p),
          "127.0.0.1"
        );
        assert.equal(res.status, 201);
        assert.ok(JSON.parse(res.body).defraDocId);
      }
      assert.equal(defraInline.createdAnon.length, 3);
      assert.equal(defraInline.createdPii.length, 1);
      assert.equal(defraInline.consentUpserts.length, 3);
      assert.equal(store.getPiiCount(depId), 0, "Local pii_records must skip duplication when DefraDB owns FtdpPiiVault");
    } finally {
      app.server.close();
      store.close();
    }

    // Restart with ZERO anonRecords in RAM and verify metering, comments/thread, karma, x402, and marketplace!
    store = new FtdpStore(inlineDir, { env: { FTDP_STORAGE_DRIVER: "sqlite" } });
    app = createFtdpServer({ store, apiKey, piiCrypto, defraClient: defraInline.client });
    try {
      assert.equal(Object.keys(store.state.anonRecords).length, 0);
      assert.equal(Object.keys(store.piiVault.piiRecords).length, 0);
      assert.equal(store.getRecordCount(depId), 3);
      assert.equal(store.getPiiCount(depId), 0);

      const metered = meterUnionContributions(store, store.state.unions[unionId], { requiredFlags: 1n, weightPerRecord: 100n });
      assert.equal(metered.totalConsentedRecords, 1);
      assert.equal(metered.contributorCount, 1);

      const thread = JSON.parse(
        (await app.handleRequest("GET", `/api/v1/comments/thread?targetUri=${encodeURIComponent(targetUri)}`, {}, "", "127.0.0.1")).body
      );
      assert.equal(thread.commentCount, 1);
      assert.equal(thread.comments[0].body, "Defra comment body");
      assert.equal(thread.ratingCount, 1);
      assert.equal(thread.averageRating, 4);

      const karma = JSON.parse((await app.handleRequest("GET", `/api/v1/comments/karma/${uid}`, {}, "", "127.0.0.1")).body);
      assert.equal(karma.totalKarma, 8);

      const catalog = listX402Catalog(store);
      assert.ok(catalog.length >= 1);
      const x402Sample = JSON.parse(
        (await app.handleRequest("GET", `/v1/x402/unions/${unionId}/sample`, {}, "", "127.0.0.1")).body
      );
      assert.equal(x402Sample.unionId, unionId);

      const sla = computeUnionQualitySla(store, unionId, nowSec + 10);
      assert.ok(sla.breakdown.freshnessSla > 0, "Marketplace SLA must see live DefraDB-backed anon_records timestamp");
    } finally {
      app.server.close();
      store.close();
    }

    // --- B. Outbox mode (persisted encrypted-only SQL outbox with retry on transient outage) ---
    process.env.FTDP_DEFRADB_SYNC_MODE = "outbox";
    const defraOutbox = makeMockDefraClient({ failFirst: 1 });
    store = new FtdpStore(outboxDir, { env: { FTDP_STORAGE_DRIVER: "sqlite" } });
    store.saveDeployment({
      id: depId,
      organizationId: "org_defra",
      name: "Outbox Site",
      adminAddress: payoutWallet,
      payoutRail: "ethereum-usdc",
      payoutWallet,
      flags: [{ bit: 0, mask: "1", name: "Analytics", description: "Allow analytics" }],
      createdAt: nowSec,
    });
    app = createFtdpServer({ store, apiKey, piiCrypto, defraClient: defraOutbox.client });
    try {
      const ingestRes = await app.handleRequest(
        "POST",
        "/v1/records",
        { "x-ftdp-api-key": apiKey, "content-type": "application/json" },
        JSON.stringify({
          meta: { recordId: "ob_1", deploymentId: depId, uidHash: uid, timestamp: nowSec, schemaVersion: "1.0.0" },
          flags: "3",
          anon: { kind: "comment", targetUri, body: "Outbox queued", topic: "tech" },
          pii: { email: "secret-outbox@example.com" },
        }),
        "127.0.0.1"
      );
      assert.equal(ingestRes.status, 201);
      assert.equal(JSON.parse(ingestRes.body).defradbSyncQueued, true);
      assert.equal(store.getPiiCount(depId), 0);

      // Verify persisted outbox payload contains zero plaintext PII (even before/after failed drain)
      await app.defraOutbox.drainOnce();
      assert.equal(await app.defraOutbox.getDepth(), 1, "Failed outbox item must remain persisted after transient DefraDB error");
      const dueLater = await store.listDueDefraOutboxAsync(nowSec + 120, 10);
      assert.equal(dueLater.length, 1);
      assert.equal(JSON.stringify(dueLater[0].payload).includes("secret-outbox@example.com"), false);
      assert.equal(dueLater[0].recordId, "ob_1");

      // Simulate restart with healthy DefraDB mock
      app.server.close();
      store.close();
      store = new FtdpStore(outboxDir, { env: { FTDP_STORAGE_DRIVER: "sqlite" } });
      assert.equal(await store.getDefraOutboxDepthAsync(), 1, "Failed outbox item must survive restart");

      const defraRecovered = makeMockDefraClient();
      const app2 = createFtdpServer({ store, apiKey, piiCrypto, defraClient: defraRecovered.client });
      try {
        const ob2 = await app2.handleRequest(
          "POST",
          "/v1/records",
          { "x-ftdp-api-key": apiKey, "content-type": "application/json" },
          JSON.stringify({
            meta: { recordId: "ob_2", deploymentId: depId, uidHash: uid, timestamp: nowSec, schemaVersion: "1.0.0" },
            flags: "3",
            anon: { kind: "comment", targetUri, body: "Outbox ok", topic: "tech" },
            pii: { email: "ok-outbox@example.com" },
          }),
          "127.0.0.1"
        );
        assert.equal(ob2.status, 201);
        await app2.defraOutbox.drainOnce();
        assert.ok(defraRecovered.createdAnon.some((r) => r.recordId === "ob_2"));
        assert.ok(defraRecovered.createdPii.some((r) => r.recordId === "ob_2"));
        // Verify ob_1 itself stays safe with zero local PII duplication
        assert.equal(store.getPiiCount(depId), 0);
        assert.equal(store.getRecordCount(depId), 2);
      } finally {
        app2.server.close();
        store.close();
      }
    } finally {
      app.server.close();
      try {
        store.close();
      } catch {
        // already closed above
      }
      if (prevMode === undefined) delete process.env.FTDP_DEFRADB_SYNC_MODE;
      else process.env.FTDP_DEFRADB_SYNC_MODE = prevMode;
      if (prevCache === undefined) delete process.env.FTDP_LOCAL_PII_CACHE;
      else process.env.FTDP_LOCAL_PII_CACHE = prevCache;
    }
  } finally {
    rmTempDir(inlineDir);
    rmTempDir(outboxDir);
  }
});
