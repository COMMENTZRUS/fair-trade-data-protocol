import test from "node:test";
import assert from "node:assert/strict";
import { ethers, Wallet } from "ethers";
import { FtdpStore } from "../store";
import { createFtdpServer } from "../server";
import { PiiEnvelopeCrypto } from "../piiCrypto";
import { signJwt } from "../auth";
import { assertSafeExternalUrl, isPrivateOrReservedIp } from "../agentic/ssrfGuard";

test("Sprint 2 P0 Security: operator privilege separation, tenant key/ceiling isolation, webhook encryption & ZeroAddress portfolio isolation", async () => {
  const store = new FtdpStore();
  const piiCrypto = new PiiEnvelopeCrypto("sprint2-master-secret");
  const jwtSecret = "sprint2-jwt-secret";
  const now = Math.floor(Date.now() / 1000);

  const srv = createFtdpServer({
    store,
    apiKey: "super-operator-key-999",
    jwtSecret,
    piiCrypto,
    chatMaxPerWindow: 2,
    sybilMaxPerWindow: 10,
    corsOrigin: "https://fairtradedata.org",
    outboundFetchOpts: {
      lookupAll: async () => [{ address: "93.184.216.34", family: 4 }],
      fetchImpl: (async () => new Response("ok", { status: 200 })) as typeof fetch,
    },
  });

  const call = async (
    method: string,
    path: string,
    headers: Record<string, string> = {},
    body?: unknown,
    ip = "203.0.113.10"
  ) => {
    const norm: Record<string, string> = { host: "api.fairtradedata.org" };
    for (const [k, v] of Object.entries(headers)) norm[k.toLowerCase()] = v;
    if (body !== undefined && !norm["content-type"]) norm["content-type"] = "application/json";
    const res = await srv.handleRequest(
      method,
      path,
      norm,
      body !== undefined ? JSON.stringify(body) : "",
      ip
    );
    return {
      status: res.status,
      headers: res.headers,
      body: res.body,
      json: () => JSON.parse(res.body) as Record<string, unknown>,
    };
  };

  const aliceJwt = signJwt(
    { sub: "did:privy:alice", privyUserId: "did:privy:alice", authProvider: "privy", iat: now, exp: now + 3600 },
    jwtSecret
  );
  const bobJwt = signJwt(
    { sub: "did:privy:bob", privyUserId: "did:privy:bob", authProvider: "privy", iat: now, exp: now + 3600 },
    jwtSecret
  );

  // 1. Arbitrary signed-in Privy user MUST NOT pass operator checks (403 Forbidden, never 200)
  assert.equal(
    (await call("POST", "/v1/agents/kill-switch", { Authorization: `Bearer ${aliceJwt}` }, { active: true })).status,
    403
  );
  assert.equal(
    (await call("GET", "/v1/webhooks", { Authorization: `Bearer ${aliceJwt}` })).status,
    403
  );
  assert.equal(
    (
      await call(
        "POST",
        "/v1/webhooks",
        { Authorization: `Bearer ${aliceJwt}` },
        { url: "https://evil.example/hook", events: ["rfd.cleared"] }
      )
    ).status,
    403
  );
  assert.equal(
    (await call("POST", "/v1/zk/prove-now", { Authorization: `Bearer ${aliceJwt}` }, {})).status,
    403
  );
  assert.equal(
    (
      await call(
        "PUT",
        "/v1/agents/stewards/du_topnews_crypto_pulse",
        { Authorization: `Bearer ${aliceJwt}` },
        { enabled: true, mode: "quant_rules" }
      )
    ).status,
    403
  );

  // 2. Non-operator session CAN mint/list/revoke their own read/query keys, CANNOT mint manage:union or revoke Bob's keys
  const aliceBadMint = await call(
    "POST",
    "/v1/agents/keys",
    { Authorization: `Bearer ${aliceJwt}` },
    { name: "Escalation", scopes: ["manage:union"] }
  );
  assert.equal(aliceBadMint.status, 403);

  const aliceGoodMint = await call(
    "POST",
    "/v1/agents/keys",
    { Authorization: `Bearer ${aliceJwt}` },
    { name: "Alice Reader", scopes: ["read:catalog", "query:union"], tenantId: "spoofed-other-tenant" }
  );
  assert.equal(aliceGoodMint.status, 201);
  const aliceKeyData = (aliceGoodMint.json().data as { id: string; tenantId: string; ownerAddress: string });
  assert.equal(aliceKeyData.tenantId, "did:privy:alice", "Non-operator tenantId must be pinned to session.subject");
  assert.equal(aliceKeyData.ownerAddress, "did:privy:alice");

  const bobKeyList = await call("GET", "/v1/agents/keys", { Authorization: `Bearer ${bobJwt}` });
  assert.equal(bobKeyList.status, 200);
  assert.equal((bobKeyList.json().data as unknown[]).length, 0, "Bob must not see Alice's keys");

  const bobRevokeAlice = await call("DELETE", `/v1/agents/keys/${aliceKeyData.id}`, {
    Authorization: `Bearer ${bobJwt}`,
  });
  assert.equal(bobRevokeAlice.status, 403, "Bob must not revoke Alice's key");

  // Non-operator ceiling isolation
  assert.equal(
    (
      await call(
        "PUT",
        "/v1/agents/ceilings",
        { Authorization: `Bearer ${bobJwt}` },
        { tenantId: "did:privy:alice", dailySpendCeilingUsdc: 0 }
      )
    ).status,
    403
  );
  // Non-operator may NOT raise daily spend ceiling above default (C6), but MAY lower it
  assert.equal(
    (
      await call(
        "PUT",
        "/v1/agents/ceilings",
        { Authorization: `Bearer ${aliceJwt}` },
        { dailySpendCeilingUsdc: 500, dailyQueryCeiling: 1000 }
      )
    ).status,
    403
  );
  assert.equal(
    (
      await call(
        "PUT",
        "/v1/agents/ceilings",
        { Authorization: `Bearer ${aliceJwt}` },
        { dailySpendCeilingUsdc: 20, dailyQueryCeiling: 1000 }
      )
    ).status,
    200
  );
  assert.equal(
    (
      await call(
        "PUT",
        "/v1/agents/ceilings",
        { "x-ftdp-api-key": "super-operator-key-999" },
        { tenantId: "did:privy:alice", dailySpendCeilingUsdc: 100, dailyQueryCeiling: 2000 }
      )
    ).status,
    200
  );

  // 3. Webhook secret encrypted at rest (never plaintext in store.state)
  const whCreate = await call(
    "POST",
    "/v1/webhooks",
    { "x-ftdp-api-key": "super-operator-key-999" },
    { url: "https://partner.example/hooks", events: ["union.query_settled"], secret: "whsec_ultra_secret_987654321" }
  );
  assert.equal(whCreate.status, 201);
  assert.equal(
    JSON.stringify(store.state).includes("whsec_ultra_secret_987654321"),
    false,
    "Webhook HMAC secret must be AES-256-GCM encrypted at rest"
  );

  // 4. Steward Agent rejects apiKey in quant_rules mode and clears key on mode change
  const stBad = await call(
    "PUT",
    "/v1/agents/stewards/du_topnews_crypto_pulse",
    { "x-ftdp-api-key": "super-operator-key-999" },
    { mode: "quant_rules", apiKey: "sk-should-reject" }
  );
  assert.equal(stBad.status, 400);

  // 5. Privy ZeroAddress portfolio isolation in Talk to Your Data
  const depAlice = ethers.keccak256(ethers.toUtf8Bytes("dep:privy-alice"));
  const depBob = ethers.keccak256(ethers.toUtf8Bytes("dep:privy-bob"));
  await call(
    "POST",
    "/api/v1/deployments",
    { Authorization: `Bearer ${aliceJwt}` },
    { id: depAlice, organizationId: "org-a", name: "Alice Secret Blog", ownerEmail: "alice@private.com" }
  );
  await call(
    "POST",
    "/api/v1/deployments",
    { Authorization: `Bearer ${bobJwt}` },
    { id: depBob, organizationId: "org-b", name: "Bob Secret Blog", ownerEmail: "bob@private.com" }
  );
  // Both defaulted to adminAddress === ethers.ZeroAddress!
  assert.equal(store.state.deployments[depAlice].adminAddress, ethers.ZeroAddress);
  assert.equal(store.state.deployments[depBob].adminAddress, ethers.ZeroAddress);

  const alicePack = await call("GET", `/api/v1/deployments/${depAlice}/context-pack`, {
    Authorization: `Bearer ${aliceJwt}`,
  });
  assert.equal(alicePack.status, 200);
  assert.equal(alicePack.body.includes("Bob Secret Blog"), false, "ZeroAddress must never leak another Privy user's deployment");

  // Unauthenticated deployment GET strips ownerEmail & ownerPrivyId
  const pubDep = await call("GET", `/api/v1/deployments/${depAlice}`);
  assert.equal(pubDep.status, 200);
  const pubDepObj = pubDep.json().data as Record<string, unknown>;
  assert.equal(pubDepObj.ownerEmail, undefined);
  assert.equal(pubDepObj.ownerPrivyId, undefined);

  // 6. Buyer Read Gateways fail closed without auth / without AccessPermissions verifier
  const randBuyer = Wallet.createRandom();
  assert.equal(
    (
      await call("POST", `/api/v1/deployments/${depAlice}/records/read`, {}, { granteeAddress: randBuyer.address })
    ).status,
    401
  );
  assert.equal(
    (await call("POST", "/v1/query/anon", {}, { deploymentId: depAlice, granteeAddress: randBuyer.address })).status,
    401
  );
  assert.equal(
    (await call("POST", "/v1/compute/jobs", {}, { deploymentId: depAlice, granteeAddress: randBuyer.address })).status,
    401
  );
  // Even with valid EIP-191 buyer signature, standalone mode without AccessPermissions contract fails closed (403)
  const qMsg = "ftdp-read-test";
  const qSig = await randBuyer.signMessage(qMsg);
  assert.equal(
    (
      await call(
        "POST",
        "/v1/query/anon",
        { "x-ftdp-message": qMsg, "x-ftdp-signature": qSig },
        { deploymentId: depAlice }
      )
    ).status,
    403
  );

  // 7. Hosted LLM local-chat rate limit CANNOT be bypassed by rotating body.nodeId from same IP
  const chatBody = (nid: string) => ({
    nodeId: nid,
    message: "What was I reading?",
    sessions: [
      {
        sessionId: "s1",
        startedAt: now - 300,
        title: "Solar Panels",
        entries: [{ host: "electrek.co", pathClean: "/solar", titleClean: "Solar", topic: "clean-energy", dwellSeconds: 30 }],
      },
    ],
  });
  assert.equal((await call("POST", "/v1/living-history/local-chat", {}, chatBody("node_aaaaaaaaaaaa"), "198.51.100.7")).status, 200);
  assert.equal((await call("POST", "/v1/living-history/local-chat", {}, chatBody("node_bbbbbbbbbbbb"), "198.51.100.7")).status, 200);
  assert.equal((await call("POST", "/v1/living-history/local-chat", {}, chatBody("node_cccccccccccc"), "198.51.100.7")).status, 429);

  // 8. Living History Privacy Shield drops sessions if ALL submitted entries are sensitive (including cash.app, proton.me, jup.ag)
  const sensitiveChat = await call(
    "POST",
    "/v1/living-history/local-chat",
    {},
    {
      nodeId: "node_dddddddddddd",
      message: "Check my private bank",
      sessions: [
        {
          sessionId: "priv1",
          startedAt: now - 100,
          title: "Secret Cash App & Proton Transfer",
          summary: "Sent money on cash.app",
          entries: [
            { host: "cash.app", pathClean: "/activity", titleClean: "Cash App", topic: "finance", dwellSeconds: 20 },
            { host: "proton.me", pathClean: "/mail", titleClean: "Proton", topic: "mail", dwellSeconds: 20 },
            { host: "jup.ag", pathClean: "/swap", titleClean: "Jupiter", topic: "crypto", dwellSeconds: 20 },
          ],
        },
      ],
    },
    "198.51.100.8"
  );
  assert.equal(sensitiveChat.status, 200);
  assert.equal((sensitiveChat.json().matchedSessions as unknown[]).length, 0);

  // 9. Unauthenticated signals rejected (401), then CamelCase PII keys, nested metadata, and batch-signals unknown keys rejected (400 pii_forbidden)
  assert.equal(
    (
      await call(
        "POST",
        "/v1/unions/du_topnews_crypto_pulse/signals",
        {},
        {
          unionId: "du_topnews_crypto_pulse",
          publisherId: "good.site",
          category: "crypto",
          engagementBucket: "click",
          consentGranted: true,
          piiFields: 0,
        }
      )
    ).status,
    401
  );
  assert.equal(
    (
      await call(
        "POST",
        "/v1/unions/du_topnews_crypto_pulse/signals",
        { "x-ftdp-api-key": "super-operator-key-999" },
        {
          unionId: "du_topnews_crypto_pulse",
          publisherId: "good.site",
          category: "crypto",
          engagementBucket: "click",
          consentGranted: true,
          piiFields: 0,
          metadata: { userEmail: "hidden" },
        }
      )
    ).status,
    400
  );
  assert.equal(
    (
      await call(
        "POST",
        "/v1/unions/du_topnews_crypto_pulse/signals",
        { "x-ftdp-api-key": "super-operator-key-999" },
        {
          unionId: "du_topnews_crypto_pulse",
          publisherId: "good.site",
          category: "crypto",
          engagementBucket: "click",
          consentGranted: true,
          piiFields: 0,
          metadata: { nested: { a: 1 } },
        }
      )
    ).status,
    400
  );
  assert.equal(
    (
      await call(
        "POST",
        "/v1/passport/batch-signals",
        {},
        {
          nodeId: "node_112233445566",
          unionId: "du_topnews_crypto_pulse",
          items: [{ topic: "running-shoes", count: 2 }],
          unexpectedField: "leak",
          consentGranted: true,
          piiFields: 0,
        }
      )
    ).status,
    400
  );

  // 10. CORS path traversal normalization prevents extension origin reflection on non-extension routes
  const traversalRes = await call(
    "GET",
    "/v1/passport/../api/v1/deployments",
    { Origin: "chrome-extension://evil-ext-id" }
  );
  assert.notEqual(
    traversalRes.headers["Access-Control-Allow-Origin"],
    "chrome-extension://evil-ext-id",
    "Path traversal must not trick extension CORS check"
  );

  // 11. Extended IPv6 SSRF guard blocks NAT64, 6to4, Teredo, site-local, and IPv4-mapped loopback
  assert.equal(isPrivateOrReservedIp("64:ff9b::127.0.0.1"), true);
  assert.equal(isPrivateOrReservedIp("64:ff9b:1::1"), true);
  assert.equal(isPrivateOrReservedIp("2002:7f00:0001::1"), true);
  assert.equal(isPrivateOrReservedIp("fec0::1"), true);
  assert.equal(isPrivateOrReservedIp("2001:db8::1"), true);
  assert.equal(isPrivateOrReservedIp("2606:4700:4700::1111"), false);
  await assert.rejects(() => assertSafeExternalUrl("https://[64:ff9b::127.0.0.1]/hook"), /private|reserved/);

  // 12. Production fail-closed auth: even when FTDP_API_KEY is unset on Railway/production, operator routes MUST reject unauthenticated callers
  const prevReqAuth = process.env.FTDP_REQUIRE_AUTH;
  process.env.FTDP_REQUIRE_AUTH = "true";
  try {
    const prodSrv = createFtdpServer({
      store: new FtdpStore(),
      jwtSecret,
      corsOrigin: "https://fairtradedata.xyz",
    });
    const prodCall = async (method: string, route: string, body?: unknown) =>
      prodSrv.handleRequest(
        method,
        route,
        { host: "ftdp.local", "content-type": "application/json" },
        body ? JSON.stringify(body) : "",
        "203.0.113.55"
      );
    assert.equal((await prodCall("POST", "/v1/agents/kill-switch", { active: true })).status, 401);
    assert.equal((await prodCall("POST", "/v1/webhooks", { url: "https://example.com/hook", events: ["rfd.cleared"] })).status, 401);
    assert.equal((await prodCall("POST", "/v1/agents/keys", { label: "anon" })).status, 401);
    assert.equal((await prodCall("POST", "/v1/query/anon", {})).status, 401);

    // P1-12 + P2-19d: /v1/passport/network-health alias, HSTS header, and dynamic Panorama/FTDP CORS
    const netHealth = await prodSrv.handleRequest(
      "GET",
      "/v1/passport/network-health",
      { host: "ftdp-node-production.up.railway.app", origin: "https://panoramaprotocol.com" },
      "",
      "203.0.113.55"
    );
    assert.equal(netHealth.status, 200);
    assert.equal(
      netHealth.headers["Strict-Transport-Security"],
      "max-age=31536000; includeSubDomains"
    );
    assert.equal(netHealth.headers["Access-Control-Allow-Origin"], "https://panoramaprotocol.com");
    assert.equal(netHealth.headers["Vary"], "Origin");
    const nhBody = JSON.parse(netHealth.body) as { activeLightNodes: number; dailySnapshotSchedule: unknown };
    assert.equal(typeof nhBody.activeLightNodes, "number");
    assert.ok(nhBody.dailySnapshotSchedule);

    for (const allowedOrigin of [
      "https://fairtradedata.org",
      "https://fairtradedata.xyz",
      "https://panoramaprotocol.com",
    ]) {
      const r = await prodSrv.handleRequest(
        "GET",
        "/health",
        { host: "ftdp-node-production.up.railway.app", origin: allowedOrigin },
        "",
        "203.0.113.55"
      );
      assert.equal(r.headers["Access-Control-Allow-Origin"], allowedOrigin);
      assert.equal(r.headers["Vary"], "Origin");
    }
    const evilCors = await prodSrv.handleRequest(
      "GET",
      "/health",
      { host: "ftdp-node-production.up.railway.app", origin: "https://evil.example" },
      "",
      "203.0.113.55"
    );
    assert.notEqual(evilCors.headers["Access-Control-Allow-Origin"], "https://evil.example");
  } finally {
    if (prevReqAuth === undefined) delete process.env.FTDP_REQUIRE_AUTH;
    else process.env.FTDP_REQUIRE_AUTH = prevReqAuth;
  }
});
