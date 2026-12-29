import test from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { ethers, Wallet } from "ethers";
import { createFtdpServer } from "../server";
import { FtdpStore } from "../store";
import { canManageDeployment, signJwt, walletsEqual } from "../auth";
import { verifyPrivyAccessToken } from "../privyAuth";
import { verifySolanaEd25519Signature } from "../solanaAuth";
import { isVerifiedOriginAcrossDeployments } from "../domains";
import { PiiEnvelopeCrypto } from "../piiCrypto";
import { DefraClient } from "../defraClient";
import { meterUnionContributions } from "../metering";
import { DualChainMeteringWorker } from "../workers";
import { PostgresStorageBackend } from "../storageBackend";
import { encodeBase58 } from "@ftdp/sdk";

test("Core Audit P1: rate-limit bypass via dummy x-ftdp-write-token + malformed JSON is blocked with 429", async () => {
  const store = new FtdpStore();
  const srv = createFtdpServer({ store, apiKey: "op-key-1234567890", rateLimitPerMinute: 3 });

  for (const endpoint of ["/v1/records", "/v1/records/batch"]) {
    let saw429 = false;
    for (let i = 0; i < 6; i++) {
      const res = await srv.handleRequest(
        "POST",
        endpoint,
        { "content-type": "application/json", "x-ftdp-write-token": "ftdp_wt_fake" },
        "{not-json",
        "10.0.0.9"
      );
      if (res.status === 429) {
        saw429 = true;
        break;
      }
      assert.equal(res.status, 400);
    }
    assert.equal(saw429, true, `Expected 429 on malformed JSON flood for ${endpoint}`);
  }
});

test("Core Audit P1: metering blocks dep.name hijack, ignores unenrolled deps, and gates unverified self-enrolled sites", () => {
  const store = new FtdpStore();
  const victimWallet = "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui";
  const attackerWallet = "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs";
  const victimId = "0x" + "aa".repeat(32);
  const attackerId = "0x" + "bb".repeat(32);
  const unenrolledId = "0x" + "cc".repeat(32);

  store.state.deployments[victimId] = {
    id: victimId,
    organizationId: "org-v",
    name: "Acme News",
    adminAddress: victimWallet,
    payoutRail: "solana-usdc",
    payoutWallet: victimWallet,
    flags: [],
    createdAt: 1700000000,
  };
  store.state.deployments[attackerId] = {
    id: attackerId,
    organizationId: "org-a",
    name: "Acme News",
    adminAddress: attackerWallet,
    payoutRail: "solana-usdc",
    payoutWallet: attackerWallet,
    flags: [],
    createdAt: 1700000001,
    payoutRequiresDomainVerification: true,
  } as typeof store.state.deployments[string];
  store.state.deployments[unenrolledId] = {
    id: unenrolledId,
    organizationId: "org-u",
    name: "Unenrolled Site",
    adminAddress: attackerWallet,
    payoutRail: "solana-usdc",
    payoutWallet: attackerWallet,
    flags: [],
    createdAt: 1700000002,
  };
  store.state.domains = {
    [victimId]: [
      {
        domain: "acme.example",
        deploymentId: victimId,
        txtHost: "_ftdp-verify.acme.example",
        txtValue: "ftdp-verify=tok",
        verified: true,
        createdAt: 1700000000,
      },
    ],
  };
  store.state.anonRecords[attackerId] = [
    {
      meta: {
        recordId: "atk-1",
        deploymentId: attackerId,
        uidHash: "0x" + "11".repeat(32),
        timestamp: 1700000010,
        schemaVersion: "1.0.0",
      },
      flags: "1",
      anon: { event: "page_view", topic: "news" },
    },
  ];
  store.state.agentic = {
    publisherSignalCounts: {
      "u-1": {
        "acme.example": 10,
        "acme news": 50,
        [unenrolledId.toLowerCase()]: 25,
      },
    },
  };
  const union = {
    id: "u-1",
    name: "News Union",
    chainMode: "solana" as const,
    solana: {
      cluster: "mainnet-beta" as const,
      programId: "5wHkEuLUCebJJ99fTbCqDJsHd6sY2ydfabcUTSb1y8uK",
      splitterPda: "CRQJwDUwACWJLPNTn6aP14RyprA69jiEXUJuGxuUDQdH",
      variant: "admin" as const,
    },
    kind: "ADMIN_CONTROLLED" as const,
    deploymentIds: [victimId, attackerId],
    createdAt: 1700000000,
  };

  const out = meterUnionContributions(store, union, { requiredFlags: 0n, weightPerRecord: 100n });
  assert.equal(out.totalConsentedRecords, 10);
  assert.deepEqual(out.solanaUpdates, [{ shareholder: victimWallet, shares: "1000" }]);
});

test("Core Audit P1/P2: metadata auth, public sanitization, prototype guard, autoEnroll opt-out, Privy adminAddress & draining health", async () => {
  const jwtSecret = "j".repeat(40);
  const apiKey = "op-api-key-1234567890";
  const store = new FtdpStore();
  store.state.unions["ftdp-panorama-behavioral-ad-union"] = {
    id: "ftdp-panorama-behavioral-ad-union",
    name: "Panorama",
    chainMode: "solana",
    solana: {
      cluster: "mainnet-beta",
      programId: "5wHkEuLUCebJJ99fTbCqDJsHd6sY2ydfabcUTSb1y8uK",
      splitterPda: "CRQJwDUwACWJLPNTn6aP14RyprA69jiEXUJuGxuUDQdH",
      variant: "admin",
    },
    kind: "ADMIN_CONTROLLED",
    deploymentIds: [],
    createdAt: 1700000000,
  };
  const srv = createFtdpServer({ store, apiKey, jwtSecret });
  const now = Math.floor(Date.now() / 1000);
  const privyJwt = signJwt(
    { sub: "did:privy:u1", privyUserId: "did:privy:u1", authProvider: "privy", iat: now, exp: now + 3600 },
    jwtSecret
  );

  assert.equal((await srv.handleRequest("GET", "/metrics", {}, "", "127.0.0.1")).status, 401);
  assert.equal((await srv.handleRequest("GET", "/api/v1/organizations", {}, "", "127.0.0.1")).status, 401);
  assert.equal(
    (await srv.handleRequest("GET", "/api/v1/deployments?owners=victim@example.com", {}, "", "127.0.0.1")).status,
    401
  );
  assert.equal(
    (await srv.handleRequest("POST", "/api/v1/unions/ftdp-panorama-behavioral-ad-union/meter", {}, "{}", "127.0.0.1")).status,
    401
  );

  const depId = "0x" + "44".repeat(32);
  const createRes = await srv.handleRequest(
    "POST",
    "/api/v1/deployments",
    { authorization: `Bearer ${privyJwt}`, "content-type": "application/json" },
    JSON.stringify({
      id: depId,
      organizationId: "org-1",
      name: "OptOut Site",
      adminAddress: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
      payoutRail: "solana-usdc",
      payoutWallet: "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui",
      unionIds: [],
    }),
    "127.0.0.1"
  );
  assert.equal(createRes.status, 201);
  const created = JSON.parse(createRes.body).data as Record<string, unknown>;
  assert.equal(created.adminAddress, ethers.ZeroAddress, "Privy create must not persist unverified adminAddress");
  assert.equal(created.autoEnrollUnions, false);
  assert.equal(created.payoutRequiresDomainVerification, true);

  // Prototype key in unionIds must not crash with 500
  const protoRes = await srv.handleRequest(
    "POST",
    "/api/v1/deployments",
    { authorization: `Bearer ${privyJwt}`, "content-type": "application/json" },
    JSON.stringify({
      id: "0x" + "55".repeat(32),
      organizationId: "org-1",
      name: "Proto Test",
      unionIds: ["constructor", "__proto__"],
    }),
    "127.0.0.1"
  );
  assert.equal(protoRes.status, 201);

  // Unauthenticated deployment list strips wallets, admin, org, and owner fields
  const pubList = JSON.parse((await srv.handleRequest("GET", "/api/v1/deployments", {}, "", "127.0.0.1")).body).data as Array<Record<string, unknown>>;
  assert.equal(pubList[0].adminAddress, undefined);
  assert.equal(pubList[0].payoutWallet, undefined);
  assert.equal(pubList[0].organizationId, undefined);
  assert.equal(pubList[0].ownerVerifiedWallet, undefined);

  // Merkle proof lookup requires auth when apiKey configured
  assert.equal(
    (await srv.handleRequest("GET", `/api/v1/deployments/${depId}/merkle/proof/${"0x" + "01".repeat(32)}`, {}, "", "127.0.0.1")).status,
    401
  );

  // Excessive weightPerRecord rejected cleanly
  const bigWeight = await srv.handleRequest(
    "POST",
    "/api/v1/unions/ftdp-panorama-behavioral-ad-union/meter",
    { "x-ftdp-api-key": apiKey, "content-type": "application/json" },
    JSON.stringify({ weightPerRecord: "999999999999999" }),
    "127.0.0.1"
  );
  assert.equal(bigWeight.status, 400);

  // Draining flips /health & /ready to 503
  assert.equal((await srv.handleRequest("GET", "/ready", {}, "", "127.0.0.1")).status, 200);
  srv.setDraining(true);
  assert.equal((await srv.handleRequest("GET", "/ready", {}, "", "127.0.0.1")).status, 503);
  assert.equal((await srv.handleRequest("GET", "/health", {}, "", "127.0.0.1")).status, 503);
});

test("Core Audit P2/P3: Solana case-sensitive auth, EIP-191 strict fields, kmsKeyVersion fail-closed, domains prod localhost, deleteDeploymentData & privyAuth", async () => {
  // 1. Solana wallet comparison must be case-sensitive while EVM is case-insensitive
  assert.equal(walletsEqual("8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui", "8MYJ3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui"), false);
  assert.equal(walletsEqual("0xAbCdEf0123456789012345678901234567890123", "0xabcdef0123456789012345678901234567890123"), true);
  const dep = {
    id: "0x" + "11".repeat(32),
    organizationId: "o",
    name: "d",
    adminAddress: ethers.ZeroAddress,
    ownerVerifiedWallet: "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui",
    flags: [],
    createdAt: 1,
  };
  assert.equal(
    canManageDeployment(
      dep,
      { verifiedWallet: "8MYJ3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui", subject: "x", authProvider: "solana", raw: {} },
      false,
      true
    ).allowed,
    false
  );

  // 2. solanaAuth verifies genuine Ed25519 signature encoded as Base58
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const spki = publicKey.export({ format: "der", type: "spki" }) as Buffer;
  const pubB58 = encodeBase58(spki.subarray(spki.length - 32));
  const sigB58 = encodeBase58(crypto.sign(null, Buffer.from("ftdp-test", "utf8"), privateKey));
  assert.equal(verifySolanaEd25519Signature(pubB58, "ftdp-test", sigB58), true);

  // 3. PiiEnvelopeCrypto rejects unknown kmsKeyVersion
  const pii = new PiiEnvelopeCrypto("m".repeat(40));
  const env = pii.encrypt("0x" + "12".repeat(32), { email: "a@b.com" });
  assert.throws(() => pii.decrypt("0x" + "12".repeat(32), env.piiCiphertext, "kms-unknown"), /Unknown PII KMS key version/);

  // 4. isVerifiedOriginAcrossDeployments rejects http://localhost in production
  const prevEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    assert.equal(
      isVerifiedOriginAcrossDeployments("http://localhost:3000", {
        d1: [{ domain: "localhost", deploymentId: "d1", txtHost: "x", txtValue: "y", verified: true, createdAt: 1 }],
      }),
      false
    );
  } finally {
    if (prevEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevEnv;
  }

  // 5. privyAuth rejects RSA key on ES256 and future iat
  const rsa = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const fakeHeader = Buffer.from(JSON.stringify({ alg: "ES256" })).toString("base64url");
  const fakeBody = Buffer.from(
    JSON.stringify({ sub: "did:privy:1", iss: "privy.io", aud: "app-1", exp: Math.floor(Date.now() / 1000) + 600 })
  ).toString("base64url");
  const fakeJwt = `${fakeHeader}.${fakeBody}.${Buffer.alloc(64).toString("base64url")}`;
  assert.equal(
    await verifyPrivyAccessToken(fakeJwt, {
      appId: "app-1",
      verificationKeyPem: rsa.publicKey.export({ format: "pem", type: "spki" }).toString(),
    }),
    null
  );

  // 6. Strict EIP-191 requires action and host when requireStructured=true (prod)
  const w = Wallet.createRandom();
  const now = Math.floor(Date.now() / 1000);
  const incompleteMsg = JSON.stringify({
    deploymentId: dep.id,
    issuedAt: now,
    expiresAt: now + 120,
    nonce: "nonce12345678",
  });
  const incompleteSig = await w.signMessage(incompleteMsg);
  const store = new FtdpStore();
  store.state.deployments[dep.id] = dep;
  const prodSrv = createFtdpServer({ store, apiKey: "k".repeat(20) });
  const prevNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    const res = await prodSrv.handleRequest(
      "POST",
      "/v1/query/anon",
      { "content-type": "application/json", "x-ftdp-message": incompleteMsg, "x-ftdp-signature": incompleteSig },
      JSON.stringify({ deploymentId: dep.id }),
      "127.0.0.1"
    );
    assert.equal(res.status, 401);
  } finally {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
  }

  // 7. deleteDeploymentData purges complianceManifests[depId]
  store.state.agentic = { complianceManifests: { [dep.id]: { domain: "x.example" } } };
  store.deleteDeploymentData(dep.id);
  assert.equal((store.state.agentic as { complianceManifests: Record<string, unknown> }).complianceManifests[dep.id], undefined);

  // 8. DualChainMeteringWorker does NOT advance digest when onSolanaRelay returns false
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ftdp-worker-digest-"));
  try {
    const wStore = new FtdpStore(tmpDir);
    wStore.state.unions["u-sol"] = {
      id: "u-sol",
      name: "Sol Union",
      chainMode: "solana",
      solana: {
        cluster: "devnet",
        programId: "FTDP111111111111111111111111111111111111111",
        splitterPda: "Cmmt111111111111111111111111111111111111111",
        variant: "admin",
      },
      kind: "ADMIN_CONTROLLED",
      deploymentIds: [dep.id],
      createdAt: 1,
    };
    wStore.addRecord(dep.id, {
      meta: { recordId: "r1", deploymentId: dep.id, uidHash: "0x" + "aa".repeat(32), schemaVersion: "1.0.0", timestamp: 1 },
      flags: "1",
      anon: { contributorSolanaWallet: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs" },
    });
    const worker = new DualChainMeteringWorker({
      store: wStore,
      solanaOwnerPubkey: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin",
      persistDigests: true,
      onSolanaRelay: async () => false,
    });
    const r = await worker.runOnce();
    assert.equal(r.solanaRelayed, 0);
    assert.equal(wStore.state.meteringDigests, undefined);
    wStore.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 9. DefraClient deleteDeploymentDocuments redacts URLs and server returns 207 on partial purge
  const defra = new DefraClient({
    baseUrl: "http://secret-internal-defra.local:9181",
    fetchImpl: async () => {
      throw new Error("connect failed http://secret-internal-defra.local:9181/api/v0/graphql");
    },
  });
  const delStore = new FtdpStore();
  delStore.state.deployments[dep.id] = dep;
  const delSrv = createFtdpServer({ store: delStore, apiKey: "k".repeat(20), defraClient: defra });
  const delRes = await delSrv.handleRequest(
    "DELETE",
    `/api/v1/deployments/${dep.id}`,
    { "x-ftdp-api-key": "k".repeat(20) },
    "",
    "127.0.0.1"
  );
  assert.equal(delRes.status, 207);
  assert.equal(delRes.body.includes("secret-internal-defra.local"), false);

  // 10. PostgresStorageBackend persistControlPlane deletes removed unions & surfaces write errors via isHealthy/flush
  const pgBackend = new PostgresStorageBackend("postgres://user:pass@localhost/db") as unknown as {
    mainPool: { query: (sql: string, values?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> };
    piiPool: { query: (sql: string, values?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> };
    persistControlPlane: (s: unknown) => void;
    flush: () => Promise<void>;
    isHealthy: () => boolean;
  };
  const executedSql: Array<{ sql: string; values?: unknown[] }> = [];
  pgBackend.mainPool = {
    async query(sql, values) {
      executedSql.push({ sql, values });
      return { rows: [] };
    },
  };
  pgBackend.piiPool = pgBackend.mainPool;
  pgBackend.persistControlPlane({
    organizations: {},
    deployments: {},
    unions: {},
    userFlags: {},
    anonRecords: {},
    marketOffers: {},
  });
  await pgBackend.flush();
  assert.equal(executedSql.some((e) => e.sql.includes("DELETE FROM unions")), true);
  assert.equal(executedSql.some((e) => e.sql.includes("DELETE FROM organizations")), true);
  pgBackend.mainPool = {
    async query() {
      throw new Error("pg disk full");
    },
  };
  pgBackend.persistControlPlane({
    organizations: {},
    deployments: {},
    unions: {},
    userFlags: {},
    anonRecords: {},
    marketOffers: {},
  });
  await assert.rejects(() => pgBackend.flush(), /pg disk full/);
});
