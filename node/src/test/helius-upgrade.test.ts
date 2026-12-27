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
  prepareForceRevokePayload,
} from "../agentic/forceRevoke";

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
