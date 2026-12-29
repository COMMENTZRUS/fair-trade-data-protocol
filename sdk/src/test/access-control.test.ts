import assert from "node:assert/strict";
import test from "node:test";
import {
  addRecipientToSealedEnvelope,
  anchorAccountDiscriminator,
  anchorInstructionDiscriminator,
  buildGrantAccessInstruction,
  buildRevokeAccessInstruction,
  decodeAccessGrantAccountData,
  decodeBase58,
  delegateCapabilityToken,
  deriveAccessGrantPda,
  deriveEd25519CapabilityKeyPairFromSeed,
  generateEd25519CapabilityKeyPair,
  generateX25519KeyPair,
  issueCapabilityToken,
  openZeroOperatorEnvelope,
  sealZeroOperatorEnvelope,
  SOLANA_ACCESS_GRANT_SPACE,
  SOLANA_ACCESS_SCOPE,
  SOLANA_MAINNET_PROGRAMS,
  verifyCapabilityChain,
  verifySolanaAccessGrantOnChain,
} from "../index";

test("Ed25519 capability / UCAN delegation chain enforces attenuation, maxDepth & cascading revocation", () => {
  const nowSec = 1_765_500_000;
  const root = deriveEd25519CapabilityKeyPairFromSeed("test-ftdp-root-seed");
  const rootAgain = deriveEd25519CapabilityKeyPairFromSeed("test-ftdp-root-seed");
  assert.equal(root.publicKeyBase58, rootAgain.publicKeyBase58);

  const enterprise = generateEd25519CapabilityKeyPair();
  const agent = generateEd25519CapabilityKeyPair();
  const rogue = generateEd25519CapabilityKeyPair();

  const parent = issueCapabilityToken(
    {
      aud: enterprise.publicKeyBase58,
      res: "union:du_topnews_crypto_pulse",
      act: ["query", "delegate"],
      topics: ["ai", "clean-energy"],
      maxReads: 10,
      iat: nowSec,
      exp: nowSec + 3600,
    },
    root.secretKeyHex
  );

  const child = delegateCapabilityToken(
    {
      parentToken: parent.token,
      aud: agent.publicKeyBase58,
      act: ["query"],
      topics: ["ai"],
      maxReads: 2,
      iat: nowSec,
      exp: nowSec + 1800,
    },
    enterprise.secretKeyHex
  );

  const ok = verifyCapabilityChain(child.token, {
    nowSec: nowSec + 100,
    expectedResource: "union:du_topnews_crypto_pulse",
    requiredAction: "query",
    requestedTopic: "ai",
    trustedRootIssuers: [root.publicKeyBase58],
  });
  assert.equal(ok.valid, true);
  assert.equal(ok.rootIssuer, root.publicKeyBase58);
  assert.equal(ok.depth, 2);

  // Wrong topic denied
  assert.equal(
    verifyCapabilityChain(child.token, {
      nowSec: nowSec + 100,
      requestedTopic: "clean-energy",
      trustedRootIssuers: [root.publicKeyBase58],
    }).valid,
    false
  );

  // H16: fail closed when trustedRootIssuers is omitted or empty unless allowAnyRootIssuer: true
  assert.equal(
    verifyCapabilityChain(child.token, { nowSec: nowSec + 100 }).valid,
    false
  );
  assert.equal(
    verifyCapabilityChain(child.token, { nowSec: nowSec + 100, trustedRootIssuers: [] }).valid,
    false
  );
  assert.equal(
    verifyCapabilityChain(child.token, { nowSec: nowSec + 100, allowAnyRootIssuer: true }).valid,
    true
  );

  // L1: non-canonical trailing base64url signature bits rejected
  const parts = child.token.split(".");
  const sigChars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const lastIdx = sigChars.indexOf(parts[2][parts[2].length - 1]);
  const mutatedSig = parts[2].slice(0, -1) + sigChars[lastIdx ^ 1];
  assert.equal(
    verifyCapabilityChain(`${parts[0]}.${parts[1]}.${mutatedSig}`, {
      nowSec: nowSec + 100,
      trustedRootIssuers: [root.publicKeyBase58],
    }).valid,
    false
  );

  // L1: child.iat < parent.iat rejected
  assert.throws(() =>
    delegateCapabilityToken(
      {
        parentToken: parent.token,
        aud: agent.publicKeyBase58,
        act: ["query"],
        topics: ["ai"],
        iat: nowSec - 10,
        exp: nowSec + 600,
      },
      enterprise.secretKeyHex
    )
  );

  // Untrusted root denied
  assert.equal(
    verifyCapabilityChain(child.token, {
      nowSec: nowSec + 100,
      trustedRootIssuers: [rogue.publicKeyBase58],
    }).valid,
    false
  );

  // Cascading revocation of parent invalidates child
  assert.equal(
    verifyCapabilityChain(child.token, {
      nowSec: nowSec + 100,
      trustedRootIssuers: [root.publicKeyBase58],
      isRevoked: (revHash) => revHash.toLowerCase() === parent.payload.revHash.toLowerCase(),
    }).valid,
    false
  );

  // Escalation attempts blocked
  assert.throws(() =>
    delegateCapabilityToken(
      {
        parentToken: parent.token,
        aud: agent.publicKeyBase58,
        act: ["query", "decrypt_envelope"],
        iat: nowSec,
        exp: nowSec + 600,
      },
      enterprise.secretKeyHex
    )
  );
  assert.throws(() =>
    delegateCapabilityToken(
      {
        parentToken: parent.token,
        aud: agent.publicKeyBase58,
        act: ["query"],
        topics: ["ai"],
        iat: nowSec,
        exp: nowSec + 7200,
      },
      enterprise.secretKeyHex
    )
  );
  assert.throws(() =>
    delegateCapabilityToken(
      {
        parentToken: parent.token,
        aud: agent.publicKeyBase58,
        act: ["query"],
        topics: ["ai"],
        iat: nowSec,
        exp: nowSec + 600,
      },
      rogue.secretKeyHex
    )
  );
  assert.equal(
    verifyCapabilityChain(child.token, {
      nowSec,
      maxDepth: 1,
      trustedRootIssuers: [root.publicKeyBase58],
    }).valid,
    false
  );
});

test("X25519 sealed-envelope zero-operator sharing supports multi-recipient wrap without re-encrypting", () => {
  const owner = generateX25519KeyPair();
  const buyer1 = generateX25519KeyPair();
  const buyer2 = generateX25519KeyPair();
  const intruder = generateX25519KeyPair();
  const context = "private-union:pu_test_01:epoch-20261224";

  const { envelope, dekHex } = sealZeroOperatorEnvelope(
    { cohort: "trail-runners", score: 94.2, piiFields: 0 },
    [
      { recipientId: "owner", publicKeyHex: owner.publicKeyHex },
      { recipientId: "buyer1", publicKeyHex: buyer1.publicKeyHex },
    ],
    context
  );

  assert.equal(JSON.stringify(envelope).includes("trail-runners"), false);
  assert.deepEqual(
    openZeroOperatorEnvelope(envelope, "buyer1", buyer1.privateKeyHex, context),
    { cohort: "trail-runners", score: 94.2, piiFields: 0 }
  );

  // Add buyer2 later using ONLY the DEK (ciphertext unchanged)
  const expanded = addRecipientToSealedEnvelope(envelope, dekHex, "buyer2", buyer2.publicKeyHex);
  assert.equal(
    expanded.ciphertextEnvelope.ciphertextHex,
    envelope.ciphertextEnvelope.ciphertextHex
  );
  assert.deepEqual(
    openZeroOperatorEnvelope(expanded, "buyer2", buyer2.privateKeyHex, context),
    { cohort: "trail-runners", score: 94.2, piiFields: 0 }
  );

  // Wrong key or tampered context or bad envelope version fails closed
  assert.throws(() => openZeroOperatorEnvelope(expanded, "buyer2", intruder.privateKeyHex, context));
  assert.throws(() => openZeroOperatorEnvelope(expanded, "buyer1", buyer1.privateKeyHex, "tampered-ctx"));
  assert.throws(() => openZeroOperatorEnvelope(expanded, "__proto__", buyer1.privateKeyHex, context));
  assert.throws(() => addRecipientToSealedEnvelope(envelope, dekHex, "constructor", buyer2.publicKeyHex));
  assert.throws(() =>
    addRecipientToSealedEnvelope(
      { ...envelope, version: "ftdp-sealed-v0" as never },
      dekHex,
      "buyer3",
      buyer2.publicKeyHex
    )
  );
});

test("Solana AccessGrant companion PDA derivation, instruction builders, Borsh decoder & RPC verifier", async () => {
  const programId = SOLANA_MAINNET_PROGRAMS.adminUnion.programId;
  const splitter = "CRQJwDUwACWJLPNTn6aP14RyprA69jiEXUJuGxuUDQdH";
  const owner = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
  const buyer = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
  const nowSec = 1_765_500_000;

  const [pda, bump] = deriveAccessGrantPda(splitter, buyer, programId);
  assert.ok(pda.length >= 32);
  const [pda2] = deriveAccessGrantPda(splitter, buyer, programId);
  assert.equal(pda, pda2);

  const scopeMask = SOLANA_ACCESS_SCOPE.READ | SOLANA_ACCESS_SCOPE.QUERY | SOLANA_ACCESS_SCOPE.DECRYPT_ENVELOPE;
  const grantIx = buildGrantAccessInstruction({
    owner,
    splitterInfo: splitter,
    buyer,
    scopeMask,
    expiresAt: nowSec + 86_400,
    paidUsdcBaseUnits: 250_000n,
    programId,
  });
  assert.equal(grantIx.programId, programId);
  assert.ok(grantIx.data.subarray(0, 8).equals(anchorInstructionDiscriminator("grant_access")));
  assert.equal(grantIx.data.length, 8 + 32 + 8 + 8 + 8);
  assert.equal(grantIx.keys[2].pubkey, pda);

  const revokeIx = buildRevokeAccessInstruction({
    signer: buyer,
    splitterInfo: splitter,
    buyer,
    programId,
  });
  assert.ok(revokeIx.data.subarray(0, 8).equals(anchorInstructionDiscriminator("revoke_access")));
  assert.equal(revokeIx.data.length, 8 + 32);

  // Encode exact 114-byte Anchor AccessGrant account layout
  const buildEncoded = (revoked: boolean, expiresAt: number, mask: bigint) => {
    const buf = Buffer.alloc(SOLANA_ACCESS_GRANT_SPACE);
    let offset = 0;
    anchorAccountDiscriminator("AccessGrant").copy(buf, offset);
    offset += 8;
    decodeBase58(splitter).copy(buf, offset);
    offset += 32;
    decodeBase58(buyer).copy(buf, offset);
    offset += 32;
    buf.writeBigUInt64LE(mask, offset);
    offset += 8;
    buf.writeBigInt64LE(BigInt(nowSec), offset);
    offset += 8;
    buf.writeBigInt64LE(BigInt(expiresAt), offset);
    offset += 8;
    buf.writeBigUInt64LE(250_000n, offset);
    offset += 8;
    buf.writeUInt8(revoked ? 1 : 0, offset);
    offset += 1;
    buf.writeBigUInt64LE(3n, offset);
    offset += 8;
    buf.writeUInt8(bump, offset);
    return buf;
  };

  const decoded = decodeAccessGrantAccountData(buildEncoded(false, nowSec + 3600, scopeMask));
  assert.equal(decoded.splitter, splitter);
  assert.equal(decoded.buyer, buyer);
  assert.equal(decoded.scopeMask, scopeMask);
  assert.equal(decoded.paidUsdcBaseUnits, 250_000n);
  assert.equal(decoded.nonce, 3n);
  assert.equal(decoded.revoked, false);

  const mockRpc = (data: Buffer | null) => async () =>
    new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: { value: data ? { owner: programId, data: [data.toString("base64"), "base64"] } : null },
      }),
      { status: 200 }
    );

  const activeRes = await verifySolanaAccessGrantOnChain({
    rpcUrl: "https://api.mainnet-beta.solana.com",
    splitterInfo: splitter,
    buyer,
    requiredScopeMask: SOLANA_ACCESS_SCOPE.QUERY,
    programId,
    nowSec,
    fetchImpl: mockRpc(buildEncoded(false, nowSec + 3600, scopeMask)),
  });
  assert.equal(activeRes.active, true);
  assert.equal(activeRes.status, "active");

  const missingScope = await verifySolanaAccessGrantOnChain({
    rpcUrl: "https://api.mainnet-beta.solana.com",
    splitterInfo: splitter,
    buyer,
    requiredScopeMask: SOLANA_ACCESS_SCOPE.COMPUTE,
    programId,
    nowSec,
    fetchImpl: mockRpc(buildEncoded(false, nowSec + 3600, scopeMask)),
  });
  assert.equal(missingScope.active, false);
  assert.equal(missingScope.status, "insufficient_scope");

  const revokedRes = await verifySolanaAccessGrantOnChain({
    rpcUrl: "https://api.mainnet-beta.solana.com",
    splitterInfo: splitter,
    buyer,
    programId,
    nowSec,
    fetchImpl: mockRpc(buildEncoded(true, nowSec + 3600, scopeMask)),
  });
  assert.equal(revokedRes.active, false);
  assert.equal(revokedRes.status, "revoked");

  const expiredRes = await verifySolanaAccessGrantOnChain({
    rpcUrl: "https://api.mainnet-beta.solana.com",
    splitterInfo: splitter,
    buyer,
    programId,
    nowSec: nowSec + 3600,
    fetchImpl: mockRpc(buildEncoded(false, nowSec + 3600, scopeMask)),
  });
  assert.equal(expiredRes.active, false);
  assert.equal(expiredRes.status, "expired");

  const notFoundRes = await verifySolanaAccessGrantOnChain({
    rpcUrl: "https://api.mainnet-beta.solana.com",
    splitterInfo: splitter,
    buyer,
    programId,
    nowSec,
    fetchImpl: mockRpc(null),
  });
  assert.equal(notFoundRes.active, false);
  assert.equal(notFoundRes.status, "not_found");

  // sol-zk L4: reject missing account.owner and invalid Borsh revoked byte (not 0 or 1)
  const missingOwnerRes = await verifySolanaAccessGrantOnChain({
    rpcUrl: "https://api.mainnet-beta.solana.com",
    splitterInfo: splitter,
    buyer,
    programId,
    nowSec,
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: { value: { data: [buildEncoded(false, nowSec + 3600, scopeMask).toString("base64"), "base64"] } },
        }),
        { status: 200 }
      ),
  });
  assert.equal(missingOwnerRes.active, false);
  assert.equal(missingOwnerRes.status, "invalid_account");

  const badBool = buildEncoded(false, nowSec + 3600, scopeMask);
  badBool.writeUInt8(2, 8 + 32 + 32 + 8 + 8 + 8 + 8);
  assert.throws(() => decodeAccessGrantAccountData(badBool), /Borsh boolean/);
});
