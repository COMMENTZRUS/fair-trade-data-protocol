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
});
