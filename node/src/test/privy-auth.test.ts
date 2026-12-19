import test from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import { createFtdpServer } from "../server";
import { FtdpStore } from "../store";

function signEs256Jwt(payload: Record<string, unknown>, privateKey: crypto.KeyObject): string {
  const header = Buffer.from(JSON.stringify({ alg: "ES256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto
    .sign("sha256", Buffer.from(`${header}.${body}`, "utf8"), {
      key: privateKey,
      dsaEncoding: "ieee-p1363",
    })
    .toString("base64url");
  return `${header}.${body}.${sig}`;
}

test("Privy ES256 auth verification issues FTDP Bearer JWT and rejects forged/expired tokens", async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const { privateKey: wrongKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const pubPem = publicKey.export({ type: "spki", format: "pem" }).toString();

  const store = new FtdpStore();
  const app = createFtdpServer({
    store,
    privyAppId: "cm-test-ftdp-privy-app",
    privyVerificationKey: pubPem,
  });

  const now = Math.floor(Date.now() / 1000);
  const validPrivyJwt = signEs256Jwt(
    { iss: "privy.io", aud: "cm-test-ftdp-privy-app", sub: "did:privy:store-owner-1", iat: now, exp: now + 3600 },
    privateKey
  );

  // 1. Valid Privy token + embedded Solana & Ethereum USDC wallets -> 200 + FTDP Bearer JWT
  const okRes = await app.handleRequest(
    "POST",
    "/api/v1/auth/privy/verify",
    { "content-type": "application/json" },
    JSON.stringify({
      accessToken: validPrivyJwt,
      walletAddress: "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui",
      evmWalletAddress: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
      email: "owner@myshop.com",
    }),
    "127.0.0.1"
  );
  assert.equal(okRes.status, 200);
  const okBody = JSON.parse(okRes.body);
  assert.equal(okBody.privyUserId, "did:privy:store-owner-1");
  assert.equal(okBody.publicKey, "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui");
  assert.equal(okBody.evmWallet, "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48");
  assert.equal(okBody.email, "owner@myshop.com");
  assert.deepEqual(okBody.settlementRails, ["solana-usdc", "ethereum-usdc"]);
  assert.ok(typeof okBody.token === "string" && okBody.token.split(".").length === 3);

  // 2. Wrong signature key -> 401
  const forgedJwt = signEs256Jwt(
    { iss: "privy.io", aud: "cm-test-ftdp-privy-app", sub: "did:privy:attacker", iat: now, exp: now + 3600 },
    wrongKey
  );
  const badSig = await app.handleRequest(
    "POST",
    "/api/v1/auth/privy/verify",
    { "content-type": "application/json" },
    JSON.stringify({ accessToken: forgedJwt }),
    "127.0.0.1"
  );
  assert.equal(badSig.status, 401);

  // 3. Expired token -> 401
  const expiredJwt = signEs256Jwt(
    { iss: "privy.io", aud: "cm-test-ftdp-privy-app", sub: "did:privy:store-owner-1", iat: now - 7200, exp: now - 60 },
    privateKey
  );
  const expRes = await app.handleRequest(
    "POST",
    "/api/v1/auth/privy/verify",
    { "content-type": "application/json" },
    JSON.stringify({ accessToken: expiredJwt }),
    "127.0.0.1"
  );
  assert.equal(expRes.status, 401);

  // 4. Health exposes dual USDC settlement rails (Solana primary + Ethereum option) & Privy enabled status
  const healthRes = await app.handleRequest("GET", "/health", {}, "", "127.0.0.1");
  const health = JSON.parse(healthRes.body);
  assert.equal(health.settlementCurrency, "USDC");
  assert.equal(health.settlementRails.primary, "solana-usdc");
  assert.deepEqual(health.settlementRails.supported, ["solana-usdc", "ethereum-usdc"]);
  assert.equal(health.privyEnabled, true);

  // 5. Deployment analytics returns zero-PII stream metrics, timeline & event breakdown for Dashboard
  const depId = "0x" + "11".repeat(32);
  const depRes = await app.handleRequest(
    "POST",
    "/api/v1/deployments",
    { "content-type": "application/json", authorization: `Bearer ${okBody.token}` },
    JSON.stringify({
      id: depId,
      organizationId: "org-myshop",
      name: "My Shop",
      adminAddress: "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui",
      ownerEmail: "owner@myshop.com",
      payoutRail: "solana-usdc",
      payoutWallet: "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui",
      flags: [{ bit: 0, name: "Analytics", description: "Anon telemetry" }],
    }),
    "127.0.0.1"
  );
  assert.equal(depRes.status, 201);

  await app.handleRequest(
    "POST",
    "/v1/records",
    { "content-type": "application/json", authorization: `Bearer ${okBody.token}` },
    JSON.stringify({
      meta: {
        recordId: "rec-analytics-1",
        deploymentId: depId,
        uidHash: "0x" + "22".repeat(32),
        schemaVersion: "1.0.0",
        timestamp: now,
        source: "webSdk",
      },
      flags: "1",
      anon: { event: "page_view", topic: "running-shoes" },
      pii: { email: "secret@buyer.com" },
    }),
    "127.0.0.1"
  );

  const analyticsRes = await app.handleRequest(
    "GET",
    `/api/v1/deployments/${encodeURIComponent(depId)}/analytics`,
    { authorization: `Bearer ${okBody.token}` },
    "",
    "127.0.0.1"
  );
  assert.equal(analyticsRes.status, 200);
  const analytics = JSON.parse(analyticsRes.body);
  assert.equal(analytics.totals.totalEvents, 1);
  assert.equal(analytics.totals.rawPiiShared, 0);
  assert.equal(analytics.totals.piiVaultEncryptedCount, 1);
  assert.equal(analytics.byEventType[0].event, "page_view");
  assert.equal(analytics.recentEvents.length, 1);
  assert.equal(analytics.timeline.length, 8);
  assert.ok(!analyticsRes.body.includes("secret@buyer.com"));

  // 6. Behavioral CSV export includes SHA-256 hashed PII and NEVER exposes raw PII
  const csvRes = await app.handleRequest(
    "GET",
    `/api/v1/deployments/${encodeURIComponent(depId)}/export/csv`,
    { authorization: `Bearer ${okBody.token}` },
    "",
    "127.0.0.1"
  );
  assert.equal(csvRes.status, 200);
  assert.ok(csvRes.headers["Content-Type"].startsWith("text/csv"));
  assert.ok(csvRes.headers["Content-Disposition"].includes("attachment; filename="));
  assert.ok(csvRes.body.includes("record_id,timestamp_iso,unix_timestamp,deployment_id,uid_hash,pii_hash_sha256"));
  assert.ok(csvRes.body.includes("rec-analytics-1"));
  assert.ok(csvRes.body.includes("page_view"));
  assert.ok(csvRes.body.includes("running-shoes"));
  assert.ok(csvRes.body.includes("sha256:"));
  assert.ok(csvRes.body.includes("hashed_from_aes256_vault"));
  assert.ok(!csvRes.body.includes("secret@buyer.com"));

  // 7. Same Privy account can attach multiple websites and list all of them via ?owners=
  const depId2 = "0x" + "33".repeat(32);
  const dep2Res = await app.handleRequest(
    "POST",
    "/api/v1/deployments",
    { "content-type": "application/json", authorization: `Bearer ${okBody.token}` },
    JSON.stringify({
      id: depId2,
      organizationId: "org-myshop-2",
      name: "My Second Store",
      adminAddress: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
      ownerEmail: "owner@myshop.com",
      payoutRail: "ethereum-usdc",
      payoutWallet: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
      flags: [{ bit: 0, name: "Analytics", description: "Anon telemetry" }],
    }),
    "127.0.0.1"
  );
  assert.equal(dep2Res.status, 201);

  // Unauthenticated GET /api/v1/deployments strips private ownerEmail & ownerPrivyId
  const unauthListRes = await app.handleRequest("GET", "/api/v1/deployments", {}, "", "127.0.0.1");
  assert.equal(unauthListRes.status, 200);
  const unauthList = JSON.parse(unauthListRes.body).data as Array<Record<string, unknown>>;
  assert.equal(unauthList.every((d) => d.ownerEmail === undefined && d.ownerPrivyId === undefined), true);

  const ownedRes = await app.handleRequest(
    "GET",
    "/api/v1/deployments?owners=owner@myshop.com,8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui",
    { authorization: `Bearer ${okBody.token}` },
    "",
    "127.0.0.1"
  );
  assert.equal(ownedRes.status, 200);
  const ownedList = JSON.parse(ownedRes.body).data;
  assert.equal(ownedList.length, 2);

  // 8. Full Dashboard CRUD: PUT updates payoutRail/wallet/name; DELETE removes website cleanly
  const putRes = await app.handleRequest(
    "PUT",
    `/api/v1/deployments/${encodeURIComponent(depId2)}`,
    { "content-type": "application/json", authorization: `Bearer ${okBody.token}` },
    JSON.stringify({
      name: "My Second Store Renamed",
      payoutRail: "solana-usdc",
      payoutWallet: "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui",
    }),
    "127.0.0.1"
  );
  assert.equal(putRes.status, 200);
  const updatedDep = JSON.parse(putRes.body).data;
  assert.equal(updatedDep.name, "My Second Store Renamed");
  assert.equal(updatedDep.payoutRail, "solana-usdc");
  assert.equal(updatedDep.payoutWallet, "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui");

  const delRes = await app.handleRequest(
    "DELETE",
    `/api/v1/deployments/${encodeURIComponent(depId2)}`,
    { authorization: `Bearer ${okBody.token}` },
    "",
    "127.0.0.1"
  );
  assert.equal(delRes.status, 200);
  const afterDelRes = await app.handleRequest(
    "GET",
    "/api/v1/deployments?owners=owner@myshop.com",
    { authorization: `Bearer ${okBody.token}` },
    "",
    "127.0.0.1"
  );
  assert.equal(JSON.parse(afterDelRes.body).data.length, 1);
});
