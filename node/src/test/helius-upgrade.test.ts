import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { createFtdpServer } from "../server";
import { FtdpStore } from "../store";
import { ensureAgenticState } from "../agentic/agenticStore";
import { PiiEnvelopeCrypto } from "../piiCrypto";
import {
  base58Encode,
  broadcastSolanaModifySharesChunks,
  buildSetComputeUnitLimitInstruction,
  buildSetComputeUnitPriceInstruction,
  computeSolanaEpochMemoCuLimit,
  DEFAULT_SOLANA_MAINNET_RPC,
  fetchHeliusPriorityFeeMicroLamports,
  fetchJsonWithCap,
  publishSolanaEpochAnchor,
  redactRpcUrl,
  redactUrlsInText,
  resolveSolanaRpcUrl,
  SOLANA_COMPUTE_BUDGET_PROGRAM_ID,
  SOLANA_LEGACY_TX_MAX_BYTES,
} from "../agentic/solanaAnchor";
import {
  extractHeliusWebhookSignatures,
  ingestForceRevoke,
  prepareForceRevokePayload,
  scanSolanaForceRevokeInbox,
} from "../agentic/forceRevoke";
import {
  generateEd25519CapabilityKeyPair,
  issueCapabilityToken,
  parseCapabilityToken,
  verifyCapabilityChain,
} from "@ftdp/sdk";
import { lookupSolanaAccessGrant } from "../agentic/accessControl";
import { buildZeroPiiCohortPayload, handleX402UnionQuery } from "../agentic/x402";

function makeEd25519SolanaKeypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const spki = publicKey.export({ type: "spki", format: "der" }) as Buffer;
  const pkcs8 = privateKey.export({ type: "pkcs8", format: "der" }) as Buffer;
  const pubBytes = spki.subarray(spki.length - 32);
  const seedBytes = pkcs8.subarray(pkcs8.length - 32);
  const secret64 = Buffer.concat([seedBytes, pubBytes]);
  return {
    privateKey,
    pubBytes,
    pubkeyBase58: base58Encode(pubBytes),
    secretBase58: base58Encode(secret64),
  };
}

function makeSplitterInfoAccountBase64(programIdBase58: string, ownerPubBytes: Buffer): { dataBase64: string; owner: string } {
  const disc = crypto.createHash("sha256").update("account:SplitterInfo", "utf8").digest().subarray(0, 8);
  const buf = Buffer.alloc(48);
  disc.copy(buf, 0);
  ownerPubBytes.copy(buf, 8);
  return { dataBase64: buf.toString("base64"), owner: programIdBase58 };
}

test("RPC URL resolution precedence & query-string redaction", async () => {
  assert.equal(resolveSolanaRpcUrl({}), DEFAULT_SOLANA_MAINNET_RPC);
  assert.equal(
    resolveSolanaRpcUrl({ SOLANA_RPC_URL: "https://mainnet.helius-rpc.com/?api-key=abc123" }),
    "https://mainnet.helius-rpc.com/?api-key=abc123"
  );
  assert.equal(
    resolveSolanaRpcUrl({
      FTDP_SOLANA_RPC_URL: "https://custom.rpc/?api-key=preferred",
      SOLANA_RPC_URL: "https://fallback.rpc/?api-key=secondary",
    }),
    "https://custom.rpc/?api-key=preferred"
  );

  assert.equal(
    redactRpcUrl("https://mainnet.helius-rpc.com/?api-key=SUPER_SECRET_KEY#frag"),
    "https://mainnet.helius-rpc.com/"
  );
  assert.equal(
    redactUrlsInText("RPC failed at https://mainnet.helius-rpc.com/v0?api-key=SECRET999 timeout"),
    "RPC failed at https://mainnet.helius-rpc.com/v0 timeout"
  );

  await assert.rejects(
    () =>
      fetchJsonWithCap(
        (async () => {
          throw new Error("connect ECONNREFUSED https://mainnet.helius-rpc.com/?api-key=LEAK_ME");
        }) as typeof fetch,
        "https://mainnet.helius-rpc.com/?api-key=LEAK_ME",
        { method: "POST" },
        1024,
        "Helius RPC"
      ),
    (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      assert.ok(!msg.includes("LEAK_ME"), `Expected secret stripped, got: ${msg}`);
      assert.ok(msg.includes("https://mainnet.helius-rpc.com/"));
      return true;
    }
  );
});

test("ComputeBudget builders, Helius priority fee fallback, epoch anchor & chunked modify_shares <= 1232B", async () => {
  const limitIx = buildSetComputeUnitLimitInstruction(120_000);
  assert.equal(limitIx.programId, SOLANA_COMPUTE_BUDGET_PROGRAM_ID);
  assert.equal(limitIx.data.length, 5);
  assert.equal(limitIx.data.readUInt8(0), 2);
  assert.equal(limitIx.data.readUInt32LE(1), 120_000);

  const priceIx = buildSetComputeUnitPriceInstruction(42_500);
  assert.equal(priceIx.programId, SOLANA_COMPUTE_BUDGET_PROGRAM_ID);
  assert.equal(priceIx.data.length, 9);
  assert.equal(priceIx.data.readUInt8(0), 3);
  assert.equal(priceIx.data.readBigUInt64LE(1), 42_500n);

  // Helius estimate capped safely
  const capped = await fetchHeliusPriorityFeeMicroLamports({
    rpcUrl: "https://mainnet.helius-rpc.com/?api-key=mock",
    accountKeys: [SOLANA_COMPUTE_BUDGET_PROGRAM_ID],
    maxMicroLamports: 250_000,
    fetchImpl: (async () =>
      new Response(JSON.stringify({ result: { priorityFeeEstimate: 999_999.4 } }), { status: 200 })) as typeof fetch,
  });
  assert.equal(capped, 250_000);

  // Non-Helius RPC returning method-not-found falls back gracefully to 0
  const fallback = await fetchHeliusPriorityFeeMicroLamports({
    rpcUrl: "https://api.mainnet-beta.solana.com",
    accountKeys: [SOLANA_COMPUTE_BUDGET_PROGRAM_ID],
    fetchImpl: (async () =>
      new Response(JSON.stringify({ error: { code: -32601, message: "Method not found" } }), { status: 200 })) as typeof fetch,
  });
  assert.equal(fallback, 0);

  // publishSolanaEpochAnchor (local keypair) prepends ComputeBudget instructions when fee > 0
  const kp = makeEd25519SolanaKeypair();
  const prevRpc = process.env.FTDP_SOLANA_RPC_URL;
  const prevSolRpc = process.env.SOLANA_RPC_URL;
  const prevKey = process.env.FTDP_SOLANA_ANCHOR_SECRET_KEY;
  const prevAuto = process.env.FTDP_SOLANA_AUTO_ANCHOR;
  const prevDa = process.env.FTDP_ARWEAVE_DA_ENABLED;
  const prevPrivyId = process.env.PRIVY_APP_ID;
  const prevPrivySecret = process.env.PRIVY_APP_SECRET;
  const prevPrivyWallet = process.env.FTDP_PRIVY_ANCHOR_WALLET_ID;
  delete process.env.FTDP_SOLANA_RPC_URL;
  process.env.SOLANA_RPC_URL = "https://mainnet.helius-rpc.com/?api-key=mock";
  process.env.FTDP_SOLANA_ANCHOR_SECRET_KEY = kp.secretBase58;
  process.env.FTDP_SOLANA_AUTO_ANCHOR = "true";
  process.env.FTDP_ARWEAVE_DA_ENABLED = "false";
  delete process.env.PRIVY_APP_ID;
  delete process.env.PRIVY_APP_SECRET;
  delete process.env.FTDP_PRIVY_ANCHOR_WALLET_ID;

  try {
    const fakeBlockhash = base58Encode(crypto.randomBytes(32));
    const fakeTxSig = base58Encode(crypto.randomBytes(64));
    const store = new FtdpStore();
    ensureAgenticState(store);

    let sentAnchorWire: Buffer | null = null;
    let feeRpcCalled = false;
    const anchorRes = await publishSolanaEpochAnchor({
      store,
      networkDigest: `0x${"11".repeat(32)}`,
      pinnedImageId: `0x${"22".repeat(32)}`,
      groth16VkDigest: `0x${"33".repeat(32)}`,
      unionCount: 4,
      nowSec: Math.floor(Date.now() / 1000),
      force: true,
      fetchImpl: (async (_url: string | URL, init?: RequestInit) => {
        const req = JSON.parse(String(init?.body || "{}")) as { method?: string; params?: unknown[] };
        if (req.method === "getBalance") {
          return new Response(JSON.stringify({ result: { value: 50_000_000 } }), { status: 200 });
        }
        if (req.method === "getLatestBlockhash") {
          return new Response(JSON.stringify({ result: { context: { slot: 123 }, value: { blockhash: fakeBlockhash } } }), { status: 200 });
        }
        if (req.method === "getPriorityFeeEstimate") {
          feeRpcCalled = true;
          return new Response(JSON.stringify({ result: { priorityFeeEstimate: 12_345 } }), { status: 200 });
        }
        if (req.method === "sendTransaction") {
          sentAnchorWire = Buffer.from(String((req.params || [])[0]), "base64");
          return new Response(JSON.stringify({ result: fakeTxSig }), { status: 200 });
        }
        if (req.method === "getSignatureStatuses") {
          return new Response(JSON.stringify({ result: { value: [{ err: null, confirmationStatus: "confirmed" }] } }), { status: 200 });
        }
        return new Response(JSON.stringify({ error: { message: "unexpected" } }), { status: 400 });
      }) as typeof fetch,
    });
    assert.equal(anchorRes.ok, true);
    assert.equal(feeRpcCalled, true);
    assert.ok(sentAnchorWire !== null);
    const anchorWire = sentAnchorWire as Buffer;
    assert.ok(anchorWire.byteLength <= SOLANA_LEGACY_TX_MAX_BYTES);
    // ComputeBudget program pubkey bytes must be embedded inside the serialized message
    const cbKeyBytes = Buffer.from("0306466fe5211732ffecadba72c39be7bc8ce5bbc5f7126b2c439b3a40000000", "hex");
    assert.ok(anchorWire.includes(cbKeyBytes), "Expected ComputeBudget program key in anchored memo tx");
    // Ensure epoch memo CU limit gives plenty of headroom above mainnet 352-byte SPL Memo consumption (138,633 CU)
    const memoCu = computeSolanaEpochMemoCuLimit("x".repeat(352));
    assert.ok(memoCu >= 200_000 && memoCu <= 400_000, `Expected epoch memo CU limit in [200k,400k], got ${memoCu}`);
    const expectedLimitBytes = buildSetComputeUnitLimitInstruction(200_000).data;
    assert.ok(
      anchorWire.includes(expectedLimitBytes),
      "Expected epoch anchor tx to set safe >=200k compute unit limit for SPL Memo"
    );

    // broadcastSolanaModifySharesChunks keeps every chunk <= 1,232 B with priority fees even when oversized maxInstructionsPerTx requested
    const programId = makeEd25519SolanaKeypair().pubkeyBase58;
    const splitterPda = makeEd25519SolanaKeypair().pubkeyBase58;
    const ownerAcct = makeSplitterInfoAccountBase64(programId, kp.pubBytes);
    const sentChunkSizes: number[] = [];
    const union = {
      id: "du_helius_test",
      name: "Helius Scale Union",
      solana: {
        cluster: "mainnet-beta" as const,
        variant: "admin" as const,
        programId,
        splitterPda,
      },
    } as any;
    const updates = Array.from({ length: 12 }, (_, idx) => ({
      shareholder: makeEd25519SolanaKeypair().pubkeyBase58,
      shares: String(100 + idx),
    }));
    const syncRes = await broadcastSolanaModifySharesChunks({
      store,
      union,
      solanaUpdates: updates,
      maxInstructionsPerTx: 4,
      env: {
        FTDP_SOLANA_AUTO_MODIFY_SHARES: "true",
        SOLANA_RPC_URL: "https://mainnet.helius-rpc.com/?api-key=mock",
        FTDP_SOLANA_OWNER_SECRET_KEY: kp.secretBase58,
        FTDP_SOLANA_CLUSTER: "mainnet-beta",
      },
      fetchImpl: (async (_url: string | URL, init?: RequestInit) => {
        const req = JSON.parse(String(init?.body || "{}")) as { method?: string; params?: unknown[] };
        if (req.method === "getAccountInfo") {
          return new Response(
            JSON.stringify({ result: { value: { owner: ownerAcct.owner, data: [ownerAcct.dataBase64, "base64"] } } }),
            { status: 200 }
          );
        }
        if (req.method === "getPriorityFeeEstimate") {
          return new Response(JSON.stringify({ result: { priorityFeeEstimate: 25_000 } }), { status: 200 });
        }
        if (req.method === "getLatestBlockhash") {
          return new Response(JSON.stringify({ result: { value: { blockhash: fakeBlockhash } } }), { status: 200 });
        }
        if (req.method === "sendTransaction") {
          const wire = Buffer.from(String((req.params || [])[0]), "base64");
          sentChunkSizes.push(wire.byteLength);
          assert.ok(wire.byteLength <= SOLANA_LEGACY_TX_MAX_BYTES);
          assert.ok(wire.includes(cbKeyBytes));
          return new Response(JSON.stringify({ result: base58Encode(crypto.randomBytes(64)) }), { status: 200 });
        }
        if (req.method === "getSignatureStatuses") {
          return new Response(JSON.stringify({ result: { value: [{ err: null, confirmationStatus: "confirmed" }] } }), { status: 200 });
        }
        return new Response(JSON.stringify({ error: { message: "unexpected" } }), { status: 400 });
      }) as typeof fetch,
    });
    assert.equal(syncRes.status, "broadcasted");
    assert.equal(syncRes.chunkCount, 3);
    assert.equal(sentChunkSizes.length, 3);
  } finally {
    if (prevRpc === undefined) delete process.env.FTDP_SOLANA_RPC_URL;
    else process.env.FTDP_SOLANA_RPC_URL = prevRpc;
    if (prevSolRpc === undefined) delete process.env.SOLANA_RPC_URL;
    else process.env.SOLANA_RPC_URL = prevSolRpc;
    if (prevKey === undefined) delete process.env.FTDP_SOLANA_ANCHOR_SECRET_KEY;
    else process.env.FTDP_SOLANA_ANCHOR_SECRET_KEY = prevKey;
    if (prevAuto === undefined) delete process.env.FTDP_SOLANA_AUTO_ANCHOR;
    else process.env.FTDP_SOLANA_AUTO_ANCHOR = prevAuto;
    if (prevDa === undefined) delete process.env.FTDP_ARWEAVE_DA_ENABLED;
    else process.env.FTDP_ARWEAVE_DA_ENABLED = prevDa;
    if (prevPrivyId === undefined) delete process.env.PRIVY_APP_ID;
    else process.env.PRIVY_APP_ID = prevPrivyId;
    if (prevPrivySecret === undefined) delete process.env.PRIVY_APP_SECRET;
    else process.env.PRIVY_APP_SECRET = prevPrivySecret;
    if (prevPrivyWallet === undefined) delete process.env.FTDP_PRIVY_ANCHOR_WALLET_ID;
    else process.env.FTDP_PRIVY_ANCHOR_WALLET_ID = prevPrivyWallet;
  }
});

test("Helius instant L1 force-revoke webhook fails closed, validates Bearer secret, and ingests idempotently", async () => {
  const prevSecret = process.env.HELIUS_WEBHOOK_SECRET;
  const prevRpc = process.env.FTDP_SOLANA_RPC_URL;
  delete process.env.HELIUS_WEBHOOK_SECRET;
  process.env.FTDP_SOLANA_RPC_URL = "https://mainnet.helius-rpc.com/?api-key=mock";

  try {
    const store = new FtdpStore();
    ensureAgenticState(store);
    const nowSec = Math.floor(Date.now() / 1000);
    const userKp = makeEd25519SolanaKeypair();
    const prep = prepareForceRevokePayload({
      unionId: "ftdp-panorama-behavioral-ad-union",
      userSolanaPubkey: userKp.pubkeyBase58,
      nowSec,
    });
    assert.equal(prep.ok, true);
    const sigBase58 = base58Encode(crypto.sign(null, Buffer.from(prep.signingMessage, "utf8"), userKp.privateKey));
    const memoPayload = {
      ...prep.memoTemplate,
      s: sigBase58,
    };
    const validTxSig = base58Encode(crypto.randomBytes(64));
    const failedTxSig = base58Encode(crypto.randomBytes(64));
    const rawShapeSig = base58Encode(crypto.randomBytes(64));

    assert.deepEqual(
      extractHeliusWebhookSignatures([
        { signature: validTxSig, transactionError: null },
        { signature: failedTxSig, transactionError: { InstructionError: [0, "Custom"] } },
        { signature: validTxSig, transactionError: null },
        { transaction: { signatures: [rawShapeSig] }, meta: { err: null } },
      ]),
      [validTxSig, rawShapeSig]
    );

    const srv = createFtdpServer({
      store,
      apiKey: "helius-op-key",
      jwtSecret: "helius-jwt-secret-1234567890",
      piiCrypto: new PiiEnvelopeCrypto("helius-pii-key-32-bytes-1234567!"),
      nowSec: () => nowSec,
      outboundFetchOpts: {
        fetchImpl: (async (_url: string | URL, init?: RequestInit) => {
          const req = JSON.parse(String(init?.body || "{}")) as { method?: string; params?: unknown[] };
          if (req.method === "getTransaction" && req.params?.[0] === validTxSig) {
            return new Response(
              JSON.stringify({
                result: {
                  meta: { err: null },
                  transaction: {
                    message: {
                      accountKeys: [{ pubkey: userKp.pubkeyBase58, signer: true }],
                      instructions: [
                        {
                          programId: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
                          parsed: JSON.stringify(memoPayload),
                        },
                      ],
                    },
                  },
                },
              }),
              { status: 200 }
            );
          }
          return new Response(JSON.stringify({ result: null }), { status: 200 });
        }) as typeof fetch,
      },
    });

    const postWh = (headers: Record<string, string>, body: unknown) =>
      srv.handleRequest(
        "POST",
        "/api/webhooks/helius/force-revoke",
        { host: "api.fairtradedata.org", "content-type": "application/json", ...headers },
        JSON.stringify(body),
        "127.0.0.1"
      );

    // 1. Fails closed with 503 when HELIUS_WEBHOOK_SECRET is unset
    const unconf = await postWh({}, [{ signature: validTxSig }]);
    assert.equal(unconf.status, 503);

    // 2. Rejects missing/bad Bearer token with 401
    process.env.HELIUS_WEBHOOK_SECRET = "super-secret-helius-token";
    assert.equal((await postWh({}, [{ signature: validTxSig }])).status, 401);
    assert.equal((await postWh({ authorization: "Bearer wrong-token" }, [{ signature: validTxSig }])).status, 401);

    // 3. Valid Bearer token ingests force-revoke memo once and deduplicates replay
    const ok1 = await postWh(
      { authorization: "Bearer super-secret-helius-token" },
      [
        { signature: validTxSig, transactionError: null },
        { signature: failedTxSig, transactionError: "failed" },
      ]
    );
    assert.equal(ok1.status, 200);
    const json1 = JSON.parse(ok1.body);
    assert.equal(json1.signatures, 1);
    assert.equal(json1.ingested, 1);
    assert.equal(json1.duplicates, 0);

    const ok2 = await postWh(
      { authorization: "Bearer super-secret-helius-token" },
      [{ signature: validTxSig, transactionError: null }]
    );
    assert.equal(ok2.status, 200);
    const json2 = JSON.parse(ok2.body);
    assert.equal(json2.ingested, 0);
    assert.equal(json2.duplicates, 1);
  } finally {
    if (prevSecret === undefined) delete process.env.HELIUS_WEBHOOK_SECRET;
    else process.env.HELIUS_WEBHOOK_SECRET = prevSecret;
    if (prevRpc === undefined) delete process.env.FTDP_SOLANA_RPC_URL;
    else process.env.FTDP_SOLANA_RPC_URL = prevRpc;
  }
});

test("Audit remediations: cluster RPC defaults, webhook 503 retry, scanner HTTP 200 error/tx_not_found, UCAN topics:[], x402 P0-3 & pre-burn 429, URL redaction", async () => {
  // 1. Cluster-aware default RPC & NaN guard & path API-key redaction
  assert.equal(resolveSolanaRpcUrl({ FTDP_SOLANA_CLUSTER: "devnet" }), "https://api.devnet.solana.com");
  assert.equal(resolveSolanaRpcUrl({ FTDP_SOLANA_CLUSTER: "testnet" }), "https://api.testnet.solana.com");
  assert.throws(() => resolveSolanaRpcUrl({ FTDP_SOLANA_CLUSTER: "bogus" }));
  assert.throws(() => buildSetComputeUnitLimitInstruction(Number.NaN));
  assert.equal(
    redactRpcUrl("https://mainnet.helius-rpc.com/api-key/SECRET_PATH_TOKEN/rpc?api-key=QUERY_SECRET"),
    "https://mainnet.helius-rpc.com/api-key/[REDACTED]/rpc"
  );

  // 2. extractHeliusWebhookSignatures takes only signatures[0]
  const sigA = base58Encode(crypto.randomBytes(64));
  const sigB = base58Encode(crypto.randomBytes(64));
  assert.deepEqual(extractHeliusWebhookSignatures([{ signatures: [sigA, sigB] }]), [sigA]);

  // 3. UCAN topics: [] rejected in parseCapabilityToken & verifyCapabilityChain
  const rootKp = generateEd25519CapabilityKeyPair();
  const childKp = generateEd25519CapabilityKeyPair();
  const nowSec = Math.floor(Date.now() / 1000);
  const validRoot = issueCapabilityToken(
    {
      aud: childKp.publicKeyBase58,
      res: "union:du_topnews_crypto_pulse",
      act: ["query", "delegate"],
      topics: ["ai"],
      iat: nowSec,
      exp: nowSec + 3600,
    },
    rootKp.secretKeyHex
  );
  const forgedEmptyTopicsPayload = {
    v: 1,
    id: "cap_empty_topics",
    iss: childKp.publicKeyBase58,
    aud: childKp.publicKeyBase58,
    res: "union:du_topnews_crypto_pulse",
    act: ["query"],
    topics: [] as string[],
    iat: nowSec,
    exp: nowSec + 1800,
    revHash: `0x${crypto.createHash("sha256").update(`ftdp:cap-revoke:cap_empty_topics:${childKp.publicKeyBase58}`).digest("hex")}`,
    prf: validRoot.token,
  };
  const pkcs8Prefix = Buffer.from("302e020100300506032b657004220420", "hex");
  const childPriv = crypto.createPrivateKey({
    key: Buffer.concat([pkcs8Prefix, Buffer.from(childKp.secretKeyHex, "hex")]),
    format: "der",
    type: "pkcs8",
  });
  const encodedForged = `ftdp_cap_v1.${Buffer.from(JSON.stringify(forgedEmptyTopicsPayload), "utf8").toString("base64url")}`;
  const forgedSig = crypto.sign(null, Buffer.from(encodedForged, "utf8"), childPriv).toString("base64url");
  const forgedToken = `${encodedForged}.${forgedSig}`;
  assert.equal(parseCapabilityToken(forgedToken), null);
  assert.equal(
    verifyCapabilityChain(forgedToken, { trustedRootIssuers: [rootKp.publicKeyBase58], nowSec }).valid,
    false
  );

  // 4. Force-revoke: cluster field, Feb 30 rollover rejection, HTTP 200 JSON-RPC error + transient tx_not_found preserve cursor, API->L1 upgrade
  const store = new FtdpStore();
  ensureAgenticState(store);
  const userKp = makeEd25519SolanaKeypair();
  const prep = prepareForceRevokePayload({
    unionId: "*",
    userSolanaPubkey: userKp.pubkeyBase58,
    nowSec,
  });
  assert.equal(prep.ok, true);
  assert.equal(typeof prep.memoTemplate.c, "string");
  assert.ok(prep.signingMessage.includes(`|c=${prep.memoTemplate.c}`));

  const badDate = "2026-02-30T00:00:00Z";
  const badDateMsg = `ftdp:revoke:v1|u=*|w=${userKp.pubkeyBase58}|ch=${prep.memoTemplate.ch}|ts=${badDate}|n=${prep.memoTemplate.n}|c=${prep.memoTemplate.c}`;
  const badDateRes = await ingestForceRevoke({
    store,
    nowSec,
    memoPayload: {
      ...prep.memoTemplate,
      ts: badDate,
      s: base58Encode(crypto.sign(null, Buffer.from(badDateMsg, "utf8"), userKp.privateKey)),
    },
  });
  assert.equal(badDateRes.ok, false);
  assert.equal(badDateRes.code, "invalid_timestamp");

  // Pre-ingest via API then upgrade source to solana_l1_scanner when seen on-chain
  const apiMemo = {
    ...prep.memoTemplate,
    s: base58Encode(crypto.sign(null, Buffer.from(prep.signingMessage, "utf8"), userKp.privateKey)),
  };
  const apiIng = await ingestForceRevoke({ store, nowSec, memoPayload: apiMemo });
  assert.equal(apiIng.ok, true);
  assert.equal(apiIng.revocation.source, "api");
  const l1TxSig = base58Encode(crypto.randomBytes(64));
  const l1Ing = await ingestForceRevoke({
    store,
    nowSec,
    txSignature: l1TxSig,
    source: "solana_l1_scanner",
    fetchImpl: (async () =>
      new Response(
        JSON.stringify({
          result: {
            meta: { err: null },
            transaction: {
              message: {
                instructions: [
                  {
                    programId: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
                    parsed: JSON.stringify(apiMemo),
                  },
                ],
              },
            },
          },
        }),
        { status: 200 }
      )) as typeof fetch,
  });
  assert.equal(l1Ing.ok, true);
  assert.equal(l1Ing.revocation.source, "solana_l1_scanner");
  assert.equal(l1Ing.revocation.txSignature, l1TxSig);

  // Scanner must NOT advance cursor on HTTP 200 { error } or transient tx_not_found
  const scanStore = new FtdpStore();
  ensureAgenticState(scanStore);
  const inboxAddr = makeEd25519SolanaKeypair().pubkeyBase58;
  const page0Sig = base58Encode(crypto.randomBytes(64));
  await scanSolanaForceRevokeInbox({
    store: scanStore,
    inboxAddress: inboxAddr,
    rpcUrl: "https://mainnet.helius-rpc.com/?api-key=mock",
    limit: 1,
    nowSec,
    fetchImpl: (async (_u: string | URL, init?: RequestInit) => {
      const req = JSON.parse(String(init?.body || "{}")) as { method?: string; params?: any[] };
      if (req.method === "getSignaturesForAddress") {
        if (req.params?.[1]?.before) {
          return new Response(JSON.stringify({ error: { code: -32005, message: "rate limited" } }), { status: 200 });
        }
        return new Response(JSON.stringify({ result: [{ signature: page0Sig, err: null }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ result: null }), { status: 200 });
    }) as typeof fetch,
  });
  assert.equal(ensureAgenticState(scanStore).forceRevokeInboxCursor, undefined);

  // 5. Helius webhook returns 503 on HTTP 200 JSON-RPC error & accepts case-insensitive bearer
  const prevSecret = process.env.HELIUS_WEBHOOK_SECRET;
  const prevRpc = process.env.FTDP_SOLANA_RPC_URL;
  process.env.HELIUS_WEBHOOK_SECRET = "webhook-retry-test-secret";
  process.env.FTDP_SOLANA_RPC_URL = "https://mainnet.helius-rpc.com/?api-key=SECRET_WH";
  try {
    const whStore = new FtdpStore();
    ensureAgenticState(whStore);
    const whSrv = createFtdpServer({
      store: whStore,
      apiKey: "wh-op-key",
      jwtSecret: "wh-jwt-secret-1234567890",
      piiCrypto: new PiiEnvelopeCrypto("wh-pii-key-32-bytes-12345678901!"),
      nowSec: () => nowSec,
      outboundFetchOpts: {
        fetchImpl: (async () =>
          new Response(JSON.stringify({ error: { code: -32000, message: "RPC down" } }), { status: 200 })) as typeof fetch,
      },
    });
    const whRes = await whSrv.handleRequest(
      "POST",
      "/api/webhooks/helius/force-revoke",
      {
        host: "api.fairtradedata.org",
        "content-type": "application/json",
        authorization: "bearer webhook-retry-test-secret",
      },
      JSON.stringify([{ signature: base58Encode(crypto.randomBytes(64)) }]),
      "127.0.0.1"
    );
    assert.equal(whRes.status, 503);
    assert.equal(JSON.parse(whRes.body).retryable, true);

    // 6. lookupSolanaAccessGrant redacts RPC ?api-key=
    const grantRes = await lookupSolanaAccessGrant({
      store: whStore,
      unionId: "du_topnews_crypto_pulse",
      buyerPubkey: userKp.pubkeyBase58,
      verifyOnChain: true,
      nowSec,
      fetchImpl: (async () => {
        throw new Error("failed https://mainnet.helius-rpc.com/?api-key=SECRET_WH");
      }) as typeof fetch,
    });
    assert.equal(grantRes.ok, true);
    const grantErr = String((grantRes.data.onChain as any)?.error || "");
    assert.ok(!grantErr.includes("SECRET_WH"), `Expected redacted secret, got: ${grantErr}`);
  } finally {
    if (prevSecret === undefined) delete process.env.HELIUS_WEBHOOK_SECRET;
    else process.env.HELIUS_WEBHOOK_SECRET = prevSecret;
    if (prevRpc === undefined) delete process.env.FTDP_SOLANA_RPC_URL;
    else process.env.FTDP_SOLANA_RPC_URL = prevRpc;
  }

  // 7. x402 P0-3: resolvedRegion keying & free sample budget isolation + reject ?paymentProof= + no tx burn on 429
  const xStore = new FtdpStore();
  const xAg = ensureAgenticState(xStore);
  const xUnion = "du_topnews_crypto_pulse";
  const epochId = Math.floor(nowSec / 3600);
  const baselineGlobal = buildZeroPiiCohortPayload(xStore, xUnion, undefined, {
    nowSec,
    antiReconstructionStrict: true,
  });
  const usStates = [
    "US-AL", "US-AK", "US-AZ", "US-AR", "US-CA",
    "US-CO", "US-CT", "US-DE", "US-FL", "US-GA",
    "US-HI", "US-ID", "US-IL", "US-IN", "US-IA",
    "US-KS", "US-KY", "US-LA", "US-ME", "US-MD",
  ];
  for (const fakeReg of usStates) {
    const snap = buildZeroPiiCohortPayload(xStore, xUnion, undefined, {
      nowSec,
      antiReconstructionStrict: true,
      regionFilter: fakeReg,
      consumeEpochBudget: false,
    });
    assert.equal(snap.regionFilter?.resolvedRegion, "GLOBAL");
    assert.deepEqual(snap.topCategories, baselineGlobal.topCategories);
  }
  assert.equal(xAg.unionEpochTopicBudgets?.[`${xUnion}:${epochId}`]?.topics.length, 1);

  const qpRes = await handleX402UnionQuery({
    store: xStore,
    unionId: xUnion,
    headers: {},
    queryProof: "{\"nonce\":\"n\",\"txSignature\":\"s\"}",
    agentKey: null,
    actorId: "buyer-qp",
    nowSec,
    signingSecret: "x402-test-secret",
    antiReconstructionStrict: true,
  });
  assert.equal(qpRes.status, 400);
  assert.equal(qpRes.body.error, "payment_proof_in_query_forbidden");

  // Pre-invoice 429 & unburned txSignature when budget is exhausted
  const xBuyer = "buyer-burn-check";
  const xChallengeRes = await handleX402UnionQuery({
    store: xStore,
    unionId: xUnion,
    headers: {},
    agentKey: null,
    actorId: xBuyer,
    nowSec,
    signingSecret: "x402-test-secret",
    antiReconstructionStrict: true,
  });
  assert.equal(xChallengeRes.status, 402);
  const chNonce = (xChallengeRes.body.paymentRequirements as { nonce: string }).nonce;
  // Exhaust buyer's 6 distinct epochs directly before submitting proof
  const { checkAndConsumeCrossEpochBudget } = await import("../agentic/x402");
  for (let h = 1; h <= 6; h++) {
    checkAndConsumeCrossEpochBudget(xStore, {
      unionId: xUnion,
      buyerKey: xBuyer,
      nowSec: nowSec - h * 3600,
      strict: true,
    });
  }
  const preInv429 = await handleX402UnionQuery({
    store: xStore,
    unionId: xUnion,
    headers: {},
    agentKey: null,
    actorId: xBuyer,
    nowSec,
    signingSecret: "x402-test-secret",
    antiReconstructionStrict: true,
  });
  assert.equal(preInv429.status, 429);

  const txSigUnburned = base58Encode(crypto.randomBytes(64));
  const pay429 = await handleX402UnionQuery({
    store: xStore,
    unionId: xUnion,
    headers: { "x-payment": JSON.stringify({ nonce: chNonce, txSignature: txSigUnburned }) },
    agentKey: null,
    actorId: xBuyer,
    nowSec,
    signingSecret: "x402-test-secret",
    antiReconstructionStrict: true,
    paymentVerifier: async () => ({ verified: true }),
  });
  assert.equal(pay429.status, 429);
  assert.equal(xAg.x402Challenges[chNonce].consumedAtMs, undefined);
  assert.equal(Object.hasOwn(xAg.x402ConsumedTxs, txSigUnburned), false);
});

test("Audit fixes: RPC path/userinfo redaction, SSRF literal guard, cluster PDA fail-closed & x402 challenge cap", async () => {
  const { assertSafeExternalUrl } = await import("../agentic/solanaAnchor");
  const { resolvePrimaryTreasuryRecipient } = await import("../agentic/agenticStore");

  // Alchemy/Infura/QuickNode path secret & unparseable userinfo redaction
  assert.equal(
    redactRpcUrl("https://solana-mainnet.g.alchemy.com/v2/SUPER_SECRET_ALCHEMY_KEY"),
    "https://solana-mainnet.g.alchemy.com/v2/[REDACTED]"
  );
  assert.equal(
    redactRpcUrl("https://mainnet.infura.io/v3/INFURA_SECRET_123456"),
    "https://mainnet.infura.io/v3/[REDACTED]"
  );
  assert.equal(
    redactRpcUrl("https://my-ep.solana-mainnet.quiknode.pro/abcdef1234567890abcdef/"),
    "https://my-ep.solana-mainnet.quiknode.pro/[REDACTED]/"
  );
  assert.ok(!redactRpcUrl("not a url https://user:secretpass@bad host/key").includes("secretpass"));

  // solanaAnchor.assertSafeExternalUrl rejects creds, private IPs, and non-443 ports
  assert.throws(() => assertSafeExternalUrl("https://user:pass@example.com/rpc", "RPC"), /credentials/i);
  assert.throws(() => assertSafeExternalUrl("https://169.254.169.254/latest", "RPC"), /private|reserved/i);
  assert.throws(() => assertSafeExternalUrl("https://example.com:8443/rpc", "RPC"), /port/i);

  // Cluster normalization & prod fail-closed when PDA missing
  const prevCluster = process.env.FTDP_SOLANA_CLUSTER;
  const prevPda = process.env.FTDP_SOLANA_ADMIN_SPLITTER_PDA;
  const prevEnv = process.env.NODE_ENV;
  try {
    const emptyStore = new FtdpStore();
    delete process.env.FTDP_SOLANA_ADMIN_SPLITTER_PDA;
    process.env.FTDP_SOLANA_CLUSTER = "mainnet";
    assert.throws(() => resolvePrimaryTreasuryRecipient(emptyStore, "du_topnews_crypto_pulse"), /FTDP_SOLANA_ADMIN_SPLITTER_PDA/);
    delete process.env.FTDP_SOLANA_CLUSTER;
    process.env.NODE_ENV = "production";
    assert.throws(() => resolvePrimaryTreasuryRecipient(emptyStore, "du_topnews_crypto_pulse"), /FTDP_SOLANA_ADMIN_SPLITTER_PDA/);
  } finally {
    if (prevCluster === undefined) delete process.env.FTDP_SOLANA_CLUSTER;
    else process.env.FTDP_SOLANA_CLUSTER = prevCluster;
    if (prevPda === undefined) delete process.env.FTDP_SOLANA_ADMIN_SPLITTER_PDA;
    else process.env.FTDP_SOLANA_ADMIN_SPLITTER_PDA = prevPda;
    if (prevEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevEnv;
  }

  // x402 challenge cap returns 429 instead of evicting live unexpired challenges
  const capStore = new FtdpStore();
  const capAg = ensureAgenticState(capStore);
  const nowSec = Math.floor(Date.now() / 1000);
  const nowMs = nowSec * 1000;
  for (let i = 0; i < 2000; i++) {
    capAg.x402Challenges[`live_${i}`] = {
      nonce: `live_${i}`,
      unionId: "du_topnews_crypto_pulse",
      recipient: "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui",
      mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      amountUsdc: 0.25,
      amountBaseUnits: "250000",
      memo: `ftdp:x402:live_${i}`,
      expiresAtMs: nowMs + 600_000,
      createdAtMs: nowMs,
      buyerActorId: "buyer-a",
      resourceKind: "x402_query",
      resourceId: "du_topnews_crypto_pulse",
    };
  }
  const capRes = await handleX402UnionQuery({
    store: capStore,
    unionId: "du_topnews_crypto_pulse",
    headers: {},
    agentKey: null,
    actorId: "flooder",
    nowSec,
    signingSecret: "cap-test-secret",
  });
  assert.equal(capRes.status, 429);
  assert.equal(capRes.body.error, "x402_challenge_capacity_reached");
  assert.ok(capAg.x402Challenges.live_0, "Existing live challenge must NOT be evicted");
});
