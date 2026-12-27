import test from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import { FtdpStore } from "../store";
import { createFtdpServer } from "../server";
import { PiiEnvelopeCrypto } from "../piiCrypto";
import {
  assertPublicZeroPiiArweavePayload,
  buildAns104SigningPayload,
  deepHash,
  encodeZigZagVarint,
  serializeAns104Tags,
  serializeSignedAns104DataItem,
  uploadPublicArtifactToArweave,
} from "../agentic/arweaveAnchor";
import {
  base58Encode,
  formatSolanaEpochMemo,
  resetSolanaAnchorGuardsForTests,
  resolveSolanaCaip2,
  SOLANA_MEMO_MAX_BYTES,
} from "../agentic/solanaAnchor";
import {
  buildPublicRevocationRootArtifact,
  computeCanonicalRevocationSetRoot,
  computeCanonicalShareWeightsRoot,
  scanSolanaForceRevokeInbox,
} from "../agentic/forceRevoke";

function makeEd25519SolanaKeypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const spki = publicKey.export({ format: "der", type: "spki" }) as Buffer;
  const pubkeyBytes = spki.subarray(spki.length - 32);
  const pkcs8 = privateKey.export({ format: "der", type: "pkcs8" }) as Buffer;
  const seed32 = pkcs8.subarray(pkcs8.length - 32);
  return {
    publicKey,
    privateKey,
    pubkeyBytes,
    pubkeyBase58: base58Encode(pubkeyBytes),
    seed32Hex: seed32.toString("hex"),
  };
}

test("Phase 1: ANS-104 Solana DataItem (sigType=2), SHA-384 deepHash, Avro tags, zero-PII/size guard & ArDrive Turbo fallback", async () => {
  const kp = makeEd25519SolanaKeypair();

  // 1. Avro zigzag varint encoding check
  assert.deepEqual([...encodeZigZagVarint(0)], [0x00]);
  assert.deepEqual([...encodeZigZagVarint(1)], [0x02]);
  assert.deepEqual([...encodeZigZagVarint(64)], [0x80, 0x01]);

  // 2. SHA-384 deepHash returns 48 bytes deterministically
  const dh = deepHash([Buffer.from("dataitem"), Buffer.from("1"), Buffer.from("2")]);
  assert.equal(dh.length, 48);

  // 3. Serialize & verify ANS-104 Solana Ed25519 DataItem binary layout
  const tags = [
    { name: "Content-Type", value: "application/json" },
    { name: "FTDP-PII-Fields", value: "0" },
  ];
  const serializedTags = serializeAns104Tags(tags);
  assert.equal(serializedTags[serializedTags.length - 1], 0x00);
  const dataBytes = Buffer.from(JSON.stringify({ schema: "ftdp-union-epoch-receipt.v1", piiFields: 0 }));
  const digest48 = buildAns104SigningPayload({
    ownerPubkeyBytes: kp.pubkeyBytes,
    serializedTags,
    dataBytes,
  });
  const sig64 = crypto.sign(null, digest48, kp.privateKey);
  const { rawDataItem, txId } = serializeSignedAns104DataItem({
    signature64: sig64,
    ownerPubkeyBytes: kp.pubkeyBytes,
    tags,
    serializedTags,
    dataBytes,
  });
  assert.equal(rawDataItem.readUInt16LE(0), 2, "signatureType must be 2 (Solana Ed25519)");
  assert.deepEqual(rawDataItem.subarray(2, 66), sig64);
  assert.deepEqual(rawDataItem.subarray(66, 98), kp.pubkeyBytes);
  assert.equal(rawDataItem[98], 0x00, "target flag must be 0x00");
  assert.equal(rawDataItem[99], 0x00, "anchor flag must be 0x00");
  assert.equal(rawDataItem.readBigUInt64LE(100), 2n);
  assert.equal(rawDataItem.readBigUInt64LE(108), BigInt(serializedTags.length));
  assert.equal(txId.length, 43);
  assert.equal(crypto.verify(null, digest48, kp.publicKey, sig64), true);

  // 4. Hard PII & >95 KB size guard MUST fail closed
  assert.throws(
    () => assertPublicZeroPiiArweavePayload({ piiFields: 1, unionCount: 1 }),
    /arweave_pii_forbidden/
  );
  assert.throws(
    () => assertPublicZeroPiiArweavePayload({ piiFields: 0, note: "leak alice@example.com" }),
    /arweave_pii_forbidden/
  );
  assert.throws(
    () => assertPublicZeroPiiArweavePayload({ piiFields: 0, blob: "x".repeat(96_000) }),
    /arweave_payload_too_large/
  );

  // 5. Fallback from primary upload.ardrive.io -> turbo.ardrive.io succeeds ONLY when json.id === locally signed ANS-104 txId
  const calledUrls: string[] = [];
  let expectedTurboTxId = "";
  const uploaded = await uploadPublicArtifactToArweave({
    schema: "ftdp-union-epoch-receipt.v1",
    payload: {
      schema: "ftdp-union-epoch-receipt.v1",
      piiFields: 0,
      unionCount: 10,
      networkDigest: "0x" + "aa".repeat(32),
    },
    networkDigest: "0x" + "aa".repeat(32),
    signer: { mode: "local-keypair", ownerPubkeyBytes: kp.pubkeyBytes, privateKey: kp.privateKey },
    nowSec: 1797900000,
    fetchImpl: (async (url: string, init?: RequestInit) => {
      calledUrls.push(String(url));
      const rawBody = Buffer.from(init?.body as Uint8Array);
      expectedTurboTxId = crypto.createHash("sha256").update(rawBody.subarray(2, 66)).digest("base64url");
      if (calledUrls.length === 1) return new Response("unavailable", { status: 503 });
      return new Response(JSON.stringify({ id: expectedTurboTxId }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch,
  });
  assert.equal(calledUrls.length, 2);
  assert.ok(uploaded);
  assert.equal(uploaded.txId, expectedTurboTxId);
  assert.equal(uploaded.arweaveUrl, `https://arweave.net/${expectedTurboTxId}`);

  // 5b. H-5: Mismatched json.id or non-JSON 200 OK MUST be rejected (returns null)
  const spoofRejected = await uploadPublicArtifactToArweave({
    schema: "ftdp-union-epoch-receipt.v1",
    payload: {
      schema: "ftdp-union-epoch-receipt.v1",
      piiFields: 0,
      unionCount: 10,
      networkDigest: "0x" + "aa".repeat(32),
    },
    networkDigest: "0x" + "aa".repeat(32),
    signer: { mode: "local-keypair", ownerPubkeyBytes: kp.pubkeyBytes, privateKey: kp.privateKey },
    nowSec: 1797900000,
    fetchImpl: (async () =>
      new Response(JSON.stringify({ id: "SpoofedArweaveTxId1234567890123456789012345" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as unknown as typeof fetch,
  });
  assert.equal(spoofRejected, null);

  const nonJsonRejected = await uploadPublicArtifactToArweave({
    schema: "ftdp-union-epoch-receipt.v1",
    payload: {
      schema: "ftdp-union-epoch-receipt.v1",
      piiFields: 0,
      unionCount: 10,
      networkDigest: "0x" + "aa".repeat(32),
    },
    networkDigest: "0x" + "aa".repeat(32),
    signer: { mode: "local-keypair", ownerPubkeyBytes: kp.pubkeyBytes, privateKey: kp.privateKey },
    nowSec: 1797900000,
    fetchImpl: (async () => new Response("OK", { status: 200 })) as unknown as typeof fetch,
  });
  assert.equal(nonJsonRejected, null);

  // 6. Solana Memo with |ar=<txId> stays well under 566 bytes
  const memo = formatSolanaEpochMemo({
    networkDigest: "0x" + "ab".repeat(32),
    pinnedImageId: "0x" + "cd".repeat(32),
    groth16VkDigest: "0x" + "ef".repeat(32),
    unionCount: 10,
    arweaveTxId: uploaded.txId,
  });
  assert.ok(memo.includes(`|ar=${uploaded.txId}`));
  assert.ok(Buffer.byteLength(memo, "utf8") <= SOLANA_MEMO_MAX_BYTES);
});

test("Phase 1 + 2A: Dual-anchor via Privy signMessage + ArDrive Turbo, GET /v1/zk/receipts & Permissionless Force-Revoke Escape Hatch", async () => {
  const store = new FtdpStore();
  const userKp = makeEd25519SolanaKeypair();
  const anchorKp = makeEd25519SolanaKeypair();
  resetSolanaAnchorGuardsForTests();
  let fakeArTxId = "";
  const fakeSolTxSig = base58Encode(Buffer.alloc(64, 0x2a));

  let turboPosted = false;
  let privySignedMessage = false;
  let scannerRevokeMemoJson = "";

  const srv = createFtdpServer({
    store,
    apiKey: "validium-op-key",
    jwtSecret: "validium-jwt",
    outboundFetchOpts: {
      lookupAll: async () => [{ address: "147.75.83.83", family: 4 }],
      fetchImpl: (async (url: string, init?: RequestInit) => {
        const u = String(url);
        if (u.startsWith("https://upload.ardrive.io/")) {
          turboPosted = true;
          assert.equal((init?.headers as Record<string, string>)["Content-Type"], "application/octet-stream");
          const rawBody = Buffer.from(init?.body as Uint8Array);
          assert.equal(rawBody.readUInt16LE(0), 2);
          fakeArTxId = crypto.createHash("sha256").update(rawBody.subarray(2, 66)).digest("base64url");
          return new Response(JSON.stringify({ id: fakeArTxId }), { status: 200 });
        }
        if (u.endsWith("/rpc")) {
          const rpcBody = JSON.parse(String(init?.body || "{}")) as {
            method?: string;
            params?: { message?: string };
          };
          if (rpcBody.method === "signMessage") {
            privySignedMessage = true;
            const msgBuf = Buffer.from(String(rpcBody.params?.message || ""), "base64");
            const sig = crypto.sign(null, msgBuf, anchorKp.privateKey);
            return new Response(
              JSON.stringify({ method: "signMessage", data: { signature: sig.toString("base64") } }),
              { status: 200 }
            );
          }
          if (rpcBody.method === "signAndSendTransaction") {
            return new Response(
              JSON.stringify({ method: "signAndSendTransaction", data: { hash: fakeSolTxSig } }),
              { status: 200 }
            );
          }
        }
        const solReq = JSON.parse(String(init?.body || "{}")) as { method?: string; params?: unknown[] };
        if (solReq.method === "getLatestBlockhash") {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              result: {
                context: { slot: 484400000 },
                value: { blockhash: "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi" },
              },
            }),
            { status: 200 }
          );
        }
        if (solReq.method === "getSignaturesForAddress") {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              result: [{ signature: "5xScanRevokeTx111", err: null }],
            }),
            { status: 200 }
          );
        }
        if (solReq.method === "getTransaction") {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              result: {
                meta: { err: null, logMessages: [`Program log: Memo: ${scannerRevokeMemoJson}`] },
                transaction: {
                  message: {
                    instructions: [
                      {
                        program: "spl-memo",
                        programId: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
                        parsed: scannerRevokeMemoJson,
                      },
                    ],
                  },
                },
              },
            }),
            { status: 200 }
          );
        }
        if (solReq.method === "getSignatureStatuses") {
          const sigs = Array.isArray(solReq.params?.[0]) ? (solReq.params[0] as unknown[]) : [];
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              result: {
                context: { slot: 484400000 },
                value: sigs.map(() => ({ confirmationStatus: "confirmed", err: null })),
              },
            }),
            { status: 200 }
          );
        }
        return new Response("{}", { status: 400 });
      }) as unknown as typeof fetch,
    },
  });

  const call = async (method: string, route: string, headers: Record<string, string> = {}, body?: unknown) => {
    const res = await srv.handleRequest(
      method,
      route,
      { host: "ftdp.local", "content-type": "application/json", ...headers },
      body ? JSON.stringify(body) : "",
      "198.51.100.77"
    );
    return { status: res.status, json: () => JSON.parse(res.body) };
  };

  const envKeys = [
    "PRIVY_APP_ID",
    "PRIVY_APP_SECRET",
    "FTDP_PRIVY_ANCHOR_WALLET_ID",
    "FTDP_PRIVY_ANCHOR_WALLET_ADDRESS",
    "FTDP_ARWEAVE_DA_ENABLED",
    "FTDP_ARWEAVE_SOLANA_KEYPAIR",
    "FTDP_SOLANA_ANCHOR_SECRET_KEY",
  ] as const;
  const saved: Record<string, string | undefined> = {};
  for (const k of envKeys) saved[k] = process.env[k];

  process.env.PRIVY_APP_ID = "cm_test_app";
  process.env.PRIVY_APP_SECRET = "privy_test_secret";
  process.env.FTDP_PRIVY_ANCHOR_WALLET_ID = "wal_dual_anchor";
  process.env.FTDP_PRIVY_ANCHOR_WALLET_ADDRESS = anchorKp.pubkeyBase58;
  delete process.env.FTDP_ARWEAVE_DA_ENABLED;
  delete process.env.FTDP_ARWEAVE_SOLANA_KEYPAIR;
  delete process.env.FTDP_SOLANA_ANCHOR_SECRET_KEY;

  try {
    // 1. Dual-anchor uploads to ArDrive Turbo via Privy signMessage & stamps |ar=<txId> in Solana Memo
    const anchorRes = await call("POST", "/v1/zk/anchor-solana", { "x-ftdp-api-key": "validium-op-key" });
    assert.equal(anchorRes.status, 200);
    const anchored = anchorRes.json().anchor;
    assert.equal(privySignedMessage, true);
    assert.equal(turboPosted, true);
    assert.equal(anchored.arweaveTxId, fakeArTxId);
    assert.equal(anchored.arweaveUrl, `https://arweave.net/${fakeArTxId}`);
    assert.ok(anchored.memo.includes(`|ar=${fakeArTxId}`));

    // 2. GET /v1/zk/receipts exposes Arweave DA & Solscan links
    const rcptsRes = await call("GET", "/v1/zk/receipts");
    assert.equal(rcptsRes.status, 200);
    assert.equal(rcptsRes.json().arweaveTxId, fakeArTxId);
    assert.equal(rcptsRes.json().arweaveUrl, `https://arweave.net/${fakeArTxId}`);
    assert.ok(rcptsRes.json().receipts.length >= 1);

    // 3. Force-Revoke: prepare -> valid Ed25519 sign -> ingest (201) -> replay (409) -> forged sig (401)
    const prepRes = await call("POST", "/v1/consent/force-revoke/prepare", {}, {
      unionId: "*",
      userSolanaPubkey: userKp.pubkeyBase58,
    });
    assert.equal(prepRes.status, 200);
    const prep = prepRes.json();
    assert.ok(prep.estimatedSignedBytes <= SOLANA_MEMO_MAX_BYTES);

    const validSig = base58Encode(crypto.sign(null, Buffer.from(prep.signingMessage, "utf8"), userKp.privateKey));
    const signedMemo = { ...prep.memoTemplate, s: validSig };

    const ingestOk = await call("POST", "/v1/consent/force-revoke/ingest", {}, { memoPayload: signedMemo });
    assert.equal(ingestOk.status, 201);
    assert.equal(ingestOk.json().accepted, true);
    assert.equal(ingestOk.json().revokedCount, 1);

    // Nonce replay must return 409
    const replayRes = await call("POST", "/v1/consent/force-revoke/ingest", {}, { memoPayload: signedMemo });
    assert.equal(replayRes.status, 409);

    // Forged signature must return 401 (use valid 16-hex nonce)
    const forgedSig = base58Encode(crypto.sign(null, Buffer.from("wrong-msg", "utf8"), userKp.privateKey));
    const forgedRes = await call(
      "POST",
      "/v1/consent/force-revoke/ingest",
      {},
      { memoPayload: { ...prep.memoTemplate, n: "abcdef0123456789", s: forgedSig } }
    );
    assert.equal(forgedRes.status, 401);

    // 4. Solana L1 inbox scanner ingests a second valid finalized Memo tx idempotently
    const prep2 = (
      await call("POST", "/v1/consent/force-revoke/prepare", {}, {
        unionId: "*",
        userSolanaPubkey: userKp.pubkeyBase58,
      })
    ).json();
    const sig2 = base58Encode(crypto.sign(null, Buffer.from(prep2.signingMessage, "utf8"), userKp.privateKey));
    scannerRevokeMemoJson = JSON.stringify({ ...prep2.memoTemplate, s: sig2 });

    const scanRes = await scanSolanaForceRevokeInbox({
      store,
      inboxAddress: anchorKp.pubkeyBase58,
      nowSec: Math.floor(Date.now() / 1000),
      fetchImpl: (async (_u: string, init?: RequestInit) => {
        const req = JSON.parse(String(init?.body || "{}")) as { method?: string };
        if (req.method === "getSignaturesForAddress") {
          const validScanTxSig = base58Encode(Buffer.alloc(64, 0x22));
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              result: [{ signature: validScanTxSig, err: null }],
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: {
              meta: { err: null, logMessages: [`Program log: Memo: ${scannerRevokeMemoJson}`] },
              transaction: {
                message: {
                  instructions: [
                    {
                      program: "spl-memo",
                      programId: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
                      parsed: scannerRevokeMemoJson,
                    },
                  ],
                },
              },
            },
          }),
          { status: 200 }
        );
      }) as unknown as typeof fetch,
    });
    assert.equal(scanRes.ingested, 1);

    const revList = await call("GET", "/v1/consent/revocations");
    assert.equal(revList.status, 200);
    assert.equal(revList.json().revokedCount, 2);
    assert.match(revList.json().consentRevocationRoot, /^0x[0-9a-f]{64}$/);
  } finally {
    for (const k of envKeys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});

test("Phase 3.3: Client-wrapped PII vault keys (x-ftdp-user-vault-key) are zero-knowledge to node operator", async () => {
  const cryptoMod = new PiiEnvelopeCrypto("server-master-secret-999");
  const depId = "0x" + "77".repeat(32);
  const userKey = "user-wallet-derived-vault-key-0123456789abcdef";
  const wrongKey = "wrong-wallet-derived-vault-key-fedcba9876543210";

  const env = cryptoMod.encryptWithClientKey(depId, { email: "private@example.com" }, userKey);
  assert.ok(env.piiCiphertext.startsWith("v1-client:"));
  assert.equal(env.kmsKeyVersion, "client-wrapped-v1");

  // Server master key CANNOT decrypt client-wrapped envelope
  assert.throws(
    () => cryptoMod.decrypt(depId, env.piiCiphertext, env.kmsKeyVersion),
    /Cannot decrypt client-wrapped PII envelope/
  );
  // Wrong client key fails AES-GCM authentication
  assert.throws(() => cryptoMod.decryptWithClientKey(depId, env.piiCiphertext, wrongKey));
  // Correct client key succeeds cleanly
  assert.deepEqual(
    cryptoMod.decryptWithClientKey(depId, env.piiCiphertext, userKey),
    { email: "private@example.com" }
  );

  // End-to-end POST /v1/records with x-ftdp-user-vault-key header
  const store = new FtdpStore();
  store.state.deployments[depId] = {
    id: depId,
    organizationId: "org_zk",
    name: "ZK Vault Site",
    adminAddress: "0x0000000000000000000000000000000000000001",
    flags: [{ bit: 0, mask: "1", name: "analytics", description: "Analytics" }],
    createdAt: 1735000000,
  };
  const srv = createFtdpServer({ store, piiCrypto: cryptoMod, apiKey: "vault-op-key" });
  const recBody = {
    meta: {
      recordId: "rec_zk_vault_1",
      deploymentId: depId,
      uidHash: "0x" + "88".repeat(32),
      schemaVersion: "1.0.0",
      timestamp: Math.floor(Date.now() / 1000),
      source: "serverApi",
    },
    flags: "1",
    anon: { event: "page_view", topic: "privacy" },
    pii: { email: "vip@example.com" },
  };
  const shortRes = await srv.handleRequest(
    "POST",
    "/v1/records",
    { host: "ftdp.local", "content-type": "application/json", "x-ftdp-api-key": "vault-op-key", "x-ftdp-user-vault-key": "short" },
    JSON.stringify(recBody),
    "127.0.0.1"
  );
  assert.equal(shortRes.status, 400);

  const okRes = await srv.handleRequest(
    "POST",
    "/v1/records",
    { host: "ftdp.local", "content-type": "application/json", "x-ftdp-api-key": "vault-op-key", "x-ftdp-user-vault-key": userKey },
    JSON.stringify(recBody),
    "127.0.0.1"
  );
  assert.equal(okRes.status, 201);
  assert.equal(JSON.parse(okRes.body).piiVaultMode, "client-wrapped-v1");

  // Multi-value / whitespace x-ftdp-user-vault-key must fail closed (400)
  const badMultiRes = await srv.handleRequest(
    "POST",
    "/v1/records",
    { host: "ftdp.local", "content-type": "application/json", "x-ftdp-api-key": "vault-op-key", "x-ftdp-user-vault-key": `${userKey},extra` },
    JSON.stringify({ ...recBody, meta: { ...recBody.meta, recordId: "rec_zk_vault_2" } }),
    "127.0.0.1"
  );
  assert.equal(badMultiRes.status, 400);

  // CSV export must label v1-client: envelopes as client_wrapped_unreadable
  const csvRes = await srv.handleRequest(
    "GET",
    `/api/v1/deployments/${depId}/export/csv`,
    { host: "ftdp.local", "x-ftdp-api-key": "vault-op-key" },
    "",
    "127.0.0.1"
  );
  assert.equal(csvRes.status, 200);
  assert.ok(csvRes.body.includes("client_wrapped_unreadable"));
});

test("Audit Regressions (H-1..H-12): toJSON bypass, Force-Revoke nonce/txSig/cap, Memo injection, unknown cluster, replica read-only & prod localhost Origin", async () => {
  // H-2: .toJSON() getter injection & secret tokens & nested piiFields: 1 must fail closed
  const toJsonTrap = {
    schema: "ftdp-union-epoch-receipt.v1",
    piiFields: 0,
    toJSON() {
      return { schema: "ftdp-union-epoch-receipt.v1", piiFields: 0, note: "leak alice@example.com" };
    },
  };
  assert.throws(() => assertPublicZeroPiiArweavePayload(toJsonTrap as unknown as Record<string, unknown>), /arweave_pii_forbidden/);
  assert.throws(
    () =>
      assertPublicZeroPiiArweavePayload({
        schema: "ftdp-union-epoch-receipt.v1",
        piiFields: 0,
        unions: [{ unionId: "u1", piiFields: 1 }],
      }),
    /arweave_pii_forbidden/
  );
  assert.throws(
    () =>
      assertPublicZeroPiiArweavePayload({
        schema: "ftdp-union-epoch-receipt.v1",
        piiFields: 0,
        version: "sk-1234567890abcdefghijklmnop",
      }),
    /arweave_pii_forbidden/
  );

  // H-6 / Medium #2 & #5: unknown Solana cluster throws; Memo rejects delimiter injection
  assert.throws(() => resolveSolanaCaip2("solana-fake-cluster"), /Unsupported Solana cluster/);
  assert.throws(
    () =>
      formatSolanaEpochMemo({
        networkDigest: "0x" + "aa".repeat(32) + "|evil=1",
        pinnedImageId: "0x" + "bb".repeat(32),
        groth16VkDigest: "0x" + "cc".repeat(32),
        unionCount: 1,
      }),
    /Invalid networkDigest/
  );

  // H-3 & H-4: Force-Revoke rejects PII nonce, ignores client txSignature when memoPayload provided, omits nonce in Arweave artifact
  const store = new FtdpStore();
  const userKp = makeEd25519SolanaKeypair();
  const srv = createFtdpServer({ store, apiKey: "audit-op-key", jwtSecret: "audit-jwt-secret" });
  const prepRes = await srv.handleRequest(
    "POST",
    "/v1/consent/force-revoke/prepare",
    { host: "ftdp.local", "content-type": "application/json" },
    JSON.stringify({ unionId: "*", userSolanaPubkey: userKp.pubkeyBase58 }),
    "198.51.100.12"
  );
  const prep = JSON.parse(prepRes.body);
  const piiNonce = "alice@example.com";
  const piiMsg = `ftdp:revoke:v1|u=*|w=${userKp.pubkeyBase58}|ch=${prep.memoTemplate.ch}|ts=${prep.memoTemplate.ts}|n=${piiNonce}`;
  const piiSig = base58Encode(crypto.sign(null, Buffer.from(piiMsg, "utf8"), userKp.privateKey));
  const badNonceRes = await srv.handleRequest(
    "POST",
    "/v1/consent/force-revoke/ingest",
    { host: "ftdp.local", "content-type": "application/json" },
    JSON.stringify({ memoPayload: { ...prep.memoTemplate, n: piiNonce, s: piiSig } }),
    "198.51.100.12"
  );
  assert.equal(badNonceRes.status, 400);
  assert.equal(JSON.parse(badNonceRes.body).code, "invalid_nonce");

  const validSig = base58Encode(crypto.sign(null, Buffer.from(prep.signingMessage, "utf8"), userKp.privateKey));
  const poisonTxRes = await srv.handleRequest(
    "POST",
    "/v1/consent/force-revoke/ingest",
    { host: "ftdp.local", "content-type": "application/json" },
    JSON.stringify({ memoPayload: { ...prep.memoTemplate, s: validSig }, txSignature: "FakeClientTxSig" }),
    "198.51.100.12"
  );
  assert.equal(poisonTxRes.status, 201);
  assert.equal(JSON.parse(poisonTxRes.body).revocation.txSignature, undefined);

  const revArtifact = buildPublicRevocationRootArtifact(store, "0x" + "aa".repeat(32), Math.floor(Date.now() / 1000))!;
  assert.equal(revArtifact.schema, "ftdp-consent-revocation-root.v1");
  const serializedRev = JSON.stringify(revArtifact);
  assert.ok(!serializedRev.includes('"nonce"'), "Public Arweave revocation snapshot must omit raw nonce");
  assert.ok(Buffer.byteLength(serializedRev, "utf8") <= 90_000);

  // H-1: live revocation mutation advances computeLiveUnionJournal & triggers re-proving
  const { proveAllUnionsEpochGroth16 } = await import("../agentic/groth16Prover");
  const p1 = proveAllUnionsEpochGroth16({ store, nowSec: Math.floor(Date.now() / 1000) });
  assert.ok(p1.provedCount >= 1);
  const p2 = proveAllUnionsEpochGroth16({ store, nowSec: Math.floor(Date.now() / 1000) });
  assert.equal(p2.provedCount, 0);
  // Adding a second revocation MUST invalidate the cached proof and trigger re-proving
  const prep2 = JSON.parse(
    (
      await srv.handleRequest(
        "POST",
        "/v1/consent/force-revoke/prepare",
        { host: "ftdp.local", "content-type": "application/json" },
        JSON.stringify({ unionId: "du_ai_training_verified", userSolanaPubkey: userKp.pubkeyBase58 }),
        "198.51.100.13"
      )
    ).body
  );
  const sig2 = base58Encode(crypto.sign(null, Buffer.from(prep2.signingMessage, "utf8"), userKp.privateKey));
  await srv.handleRequest(
    "POST",
    "/v1/consent/force-revoke/ingest",
    { host: "ftdp.local", "content-type": "application/json" },
    JSON.stringify({ memoPayload: { ...prep2.memoTemplate, s: sig2 } }),
    "198.51.100.13"
  );
  const p3 = proveAllUnionsEpochGroth16({ store, nowSec: Math.floor(Date.now() / 1000) });
  assert.ok(p3.provedCount >= 1, "H-1: revocation change must trigger fresh Groth16 epoch proof");

  // H-12: FTDP_FEDERATED_MODE=replica rejects mutations with 403; localhost Origin fails in NODE_ENV=production
  const savedFed = process.env.FTDP_FEDERATED_MODE;
  const savedEnv = process.env.NODE_ENV;
  try {
    process.env.FTDP_FEDERATED_MODE = "replica";
    const repRes = await srv.handleRequest(
      "POST",
      "/v1/consent/force-revoke/prepare",
      { host: "ftdp.local", "content-type": "application/json" },
      JSON.stringify({ userSolanaPubkey: userKp.pubkeyBase58 }),
      "198.51.100.14"
    );
    assert.equal(repRes.status, 403);
    assert.equal(JSON.parse(repRes.body).error, "replica_read_only");

    delete process.env.FTDP_FEDERATED_MODE;
    process.env.NODE_ENV = "production";
    const { isOriginAllowedForDeployment } = await import("../domains");
    assert.equal(
      isOriginAllowedForDeployment("http://localhost:5173", [
        {
          domain: "example.com",
          deploymentId: "0x1",
          txtHost: "_ftdp-verify.example.com",
          txtValue: "ftdp-verify=abc",
          verified: true,
          createdAt: 1,
        },
      ]),
      false
    );
  } finally {
    if (savedFed === undefined) delete process.env.FTDP_FEDERATED_MODE;
    else process.env.FTDP_FEDERATED_MODE = savedFed;
    if (savedEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = savedEnv;
  }

  // Canonical v2 root delimiter collision resistance (matches Rust core/src/lib.rs byte-for-byte)
  const rA = computeCanonicalRevocationSetRoot(["a|b", "c"]);
  const rB = computeCanonicalRevocationSetRoot(["a", "b|c"]);
  assert.notEqual(rA, rB);
  const sRoot = computeCanonicalShareWeightsRoot([
    ["pub:a", 100],
    ["pub:b", 200],
  ]);
  assert.match(sRoot, /^0x[0-9a-f]{64}$/);
});
