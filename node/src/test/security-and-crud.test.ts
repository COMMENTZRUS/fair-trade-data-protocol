import test from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { ethers, Wallet } from "ethers";
import { FtdpClient, hashUserId } from "@ftdp/sdk";
import { createFtdpServer } from "../server";
import { FtdpStore } from "../store";
import { signJwt, verifyJwt } from "../auth";
import { resolveSolanaUnionConfig } from "../solanaConfig";
import { DualChainMeteringWorker } from "../workers";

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

test("JWT verification handles truncated, wrong-alg, and missing-exp tokens safely without crashing (never 500)", () => {
  const secret = "test-jwt-secret";
  const now = Math.floor(Date.now() / 1000);
  const valid = signJwt({ sub: "u1", exp: now + 3600 }, secret);
  assert.ok(verifyJwt(valid, secret, now));

  // Truncated signature (different byte length -> must return null, NOT RangeError from timingSafeEqual)
  assert.equal(verifyJwt(valid.slice(0, -5), secret, now), null);
  assert.equal(verifyJwt("a.b.c", secret, now), null);
  assert.equal(verifyJwt("not-a-jwt", secret, now), null);

  // Wrong alg ("none") signed with secret must be rejected
  const noneHeader = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify({ sub: "u1", exp: now + 3600 })).toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(`${noneHeader}.${body}`).digest("base64url");
  assert.equal(verifyJwt(`${noneHeader}.${body}.${sig}`, secret, now), null);

  // Missing exp claim must be rejected
  const noExp = signJwt({ sub: "u1" }, secret);
  assert.equal(verifyJwt(noExp, secret, now), null);
});

test("Auth/IDOR enforcement, Privy claim spoofing prevention, PUT /flags response, owner Origin bypass & DELETE PII purge", async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const pubPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const dnsZone = new Map<string, string[][]>();

  const store = new FtdpStore();
  const srv = createFtdpServer({
    store,
    privyAppId: "cm-ftdp-idor-test",
    privyVerificationKey: pubPem,
    txtResolver: async (host) => {
      const e = dnsZone.get(host.toLowerCase());
      if (!e) throw new Error("ENOTFOUND");
      return e;
    },
  });
  const base = "http://ftdp.local";
  const now = Math.floor(Date.now() / 1000);

  // 1. Alice logs in via Privy
  const alicePrivyJwt = signEs256Jwt(
    { iss: "privy.io", aud: "cm-ftdp-idor-test", sub: "did:privy:alice", iat: now, exp: now + 3600 },
    privateKey
  );
  const aliceAuth = (await srv
    .fetchImpl(`${base}/api/v1/auth/privy/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        accessToken: alicePrivyJwt,
        email: "alice@shop.com",
        walletAddress: "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui",
      }),
    })
    .then((r) => r.json())) as { token: string };

  // 2. Attacker logs in with OWN valid Privy JWT but tries to spoof Alice's email & walletAddress in request body!
  const attackerPrivyJwt = signEs256Jwt(
    { iss: "privy.io", aud: "cm-ftdp-idor-test", sub: "did:privy:attacker", iat: now, exp: now + 3600 },
    privateKey
  );
  const attackerAuth = (await srv
    .fetchImpl(`${base}/api/v1/auth/privy/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        accessToken: attackerPrivyJwt,
        email: "alice@shop.com",
        walletAddress: "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui",
      }),
    })
    .then((r) => r.json())) as { token: string };

  // 3. Alice creates her deployment using FtdpClient with Bearer token
  const depId = ethers.keccak256(ethers.toUtf8Bytes("deployment:alice-owned"));
  const aliceClient = new FtdpClient({ baseUrl: base, bearerToken: aliceAuth.token, fetchImpl: srv.fetchImpl });
  const created = await aliceClient.createDeployment({
    id: depId,
    organizationId: "org-alice",
    name: "Alice Store",
    adminAddress: "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui",
    ownerEmail: "alice@shop.com",
    payoutRail: "solana-usdc",
    payoutWallet: "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui",
    flags: [{ bit: 0, name: "Analytics", description: "Anon" }],
  });
  assert.equal(created.data.ownerPrivyId, "did:privy:alice");

  // 4. Duplicate deployment ID overwrite attempt returns 409 Conflict
  const dupRes = await srv.fetchImpl(`${base}/api/v1/deployments`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${attackerAuth.token}` },
    body: JSON.stringify({
      id: depId,
      organizationId: "org-attacker",
      name: "Hijacked",
      adminAddress: ethers.ZeroAddress,
    }),
  });
  assert.equal(dupRes.status, 409);

  // 5. Unauthenticated & cross-tenant (spoofed Privy attacker) requests MUST fail with 401/403
  for (const [label, authHdr, expected] of [
    ["unauth", undefined, 401],
    ["truncated-jwt", "Bearer abc.def.1", 401],
    ["spoofed-attacker", `Bearer ${attackerAuth.token}`, 403],
  ] as const) {
    const hdrs: Record<string, string> = { "Content-Type": "application/json" };
    if (authHdr) hdrs.Authorization = authHdr;

    const rPut = await srv.fetchImpl(`${base}/api/v1/deployments/${depId}`, {
      method: "PUT",
      headers: hdrs,
      body: JSON.stringify({ name: "Pwned" }),
    });
    assert.equal(rPut.status, expected, `PUT deployment (${label})`);

    const rFlags = await srv.fetchImpl(`${base}/api/v1/deployments/${depId}/flags`, {
      method: "PUT",
      headers: hdrs,
      body: JSON.stringify({ flags: [] }),
    });
    assert.equal(rFlags.status, expected, `PUT flags (${label})`);

    const rDom = await srv.fetchImpl(`${base}/api/v1/deployments/${depId}/domains`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({ domain: "evil.com" }),
    });
    assert.equal(rDom.status, expected, `POST domains (${label})`);

    const rAnalytics = await srv.fetchImpl(`${base}/api/v1/deployments/${depId}/analytics`, { headers: hdrs });
    assert.equal(rAnalytics.status, expected, `GET analytics (${label})`);

    const rCsv = await srv.fetchImpl(`${base}/api/v1/deployments/${depId}/export/csv`, { headers: hdrs });
    assert.equal(rCsv.status, expected, `GET csv (${label})`);

    const rDel = await srv.fetchImpl(`${base}/api/v1/deployments/${depId}`, { method: "DELETE", headers: hdrs });
    assert.equal(rDel.status, expected, `DELETE deployment (${label})`);
  }

  // 6. Owner PUT /flags returns { deploymentId, flags, data } and validates bit bounds
  const flagRes = await aliceClient.updateFlags(depId, [
    { bit: 0, name: "Analytics", description: "Anon" },
    { bit: 3, name: "Ad Personalization", description: "Ads" },
  ]);
  assert.equal(flagRes.deploymentId, depId);
  assert.equal(flagRes.flags.length, 2);
  assert.equal(flagRes.data.id, depId);
  assert.equal(flagRes.data.flags.length, 2);

  const badBitRes = await srv.fetchImpl(`${base}/api/v1/deployments/${depId}/flags`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${aliceAuth.token}` },
    body: JSON.stringify({ flags: [{ bit: 300, name: "Overflow", description: "" }] }),
  });
  assert.equal(badBitRes.status, 400);

  // 7. Verify domain + test verified-domain Origin lock vs authenticated owner bypass (Portal "Send Test Event")
  const dom = await aliceClient.addDomain(depId, "aliceshop.com");
  dnsZone.set(dom.data.txtHost, [[dom.data.txtValue]]);
  const ver = await aliceClient.verifyDomain(depId, "aliceshop.com");
  assert.equal(ver.verified, true);

  const makeRec = (id: string, piiEmail: string, topic = "sneakers") => ({
    meta: {
      recordId: id,
      deploymentId: depId,
      uidHash: hashUserId("aliceshop.com", "visitor-1"),
      schemaVersion: "1.0.0" as const,
      timestamp: now,
      source: "webSdk" as const,
    },
    flags: "9",
    anon: { event: "page_view", topic },
    pii: { email: piiEmail, note: "=CMD('calc')" },
  });

  // Unauthenticated Portal origin fails Origin lock (403)
  const blockedPortal = await srv.fetchImpl(`${base}/v1/records`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://fairtradedata.xyz" },
    body: JSON.stringify(makeRec("rec-portal-1", "v1@shop.com")),
  });
  assert.equal(blockedPortal.status, 403);

  // Authenticated owner Bearer JWT bypasses Origin lock cleanly (201)
  const okPortal = await srv.fetchImpl(`${base}/v1/records`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://fairtradedata.xyz",
      Authorization: `Bearer ${aliceAuth.token}`,
    },
    body: JSON.stringify(makeRec("rec-portal-1", "v1@shop.com")),
  });
  assert.equal(okPortal.status, 201);

  // Duplicate recordId is rejected with 409 Conflict
  const dupRec = await srv.fetchImpl(`${base}/v1/records`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://aliceshop.com",
    },
    body: JSON.stringify(makeRec("rec-portal-1", "v1@shop.com")),
  });
  assert.equal(dupRec.status, 409);

  // Second record with identical PII (different key order) produces IDENTICAL deterministic SHA-256 hash in CSV!
  const okRec2 = await srv.fetchImpl(`${base}/v1/records`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://aliceshop.com" },
    body: JSON.stringify({
      ...makeRec("rec-portal-2", "v1@shop.com", "=HYPERLINK(\"http://evil\")"),
      pii: { note: "=CMD('calc')", email: "v1@shop.com" },
    }),
  });
  assert.equal(okRec2.status, 201);

  const csvText = await aliceClient.exportCsv(depId);
  assert.equal(csvText.includes("v1@shop.com"), false);
  assert.ok(csvText.includes("'=HYPERLINK"), "CSV formula injection must be neutralized with leading quote");
  const lines = csvText.trim().split(/\r?\n/);
  assert.equal(lines.length, 3);
  const hash1 = lines[1].split(",")[5];
  const hash2 = lines[2].split(",")[5];
  assert.ok(hash1.startsWith("sha256:"));
  assert.equal(hash1, hash2, "Identical encrypted PII envelopes must yield identical deterministic SHA-256 hash");

  // 8. Switching payoutRail without supplying a new wallet clears incompatible wallet cleanly
  const switched = await aliceClient.updateDeployment(depId, { payoutRail: "ethereum-usdc" });
  assert.equal(switched.data.payoutRail, "ethereum-usdc");
  assert.equal(switched.data.payoutWallet, undefined);

  // 9. DELETE purges deployment, domains, anonRecords, userFlags, AND piiVault completely
  await aliceClient.deleteDeployment(depId);
  assert.equal(store.state.deployments[depId], undefined);
  assert.equal(store.state.anonRecords[depId], undefined);
  assert.equal(store.state.userFlags[depId], undefined);
  assert.equal(store.piiVault.piiRecords[depId], undefined);
});

test("dataId filter excludes untagged records, B2B payoutWallet fallback meters cleanly, and FtdpStore persists/reloads", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ftdp-store-test-"));
  try {
    const store = new FtdpStore(tmpDir);
    const srv = createFtdpServer({ store });
    const base = "http://ftdp.local";
    const depId = ethers.keccak256(ethers.toUtf8Bytes("deployment:dataid-test"));
    const targetDataId = ethers.keccak256(ethers.toUtf8Bytes("dataset:target"));
    const buyer = Wallet.createRandom();
    const pubSol = "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui";

    const client = new FtdpClient({ baseUrl: base, fetchImpl: srv.fetchImpl });
    await client.createDeployment({
      id: depId,
      organizationId: "org-b2b",
      name: "B2B Publisher",
      adminAddress: pubSol,
      payoutRail: "solana-usdc",
      payoutWallet: pubSol,
    });

    // Record 1: tagged with targetDataId (no contributorWallet -> should credit dep.payoutWallet in B2B metering!)
    await client.trackEvent({
      deploymentId: depId,
      namespace: "b2b",
      userId: "u1",
      flags: 3n,
      dataId: targetDataId,
      anon: { event: "page_view", topic: "finance" },
    });

    // Record 2: UNTAGGED (no dataId) -> MUST NOT leak when filtering by targetDataId!
    await client.trackEvent({
      deploymentId: depId,
      namespace: "b2b",
      userId: "u2",
      flags: 3n,
      anon: { event: "page_view", topic: "general" },
    });

    const readFiltered = await client.readConsentedRecords(depId, {
      granteeAddress: buyer.address,
      dataId: targetDataId,
      requiredFlags: "1",
    });
    assert.equal(readFiltered.records.length, 1);
    assert.equal(readFiltered.records[0].meta.dataId, targetDataId);

    const c2dFiltered = (await srv
      .fetchImpl(`${base}/v1/compute/jobs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          deploymentId: depId,
          dataId: targetDataId,
          granteeAddress: buyer.address,
          requiredFlags: "1",
          algorithm: "topic_counts",
        }),
      })
      .then((r) => r.json())) as { result: { eligibleRecords: number; topicCounts: Record<string, number> } };
    assert.equal(c2dFiltered.result.eligibleRecords, 1);
    assert.deepEqual(c2dFiltered.result.topicCounts, { finance: 1 });

    // B2B payoutWallet fallback in union metering + DualChainMeteringWorker skips spl-transfer-hook
    await client.createDataUnion({
      id: "sol-b2b-admin",
      name: "Solana B2B Admin Union",
      chainMode: "solana",
      solana: {
        cluster: "mainnet-beta",
        programId: "5wHkEuLUCebJJ99fTbCqDJsHd6sY2ydfabcUTSb1y8uK",
        splitterPda: "5wHkEuLUCebJJ99fTbCqDJsHd6sY2ydfabcUTSb1y8uK",
        variant: "admin",
      },
      kind: "ADMIN_CONTROLLED",
      deploymentIds: [depId],
    });
    await client.createDataUnion({
      id: "sol-b2b-spl",
      name: "Solana SPL Hook Union",
      chainMode: "solana",
      solana: {
        cluster: "mainnet-beta",
        programId: "7SnCic1zDU5M7a4GvYTNHjZH7y4ykbrRknLC5nRmyFsw",
        splitterPda: "7SnCic1zDU5M7a4GvYTNHjZH7y4ykbrRknLC5nRmyFsw",
        variant: "spl-transfer-hook",
      },
      kind: "ERC20_SHARES",
      deploymentIds: [depId],
    });

    const metered = await client.meterDataUnion("sol-b2b-admin", "1");
    assert.equal(metered.totalConsentedRecords, 2);
    assert.deepEqual(metered.solanaUpdates, [{ shareholder: pubSol, shares: "200" }]);

    // Solana-only DualChainMeteringWorker relays admin union and skips spl-transfer-hook cleanly
    const relayedUnions: string[] = [];
    const worker = new DualChainMeteringWorker({
      store,
      solanaOwnerPubkey: pubSol,
      onSolanaRelay: async (uid) => {
        relayedUnions.push(uid);
      },
    });
    const wRes = await worker.runOnce();
    assert.equal(wRes.solanaRelayed, 1);
    assert.deepEqual(relayedUnions, ["sol-b2b-admin"]);

    // Malformed URI / BigInt / EIP-191 signature return 400/401, never 500
    const badUri = await srv.fetchImpl(`${base}/api/v1/deployments/%E0%A4%A`);
    assert.equal(badUri.status, 400);
    const badBigInt = await srv.fetchImpl(`${base}/api/v1/unions/sol-b2b-admin/meter`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requiredFlags: "not-a-number" }),
    });
    assert.equal(badBigInt.status, 400);
    const badSig = await srv.fetchImpl(`${base}/v1/query/anon`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-ftdp-message": "hello",
        "x-ftdp-signature": "0xnotavalidsig",
      },
      body: JSON.stringify({ deploymentId: depId }),
    });
    assert.equal(badSig.status, 401);

    // Reload FtdpStore from disk and verify full persistence
    const reloaded = new FtdpStore(tmpDir);
    assert.equal(reloaded.state.deployments[depId]?.name, "B2B Publisher");
    assert.equal(reloaded.state.anonRecords[depId]?.length, 2);
    reloaded.close();
    store.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("resolveSolanaUnionConfig fails fast on mainnet-beta when splitter PDA is missing or equals programId", () => {
  const adminPid = "5wHkEuLUCebJJ99fTbCqDJsHd6sY2ydfabcUTSb1y8uK";
  const splPid = "7SnCic1zDU5M7a4GvYTNHjZH7y4ykbrRknLC5nRmyFsw";
  const validPda = "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui";

  // Mainnet-beta with unset PDA MUST throw (no silent fallback to bare programId)
  assert.throws(
    () => resolveSolanaUnionConfig({ FTDP_SOLANA_CLUSTER: "mainnet-beta" }),
    /FTDP_SOLANA_ADMIN_SPLITTER_PDA is required/
  );
  // Mainnet-beta with PDA equal to executable programId MUST throw
  assert.throws(
    () =>
      resolveSolanaUnionConfig({
        FTDP_SOLANA_CLUSTER: "mainnet-beta",
        FTDP_SOLANA_ADMIN_UNION_PROGRAM_ID: adminPid,
        FTDP_SOLANA_ADMIN_SPLITTER_PDA: adminPid,
      }),
    /distinct from programId/
  );
  assert.throws(
    () =>
      resolveSolanaUnionConfig({
        FTDP_SOLANA_CLUSTER: "mainnet-beta",
        FTDP_SOLANA_ADMIN_SPLITTER_PDA: validPda,
        FTDP_SOLANA_SPL_UNION_PROGRAM_ID: splPid,
        FTDP_SOLANA_SPL_SPLITTER_PDA: splPid,
      }),
    /distinct from programId/
  );

  // Mainnet-beta with valid distinct PDA succeeds
  const mainnetCfg = resolveSolanaUnionConfig({
    FTDP_SOLANA_CLUSTER: "mainnet-beta",
    FTDP_SOLANA_ADMIN_SPLITTER_PDA: validPda,
  });
  assert.equal(mainnetCfg.cluster, "mainnet-beta");
  assert.equal(mainnetCfg.adminSplitterPda, validPda);

  // Devnet allows unset PDA for local/devnet testing
  const devnetCfg = resolveSolanaUnionConfig({ FTDP_SOLANA_CLUSTER: "devnet" });
  assert.equal(devnetCfg.cluster, "devnet");
});
