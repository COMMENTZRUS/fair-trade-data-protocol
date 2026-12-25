import test from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import {
  ARWEAVE_FREE_MAX_BYTES,
  broadcastSolanaRawTransaction,
  buildAns104SigningPayload,
  buildRfc6962MerkleTree,
  buildSignedSolanaMemoTx,
  buildSolscanTxUrl,
  createMerkleReceipt,
  deepHash,
  encodeZigZagVarint,
  fetchJsonFromArweave,
  formatEpochMemo,
  getRfc6962MerkleProof,
  isValidArweaveTxId,
  parseSolanaEd25519Keypair,
  resolveSolanaCaip2,
  rfc6962LeafHash,
  rfc6962LeafHashJson,
  rfc6962NodeHash,
  serializeAns104Tags,
  serializeSignedAns104DataItem,
  signAndBuildAns104DataItem,
  SOLANA_MEMO_MAX_BYTES,
  uploadAns104ToTurbo,
  verifyRfc6962MerkleProof,
  verifyRfc6962RawLeafProof,
  encodeCompactU16,
  base58Decode,
  base58Encode,
} from "../index";

function createTestEd25519Signer() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const spki = publicKey.export({ format: "der", type: "spki" }) as Buffer;
  const ownerPubkeyBytes = Buffer.from(spki.subarray(spki.length - 32));
  const pkcs8 = privateKey.export({ format: "der", type: "pkcs8" }) as Buffer;
  const seed32 = Buffer.from(pkcs8.subarray(pkcs8.length - 32));
  const solSecret64 = Buffer.concat([seed32, ownerPubkeyBytes]);
  return { publicKey, privateKey, ownerPubkeyBytes, solSecret64 };
}

test("ANS-104 encoding, deepHash, Turbo fallback & spoofed txId rejection", async () => {
  assert.deepEqual(encodeZigZagVarint(0), Buffer.from([0x00]));
  assert.deepEqual(encodeZigZagVarint(1), Buffer.from([0x02]));
  assert.deepEqual(encodeZigZagVarint(64), Buffer.from([0x80, 0x01]));

  const tags = [
    { name: "Content-Type", value: "application/json" },
    { name: "Protocol", value: "ftdp-test" },
  ];
  const serializedTags = serializeAns104Tags(tags);
  assert.ok(serializedTags.length > 0);
  assert.equal(serializedTags[serializedTags.length - 1], 0x00);

  const dh1 = deepHash([Buffer.from("a"), Buffer.from("b")]);
  const dh2 = deepHash([Buffer.from("ab")]);
  assert.equal(dh1.length, 48);
  assert.notEqual(dh1.toString("hex"), dh2.toString("hex"));

  const kp = createTestEd25519Signer();
  const dataBytes = Buffer.from(JSON.stringify({ ok: true, piiFields: 0 }), "utf8");
  const payload48 = buildAns104SigningPayload({
    ownerPubkeyBytes: kp.ownerPubkeyBytes,
    serializedTags,
    dataBytes,
  });
  const sig64 = crypto.sign(null, payload48, kp.privateKey);
  const { rawDataItem, txId } = serializeSignedAns104DataItem({
    signature64: sig64,
    ownerPubkeyBytes: kp.ownerPubkeyBytes,
    tags,
    serializedTags,
    dataBytes,
  });
  assert.equal(isValidArweaveTxId(txId), true);
  assert.equal(rawDataItem.readUInt16LE(0), 2);

  // First endpoint returns 503, second returns spoofed ID -> returns null safely
  let calls = 0;
  const spoofedRes = await uploadAns104ToTurbo({
    dataBytes,
    tags,
    signer: { mode: "local-keypair", ownerPubkeyBytes: kp.ownerPubkeyBytes, privateKey: kp.privateKey },
    endpoints: ["https://fail.local/v1", "https://spoof.local/v1"],
    maxDataBytes: ARWEAVE_FREE_MAX_BYTES,
    onWarn: () => {},
    fetchImpl: async () => {
      calls++;
      if (calls === 1) return new Response("unavailable", { status: 503 });
      return new Response(JSON.stringify({ id: "A".repeat(43) }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  });
  assert.equal(spoofedRes, null);
  assert.equal(calls, 2);

  // Valid upload returns exact matching txId on fallback endpoint
  calls = 0;
  const okRes = await uploadAns104ToTurbo({
    dataBytes,
    tags,
    signer: { mode: "local-keypair", ownerPubkeyBytes: kp.ownerPubkeyBytes, privateKey: kp.privateKey },
    endpoints: ["https://fail.local/v1", "https://ok.local/v1"],
    onWarn: () => {},
    fetchImpl: async (_url, init) => {
      calls++;
      if (calls === 1) return new Response("down", { status: 502 });
      const bodyBuf = Buffer.from(init?.body as Uint8Array);
      const itemSig = bodyBuf.subarray(2, 66);
      const computedId = crypto.createHash("sha256").update(itemSig).digest("base64url");
      return new Response(JSON.stringify({ id: computedId }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  });
  assert.ok(okRes);
  assert.equal(okRes.arweaveUrl, `https://arweave.net/${okRes.txId}`);

  // Bounded fetch rejects invalid txId and oversized response
  assert.equal(await fetchJsonFromArweave("bad-id"), null);
  const fetched = await fetchJsonFromArweave<{ hello: string }>("B".repeat(43), {
    maxBytes: 1024,
    fetchImpl: async () => new Response(JSON.stringify({ hello: "world" }), { status: 200 }),
  });
  assert.deepEqual(fetched, { hello: "world" });
});

test("Solana SPL Memo v2 formatting, 566-byte guard, keypair parsing & signed tx", () => {
  const kp = createTestEd25519Signer();
  const parsed = parseSolanaEd25519Keypair(JSON.stringify(Array.from(kp.solSecret64)));
  assert.equal(Buffer.compare(parsed.pubkeyBytes, kp.ownerPubkeyBytes), 0);

  const arId = "C".repeat(43);
  const digest = "0x" + "ab".repeat(32);
  const imgHex = "0x" + "11".repeat(32);
  const vkHex = "0x" + "22".repeat(32);
  const revHex = "0x" + "33".repeat(32);
  const lightNodeMemoRe =
    /^ftdp:zk-epoch:v1\|(0x[0-9a-f]{64})\|img=(0x[0-9a-f]{16,64})\|vk=(0x[0-9a-f]{16,64})(?:\|rev=(0x[0-9a-f]{16,64}))?\|u=([0-9]+)\|pii=0(?:\|ar=([A-Za-z0-9_-]{43}))?$/i;

  const memo = formatEpochMemo({
    prefix: "ftdp:zk-epoch:v1|",
    epochDigest: digest,
    imageId: imgHex,
    vkDigest: vkHex,
    revocationRoot: revHex,
    unionCount: 4,
    piiFields: 0,
    arweaveTxId: arId,
  });
  const memoNoPipe = formatEpochMemo({
    prefix: "ftdp:zk-epoch:v1",
    epochDigest: digest,
    imageId: imgHex,
    vkDigest: vkHex,
    revocationRoot: revHex,
    unionCount: 4,
    piiFields: 0,
    arweaveTxId: arId,
  });
  assert.equal(memo, memoNoPipe);
  assert.match(memo, lightNodeMemoRe);
  assert.ok(memo.includes(`|ar=${arId}`));
  assert.ok(memo.includes(`|u=4|pii=0`));
  assert.ok(Buffer.byteLength(memo, "utf8") <= SOLANA_MEMO_MAX_BYTES);

  assert.throws(() =>
    formatEpochMemo({
      prefix: "ftdp:zk-epoch:v1|",
      epochDigest: digest,
      fields: { pad: "x".repeat(600) },
    })
  );

  const blockhash = Buffer.alloc(32, 7);
  const fakeHash = crypto.createHash("sha256").update(blockhash).digest();
  // Encode 32 bytes as base58 via helper indirectly via keypair address shape
  const { rawTx, txSignature } = buildSignedSolanaMemoTx({
    signer: parsed,
    memo,
    recentBlockhash: parsed.address,
  });
  assert.ok(rawTx.length > 100);
  assert.ok(txSignature.length >= 64);
  assert.match(buildSolscanTxUrl(txSignature, "mainnet-beta"), /^https:\/\/solscan\.io\/tx\//);
  assert.match(buildSolscanTxUrl(txSignature, "devnet"), /\?cluster=devnet$/);
  void fakeHash;
});

test("RFC-6962 Merkle tree proofs, receipts & second-preimage resistance", () => {
  const leaves = [
    rfc6962LeafHashJson({ id: "c1", value: 1 }),
    rfc6962LeafHashJson({ id: "c2", value: 2 }),
    rfc6962LeafHashJson({ id: "c3", value: 3 }),
  ];
  const tree = buildRfc6962MerkleTree(leaves);
  for (let i = 0; i < leaves.length; i++) {
    const proof = getRfc6962MerkleProof(tree.layers, i);
    assert.equal(verifyRfc6962MerkleProof(leaves[i].toString("hex"), i, proof, tree.rootHex, leaves.length), true);
    assert.equal(verifyRfc6962MerkleProof(leaves[i].toString("hex"), (i + 1) % 3, proof, tree.rootHex, leaves.length), false);
    assert.equal(verifyRfc6962MerkleProof(leaves[i].toString("hex"), i, proof, tree.rootHex, leaves.length + 2), false);
  }
  assert.equal(
    verifyRfc6962MerkleProof(leaves[2].toString("hex"), 2, getRfc6962MerkleProof(tree.layers, 2), tree.rootHex, 4),
    false
  );

  // H-8: CVE-2012-2459 non-aliasing — [L0, L1, L2] != [L0, L1, L2, L2]
  const dupTree = buildRfc6962MerkleTree([...leaves, leaves[2]]);
  assert.notEqual(tree.rootHex, dupTree.rootHex);

  // H-8: root-as-leaf empty-proof forgery rejected for leafCount > 1
  assert.equal(verifyRfc6962MerkleProof(tree.rootHex, 0, [], tree.rootHex, 3), false);
  assert.equal(verifyRfc6962RawLeafProof(JSON.stringify({ id: "c1", value: 1 }), 0, getRfc6962MerkleProof(tree.layers, 0), tree.rootHex, 3), true);

  // Second-preimage forgery: treating concat(leaf0, leaf1) as a raw leaf must NOT equal node hash
  const internalNode = rfc6962NodeHash(leaves[0], leaves[1]);
  const forgedLeaf = rfc6962LeafHash(Buffer.concat([leaves[0], leaves[1]]));
  assert.notEqual(internalNode.toString("hex"), forgedLeaf.toString("hex"));

  const receipt = createMerkleReceipt({ leaves, leafIndex: 2, arweaveTxId: "D".repeat(43) });
  assert.equal(receipt.spec, "rfc6962-sha256.v1");
  assert.equal(verifyRfc6962MerkleProof(receipt.leafHex, receipt.leafIndex, receipt.proof, receipt.rootHex, receipt.leafCount), true);
});

test("Sprint 4 hardening: Ed25519 sig verify, tag/size caps, memo injection, prototype & encoding guards", async () => {
  const kp = createTestEd25519Signer();
  // H-9: bogus remote-signer signature rejected
  await assert.rejects(() =>
    signAndBuildAns104DataItem({
      dataBytes: Buffer.from("{}", "utf8"),
      tags: [{ name: "a", value: "b" }],
      signer: {
        mode: "privy-server-wallet",
        ownerPubkeyBytes: kp.ownerPubkeyBytes,
        signMessage: async () => Buffer.alloc(64, 0xaa),
      },
    })
  );
  // H-9: tag count/byte caps & https guard
  assert.throws(() => serializeAns104Tags(Array.from({ length: 129 }, (_, i) => ({ name: `k${i}`, value: "v" }))));
  assert.throws(() => serializeAns104Tags([{ name: "k", value: "v".repeat(3073) }]));
  assert.equal(await fetchJsonFromArweave("B".repeat(43), { maxBytes: Number.NaN }).catch(() => "threw"), "threw");
  await assert.rejects(() => fetchJsonFromArweave("B".repeat(43), { gatewayBase: "http://insecure.local" }));

  // H-10 & M-12: memo delimiter injection, invalid arweaveTxId, prototype lookup, compact-u16, base58, keypair byte check
  assert.throws(() =>
    formatEpochMemo({ prefix: "ftdp:zk-epoch:v1:", epochDigest: "0x" + "ab".repeat(32), fields: { extra: "1|pii=1" } })
  );
  assert.throws(() =>
    formatEpochMemo({ prefix: "ftdp:zk-epoch:v1|fake|", epochDigest: "0x" + "ab".repeat(32) })
  );
  assert.throws(() =>
    formatEpochMemo({ prefix: "ftdp:zk-epoch:v1:", epochDigest: "0x" + "ab".repeat(32), fields: { pii: "1" } })
  );
  assert.throws(() =>
    formatEpochMemo({ prefix: "ftdp:zk-epoch:v1:", epochDigest: "0x" + "ab".repeat(32), fields: { img: "deadbeef" } })
  );
  assert.throws(() =>
    formatEpochMemo({ prefix: "ftdp:zk-epoch:v1:", epochDigest: "0x" + "ab".repeat(32), fields: { note: "bad\u202e" } })
  );
  assert.throws(() =>
    formatEpochMemo({ prefix: "ftdp:zk-epoch:v1:", epochDigest: "0x" + "ab".repeat(32), arweaveTxId: "bad" })
  );
  assert.throws(() => resolveSolanaCaip2("constructor"));
  assert.throws(() => encodeCompactU16(-1));
  assert.throws(() => encodeCompactU16(0x10000));
  assert.throws(() => base58Decode(" 1111 "));
  assert.throws(() => base58Decode("1".repeat(257)));
  assert.throws(() => parseSolanaEd25519Keypair(JSON.stringify(Array.from({ length: 32 }, () => 256))));

  // Sprint 3A: BigInt-safe RFC-6962 proof depth > 2^31 and MAX_SAFE_INTEGER (no 32-bit overflow / DoS)
  const fakeLeaf = "00".repeat(32);
  const fakeRoot = "ff".repeat(32);
  const depthBig = 2 ** 31 + 1;
  // Leaf index 2^31 in tree of size 2^31 + 1 has audit path length 1 (must NOT overflow to 2)
  assert.equal(verifyRfc6962MerkleProof(fakeLeaf, 2 ** 31, [fakeLeaf], fakeRoot, depthBig), false);
  // MAX_SAFE_INTEGER returns cleanly in <1ms without looping 8M times
  const t0 = Date.now();
  assert.equal(
    verifyRfc6962MerkleProof(fakeLeaf, Number.MAX_SAFE_INTEGER - 1, [fakeLeaf], fakeRoot, Number.MAX_SAFE_INTEGER),
    false
  );
  assert.ok(Date.now() - t0 < 500);
  // Malformed layers rejected cleanly
  assert.throws(() => getRfc6962MerkleProof([null as unknown as Buffer[]], 0));

  // Sprint 3A: async tags mutation TOCTOU + pre-sign targetBytes/anchorBytes validation + arweaveTxUrl
  const mutableTags = [{ name: "Tag", value: "before" }];
  const signedItem = await signAndBuildAns104DataItem({
    dataBytes: Buffer.from("{}", "utf8"),
    tags: mutableTags,
    signer: {
      mode: "privy-server-wallet",
      ownerPubkeyBytes: kp.ownerPubkeyBytes,
      signMessage: async (msg) => {
        mutableTags[0].value = "mutated-mid-sign";
        return crypto.sign(null, msg, kp.privateKey);
      },
    },
  });
  assert.ok(signedItem.rawDataItem.includes(Buffer.from("before", "utf8")));
  assert.ok(!signedItem.rawDataItem.includes(Buffer.from("mutated-mid-sign", "utf8")));
  let signCalled = false;
  await assert.rejects(() =>
    signAndBuildAns104DataItem({
      dataBytes: Buffer.from("{}", "utf8"),
      tags: [{ name: "a", value: "b" }],
      targetBytes: Buffer.alloc(16, 1),
      signer: {
        mode: "privy-server-wallet",
        ownerPubkeyBytes: kp.ownerPubkeyBytes,
        signMessage: async () => {
          signCalled = true;
          return Buffer.alloc(64);
        },
      },
    })
  );
  assert.equal(signCalled, false);
});

test("Audit fixes: allowInsecureHttp forwarding, memo hex32 & RPC sig validation, canonical JSON leaf hash", async () => {
  const kp = createTestEd25519Signer();
  const parsed = parseSolanaEd25519Keypair(JSON.stringify(Array.from(kp.solSecret64)));

  // L3: uploadAns104ToTurbo & fetchJsonFromArweave forward allowInsecureHttp into arweaveTxUrl
  const uploadedHttp = await uploadAns104ToTurbo({
    dataBytes: Buffer.from(JSON.stringify({ ok: true }), "utf8"),
    tags: [{ name: "Content-Type", value: "application/json" }],
    signer: { mode: "local-keypair", ownerPubkeyBytes: kp.ownerPubkeyBytes, privateKey: kp.privateKey },
    endpoints: ["http://127.0.0.1:8080/v1/tx/solana"],
    gatewayBase: "http://127.0.0.1:1984/",
    allowInsecureHttp: true,
    onWarn: () => {},
    fetchImpl: async (_url, init) => {
      const bodyBuf = Buffer.from(init?.body as Uint8Array);
      const itemSig = bodyBuf.subarray(2, 66);
      const computedId = crypto.createHash("sha256").update(itemSig).digest("base64url");
      return new Response(JSON.stringify({ id: computedId }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  });
  assert.ok(uploadedHttp);
  assert.equal(uploadedHttp.arweaveUrl, `http://127.0.0.1:1984/${uploadedHttp.txId}`);

  const fetchedHttp = await fetchJsonFromArweave<{ local: boolean }>(uploadedHttp.txId, {
    gatewayBase: "http://127.0.0.1:1984",
    allowInsecureHttp: true,
    fetchImpl: async (url) => {
      assert.equal(String(url), `http://127.0.0.1:1984/${uploadedHttp.txId}`);
      return new Response(JSON.stringify({ local: true }), { status: 200 });
    },
  });
  assert.deepEqual(fetchedHttp, { local: true });

  // Without allowInsecureHttp, http:// gateway remains rejected
  await assert.rejects(() =>
    fetchJsonFromArweave(uploadedHttp.txId, { gatewayBase: "http://127.0.0.1:1984" })
  );

  // INFO: formatEpochMemo rejects non-hex32 imageId / vkDigest / revocationRoot and lowercases valid uppercase hex
  const digest = "0x" + "ab".repeat(32);
  const validUpper = "0x" + "CD".repeat(32);
  assert.throws(() => formatEpochMemo({ prefix: "ftdp:zk-epoch:v1", epochDigest: digest, imageId: "deadbeef" }));
  assert.throws(() => formatEpochMemo({ prefix: "ftdp:zk-epoch:v1", epochDigest: digest, vkDigest: "ab".repeat(32) }));
  assert.throws(() =>
    formatEpochMemo({ prefix: "ftdp:zk-epoch:v1", epochDigest: digest, revocationRoot: "0x" + "zz".repeat(32) })
  );
  const normalizedMemo = formatEpochMemo({
    prefix: "ftdp:zk-epoch:v1",
    epochDigest: digest,
    imageId: validUpper,
    vkDigest: validUpper,
    revocationRoot: validUpper,
  });
  assert.ok(normalizedMemo.includes(`|img=${validUpper.toLowerCase()}|vk=${validUpper.toLowerCase()}|rev=${validUpper.toLowerCase()}`));

  // INFO: broadcastSolanaRawTransaction validates isValidSolanaSignature(json.result)
  const { rawTx, txSignature } = buildSignedSolanaMemoTx({
    signer: parsed,
    memo: normalizedMemo,
    recentBlockhash: parsed.address,
  });
  await assert.rejects(
    () =>
      broadcastSolanaRawTransaction({
        rpcUrl: "https://rpc.example.invalid",
        rawTx,
        fetchImpl: async () => new Response(JSON.stringify({ result: "not-a-valid-signature" }), { status: 200 }),
      }),
    /invalid transaction signature/i
  );
  await assert.rejects(
    () =>
      broadcastSolanaRawTransaction({
        rpcUrl: "https://rpc.example.invalid",
        rawTx,
        fetchImpl: async () => new Response(JSON.stringify({ result: "1111" }), { status: 200 }),
      }),
    /invalid transaction signature/i
  );
  const acceptedSig = await broadcastSolanaRawTransaction({
    rpcUrl: "https://rpc.example.invalid",
    rawTx,
    fetchImpl: async () => new Response(JSON.stringify({ result: txSignature }), { status: 200 }),
  });
  assert.equal(acceptedSig, txSignature);

  // INFO: rfc6962LeafHashJson uses deterministic sorted-key canonical JSON
  const h1 = rfc6962LeafHashJson({ z: 1, a: { d: 4, b: 2 }, arr: [{ y: true, x: false }], u: undefined });
  const h2 = rfc6962LeafHashJson({ arr: [{ x: false, y: true }], a: { b: 2, d: 4 }, z: 1 });
  assert.equal(h1.toString("hex"), h2.toString("hex"));
  assert.equal(h1.toString("hex"), rfc6962LeafHash('{"a":{"b":2,"d":4},"arr":[{"x":false,"y":true}],"z":1}').toString("hex"));
  const shared = { k: 1 };
  assert.equal(
    rfc6962LeafHashJson([shared, shared]).toString("hex"),
    rfc6962LeafHash('[{"k":1},{"k":1}]').toString("hex")
  );
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  assert.throws(() => rfc6962LeafHashJson(cycle), /circular/i);
  assert.throws(() => rfc6962LeafHashJson(undefined), /non-JSON/i);

  // P3-1: base58Encode handles empty and all-zero buffers without off-by-one extra '1'
  assert.equal(base58Encode(Buffer.alloc(0)), "");
  assert.equal(base58Encode(Buffer.alloc(1, 0)), "1");
  assert.equal(base58Encode(Buffer.alloc(32, 0)), "1".repeat(32));
  assert.equal(base58Decode(base58Encode(Buffer.alloc(32, 0))).length, 32);
  assert.equal(base58Encode(Buffer.from([0, 0, 1])), "112");
  const sample = crypto.randomBytes(32);
  assert.deepEqual(base58Decode(base58Encode(sample)), sample);
});
